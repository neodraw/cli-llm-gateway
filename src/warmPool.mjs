// Optional Warm Worker Pool for reducing CLI cold-start latency (TTFT).
// Supports:
//   - opencode:    persistent `opencode serve` daemon + `opencode run --attach`
//   - codex:       persistent `codex app-server` (JSON-RPC 2.0 over NDJSON stdio)
//   - claudecode:  pre-warmed standby `claude -p --input-format stream-json --output-format stream-json`
//   - antigravity: pre-warmed standby `agy -p --input-format stream-json --output-format stream-json`
//
// Fail-safe by design: any warm worker error before streaming starts falls back
// transparently to standard cold `runCliProcess`.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { CLI_PROVIDERS } from './presets.mjs';
import {
  DEFAULT_WARM_POOL_TTL_MS,
  WARM_POOL_SUPPORTED_PROVIDERS,
  buildInvocation,
  buildKiloEnv,
  buildOpenCodeEnv,
  extractStreamDelta,
  normalizeToolMode,
  parseOutput,
} from './gatewayPure.mjs';
import {
  buildProcessEnv,
  formatCliFailureDetail,
  getSpawnOptionsForBin,
  killChildProcess,
  readOpenCodeGlobalMcpNames,
  runCliProcess,
} from './cliRunner.mjs';

const SUPPORTED_SET = new Set(WARM_POOL_SUPPORTED_PROVIDERS);

function sha12(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, 12);
}

function getFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('Failed to allocate free port'))));
    });
  });
}

function probeTcpPort(port, timeoutMs = 150) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
    sock.once('timeout', () => finish(false));
  });
}

async function waitForPortOrExit({ child, port, timeoutMs, signal }) {
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  let exitErr = null;
  let announcedReady = false;

  const checkChunk = (chunk) => {
    const s = String(chunk || '');
    if (/listening\s+on\s+https?:\/\//i.test(s) || s.includes(`:${port}`)) {
      announcedReady = true;
    }
  };
  const onExit = (code) => {
    exited = true;
    exitErr = new Error(`daemon exited prematurely (code ${code ?? 'null'})`);
  };
  const onError = (err) => {
    exited = true;
    exitErr = err instanceof Error ? err : new Error(String(err));
  };
  child.stdout?.on('data', checkChunk);
  child.stderr?.on('data', checkChunk);
  child.once('exit', onExit);
  child.once('error', onError);

  try {
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error('Client disconnected');
      if (exited) throw exitErr || new Error('daemon exited');
      if (announcedReady) return;
      if (await probeTcpPort(port, 120)) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`daemon timed out waiting for 127.0.0.1:${port}`);
  } finally {
    child.stdout?.removeListener('data', checkChunk);
    child.stderr?.removeListener('data', checkChunk);
    child.removeListener('exit', onExit);
    child.removeListener('error', onError);
  }
}

function buildColdStartOptimizationEnv(provider, allowUserConfigs) {
  const env = {};
  if (provider === 'claudecode' && !allowUserConfigs) {
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
    env.DISABLE_AUTOUPDATER = '1';
  }
  return env;
}

async function prepareIsolatedCodexHome(runDir) {
  const isolatedHome = path.join(runDir, 'codex-home');
  await fs.mkdir(isolatedHome, { recursive: true, mode: 0o700 });
  const sourceHome =
    process.env.CODEX_HOME && String(process.env.CODEX_HOME).trim()
      ? String(process.env.CODEX_HOME).trim()
      : path.join(os.homedir(), '.codex');
  const srcAuth = path.join(sourceHome, 'auth.json');
  const dstAuth = path.join(isolatedHome, 'auth.json');
  try {
    await fs.access(srcAuth);
    try {
      await fs.symlink(srcAuth, dstAuth);
    } catch {
      await fs.copyFile(srcAuth, dstAuth);
      await fs.chmod(dstAuth, 0o600).catch(() => {});
    }
  } catch {
    // No auth.json in source CODEX_HOME (e.g. API key via env); leave isolatedHome clean.
  }
  return isolatedHome;
}

export function createWarmPool({
  spawnFn = spawn,
  runColdFn = runCliProcess,
  fetchFn = fetch,
  nowFn = () => Date.now(),
  defaultTtlMs = DEFAULT_WARM_POOL_TTL_MS,
  serveReadyTimeoutMs = 10_000,
  codexInitTimeoutMs = 10_000,
} = {}) {
  // Active long-lived workers / standbys keyed by provider id (at most 1 per provider).
  const slots = new Map();
  const pendingStarts = new Map();
  const stats = {
    hits: 0,
    misses: 0,
    fallbacks: 0,
    spawned: 0,
    evicted: 0,
  };

  function clearSlotTimer(entry) {
    if (entry?.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  function armIdleTimer(provider, entry, ttlMs) {
    clearSlotTimer(entry);
    const effectiveTtl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : defaultTtlMs;
    entry.ttlMs = effectiveTtl;
    entry.lastUsedAt = nowFn();
    entry.idleTimer = setTimeout(() => {
      if (slots.get(provider) === entry) {
        stats.evicted += 1;
        void destroyEntry(provider, entry);
      }
    }, effectiveTtl);
    if (typeof entry.idleTimer.unref === 'function') {
      entry.idleTimer.unref();
    }
  }

  async function destroyEntry(provider, entry) {
    if (!entry || entry.destroyed) return;
    entry.destroyed = true;
    clearSlotTimer(entry);
    if (slots.get(provider) === entry) {
      slots.delete(provider);
    }
    if (typeof entry.onDestroy === 'function') {
      try {
        entry.onDestroy();
      } catch {
        // ignore
      }
    }
    if (entry.child) {
      killChildProcess(entry.child);
    }
    if (entry.runDir) {
      await fs.rm(entry.runDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function cooldown(provider = null) {
    const targets = provider ? [provider] : [...slots.keys()];
    const tasks = [];
    for (const id of targets) {
      const entry = slots.get(id);
      if (entry) tasks.push(destroyEntry(id, entry));
    }
    await Promise.all(tasks);
  }

  function status() {
    const now = nowFn();
    const active = [];
    for (const [provider, entry] of slots.entries()) {
      if (entry.destroyed) continue;
      active.push({
        provider,
        mode: entry.mode,
        ready: Boolean(entry.ready),
        idleMs: Math.max(0, now - (entry.lastUsedAt || now)),
        ttlMs: entry.ttlMs || defaultTtlMs,
        uses: entry.uses || 0,
      });
    }
    return {
      supportedProviders: [...WARM_POOL_SUPPORTED_PROVIDERS],
      active,
      stats: { ...stats },
    };
  }

  // ---------------------------------------------------------------------------
  // Driver 1 & 5: OpenCode / Kilo Code (`serve` + direct local HTTP API)
  // ---------------------------------------------------------------------------
  async function ensureOpenCodeLikeDaemon(provider, { bin, toolMode, allowUserConfigs, extendedPath, ttlMs, signal }) {
    const mode = normalizeToolMode(toolMode);
    const key = `${provider}|${mode}|${allowUserConfigs ? 'user' : 'iso'}|${bin}`;

    while (true) {
      const existing = slots.get(provider);
      if (existing && !existing.destroyed && existing.key === key) {
        await existing.readyPromise;
        if (!existing.destroyed) {
          armIdleTimer(provider, existing, ttlMs);
          return { entry: existing, isHit: true };
        }
      }

      const inflight = pendingStarts.get(provider);
      if (inflight) {
        if (inflight.key === key) {
          const entry = await inflight.promise;
          if (entry && !entry.destroyed) {
            armIdleTimer(provider, entry, ttlMs);
            return { entry, isHit: true };
          }
          continue;
        }
        await inflight.promise.catch(() => {});
        continue;
      }

      const startPromise = (async () => {
        const cur = slots.get(provider);
        if (cur && !cur.destroyed) {
          stats.evicted += 1;
          await destroyEntry(provider, cur);
        }

        const runDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `cli-gw-warm-${provider}-`)));
        const port = await getFreeLocalPort();
        const serverPassword = crypto.randomBytes(24).toString('base64url');
        const extraEnv =
          provider === 'opencode'
            ? {
                ...buildOpenCodeEnv({
                  toolMode: mode,
                  allowUserConfigs,
                  globalMcpNames: allowUserConfigs ? [] : readOpenCodeGlobalMcpNames(),
                }),
                OPENCODE_SERVER_PASSWORD: serverPassword,
              }
            : {
                ...buildKiloEnv({
                  toolMode: mode,
                  allowUserConfigs,
                }),
                OPENCODE_SERVER_PASSWORD: serverPassword,
                KILO_SERVER_PASSWORD: serverPassword,
              };
        const authHeader = `Basic ${Buffer.from(`${provider}:${serverPassword}`).toString('base64')}`;
        const serveArgs = ['serve', '--hostname', '127.0.0.1', '--port', String(port)];
        if (provider === 'kilo' && !allowUserConfigs) {
          serveArgs.push('--pure');
        }

        const child = spawnFn(bin, serveArgs, {
          cwd: runDir,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
          env: buildProcessEnv(extendedPath, extraEnv),
          ...getSpawnOptionsForBin(bin),
        });

        stats.spawned += 1;
        const entry = {
          key,
          mode: 'daemon',
          child,
          port,
          url: `http://127.0.0.1:${port}`,
          authHeader,
          runDir,
          ready: false,
          destroyed: false,
          uses: 0,
          lastUsedAt: nowFn(),
          ttlMs,
          idleTimer: null,
          readyPromise: null,
        };

        child.once('exit', () => {
          void destroyEntry(provider, entry);
        });
        child.once('error', () => {
          void destroyEntry(provider, entry);
        });

        slots.set(provider, entry);
        armIdleTimer(provider, entry, ttlMs);

        entry.readyPromise = waitForPortOrExit({
          child,
          port,
          timeoutMs: serveReadyTimeoutMs,
          signal,
        })
          .then(() => {
            entry.ready = true;
          })
          .catch(async (err) => {
            await destroyEntry(provider, entry);
            throw err;
          });

        await entry.readyPromise;
        return entry;
      })();

      pendingStarts.set(provider, { key, promise: startPromise });
      try {
        const entry = await startPromise;
        return { entry, isHit: false };
      } finally {
        if (pendingStarts.get(provider)?.promise === startPromise) {
          pendingStarts.delete(provider);
        }
      }
    }
  }

  function splitOpenCodeModel(rawModel, provider = 'opencode') {
    const clean = String(rawModel || '').trim();
    if (!clean) return null;
    if (provider === 'kilo') {
      if (clean.startsWith('kilo/')) {
        return { providerID: 'kilo', modelID: clean.slice('kilo/'.length) };
      }
      if (clean.startsWith('kilo-auto/') || !clean.includes('/')) {
        return { providerID: 'kilo', modelID: clean };
      }
    }
    const slash = clean.indexOf('/');
    if (slash <= 0 || slash === clean.length - 1) return null;
    return {
      providerID: clean.slice(0, slash),
      modelID: clean.slice(slash + 1),
    };
  }

  async function runOpenCodeLikeWarm(provider, params, ttlMs) {
    // Keep image attachment requests on cold `run --file` for full compatibility.
    if ((params.parsed?.images?.length || 0) > 0) {
      return runColdFn(params);
    }

    const bin = params.binPath || CLI_PROVIDERS[provider].bin;
    const { entry, isHit } = await ensureOpenCodeLikeDaemon(provider, {
      bin,
      toolMode: params.toolMode,
      allowUserConfigs: params.allowUserConfigs,
      extendedPath: params.extendedPath,
      ttlMs,
      signal: params.signal,
    });

    if (isHit) stats.hits += 1;
    else stats.misses += 1;
    entry.uses += 1;
    armIdleTimer(provider, entry, ttlMs);

    const reqAbort = new AbortController();
    const onParentAbort = () => reqAbort.abort();
    if (params.signal) {
      if (params.signal.aborted) throw new Error('Client disconnected');
      params.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const timer = setTimeout(() => reqAbort.abort(), params.timeoutMs || 180_000);

    let sessionId = null;
    const authHeaders = entry.authHeader ? { Authorization: entry.authHeader } : {};
    try {
      const createRes = await fetchFn(`${entry.url}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({}),
        signal: reqAbort.signal,
      });
      if (!createRes.ok) {
        throw new Error(`${provider} serve /session failed (${createRes.status})`);
      }
      const sessionJson = await createRes.json();
      sessionId = sessionJson?.id || null;
      if (!sessionId) throw new Error(`${provider} serve did not return session id`);

      const msgBody = {
        parts: [{ type: 'text', text: params.parsed?.conversationPrompt || params.parsed?.combinedPrompt || '' }],
      };
      if (params.parsed?.systemPrompt) msgBody.system = params.parsed.systemPrompt;
      const modelObj = splitOpenCodeModel(params.model, provider);
      if (modelObj) msgBody.model = modelObj;
      if (params.reasoningEffort && params.reasoningEffort !== 'off') {
        msgBody.variant =
          provider === 'kilo'
            ? params.reasoningEffort === 'max'
              ? 'xhigh'
              : params.reasoningEffort
            : params.reasoningEffort === 'xhigh'
              ? 'max'
              : params.reasoningEffort;
      }

      const msgRes = await fetchFn(`${entry.url}/session/${encodeURIComponent(sessionId)}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify(msgBody),
        signal: reqAbort.signal,
      });
      if (!msgRes.ok) {
        const errText = await msgRes.text().catch(() => '');
        throw new Error(`${provider} serve message failed (${msgRes.status}): ${errText.slice(0, 300)}`);
      }
      const data = await msgRes.json();
      const parts = Array.isArray(data?.parts) ? data.parts : [];
      const text = parts
        .filter((p) => p?.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('')
        .trim();

      if (!text) {
        const infoErr = data?.info?.error;
        const errDetail =
          typeof infoErr === 'string'
            ? infoErr
            : infoErr?.data?.message || infoErr?.message || infoErr?.name || '';
        if (errDetail) {
          throw new Error(`${provider} serve error: ${String(errDetail).slice(0, 300)}`);
        }
        throw new Error(`${provider} serve returned empty text`);
      }

      if (params.onDelta) params.onDelta(text);

      const info = data?.info || {};
      const tok = info.tokens || {};
      const inputTok = Number(tok.input || 0);
      const outputTok = Number(tok.output || 0);
      const cacheRead = Number(tok.cache?.read || 0);
      const cacheWrite = Number(tok.cache?.write || 0);
      const reasoningTok = Number(tok.reasoning || 0);
      const totalTok = Number(tok.total || inputTok + outputTok + cacheRead + cacheWrite);
      const usage =
        totalTok > 0
          ? { prompt_tokens: inputTok + cacheRead + cacheWrite, completion_tokens: outputTok, total_tokens: totalTok }
          : null;
      const telemetry =
        cacheRead || cacheWrite || reasoningTok || info.cost
          ? {
              cacheReadTokens: cacheRead,
              cacheWriteTokens: cacheWrite,
              reasoningTokens: reasoningTok,
              costUsd: Number(info.cost || 0) || 0,
            }
          : null;

      armIdleTimer(provider, entry, ttlMs);
      return {
        content: text,
        usage,
        model: info.modelID ? `${info.providerID || provider}/${info.modelID}` : params.model || null,
        telemetry,
      };
    } catch (err) {
      if (params.signal?.aborted) {
        if (sessionId) {
          await fetchFn(`${entry.url}/session/${encodeURIComponent(sessionId)}/abort`, {
            method: 'POST',
            headers: authHeaders,
          }).catch(() => {});
        }
        throw new Error('Client disconnected');
      }
      throw err;
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onParentAbort);
      if (sessionId) {
        void fetchFn(`${entry.url}/session/${encodeURIComponent(sessionId)}`, {
          method: 'DELETE',
          headers: authHeaders,
        }).catch(() => {});
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Driver 2 & 4: Pre-warmed Standby (`claudecode`, `antigravity`)
  // 1 standby process = 1 request (strict zero-leak context isolation).
  // ---------------------------------------------------------------------------
  function buildStandbySpec(provider, params) {
    const bin = params.binPath || CLI_PROVIDERS[provider].bin;
    const mode = normalizeToolMode(params.toolMode);
    const spec = buildInvocation(provider, params.parsed, {
      binOverride: bin,
      model: params.model,
      reasoningEffort: params.reasoningEffort,
      toolMode: mode,
      allowUserConfigs: params.allowUserConfigs,
      streaming: params.streaming,
      promptViaStdin: true,
    });

    if (provider === 'claudecode') {
      const key = `claudecode|${mode}|${params.allowUserConfigs ? 'user' : 'iso'}|${params.model || ''}|${params.reasoningEffort || ''}|${sha12(
        params.parsed?.systemPrompt || '',
      )}|${bin}`;
      return {
        key,
        bin: spec.bin,
        args: spec.args,
        stdinData: spec.stdinData,
        extraEnv: buildColdStartOptimizationEnv('claudecode', params.allowUserConfigs),
      };
    }

    if (provider === 'mistral') {
      const key = `mistral|pure|${params.model || ''}|${params.reasoningEffort || ''}|${params.streaming ? 's' : 'j'}|${bin}`;
      return { key, bin: spec.bin, args: spec.args, stdinData: spec.stdinData, extraEnv: null };
    }

    if (provider === 'cursor') {
      const key = `cursor|pure|${params.model || ''}|${params.streaming ? 's' : 'j'}|${bin}`;
      return { key, bin: spec.bin, args: spec.args, stdinData: spec.stdinData, extraEnv: null };
    }

    // Antigravity (`agy --input-format stream-json --output-format stream-json --sandbox --mode plan`)
    const key = `antigravity|plan|${params.model || ''}|${bin}`;
    return { key, bin: spec.bin, args: spec.args, stdinData: spec.stdinData, extraEnv: null };
  }

  async function spawnStandby(provider, spec, extendedPath, ttlMs) {
    const inflight = pendingStarts.get(provider);
    if (inflight && inflight.key === spec.key) {
      return inflight.promise;
    }
    if (inflight) {
      await inflight.promise.catch(() => {});
    }

    const existing = slots.get(provider);
    if (existing && !existing.destroyed) {
      if (existing.key === spec.key) return existing;
      stats.evicted += 1;
      await destroyEntry(provider, existing);
    }

    const startPromise = (async () => {
      const runDir = await fs.mkdtemp(path.join(os.tmpdir(), `cli-gw-warm-${provider}-`));
      const child = spawnFn(spec.bin, spec.args, {
        cwd: runDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        env: buildProcessEnv(extendedPath, spec.extraEnv),
        ...getSpawnOptionsForBin(spec.bin),
      });
      child.stdin?.on('error', () => {});

      stats.spawned += 1;
      const entry = {
        key: spec.key,
        mode: 'standby',
        child,
        runDir,
        ready: true,
        destroyed: false,
        claimed: false,
        uses: 0,
        lastUsedAt: nowFn(),
        ttlMs,
        idleTimer: null,
        earlyOut: '',
        earlyErr: '',
      };

      const onEarlyOut = (chunk) => {
        if (!entry.claimed) entry.earlyOut += chunk.toString('utf8');
      };
      const onEarlyErr = (chunk) => {
        if (!entry.claimed) entry.earlyErr += chunk.toString('utf8');
      };
      entry.detachEarlyListeners = () => {
        child.stdout?.removeListener('data', onEarlyOut);
        child.stderr?.removeListener('data', onEarlyErr);
      };
      child.stdout?.on('data', onEarlyOut);
      child.stderr?.on('data', onEarlyErr);

      child.once('exit', () => {
        if (!entry.claimed) void destroyEntry(provider, entry);
      });
      child.once('error', () => {
        if (!entry.claimed) void destroyEntry(provider, entry);
      });

      slots.set(provider, entry);
      armIdleTimer(provider, entry, ttlMs);
      return entry;
    })();

    pendingStarts.set(provider, { key: spec.key, promise: startPromise });
    try {
      return await startPromise;
    } finally {
      if (pendingStarts.get(provider)?.promise === startPromise) {
        pendingStarts.delete(provider);
      }
    }
  }

  async function runStandbyWarm(provider, params, ttlMs) {
    // Antigravity with attached images uses file paths in `-p` prompt -> use cold path.
    if (provider === 'antigravity' && (params.parsed?.images?.length || 0) > 0) {
      return runColdFn(params);
    }

    const spec = buildStandbySpec(provider, params);
    const existing = slots.get(provider);

    // Check if a matching live standby is ready to be claimed.
    const canClaim =
      existing &&
      !existing.destroyed &&
      !existing.claimed &&
      existing.key === spec.key &&
      existing.child &&
      existing.child.exitCode === null &&
      !existing.child.killed;

    if (!canClaim) {
      // Cold miss: run standard cold path and schedule a background standby for the next request.
      stats.misses += 1;
      if (existing && !existing.destroyed && existing.key !== spec.key) {
        stats.evicted += 1;
        void destroyEntry(provider, existing);
      }
      const result = await runColdFn(params);
      if (!params.signal?.aborted) {
        void spawnStandby(provider, spec, params.extendedPath, ttlMs).catch(() => {});
      }
      return result;
    }

    // Claim standby atomically (1 process = 1 request, zero context leak).
    existing.claimed = true;
    clearSlotTimer(existing);
    if (slots.get(provider) === existing) {
      slots.delete(provider);
    }
    existing.detachEarlyListeners?.();
    stats.hits += 1;

    // Immediately pre-warm the next standby in the background while this request runs.
    if (!params.signal?.aborted) {
      void spawnStandby(provider, spec, params.extendedPath, ttlMs).catch(() => {});
    }

    const { child, runDir } = existing;
    try {
      const MAX_STANDBY_OUTPUT_BYTES = 10 * 1024 * 1024;
      const { stdout, stderr, code } = await new Promise((resolve, reject) => {
        let out = existing.earlyOut || '';
        let err = existing.earlyErr || '';
        let outBytes = Buffer.byteLength(out, 'utf8');
        let errBytes = Buffer.byteLength(err, 'utf8');
        let lineBuf = '';
        let settled = false;

        const finishReject = (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          params.signal?.removeEventListener('abort', onAbort);
          reject(error);
        };

        const onAbort = () => {
          killChildProcess(child);
          finishReject(new Error('Client disconnected'));
        };
        if (params.signal) {
          if (params.signal.aborted) return onAbort();
          params.signal.addEventListener('abort', onAbort, { once: true });
        }

        const timer = setTimeout(() => {
          killChildProcess(child);
          finishReject(new Error(`${spec.bin} timed out after ${Math.round(params.timeoutMs / 1000)}s`));
        }, params.timeoutMs);

        child.stdout.on('data', (chunk) => {
          outBytes += chunk.length;
          if (outBytes > MAX_STANDBY_OUTPUT_BYTES) {
            killChildProcess(child);
            finishReject(new Error(`${provider} standby exceeded stdout limit`));
            return;
          }
          const str = chunk.toString('utf8');
          out += str;
          if (params.onDelta && CLI_PROVIDERS[provider]?.supportsStreaming) {
            lineBuf += str;
            let nl;
            while ((nl = lineBuf.indexOf('\n')) >= 0) {
              const line = lineBuf.slice(0, nl);
              lineBuf = lineBuf.slice(nl + 1);
              const delta = extractStreamDelta(provider, line);
              if (delta) params.onDelta(delta);
            }
          }
        });

        child.stderr.on('data', (chunk) => {
          errBytes += chunk.length;
          if (errBytes > MAX_STANDBY_OUTPUT_BYTES) {
            killChildProcess(child);
            finishReject(new Error(`${provider} standby exceeded stderr limit`));
            return;
          }
          err += chunk.toString('utf8');
        });

        child.once('error', finishReject);
        child.once('close', (exitCode) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          params.signal?.removeEventListener('abort', onAbort);
          resolve({ stdout: out, stderr: err, code: exitCode });
        });

        try {
          child.stdin?.on('error', () => {});
          child.stdin.write(spec.stdinData);
          child.stdin.end();
        } catch (writeErr) {
          finishReject(writeErr);
        }
      });

      if (code !== 0) {
        const detail = formatCliFailureDetail(stdout, stderr);
        throw new Error(`${provider} standby failed (exit ${code}): ${detail}`);
      }

      return parseOutput(provider, stdout);
    } finally {
      existing.destroyed = true;
      await fs.rm(runDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------------------
  // Driver 3: Codex (`codex app-server` — JSON-RPC 2.0 over NDJSON stdio)
  // Each request creates a fresh `thread/start` -> `turn/start` (strict isolation).
  // ---------------------------------------------------------------------------
  async function ensureCodexAppServer({ bin, toolMode, allowUserConfigs, extendedPath, ttlMs, signal }) {
    const mode = normalizeToolMode(toolMode);
    const key = `codex|${mode}|${allowUserConfigs ? 'user' : 'iso'}|${bin}`;

    while (true) {
      const existing = slots.get('codex');
      if (existing && !existing.destroyed && existing.key === key) {
        await existing.readyPromise;
        if (!existing.destroyed) {
          armIdleTimer('codex', existing, ttlMs);
          return { entry: existing, isHit: true };
        }
      }

      const inflight = pendingStarts.get('codex');
      if (inflight) {
        if (inflight.key === key) {
          const entry = await inflight.promise;
          if (entry && !entry.destroyed) {
            armIdleTimer('codex', entry, ttlMs);
            return { entry, isHit: true };
          }
          continue;
        }
        await inflight.promise.catch(() => {});
        continue;
      }

      const startPromise = (async () => {
        const cur = slots.get('codex');
        if (cur && !cur.destroyed) {
          stats.evicted += 1;
          await destroyEntry('codex', cur);
        }

        const runDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-gw-warm-cdx-'));
        // `codex app-server` does not accept `--ignore-user-config` (exec-only flag),
        // so when `!allowUserConfigs` we isolate CODEX_HOME (auth.json only, no config.toml/plugins/skills)
        // and explicitly override `mcp_servers={}` via `-c`.
        const args = allowUserConfigs
          ? ['app-server', '-c', 'features.shell_tool=false']
          : ['app-server', '-c', 'features.shell_tool=false', '-c', 'mcp_servers={}'];
        const extraEnv = allowUserConfigs ? null : { CODEX_HOME: await prepareIsolatedCodexHome(runDir) };
        const child = spawnFn(bin, args, {
          cwd: runDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: process.platform !== 'win32',
          env: buildProcessEnv(extendedPath, extraEnv),
          ...getSpawnOptionsForBin(bin),
        });
        child.stdin?.on('error', () => {});

        stats.spawned += 1;
        let nextRpcId = 1;
        let lineBuf = '';
        const pendingRpc = new Map();
        const notificationListeners = new Set();

        const failAllPending = (err) => {
          for (const { reject, timer } of pendingRpc.values()) {
            clearTimeout(timer);
            reject(err);
          }
          pendingRpc.clear();
          for (const listener of notificationListeners) {
            listener.onError?.(err);
          }
          notificationListeners.clear();
        };

        const sendRpc = (method, paramsObj, rpcTimeoutMs = codexInitTimeoutMs) =>
          new Promise((resolve, reject) => {
            if (entry.destroyed) return reject(new Error('codex app-server is closed'));
            const id = nextRpcId++;
            const timer = setTimeout(() => {
              pendingRpc.delete(id);
              reject(new Error(`codex app-server RPC ${method} timed out`));
            }, rpcTimeoutMs);
            pendingRpc.set(id, { resolve, reject, timer });
            try {
              child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: paramsObj })}\n`);
            } catch (err) {
              clearTimeout(timer);
              pendingRpc.delete(id);
              reject(err);
            }
          });

        const sendNotification = (method, paramsObj = {}) => {
          if (entry.destroyed) return;
          try {
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params: paramsObj })}\n`);
          } catch {
            // ignore
          }
        };

        const entry = {
          key,
          mode: 'app-server',
          child,
          runDir,
          ready: false,
          destroyed: false,
          uses: 0,
          lastUsedAt: nowFn(),
          ttlMs,
          idleTimer: null,
          readyPromise: null,
          sendRpc,
          sendNotification,
          notificationListeners,
          onDestroy: () => failAllPending(new Error('codex app-server closed')),
        };

        child.stdout.on('data', (chunk) => {
          lineBuf += chunk.toString('utf8');
          let nl;
          while ((nl = lineBuf.indexOf('\n')) >= 0) {
            const rawLine = lineBuf.slice(0, nl).trim();
            lineBuf = lineBuf.slice(nl + 1);
            if (!rawLine.startsWith('{')) continue;
            let msg;
            try {
              msg = JSON.parse(rawLine);
            } catch {
              continue;
            }
            if (msg.id !== undefined && pendingRpc.has(msg.id)) {
              const { resolve, reject, timer } = pendingRpc.get(msg.id);
              pendingRpc.delete(msg.id);
              clearTimeout(timer);
              if (msg.error) {
                reject(new Error(msg.error.message || JSON.stringify(msg.error)));
              } else {
                resolve(msg.result);
              }
              continue;
            }
            if (msg.method) {
              for (const listener of notificationListeners) {
                listener.onNotification(msg.method, msg.params || {});
              }
            }
          }
        });

        child.once('exit', (code) => {
          failAllPending(new Error(`codex app-server exited (code ${code ?? 'null'})`));
          void destroyEntry('codex', entry);
        });
        child.once('error', (err) => {
          failAllPending(err);
          void destroyEntry('codex', entry);
        });

        slots.set('codex', entry);
        armIdleTimer('codex', entry, ttlMs);

        entry.readyPromise = (async () => {
          if (signal?.aborted) throw new Error('Client disconnected');
          await sendRpc(
            'initialize',
            { clientInfo: { name: 'cli-llm-gateway', version: '1.0.0' } },
            codexInitTimeoutMs,
          );
          sendNotification('initialized', {});
          entry.ready = true;
        })().catch(async (err) => {
          await destroyEntry('codex', entry);
          throw err;
        });

        await entry.readyPromise;
        return entry;
      })();

      pendingStarts.set('codex', { key, promise: startPromise });
      try {
        const entry = await startPromise;
        return { entry, isHit: false };
      } finally {
        if (pendingStarts.get('codex')?.promise === startPromise) {
          pendingStarts.delete('codex');
        }
      }
    }
  }

  async function runCodexWarm(params, ttlMs) {
    // Keep image requests on cold `codex exec --image` for maximum compatibility.
    if ((params.parsed?.images?.length || 0) > 0) {
      return runColdFn(params);
    }

    const bin = params.binPath || CLI_PROVIDERS.codex.bin;
    const { entry, isHit } = await ensureCodexAppServer({
      bin,
      toolMode: params.toolMode,
      allowUserConfigs: params.allowUserConfigs,
      extendedPath: params.extendedPath,
      ttlMs,
      signal: params.signal,
    });

    if (isHit) stats.hits += 1;
    else stats.misses += 1;
    entry.uses += 1;
    armIdleTimer('codex', entry, ttlMs);

    const threadStartParams = {
      sandbox: 'read-only',
      approvalPolicy: 'never',
      ephemeral: true,
      webSearch: normalizeToolMode(params.toolMode) === 'safe-web' ? 'live' : 'disabled',
    };
    if (params.model) threadStartParams.model = params.model;

    const threadRes = await entry.sendRpc('thread/start', threadStartParams, params.timeoutMs);
    const threadId = threadRes?.thread?.id || threadRes?.threadId || threadRes?.id;
    if (!threadId) {
      throw new Error('codex app-server did not return threadId');
    }

    return await new Promise((resolve, reject) => {
      let content = '';
      let usage = null;
      let resolvedModel = params.model || null;
      let turnId = null;
      let settled = false;

      const cleanup = () => {
        clearTimeout(timer);
        entry.notificationListeners.delete(listener);
        params.signal?.removeEventListener('abort', onAbort);
      };

      const finishResolve = (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        armIdleTimer('codex', entry, ttlMs);
        resolve(val);
      };

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onAbort = () => {
        if (turnId) {
          entry.sendNotification('turn/interrupt', { threadId, turnId });
        }
        finishReject(new Error('Client disconnected'));
      };
      if (params.signal) {
        if (params.signal.aborted) return onAbort();
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        if (turnId) entry.sendNotification('turn/interrupt', { threadId, turnId });
        finishReject(new Error(`codex app-server timed out after ${Math.round(params.timeoutMs / 1000)}s`));
      }, params.timeoutMs);

      const listener = {
        onError: (err) => finishReject(err),
        onNotification: (method, p) => {
          const evThreadId = p?.threadId || p?.thread?.id || p?.turn?.threadId;
          if (evThreadId && evThreadId !== threadId) return;

          if (method === 'item/agentMessage/delta' || method === 'codex/event/agent_message_delta') {
            const delta = typeof p?.delta === 'string' ? p.delta : p?.text || '';
            if (delta) {
              content += delta;
              if (params.onDelta) params.onDelta(delta);
            }
          } else if (method === 'item/completed' && p?.item?.type === 'agentMessage') {
            const finalText = typeof p.item.text === 'string' ? p.item.text : '';
            if (finalText && !content) content = finalText;
          } else if (method === 'turn/completed') {
            const statusVal = p?.turn?.status || p?.status || 'completed';
            if (statusVal === 'failed') {
              const errMsg = p?.turn?.error?.message || p?.error?.message || 'codex turn failed';
              return finishReject(new Error(errMsg));
            }
            const u = p?.turn?.usage || p?.usage;
            if (u) {
              const pt = Number(u.input_tokens ?? u.inputTokens ?? u.prompt_tokens ?? 0) || 0;
              const ct = Number(u.output_tokens ?? u.outputTokens ?? u.completion_tokens ?? 0) || 0;
              usage = { prompt_tokens: pt, completion_tokens: ct, total_tokens: pt + ct };
            }
            if (p?.turn?.model) resolvedModel = p.turn.model;
            finishResolve({ content: content.trim(), usage, model: resolvedModel, telemetry: null });
          }
        },
      };

      entry.notificationListeners.add(listener);

      const turnStartParams = {
        threadId,
        input: [{ type: 'text', text: params.parsed?.combinedPrompt || '' }],
      };
      if (params.model) turnStartParams.model = params.model;
      if (params.reasoningEffort) {
        turnStartParams.effort =
          params.reasoningEffort === 'off' || params.reasoningEffort === 'minimal'
            ? 'none'
            : params.reasoningEffort === 'max'
              ? 'xhigh'
              : params.reasoningEffort;
      }

      entry
        .sendRpc('turn/start', turnStartParams, params.timeoutMs)
        .then((res) => {
          turnId = res?.turn?.id || res?.turnId || null;
        })
        .catch(finishReject);
    });
  }

  // ---------------------------------------------------------------------------
  // Unified entry point with fail-safe cold fallback
  // ---------------------------------------------------------------------------
  async function run(params, { enabled = false, ttlMs = defaultTtlMs } = {}) {
    const provider = params?.provider;
    if (!enabled || !SUPPORTED_SET.has(provider)) {
      return runColdFn(params);
    }

    let emittedDelta = false;
    const wrappedParams = params.onDelta
      ? {
          ...params,
          onDelta: (delta) => {
            emittedDelta = true;
            params.onDelta(delta);
          },
        }
      : params;

    try {
      if (provider === 'opencode' || provider === 'kilo') {
        return await runOpenCodeLikeWarm(provider, wrappedParams, ttlMs);
      }
      if (provider === 'codex') {
        return await runCodexWarm(wrappedParams, ttlMs);
      }
      if (
        provider === 'claudecode' ||
        provider === 'antigravity' ||
        provider === 'mistral' ||
        provider === 'cursor'
      ) {
        return await runStandbyWarm(provider, wrappedParams, ttlMs);
      }
      return await runColdFn(params);
    } catch (warmErr) {
      // Never swallow client disconnects or mid-stream errors; otherwise fall back safely to cold spawn.
      if (params.signal?.aborted || emittedDelta) {
        throw warmErr;
      }
      stats.fallbacks += 1;
      await cooldown(provider);
      return await runColdFn(params);
    }
  }

  return {
    isSupported: (provider) => SUPPORTED_SET.has(provider),
    run,
    status,
    cooldown,
    shutdown: () => cooldown(null),
  };
}
