// Execution handler for OpenAI-compatible /v1/chat/completions (streaming & sync with failover).

import { CLI_PROVIDERS, getDefaultInstallHint } from './presets.mjs';
import {
  applyProviderConfigToRoute,
  applyProviderSystemPrompt,
  buildExecutionPlan,
  classifyCliErrorStatus,
  ensureEstimatedUsage,
  formatOpenAiCompletion,
  formatSseChunk,
  getEffectiveAvailableMap,
  isReasoningUnsupportedError,
  isValidModelId,
  normalizeDebugMode,
  normalizeJsonObjectContent,
  parseMessages,
  resolveRoute,
  sanitizeApiErrorMessage,
} from './gatewayPure.mjs';

function writeSseHeaders(res, corsHeaders = null) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    ...(corsHeaders || {}),
  });
}

async function runAttemptWithReasoningFallback({ attempt, runOnce, canRetry }) {
  try {
    const result = await runOnce(attempt.reasoningEffort || '');
    return { result, reasoningFallback: null };
  } catch (firstErr) {
    const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    if (attempt.reasoningEffort && canRetry() && isReasoningUnsupportedError(firstMsg)) {
      const result = await runOnce('');
      return {
        result,
        reasoningFallback: {
          requested: attempt.reasoningEffort,
          reason: sanitizeApiErrorMessage(firstMsg, { maxLength: 240 }),
        },
      };
    }
    throw firstErr;
  }
}

export async function executeChatCompletion({
  res,
  body,
  pathProvider,
  det,
  currentCfg,
  runCliFn,
  warmPool = null,
  warmPoolCfg = null,
  extendedPath,
  timeoutMs,
  stats,
  sendJson,
  corsHeaders = null,
  abortController: externalAbortController = null,
  debugMode: rawDebugMode = 'off',
  debugLogger = null,
}) {
  const debugMode = normalizeDebugMode(rawDebugMode);
  const emitDebug = (entry) => {
    if (debugMode === 'off') return;
    if (debugMode === 'errors' && entry.ok) return;
    const payload = { ts: new Date().toISOString(), ...entry };
    if (typeof debugLogger === 'function') {
      debugLogger(payload);
    } else {
      console.error(`[cli-llm-gateway][debug] ${JSON.stringify(payload)}`);
    }
  };

  if (body?.model !== undefined && body?.model !== null && typeof body.model !== 'string') {
    return sendJson(res, 400, {
      error: { message: 'Invalid model identifier', type: 'invalid_request_error', status: 400 },
    });
  }
  const parsedRaw = parseMessages(body);
  if (parsedRaw.responseFormatError) {
    return sendJson(res, 400, {
      error: { message: parsedRaw.responseFormatError, type: 'invalid_request_error', status: 400 },
    });
  }
  if (parsedRaw.rawModel && !isValidModelId(parsedRaw.rawModel)) {
    return sendJson(res, 400, {
      error: { message: 'Invalid model identifier', type: 'invalid_request_error', status: 400 },
    });
  }
  const effectiveAvailable = getEffectiveAvailableMap(det.map, currentCfg.providers);
  const baseRoute = resolveRoute({
    pathProvider,
    rawModel: parsedRaw.rawModel,
    availableProviders: effectiveAvailable,
  });
  const route = applyProviderConfigToRoute(baseRoute, currentCfg.providers, parsedRaw.reasoningEffort);

  if (route.error || !route.provider) {
    return sendJson(res, 503, { error: { message: route.error || 'No CLI available' } });
  }

  const plan = buildExecutionPlan({
    primaryRoute: route,
    fallbackConfig: currentCfg.fallback,
    availableProviders: effectiveAvailable,
    providerConfigs: currentCfg.providers,
    requestReasoningEffort: parsedRaw.reasoningEffort,
  });

  if (plan.length === 0) {
    const spec = CLI_PROVIDERS[route.provider];
    const isDisabled = Boolean(det.map[route.provider]) && currentCfg.providers?.[route.provider]?.enabled === false;
    return sendJson(res, 503, {
      error: {
        message: isDisabled
          ? `CLI "${route.provider}" is disabled in dashboard settings.`
          : `CLI "${route.provider}" (${spec?.bin || route.provider}) is not installed or not in PATH.`,
        installHint: isDisabled ? '' : getDefaultInstallHint(route.provider),
      },
    });
  }

  const abortController = externalAbortController || new AbortController();
  if (!externalAbortController) {
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });
  }

  const isStream = Boolean(parsedRaw.stream);
  // Stream-bootstrap buffering: delay HTTP 200 text/event-stream until the first text delta
  // so early errors (429 / 401 / 504 / 502) can seamlessly fall back or return proper HTTP status codes.
  let headersSent = false;
  let lastError = null;

  const ensureSseHeaders = () => {
    if (headersSent || res.writableEnded) return;
    headersSent = true;
    writeSseHeaders(res, corsHeaders);
  };

  for (const attempt of plan) {
    if (abortController.signal.aborted || res.writableEnded) break;
    const attemptProvCfg = currentCfg.providers?.[attempt.provider] || {};
    const attemptParsed = applyProviderSystemPrompt(parsedRaw, attemptProvCfg.systemPrompt || '');
    const attemptBinPath = det.details[attempt.provider]?.binPath || null;
    const completionId = `cli-gw-${attempt.provider}-${Date.now().toString(36)}`;
    const streamModelLabel = `${attempt.provider}:${attempt.model || 'default'}`;
    const t0 = Date.now();
    let streamedChars = 0;

    const wantJsonObject = parsedRaw.responseFormat === 'json_object' || parsedRaw.responseFormat === 'json_schema';
    const useLiveStream =
      isStream &&
      !wantJsonObject &&
      Boolean(CLI_PROVIDERS[attempt.provider]?.supportsStreaming) &&
      attemptProvCfg.streaming !== false;

    const effectiveWarmCfg = warmPoolCfg || currentCfg.warmPool || { enabled: false };
    const runOnce = (reasoningEffort) => {
      const invokeParams = {
        provider: attempt.provider,
        parsed: attemptParsed,
        model: attempt.model,
        reasoningEffort,
        toolMode: attemptProvCfg.toolMode || 'pure',
        allowUserConfigs: Boolean(attemptProvCfg.allowUserConfigs),
        streaming: useLiveStream,
        binPath: attemptBinPath,
        extendedPath,
        timeoutMs,
        signal: abortController.signal,
        onDelta: useLiveStream
          ? (delta) => {
              if (!delta || res.writableEnded) return;
              ensureSseHeaders();
              streamedChars += delta.length;
              res.write(formatSseChunk({ id: completionId, model: streamModelLabel, content: delta }));
            }
          : null,
      };
      if (warmPool && effectiveWarmCfg.enabled) {
        return warmPool.run(invokeParams, effectiveWarmCfg);
      }
      return runCliFn(invokeParams);
    };

    try {
      const { result, reasoningFallback } = await runAttemptWithReasoningFallback({
        attempt,
        runOnce,
        canRetry: () => !headersSent && streamedChars === 0 && !abortController.signal.aborted,
      });

      if (!result.content && (!isStream || streamedChars === 0)) {
        throw new Error(`${attempt.provider} returned empty response`);
      }

      const finalContent = wantJsonObject ? normalizeJsonObjectContent(result.content) : result.content;
      const finalUsage = ensureEstimatedUsage(result.usage, attemptParsed.combinedPrompt, finalContent);
      const resolvedModelName = result.model || attempt.model || 'default';
      const gatewayMeta = reasoningFallback ? { reasoning_fallback: reasoningFallback } : null;

      if (isStream) {
        const finalModel = `${attempt.provider}:${resolvedModelName}`;
        if (!res.writableEnded) {
          ensureSseHeaders();
          if (streamedChars === 0 && finalContent) {
            res.write(formatSseChunk({ id: completionId, model: finalModel, content: finalContent }));
          }
          res.write(
            formatSseChunk({
              id: completionId,
              model: finalModel,
              finishReason: 'stop',
              usage: finalUsage,
              gatewayMeta,
            }),
          );
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }

      const elapsedMs = Date.now() - t0;
      stats.record({
        provider: attempt.provider,
        model: resolvedModelName,
        ok: true,
        status: 200,
        ms: elapsedMs,
        usage: finalUsage,
        telemetry: result.telemetry,
      });
      emitDebug({
        ok: true,
        provider: attempt.provider,
        model: resolvedModelName,
        status: 200,
        ms: elapsedMs,
        stream: isStream,
        responseFormat: parsedRaw.responseFormat || 'text',
        warmPool: Boolean(warmPool && effectiveWarmCfg.enabled),
        promptChars: attemptParsed.combinedPrompt.length,
        responseChars: String(finalContent || '').length,
        images: parsedRaw.images.length,
        usage: finalUsage,
      });

      if (isStream) return;
      return sendJson(
        res,
        200,
        formatOpenAiCompletion({
          id: completionId,
          provider: attempt.provider,
          model: resolvedModelName,
          content: finalContent,
          usage: finalUsage,
          gatewayMeta,
        }),
      );
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = sanitizeApiErrorMessage(rawMsg);
      const status = classifyCliErrorStatus(rawMsg);
      const elapsedMs = Date.now() - t0;
      lastError = { msg: safeMsg || 'CLI execution failed', status };
      stats.record({
        provider: attempt.provider,
        model: attempt.model || 'default',
        ok: false,
        status,
        ms: elapsedMs,
        error: safeMsg,
      });
      emitDebug({
        ok: false,
        provider: attempt.provider,
        model: attempt.model || 'default',
        status,
        ms: elapsedMs,
        stream: isStream,
        responseFormat: parsedRaw.responseFormat || 'text',
        warmPool: Boolean(warmPool && effectiveWarmCfg.enabled),
        toolMode: attemptProvCfg.toolMode || 'pure',
        error: rawMsg.slice(0, 1200),
      });
      if (headersSent || abortController.signal.aborted) break;
    }
  }

  if (res.writableEnded) return;
  if (isStream && lastError) {
    if (!headersSent) {
      return sendJson(res, lastError.status, { error: { message: lastError.msg, status: lastError.status } });
    }
    res.write(`data: ${JSON.stringify({ error: { message: lastError.msg, status: lastError.status } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  return sendJson(res, lastError?.status || 502, {
    error: { message: lastError?.msg || 'All providers failed', status: lastError?.status || 502 },
  });
}
