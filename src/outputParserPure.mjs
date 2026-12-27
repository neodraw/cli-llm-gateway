// Pure CLI stdout/NDJSON parsers and live stream delta extraction.

export function stripAnsi(text = '') {
  return String(text || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

/**
 * Extracts a text delta from a single NDJSON line during live streaming
 * (opencode, claudecode, antigravity, mistral).
 */
export function extractStreamDelta(provider, line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.startsWith('{')) return null;
  let o;
  try {
    o = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (provider === 'opencode' || provider === 'kilo') {
    const part = o.part || o.info || null;
    if (o.type === 'text' && typeof part?.text === 'string' && part.text) return part.text;
    if (o.type === 'text' && typeof o.text === 'string' && o.text) return o.text;
    if (part?.type === 'text' && typeof part.text === 'string' && part.text) return part.text;
    return null;
  }

  if (provider === 'claudecode' || provider === 'cursor') {
    if (o.type === 'assistant' && o.message) {
      // Cursor `--stream-partial-output` emits incremental deltas with `timestamp_ms` followed by
      // a final summary `assistant` event carrying `session_id` without `timestamp_ms` — skip the summary duplicate.
      if (provider === 'cursor' && o.session_id && o.timestamp_ms === undefined) {
        return null;
      }
      if (typeof o.message.content === 'string' && o.message.content) return o.message.content;
      if (Array.isArray(o.message.content)) {
        const text = o.message.content
          .filter((b) => b?.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('');
        return text || null;
      }
    }
    return null;
  }

  if (provider === 'antigravity') {
    if (
      o.event === 'step_update' &&
      o.step_update?.step_type === 'agent_response' &&
      typeof o.step_update.text_delta === 'string' &&
      o.step_update.text_delta
    ) {
      return o.step_update.text_delta;
    }
    return null;
  }

  if (provider === 'mistral') {
    if (o.type === 'message' && o.role === 'assistant') {
      if (typeof o.content === 'string' && o.content) return o.content;
      if (Array.isArray(o.content)) {
        const text = o.content
          .filter((b) => b && typeof b.text === 'string' && (!b.type || b.type === 'text' || b.type === 'output_text'))
          .map((b) => b.text)
          .join('');
        return text || null;
      }
    }
    return null;
  }

  return null;
}

/**
 * Parses full CLI stdout into { content, model, usage, telemetry }.
 * Telemetry captures cacheReadTokens, cacheWriteTokens, reasoningTokens, and costUsd when available.
 */
export function parseOutput(provider, stdout, { codexLastMsg = '' } = {}) {
  const raw = String(stdout || '');
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let model = null;
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const telemetry = {
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: 0,
  };

  if (provider === 'claudecode' || provider === 'cursor') {
    let finalText = '';
    const assistantChunks = [];
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      try {
        const o = JSON.parse(line);
        if (o.type === 'system' && o.model) model = o.model;
        if (o.type === 'assistant' && o.message) {
          if (o.message.model) model = o.message.model;
          if (provider === 'cursor' && o.session_id && o.timestamp_ms === undefined && assistantChunks.length > 0) {
            continue;
          }
          const t =
            typeof o.message.content === 'string'
              ? o.message.content
              : (o.message.content || [])
                  .filter((b) => b?.type === 'text' && typeof b.text === 'string')
                  .map((b) => b.text)
                  .join(provider === 'cursor' ? '' : '\n');
          if (t) assistantChunks.push(t);
        }
        if (o.type === 'result') {
          if (o.model) model = o.model;
          if (typeof o.result === 'string' && o.result.trim()) finalText = o.result.trim();
          if (Number.isFinite(Number(o.total_cost_usd))) {
            telemetry.costUsd = Number(o.total_cost_usd);
          }
          if (o.usage) {
            const cacheRead = Number(
              o.usage.cache_read_input_tokens ?? o.usage.cache_read_tokens ?? o.usage.cacheReadTokens ?? 0,
            );
            const cacheWrite = Number(
              o.usage.cache_creation_input_tokens ?? o.usage.cacheWriteTokens ?? 0,
            );
            const reasoning = Number(o.usage.reasoning_tokens ?? o.usage.reasoningTokens ?? 0);
            telemetry.cacheReadTokens = cacheRead;
            telemetry.cacheWriteTokens = cacheWrite;
            if (reasoning > 0) telemetry.reasoningTokens = reasoning;
            usage.prompt_tokens =
              Number(o.usage.input_tokens ?? o.usage.prompt_tokens ?? o.usage.inputTokens ?? 0) +
              cacheRead +
              cacheWrite;
            usage.completion_tokens = Number(
              o.usage.output_tokens ?? o.usage.completion_tokens ?? o.usage.outputTokens ?? 0,
            );
            usage.total_tokens = Number(
              o.usage.total_tokens ?? o.usage.totalTokens ?? usage.prompt_tokens + usage.completion_tokens,
            );
          }
        }
      } catch {
        // ignore non-JSON lines
      }
    }
    const fallbackText =
      provider === 'cursor'
        ? assistantChunks.join('').trim()
        : (assistantChunks[assistantChunks.length - 1] || '').trim();
    return { content: finalText || fallbackText || raw.trim(), model, usage, telemetry };
  }

  if (provider === 'codex') {
    let lastAgent = '';
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      try {
        const o = JSON.parse(line);
        if (o.model) model = o.model;
        if (o.type === 'item.completed' && o.item?.type === 'agent_message' && o.item.text) {
          lastAgent = o.item.text.trim();
        }
        if (o.type === 'turn.completed' && o.usage) {
          const cached = Number(o.usage.cached_input_tokens || 0);
          telemetry.cacheReadTokens += cached;
          usage.prompt_tokens += Number(o.usage.input_tokens || 0) + cached;
          usage.completion_tokens += Number(o.usage.output_tokens || 0);
          usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
        }
      } catch {
        // ignore
      }
    }
    return { content: String(codexLastMsg || '').trim() || lastAgent || raw.trim(), model, usage, telemetry };
  }

  if (provider === 'mistral') {
    const cleaned = stripAnsi(raw).trim();
    const extractMistralText = (content) => {
      if (typeof content === 'string') return content.trim();
      if (Array.isArray(content)) {
        return content
          .map((part) => {
            if (typeof part === 'string') return part;
            if (part && typeof part === 'object' && typeof part.text === 'string') {
              if (!part.type || part.type === 'text' || part.type === 'output_text') return part.text;
            }
            return '';
          })
          .filter(Boolean)
          .join('\n')
          .trim();
      }
      return '';
    };
    const pickLastAssistant = (entries) => {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const m = entries[i];
        if (m?.role !== 'assistant') continue;
        const text = extractMistralText(m.content);
        if (text) return { text, model: m.model || null };
      }
      return null;
    };
    try {
      const parsedJson = JSON.parse(cleaned);
      if (Array.isArray(parsedJson)) {
        const picked = pickLastAssistant(parsedJson);
        if (picked) {
          return { content: picked.text, model: picked.model, usage, telemetry };
        }
      } else if (parsedJson && typeof parsedJson === 'object') {
        const msgs = Array.isArray(parsedJson.messages) ? parsedJson.messages : [];
        const picked = pickLastAssistant(msgs);
        const text =
          picked?.text ||
          extractMistralText(parsedJson.content) ||
          parsedJson.response ||
          parsedJson.result ||
          '';
        if (text) {
          return {
            content: String(text).trim(),
            model: picked?.model || parsedJson.model || null,
            usage,
            telemetry,
          };
        }
      }
    } catch {
      // NDJSON (--output streaming) or plain text fallback
      const ndjsonEntries = [];
      for (const line of lines) {
        if (!line.startsWith('{')) continue;
        try {
          ndjsonEntries.push(JSON.parse(line));
        } catch {
          // skip non-JSON line
        }
      }
      const picked = pickLastAssistant(ndjsonEntries);
      if (picked) {
        return { content: picked.text, model: picked.model, usage, telemetry };
      }
    }
    return { content: cleaned, model: null, usage, telemetry };
  }

  if (provider === 'antigravity') {
    // 1. Handle stream-json NDJSON events (`init`, `step_update`, `result`)
    let streamModel = null;
    let streamResultText = '';
    const streamDeltas = [];
    let sawStreamEvent = false;
    const applyAgUsage = (u) => {
      if (!u || typeof u !== 'object') return;
      usage.prompt_tokens = Number(u.input_tokens || usage.prompt_tokens || 0);
      usage.completion_tokens = Number(u.output_tokens || usage.completion_tokens || 0);
      usage.total_tokens = Number(u.total_tokens || usage.prompt_tokens + usage.completion_tokens);
      if (Number(u.thinking_tokens || 0) > 0) telemetry.reasoningTokens = Number(u.thinking_tokens);
      if (Number(u.cache_read_tokens || 0) > 0) telemetry.cacheReadTokens = Number(u.cache_read_tokens);
    };
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      try {
        const o = JSON.parse(line);
        if (o.event === 'init' && o.init?.model) {
          streamModel = o.init.model;
          sawStreamEvent = true;
        }
        if (o.event === 'step_update' && o.step_update) {
          sawStreamEvent = true;
          if (o.step_update.step_type === 'agent_response' && typeof o.step_update.text_delta === 'string') {
            streamDeltas.push(o.step_update.text_delta);
          }
          applyAgUsage(o.step_update.usage);
        }
        if (o.event === 'result' && o.result) {
          sawStreamEvent = true;
          if (typeof o.result.response === 'string' && o.result.response.trim()) {
            streamResultText = o.result.response.trim();
          }
          applyAgUsage(o.result.usage);
        }
      } catch {
        // ignore non-JSON line
      }
    }
    if (sawStreamEvent) {
      const content = streamResultText || streamDeltas.join('').trim();
      if (content) return { content, model: streamModel, usage, telemetry };
    }

    // 2. Legacy single-object --output-format json
    const candidates = [raw.trim(), ...lines.filter((l) => l.startsWith('{')).reverse()];
    for (const cand of candidates) {
      if (!cand.startsWith('{')) continue;
      try {
        const o = JSON.parse(cand);
        const text = o.response || o.result || o.text || o.content || o.message?.content || '';
        const stats = o.stats?.models || o.usage;
        if (stats && typeof stats === 'object') {
          if (typeof stats.prompt_tokens === 'number' || typeof stats.input_tokens === 'number') {
            usage.prompt_tokens = stats.prompt_tokens || stats.input_tokens || 0;
            usage.completion_tokens = stats.completion_tokens || stats.output_tokens || 0;
            usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
          }
        }
        if (text) {
          return { content: String(text).trim(), model: o.model || null, usage, telemetry };
        }
      } catch {
        // try next candidate
      }
    }
    return { content: raw.trim(), model: null, usage, telemetry };
  }

  if (provider === 'kiro') {
    const cleaned = stripAnsi(raw).trim();
    try {
      const o = JSON.parse(cleaned);
      const text = o.choices?.[0]?.message?.content || o.response || o.result || o.content || '';
      if (text) return { content: String(text).trim(), model: o.model || null, usage, telemetry };
    } catch {
      // plain text output
    }
    return { content: cleaned, model: null, usage, telemetry };
  }

  // OpenCode NDJSON
  const chunks = [];
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const o = JSON.parse(line);
      const part = o.part || o.info || null;
      const mid = part?.modelID || o.modelID || o.model || null;
      const pid = part?.providerID || o.providerID || null;
      if (mid) model = pid && !mid.includes('/') ? `${pid}/${mid}` : mid;
      if (o.type === 'text' && typeof part?.text === 'string') chunks.push(part.text);
      else if (o.type === 'text' && typeof o.text === 'string') chunks.push(o.text);
      else if (part?.type === 'text' && typeof part.text === 'string') chunks.push(part.text);

      const costVal = Number(part?.cost ?? o.cost ?? 0);
      if (Number.isFinite(costVal) && costVal > 0) telemetry.costUsd += costVal;

      const tok = part?.tokens || o.tokens || o.info?.tokens || part?.usage || o.usage;
      if (tok) {
        const cacheRead = Number(tok.cache?.read || 0);
        const cacheWrite = Number(tok.cache?.write || 0);
        const reasoning = Number(tok.reasoning || 0);
        telemetry.cacheReadTokens += cacheRead;
        telemetry.cacheWriteTokens += cacheWrite;
        telemetry.reasoningTokens += reasoning;
        usage.prompt_tokens += Number(tok.input || 0) + Number(tok.prompt_tokens || 0) + cacheRead + cacheWrite;
        usage.completion_tokens += Number(tok.output || 0) + Number(tok.completion_tokens || 0) + reasoning;
        usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      }
    } catch {
      // ignore
    }
  }
  return { content: chunks.join('').trim() || raw.trim(), model, usage, telemetry };
}
