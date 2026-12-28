import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { createWarmPool } from '../src/warmPool.mjs';
import { createGatewayHandler } from '../src/server.mjs';
import { buildInvocation, buildKiloEnv, normalizeGatewayConfig, parseMessages } from '../src/gatewayPure.mjs';
import { renderTestTab } from '../ui/renderTest.mjs';
import { invokeHandler } from './helpers.mjs';

async function createMockBin(tmpDir, name, jsBody) {
  const scriptPath = path.join(tmpDir, `${name}.mjs`);
  await fs.writeFile(scriptPath, jsBody, 'utf8');
  return scriptPath;
}

function makeNodeSpawn(scriptMap) {
  return (bin, args, opts) => {
    const script = scriptMap[bin] || bin;
    return spawn(process.execPath, [script, ...args], opts);
  };
}

async function waitForCondition(predicate, timeoutMs = 3000, intervalMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return predicate();
}

// ---------------------------------------------------------------------------
// 1. Config normalization & disabled warmPool
// ---------------------------------------------------------------------------
test('[WP-01] warmPool config normalizes TTL bounds and disabled pool bypasses warm drivers completely', async () => {
  const def = normalizeGatewayConfig({});
  assert.deepEqual(def.warmPool, { enabled: true, ttlMs: 300_000 });

  const explicitOff = normalizeGatewayConfig({ warmPool: { enabled: false } });
  assert.deepEqual(explicitOff.warmPool, { enabled: false, ttlMs: 300_000 });

  const clampedLow = normalizeGatewayConfig({ warmPool: { enabled: true, ttlMs: 500 } });
  assert.equal(clampedLow.warmPool.enabled, true);
  assert.equal(clampedLow.warmPool.ttlMs, 30_000);

  const clampedHigh = normalizeGatewayConfig({ warmPool: { enabled: true, ttlMs: 99_999_999 } });
  assert.equal(clampedHigh.warmPool.ttlMs, 3_600_000);

  let coldCalls = 0;
  let spawnCalls = 0;
  const pool = createWarmPool({
    spawnFn: () => {
      spawnCalls += 1;
      throw new Error('spawnFn should not be called when disabled');
    },
    runColdFn: async () => {
      coldCalls += 1;
      return { content: 'cold-ok', usage: null, model: 'test', telemetry: null };
    },
  });

  const res = await pool.run(
    { provider: 'opencode', parsed: parseMessages({ messages: [{ role: 'user', content: 'hi' }] }) },
    { enabled: false, ttlMs: 300_000 },
  );
  assert.equal(res.content, 'cold-ok');
  assert.equal(coldCalls, 1);
  assert.equal(spawnCalls, 0);
  assert.equal(pool.status().active.length, 0);

  // Unsupported provider (e.g. kiro) also bypasses warm drivers even when enabled.
  const resKiro = await pool.run(
    { provider: 'kiro', parsed: parseMessages({ messages: [{ role: 'user', content: 'hi' }] }) },
    { enabled: true, ttlMs: 300_000 },
  );
  assert.equal(resKiro.content, 'cold-ok');
  assert.equal(coldCalls, 2);
  assert.equal(spawnCalls, 0);
  await pool.shutdown();
});

// ---------------------------------------------------------------------------
// 2. OpenCode daemon (`opencode serve` + direct HTTP API) + streaming + concurrency + abort
// ---------------------------------------------------------------------------
test('[WP-02] opencode warm daemon serves sequential & concurrent HTTP requests and reuses single serve', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wp-oc-'));
  try {
    const mockScript = await createMockBin(
      tmpDir,
      'mock-opencode',
      `
import fs from 'node:fs';
import path from 'node:path';
const stateDir = ${JSON.stringify(tmpDir)};
const args = process.argv.slice(2);
if (args[0] === 'serve') {
  const portIdx = args.indexOf('--port');
  const port = Number(args[portIdx + 1]);
  fs.writeFileSync(path.join(stateDir, 'serve-' + port + '.json'), JSON.stringify({ pid: process.pid, port }), 'utf8');
  process.stdout.write('opencode server listening on http://127.0.0.1:' + port + '\\n');
  const timer = setInterval(() => {}, 1000);
  process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
}
`,
    );

    let sesSeq = 0;
    let deletedSessions = 0;
    let abortedSessions = 0;
    let onHangReached = null;
    const mockFetch = async (url, opts = {}) => {
      const u = new URL(url);
      const stateFile = path.join(tmpDir, `serve-${u.port}.json`);
      const data = JSON.parse(await fs.readFile(stateFile, 'utf8'));
      process.kill(data.pid, 0); // Verify daemon is alive.

      if (u.pathname === '/session' && opts.method === 'POST') {
        sesSeq += 1;
        return { ok: true, status: 200, json: async () => ({ id: `ses_${sesSeq}` }) };
      }
      if (u.pathname.endsWith('/abort') && opts.method === 'POST') {
        abortedSessions += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (opts.method === 'DELETE') {
        deletedSessions += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (u.pathname.endsWith('/message') && opts.method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        const prompt = body.parts?.[0]?.text || '';
        if (prompt === '__HANG__') {
          if (typeof onHangReached === 'function') onHangReached();
          await new Promise((_, reject) => {
            opts.signal?.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
          });
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            info: { providerID: 'opencode', modelID: 'test', tokens: { input: 5, output: 3, total: 8 } },
            parts: [{ type: 'text', text: `warm(${data.pid}): ${prompt}` }],
          }),
        };
      }
      return { ok: false, status: 404, text: async () => 'not found' };
    };

    const pool = createWarmPool({
      spawnFn: makeNodeSpawn({ 'mock-opencode': mockScript }),
      fetchFn: mockFetch,
      runColdFn: async () => {
        throw new Error('cold fallback should not be needed');
      },
      serveReadyTimeoutMs: 5000,
    });

    try {
      const deltas1 = [];
      const r1 = await pool.run(
        {
          provider: 'opencode',
          binPath: 'mock-opencode',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'first' }], stream: true }),
          model: 'opencode/test',
          toolMode: 'pure',
          allowUserConfigs: false,
          streaming: true,
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
          onDelta: (d) => deltas1.push(d),
        },
        { enabled: true, ttlMs: 60_000 },
      );

      assert.match(r1.content, /^warm\(\d+\): first$/);
      assert.equal(deltas1.join(''), r1.content);
      assert.equal(r1.usage.total_tokens, 8);
      assert.equal(pool.status().stats.spawned, 1);
      assert.equal(pool.status().stats.misses, 1);
      assert.equal(pool.status().stats.hits, 0);

      // Two concurrent requests must reuse the exact same daemon PID (hits += 2, spawned stays 1).
      const [r2, r3] = await Promise.all([
        pool.run(
          {
            provider: 'opencode',
            binPath: 'mock-opencode',
            parsed: parseMessages({ messages: [{ role: 'user', content: 'second' }] }),
            model: 'opencode/test',
            toolMode: 'pure',
            allowUserConfigs: false,
            streaming: false,
            extendedPath: process.env.PATH,
            timeoutMs: 5000,
          },
          { enabled: true, ttlMs: 60_000 },
        ),
        pool.run(
          {
            provider: 'opencode',
            binPath: 'mock-opencode',
            parsed: parseMessages({ messages: [{ role: 'user', content: 'third' }] }),
            model: 'opencode/test',
            toolMode: 'pure',
            allowUserConfigs: false,
            streaming: false,
            extendedPath: process.env.PATH,
            timeoutMs: 5000,
          },
          { enabled: true, ttlMs: 60_000 },
        ),
      ]);

      const pid1 = r1.content.match(/warm\((\d+)\)/)[1];
      assert.equal(r2.content, `warm(${pid1}): second`);
      assert.equal(r3.content, `warm(${pid1}): third`);
      assert.equal(pool.status().stats.spawned, 1);
      assert.equal(pool.status().stats.hits, 2);

      // Wait for fire-and-forget DELETE requests from r1..r3 to reach pid1 before r4 evicts and kills pid1
      // (on Windows, TerminateProcess kills pid1 immediately and would make late DELETEs fail process.kill(pid1, 0)).
      const pid1DeleteDeadline = Date.now() + 500;
      while (deletedSessions < 3 && Date.now() < pid1DeleteDeadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.equal(deletedSessions, 3);

      // Switching toolMode (`pure` -> `safe-web`) MUST evict old daemon and spawn a fresh isolated one.
      const r4 = await pool.run(
        {
          provider: 'opencode',
          binPath: 'mock-opencode',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'web' }] }),
          model: 'opencode/test',
          toolMode: 'safe-web',
          allowUserConfigs: false,
          streaming: false,
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );
      const pid4 = r4.content.match(/warm\((\d+)\)/)[1];
      assert.notEqual(pid4, pid1);
      assert.equal(pool.status().stats.spawned, 2);
      assert.equal(pool.status().stats.evicted, 1);

      // Client abort on a hanging request must reject cleanly WITHOUT killing the warm daemon.
      const ac = new AbortController();
      onHangReached = () => setTimeout(() => ac.abort(), 15);
      await assert.rejects(
        () =>
          pool.run(
            {
              provider: 'opencode',
              binPath: 'mock-opencode',
              parsed: parseMessages({ messages: [{ role: 'user', content: '__HANG__' }] }),
              model: 'opencode/test',
              toolMode: 'safe-web',
              allowUserConfigs: false,
              streaming: false,
              extendedPath: process.env.PATH,
              timeoutMs: 5000,
              signal: ac.signal,
            },
            { enabled: true, ttlMs: 60_000 },
          ),
        /Client disconnected/,
      );
      // Wait briefly for fire-and-forget DELETE requests from finally{} to settle on slower CI runners.
      const deleteDeadline = Date.now() + 500;
      while (deletedSessions < 4 && Date.now() < deleteDeadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.equal(pool.status().active.length, 1);
      assert.equal(pool.status().stats.fallbacks, 0);
      assert.ok(abortedSessions >= 1);
      assert.ok(deletedSessions >= 4);
    } finally {
      await pool.shutdown();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. Claude Code Pre-warmed Standby (strict 1 process = 1 request isolation + background respawn)
// ---------------------------------------------------------------------------
test('[WP-03] claudecode pre-warmed standby serves 2nd request from warm process with zero context leak', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wp-cc-'));
  try {
    const mockScript = await createMockBin(
      tmpDir,
      'mock-claude',
      `
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  const parsed = JSON.parse(input.trim());
  const text = parsed?.message?.content?.find((p) => p.type === 'text')?.text || '';
  process.stdout.write(JSON.stringify({
    type: 'assistant',
    message: { model: 'claude-sonnet', content: [{ type: 'text', text: 'cc(' + process.pid + '): ' + text }] },
  }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'result',
    result: 'cc(' + process.pid + '): ' + text,
    usage: { input_tokens: 10, output_tokens: 4 },
  }) + '\\n');
  process.exit(0);
});
`,
    );

    let coldRuns = 0;
    const pool = createWarmPool({
      spawnFn: makeNodeSpawn({ 'mock-claude': mockScript }),
      runColdFn: async (params) => {
        coldRuns += 1;
        return { content: `cold: ${params.parsed.conversationPrompt}`, usage: null, model: 'claude-sonnet', telemetry: null };
      },
    });

    try {
      // Request 1: cold miss -> runs cold path AND spawns background standby.
      const r1 = await pool.run(
        {
          provider: 'claudecode',
          binPath: 'mock-claude',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'alpha' }] }),
          model: 'sonnet',
          toolMode: 'pure',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );
      assert.equal(r1.content, 'cold: alpha');
      assert.equal(coldRuns, 1);

      // Wait for background standby to spawn.
      await waitForCondition(() =>
        pool.status().active.some((a) => a.provider === 'claudecode' && a.mode === 'standby'),
      );
      assert.equal(pool.status().active.length, 1);
      assert.equal(pool.status().active[0].mode, 'standby');

      // Request 2: claims standby -> warm hit + streaming delta + background respawn.
      const deltas = [];
      const r2 = await pool.run(
        {
          provider: 'claudecode',
          binPath: 'mock-claude',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'beta' }], stream: true }),
          model: 'sonnet',
          toolMode: 'pure',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
          onDelta: (d) => deltas.push(d),
        },
        { enabled: true, ttlMs: 60_000 },
      );
      assert.match(r2.content, /^cc\(\d+\): beta$/);
      assert.equal(deltas.join(''), r2.content);
      assert.equal(pool.status().stats.hits, 1);
      assert.equal(coldRuns, 1);

      await waitForCondition(() =>
        pool.status().active.some((a) => a.provider === 'claudecode' && a.mode === 'standby'),
      );

      // Request 3: claims fresh standby with a DIFFERENT PID (proving 1 process = 1 request isolation).
      const r3 = await pool.run(
        {
          provider: 'claudecode',
          binPath: 'mock-claude',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'gamma' }] }),
          model: 'sonnet',
          toolMode: 'pure',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );
      const pid2 = r2.content.match(/cc\((\d+)\)/)[1];
      const pid3 = r3.content.match(/cc\((\d+)\)/)[1];
      assert.notEqual(pid3, pid2);
      assert.equal(pool.status().stats.hits, 2);
    } finally {
      await pool.shutdown();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. Codex persistent `codex app-server` (JSON-RPC 2.0 over stdio)
// ---------------------------------------------------------------------------
test('[WP-04] codex app-server reuses persistent JSON-RPC process with isolated thread/start per request and streaming', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wp-cdx-'));
  try {
    const mockScript = await createMockBin(
      tmpDir,
      'mock-codex',
      `
if (process.argv.includes('--ignore-user-config')) {
  process.stderr.write('error: unexpected argument --ignore-user-config found\\n');
  process.exit(2);
}
let buf = '';
let threadSeq = 0;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'mock-codex' } }) + '\\n');
    } else if (msg.method === 'thread/start') {
      threadSeq += 1;
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr-' + threadSeq } } }) + '\\n');
    } else if (msg.method === 'turn/start') {
      const tid = msg.params.threadId;
      const text = msg.params.input?.[0]?.text || '';
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn-' + tid } } }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: tid, delta: 'cdx(' + process.pid + ',' + tid + '): ' } }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: tid, delta: text } }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: tid, turn: { id: 'turn-' + tid, status: 'completed', model: 'gpt-6-luna', usage: { input_tokens: 7, output_tokens: 5 } } } }) + '\\n');
    }
  }
});
`,
    );

    const pool = createWarmPool({
      spawnFn: makeNodeSpawn({ 'mock-codex': mockScript }),
      runColdFn: async () => {
        throw new Error('cold fallback should not be needed');
      },
      codexInitTimeoutMs: 5000,
    });

    try {
      const deltas1 = [];
      const r1 = await pool.run(
        {
          provider: 'codex',
          binPath: 'mock-codex',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'one' }], stream: true }),
          model: 'gpt-6-luna',
          toolMode: 'pure',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
          onDelta: (d) => deltas1.push(d),
        },
        { enabled: true, ttlMs: 60_000 },
      );

      assert.match(r1.content, /^cdx\(\d+,thr-1\): one$/);
      assert.equal(deltas1.join(''), r1.content);
      assert.equal(r1.usage.total_tokens, 12);

      const r2 = await pool.run(
        {
          provider: 'codex',
          binPath: 'mock-codex',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'two' }] }),
          model: 'gpt-6-luna',
          toolMode: 'pure',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );

      const pid1 = r1.content.match(/cdx\((\d+),/)[1];
      assert.equal(r2.content, `cdx(${pid1},thr-2): two`);
      assert.equal(pool.status().stats.spawned, 1);
      assert.equal(pool.status().stats.hits, 1);
    } finally {
      await pool.shutdown();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. Antigravity Pre-warmed Standby + image bypass
// ---------------------------------------------------------------------------
test('[WP-05] antigravity pre-warmed standby handles stream-json text and bypasses warm path for images', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wp-agy-'));
  try {
    const mockScript = await createMockBin(
      tmpDir,
      'mock-agy',
      `
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  const parsed = JSON.parse(input.trim());
  const text = typeof parsed?.message?.content === 'string' ? parsed.message.content : parsed?.message?.content?.[0]?.text || '';
  process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'agy-warm: ' + text } }) + '\\n');
  process.stdout.write(JSON.stringify({ event: 'result', result: { response: 'agy-warm: ' + text } }) + '\\n');
  process.exit(0);
});
`,
    );

    let coldRuns = 0;
    const pool = createWarmPool({
      spawnFn: makeNodeSpawn({ 'mock-agy': mockScript }),
      runColdFn: async (params) => {
        coldRuns += 1;
        return { content: `agy-cold: ${params.parsed.combinedPrompt}`, usage: null, model: 'gemini', telemetry: null };
      },
    });

    try {
      const r1 = await pool.run(
        {
          provider: 'antigravity',
          binPath: 'mock-agy',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'hello' }] }),
          model: 'gemini-4-hydrogen-medium',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );
      assert.equal(r1.content, 'agy-cold: hello');
      await waitForCondition(() =>
        pool.status().active.some((a) => a.provider === 'antigravity' && a.mode === 'standby'),
      );

      const r2 = await pool.run(
        {
          provider: 'antigravity',
          binPath: 'mock-agy',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'world' }] }),
          model: 'gemini-4-hydrogen-medium',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );
      assert.equal(r2.content, 'agy-warm: world');
      assert.equal(pool.status().stats.hits, 1);

      // Image request bypasses standby and goes straight to cold path.
      const rImg = await pool.run(
        {
          provider: 'antigravity',
          binPath: 'mock-agy',
          parsed: parseMessages({
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: 'describe' },
                  { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
                ],
              },
            ],
          }),
          model: 'gemini-4-hydrogen-medium',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );
      assert.equal(rImg.content, 'agy-cold: describe');
      assert.equal(coldRuns, 2);
    } finally {
      await pool.shutdown();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. Fail-safe fallback on warm crash & Idle TTL auto-eviction
// ---------------------------------------------------------------------------
test('[WP-06] warm worker crash transparently falls back to cold spawn and idle TTL evicts workers automatically', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wp-fb-'));
  try {
    const crashScript = await createMockBin(tmpDir, 'mock-crash', 'process.exit(1);\n');
    let coldCalls = 0;

    const crashPool = createWarmPool({
      spawnFn: makeNodeSpawn({ 'mock-crash': crashScript }),
      runColdFn: async () => {
        coldCalls += 1;
        return { content: 'recovered-via-cold', usage: null, model: 'test', telemetry: null };
      },
      serveReadyTimeoutMs: 1000,
    });

    const recovered = await crashPool.run(
      {
        provider: 'opencode',
        binPath: 'mock-crash',
        parsed: parseMessages({ messages: [{ role: 'user', content: 'test' }] }),
        extendedPath: process.env.PATH,
        timeoutMs: 3000,
      },
      { enabled: true, ttlMs: 60_000 },
    );
    assert.equal(recovered.content, 'recovered-via-cold');
    assert.equal(coldCalls, 1);
    assert.equal(crashPool.status().stats.fallbacks, 1);
    assert.equal(crashPool.status().active.length, 0);
    await crashPool.shutdown();

    // Idle TTL eviction test with short TTL (120ms).
    const idleScript = await createMockBin(
      tmpDir,
      'mock-idle',
      'setInterval(() => {}, 1000); process.on("SIGTERM", () => process.exit(0));\n',
    );
    const ttlPool = createWarmPool({
      spawnFn: makeNodeSpawn({ 'mock-idle': idleScript }),
      runColdFn: async () => ({ content: 'cold', usage: null, model: 'sonnet', telemetry: null }),
    });

    await ttlPool.run(
      {
        provider: 'claudecode',
        binPath: 'mock-idle',
        parsed: parseMessages({ messages: [{ role: 'user', content: 'ping' }] }),
        model: 'sonnet',
        extendedPath: process.env.PATH,
        timeoutMs: 3000,
      },
      { enabled: true, ttlMs: 120 },
    );

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(ttlPool.status().active.length, 1);

    await new Promise((r) => setTimeout(r, 180));
    assert.equal(ttlPool.status().active.length, 0);
    assert.ok(ttlPool.status().stats.evicted >= 1);
    await ttlPool.shutdown();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. HTTP server integration: /health, /v1/config warmPool, /v1/admin/warm-pool/cooldown
// ---------------------------------------------------------------------------
test('[WP-07] HTTP server exposes warmPool status in /health, persists config, and cools down on admin endpoint', async () => {
  let cooldownCalls = 0;
  let warmRunCalls = 0;

  const fakeWarmPool = {
    isSupported: (p) => p === 'opencode',
    async run(params) {
      warmRunCalls += 1;
      return { content: `warm-http:${params.parsed.combinedPrompt}`, usage: null, model: 'opencode/test', telemetry: null };
    },
    status() {
      return {
        supportedProviders: ['opencode', 'codex', 'claudecode', 'antigravity'],
        active: warmRunCalls > 0 && cooldownCalls === 0 ? [{ provider: 'opencode', mode: 'daemon', ready: true, idleMs: 10, ttlMs: 300_000, uses: warmRunCalls }] : [],
        stats: { hits: Math.max(0, warmRunCalls - 1), misses: warmRunCalls > 0 ? 1 : 0, fallbacks: 0, spawned: warmRunCalls > 0 ? 1 : 0, evicted: cooldownCalls },
      };
    },
    async cooldown() {
      cooldownCalls += 1;
    },
    async shutdown() {
      cooldownCalls += 1;
    },
  };

  const handler = createGatewayHandler({
    configPath: null,
    statsLogPath: '',
    warmPool: fakeWarmPool,
    detectFn: () => ({
      map: { opencode: true },
      details: { opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/bin/opencode', supportsStreaming: true } },
      checkedAt: new Date().toISOString(),
    }),
    runCliFn: async (params) => ({
      content: `cold-http:${params.parsed.combinedPrompt}`,
      usage: null,
      model: 'opencode/test',
      telemetry: null,
    }),
  });

  // Enabled by default -> /health reports warmPool.enabled=true and chat routes through warmPool.
  const h1 = await invokeHandler(handler, { method: 'GET', url: '/health' });
  assert.equal(h1.status, 200);
  assert.equal(h1.json().warmPool.enabled, true);

  const c1 = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'opencode/test', messages: [{ role: 'user', content: 'fast' }] },
  });
  assert.equal(c1.status, 200);
  assert.equal(c1.json().choices[0].message.content, 'warm-http:fast');
  assert.equal(warmRunCalls, 1);

  // Cooldown endpoint clears active workers.
  const cdRes = await invokeHandler(handler, { method: 'POST', url: '/v1/admin/warm-pool/cooldown', body: {} });
  assert.equal(cdRes.status, 200);
  assert.equal(cdRes.json().ok, true);
  assert.equal(cdRes.json().warmPool.active.length, 0);
  assert.ok(cooldownCalls >= 1);

  // Explicitly disable warmPool via POST /v1/config -> chat falls back to cold path.
  const cfgRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { warmPool: { enabled: false, ttlMs: 900_000 } },
  });
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.json().config.warmPool.enabled, false);
  assert.equal(cfgRes.json().config.warmPool.ttlMs, 900_000);

  const c2 = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'opencode/test', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(c2.status, 200);
  assert.equal(c2.json().choices[0].message.content, 'cold-http:hi');
  assert.equal(warmRunCalls, 1);
});

// ---------------------------------------------------------------------------
// 8. Kilo Code (`kilo serve` HTTP API) & Mistral Vibe (`vibe` Pre-warmed Standby)
// ---------------------------------------------------------------------------
test('[WP-08] kilo serve reuses persistent HTTP daemon and mistral vibe reuses pre-warmed stdin standby', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wp-km-'));
  try {
    const mockKilo = await createMockBin(
      tmpDir,
      'mock-kilo',
      `
import fs from 'node:fs';
import path from 'node:path';
const stateDir = ${JSON.stringify(tmpDir)};
const args = process.argv.slice(2);
if (args[0] === 'serve') {
  const port = Number(args[args.indexOf('--port') + 1]);
  fs.writeFileSync(path.join(stateDir, 'kilo-' + port + '.json'), JSON.stringify({ pid: process.pid, port }), 'utf8');
  process.stdout.write('kilo server listening on http://127.0.0.1:' + port + '\\n');
  const t = setInterval(() => {}, 1000);
  process.on('SIGTERM', () => { clearInterval(t); process.exit(0); });
}
`,
    );

    const mockVibe = await createMockBin(
      tmpDir,
      'mock-vibe',
      `
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({ type: 'message', role: 'assistant', content: 'vibe(' + process.pid + '): ' + input.trim() }) + '\\n');
  process.exit(0);
});
`,
    );

    let sesSeq = 0;
    const mockFetch = async (url, opts = {}) => {
      const u = new URL(url);
      const data = JSON.parse(await fs.readFile(path.join(tmpDir, `kilo-${u.port}.json`), 'utf8'));
      process.kill(data.pid, 0);
      if (u.pathname === '/session' && opts.method === 'POST') {
        sesSeq += 1;
        return { ok: true, status: 200, json: async () => ({ id: `kses_${sesSeq}` }) };
      }
      if (opts.method === 'DELETE') {
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (u.pathname.endsWith('/message') && opts.method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        // Verify `kilo-auto/free` (without leading `kilo/`) still resolves to providerID='kilo'.
        assert.equal(body.model?.providerID, 'kilo');
        assert.equal(body.model?.modelID, 'kilo-auto/free');
        const prompt = body.parts?.[0]?.text || '';
        return {
          ok: true,
          status: 200,
          json: async () => ({
            info: { providerID: 'kilo', modelID: 'kilo-auto/free', tokens: { input: 4, output: 2, total: 6 } },
            parts: [{ type: 'text', text: `kilo(${data.pid}): ${prompt}` }],
          }),
        };
      }
      return { ok: false, status: 404, text: async () => 'not found' };
    };

    const pool = createWarmPool({
      spawnFn: makeNodeSpawn({ 'mock-kilo': mockKilo, 'mock-vibe': mockVibe }),
      fetchFn: mockFetch,
      runColdFn: async (params) => ({
        content: `cold-${params.provider}: ${params.parsed.combinedPrompt}`,
        usage: null,
        model: params.model || 'default',
        telemetry: null,
      }),
      serveReadyTimeoutMs: 5000,
    });

    try {
      // Kilo: 1st request starts daemon, 2nd hits same PID.
      const k1 = await pool.run(
        {
          provider: 'kilo',
          binPath: 'mock-kilo',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'ping' }] }),
          model: 'kilo/kilo-auto/free',
          toolMode: 'pure',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );
      const k2 = await pool.run(
        {
          provider: 'kilo',
          binPath: 'mock-kilo',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'pong' }] }),
          model: 'kilo-auto/free',
          toolMode: 'pure',
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );
      const kpid = k1.content.match(/kilo\((\d+)\)/)[1];
      assert.equal(k2.content, `kilo(${kpid}): pong`);

      // Mistral Vibe: 1st request runs cold + pre-warms standby; 2nd claims warm standby with streaming.
      const m1 = await pool.run(
        {
          provider: 'mistral',
          binPath: 'mock-vibe',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'one' }], stream: true }),
          model: 'mistral-5-0-nano',
          toolMode: 'pure',
          streaming: true,
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
        },
        { enabled: true, ttlMs: 60_000 },
      );
      assert.equal(m1.content, 'cold-mistral: one');

      await waitForCondition(() =>
        pool.status().active.some((a) => a.provider === 'mistral' && a.mode === 'standby'),
      );
      const deltas = [];
      const m2 = await pool.run(
        {
          provider: 'mistral',
          binPath: 'mock-vibe',
          parsed: parseMessages({ messages: [{ role: 'user', content: 'two' }], stream: true }),
          model: 'mistral-5-0-nano',
          toolMode: 'pure',
          streaming: true,
          extendedPath: process.env.PATH,
          timeoutMs: 5000,
          onDelta: (d) => deltas.push(d),
        },
        { enabled: true, ttlMs: 60_000 },
      );
      assert.match(m2.content, /^vibe\(\d+\): two$/);
      assert.equal(deltas.join(''), m2.content);
      assert.equal(pool.status().stats.hits, 2);
      assert.equal(pool.status().stats.fallbacks, 0);

      // Cursor: 1st request runs cold + pre-warms standby; 2nd claims warm standby with streaming.
      const mockCursor = await createMockBin(
        tmpDir,
        'mock-cursor',
        `
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  const txt = 'cursor(' + process.pid + '): ' + input.trim();
  process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: txt }] } }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'result', result: txt }) + '\\n');
  process.exit(0);
});
`,
      );
      const cursorPool = createWarmPool({
        spawnFn: makeNodeSpawn({ 'mock-cursor': mockCursor }),
        runColdFn: async (params) => ({
          content: `cold-cursor: ${params.parsed.combinedPrompt}`,
          usage: null,
          model: params.model || 'auto',
          telemetry: null,
        }),
      });
      try {
        const cr1 = await cursorPool.run(
          {
            provider: 'cursor',
            binPath: 'mock-cursor',
            parsed: parseMessages({ messages: [{ role: 'user', content: 'first' }], stream: true }),
            model: 'auto',
            toolMode: 'pure',
            streaming: true,
            extendedPath: process.env.PATH,
            timeoutMs: 5000,
          },
          { enabled: true, ttlMs: 60_000 },
        );
        assert.equal(cr1.content, 'cold-cursor: first');
        await waitForCondition(() =>
          cursorPool.status().active.some((a) => a.provider === 'cursor' && a.mode === 'standby'),
        );

        const crDeltas = [];
        const cr2 = await cursorPool.run(
          {
            provider: 'cursor',
            binPath: 'mock-cursor',
            parsed: parseMessages({ messages: [{ role: 'user', content: 'second' }], stream: true }),
            model: 'auto',
            toolMode: 'pure',
            streaming: true,
            extendedPath: process.env.PATH,
            timeoutMs: 5000,
            onDelta: (d) => crDeltas.push(d),
          },
          { enabled: true, ttlMs: 60_000 },
        );
        assert.match(cr2.content, /^cursor\(\d+\): second$/);
        assert.equal(crDeltas.join(''), cr2.content);
        assert.equal(cursorPool.status().stats.hits, 1);
        assert.equal(cursorPool.status().stats.fallbacks, 0);
      } finally {
        await cursorPool.shutdown();
      }
    } finally {
      await pool.shutdown();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 9. Reasoning fallback warning (`x_gateway.reasoning_fallback`) & Test Chat UI badge
// ---------------------------------------------------------------------------
test('[WP-09] unsupported reasoning retry attaches x_gateway.reasoning_fallback in JSON/SSE and renders orange .test-msg-warn', async () => {
  let calls = 0;
  const handler = createGatewayHandler({
    configPath: null,
    statsLogPath: '',
    detectFn: () => ({
      map: { codex: true },
      details: { codex: { id: 'codex', bin: 'codex', installed: true, binPath: '/usr/bin/codex', supportsStreaming: false } },
      checkedAt: new Date().toISOString(),
    }),
    runCliFn: async ({ reasoningEffort }) => {
      calls += 1;
      if (reasoningEffort === 'off') {
        throw new Error('codex failed (exit 1): unsupported reasoning effort value "none"');
      }
      return { content: 'retried-ok', usage: null, model: 'gpt-6-luna', telemetry: null };
    },
  });

  // Sync JSON response
  const resSync = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'codex/default', reasoning_effort: 'off', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(resSync.status, 200);
  const bodySync = resSync.json();
  assert.equal(bodySync.choices[0].message.content, 'retried-ok');
  assert.equal(bodySync.x_gateway?.reasoning_fallback?.requested, 'off');
  assert.match(bodySync.x_gateway?.reasoning_fallback?.reason || '', /unsupported reasoning effort/i);
  assert.equal(calls, 2);

  // Streaming SSE response
  const resSse = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'codex/default', reasoning_effort: 'off', stream: true, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(resSse.status, 200);
  assert.match(resSse.text, /"reasoning_fallback":\{"requested":"off"/);

  // UI renders orange `.test-msg-warn` badge
  const html = renderTestTab({
    state: {
      lang: 'ru',
      testModel: 'codex/default',
      testCustomModel: '',
      testReasoning: 'off',
      presets: [],
      testMessages: [
        {
          role: 'assistant',
          text: 'retried-ok',
          meta: 'codex:gpt-6-luna · 2.5с',
          reasoningFallback: bodySync.x_gateway.reasoning_fallback,
        },
      ],
    },
    esc: (s) => String(s ?? ''),
    ico: () => '',
  });
  assert.match(html, /class="test-msg-warn"/);
  assert.match(html, /off → default/);
});

// ---------------------------------------------------------------------------
// 10. Warm pool isolation parity with cold path across all 7 warm providers (Audit 9.1)
// ---------------------------------------------------------------------------
test('[WP-10] warm pool enforces identical isolation flags and env as cold path for all supported providers', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wp-iso-'));
  try {
    const serveMock = await createMockBin(
      tmpDir,
      'mock-serve',
      `
const args = process.argv.slice(2);
const port = Number(args[args.indexOf('--port') + 1]);
process.stdout.write('server listening on http://127.0.0.1:' + port + '\\n');
const t = setInterval(() => {}, 1000);
process.on('SIGTERM', () => { clearInterval(t); process.exit(0); });
`,
    );
    const idleStandby = await createMockBin(
      tmpDir,
      'mock-standby',
      'const t = setInterval(() => {}, 1000); process.on("SIGTERM", () => { clearInterval(t); process.exit(0); });\n',
    );
    const codexMock = await createMockBin(
      tmpDir,
      'mock-codex',
      `
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'mock' } }) + '\\n');
    } else if (msg.method === 'thread/start') {
      globalThis.__lastThreadParams = msg.params;
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'thr-1' } } }) + '\\n');
    } else if (msg.method === 'turn/start') {
      const tid = msg.params.threadId;
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: 'turn-1' } } }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId: tid, delta: JSON.stringify(globalThis.__lastThreadParams || {}) } }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: tid, turn: { id: 'turn-1', status: 'completed' } } }) + '\\n');
    }
  }
});
`,
    );

    const spawned = [];
    const scriptMap = {
      'mock-kilo': serveMock,
      'mock-opencode': serveMock,
      'mock-mistral': idleStandby,
      'mock-cursor': idleStandby,
      'mock-agy': idleStandby,
      'mock-claude': idleStandby,
      'mock-codex': codexMock,
    };
    const recordingSpawn = (bin, args, opts) => {
      spawned.push({ bin, args: [...args], env: { ...(opts?.env || {}) }, cwd: opts?.cwd });
      return spawn(process.execPath, [scriptMap[bin], ...args], opts);
    };

    const mockFetch = async (url, opts = {}) => {
      const u = new URL(url);
      if (u.pathname === '/session' && opts.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ id: 'ses-iso' }) };
      }
      if (opts.method === 'DELETE') {
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (u.pathname.endsWith('/message') && opts.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ info: {}, parts: [{ type: 'text', text: 'ok' }] }) };
      }
      return { ok: false, status: 404, text: async () => 'not found' };
    };

    const pool = createWarmPool({
      spawnFn: recordingSpawn,
      fetchFn: mockFetch,
      runColdFn: async () => ({ content: 'cold', usage: null, model: 'test', telemetry: null }),
      serveReadyTimeoutMs: 5000,
      codexInitTimeoutMs: 5000,
    });

    const parsed = parseMessages({ messages: [{ role: 'user', content: 'hi' }] });
    try {
      // 1. Kilo serve: --pure + buildKiloEnv deny config + server passwords
      await pool.run(
        { provider: 'kilo', binPath: 'mock-kilo', parsed, toolMode: 'pure', allowUserConfigs: false, extendedPath: process.env.PATH, timeoutMs: 5000 },
        { enabled: true, ttlMs: 60_000 },
      );
      const kiloRec = spawned.find((s) => s.bin === 'mock-kilo');
      assert.ok(kiloRec, 'kilo daemon should have spawned');
      assert.ok(kiloRec.args.includes('--pure'), 'kilo serve must pass --pure when allowUserConfigs=false');
      const expectedKiloEnv = buildKiloEnv({ toolMode: 'pure', allowUserConfigs: false });
      assert.equal(kiloRec.env.KILO_CONFIG_CONTENT, expectedKiloEnv.KILO_CONFIG_CONTENT);
      assert.equal(kiloRec.env.OPENCODE_CONFIG_CONTENT, expectedKiloEnv.OPENCODE_CONFIG_CONTENT);
      assert.equal(kiloRec.env.KILO_DISABLE_CLAUDE_CODE, '1');
      assert.equal(kiloRec.env.OPENCODE_DISABLE_CLAUDE_CODE, '1');
      assert.ok(kiloRec.env.KILO_SERVER_PASSWORD && kiloRec.env.OPENCODE_SERVER_PASSWORD);

      // 2. OpenCode serve: deny config + server password
      await pool.run(
        { provider: 'opencode', binPath: 'mock-opencode', parsed, toolMode: 'pure', allowUserConfigs: false, extendedPath: process.env.PATH, timeoutMs: 5000 },
        { enabled: true, ttlMs: 60_000 },
      );
      const ocRec = spawned.find((s) => s.bin === 'mock-opencode');
      assert.ok(ocRec);
      assert.equal(JSON.parse(ocRec.env.OPENCODE_CONFIG_CONTENT).permission['*'], 'deny');
      assert.equal(ocRec.env.OPENCODE_DISABLE_CLAUDE_CODE, '1');
      assert.ok(ocRec.env.OPENCODE_SERVER_PASSWORD);

      // 3. Mistral standby (even with toolMode='safe-web'!): must match cold pure restrictions
      await pool.run(
        { provider: 'mistral', binPath: 'mock-mistral', parsed, toolMode: 'safe-web', allowUserConfigs: false, streaming: true, extendedPath: process.env.PATH, timeoutMs: 5000 },
        { enabled: true, ttlMs: 60_000 },
      );
      const mistralRec = await waitForCondition(() => spawned.find((s) => s.bin === 'mock-mistral'));
      const mistralCold = buildInvocation('mistral', parsed, { binOverride: 'mock-mistral', toolMode: 'safe-web', allowUserConfigs: false, streaming: true });
      assert.ok(mistralRec);
      assert.deepEqual(mistralRec.args, mistralCold.args);
      assert.ok(mistralRec.args.includes('--approval-policy'));
      assert.ok(mistralRec.args.includes('--disabled-tools'));
      assert.ok(mistralRec.args.includes('--max-turns'));

      // 4. Cursor standby (even with toolMode='safe-web'!): must include --sandbox enabled & --mode ask
      await pool.run(
        { provider: 'cursor', binPath: 'mock-cursor', parsed, toolMode: 'safe-web', allowUserConfigs: false, streaming: true, extendedPath: process.env.PATH, timeoutMs: 5000 },
        { enabled: true, ttlMs: 60_000 },
      );
      const cursorRec = await waitForCondition(() => spawned.find((s) => s.bin === 'mock-cursor'));
      const cursorCold = buildInvocation('cursor', parsed, { binOverride: 'mock-cursor', toolMode: 'safe-web', allowUserConfigs: false, streaming: true, promptViaStdin: true });
      assert.ok(cursorRec);
      assert.deepEqual(cursorRec.args, cursorCold.args);
      assert.equal(cursorRec.args[cursorRec.args.indexOf('--sandbox') + 1], 'enabled');
      assert.equal(cursorRec.args[cursorRec.args.indexOf('--mode') + 1], 'ask');

      // 5. Antigravity standby (even with toolMode='safe-web'!): must include --sandbox & --mode plan
      await pool.run(
        { provider: 'antigravity', binPath: 'mock-agy', parsed, toolMode: 'safe-web', allowUserConfigs: false, extendedPath: process.env.PATH, timeoutMs: 5000 },
        { enabled: true, ttlMs: 60_000 },
      );
      const agyRec = await waitForCondition(() => spawned.find((s) => s.bin === 'mock-agy'));
      assert.ok(agyRec);
      assert.ok(agyRec.args.includes('--sandbox'));
      assert.equal(agyRec.args[agyRec.args.indexOf('--mode') + 1], 'plan');

      // 6. Claude standby: matches cold isolation flags and key separates allowUserConfigs=false vs true
      await pool.run(
        { provider: 'claudecode', binPath: 'mock-claude', parsed, toolMode: 'pure', allowUserConfigs: false, extendedPath: process.env.PATH, timeoutMs: 5000 },
        { enabled: true, ttlMs: 60_000 },
      );
      const claudeRec = await waitForCondition(() => spawned.find((s) => s.bin === 'mock-claude'));
      const claudeCold = buildInvocation('claudecode', parsed, { binOverride: 'mock-claude', toolMode: 'pure', allowUserConfigs: false });
      assert.ok(claudeRec);
      assert.deepEqual(claudeRec.args, claudeCold.args);
      assert.ok(claudeRec.args.includes('--strict-mcp-config'));
      assert.ok(claudeRec.args.includes('--setting-sources'));

      // 7. Codex app-server: isolated CODEX_HOME (no config.toml) + -c features.shell_tool=false + -c mcp_servers={} + thread webSearch=disabled
      const cdxCold = buildInvocation('codex', parsed, { binOverride: 'mock-codex', toolMode: 'pure', allowUserConfigs: false });
      assert.ok(cdxCold.args.includes('features.shell_tool=false'));
      const cdxRes = await pool.run(
        { provider: 'codex', binPath: 'mock-codex', parsed, toolMode: 'pure', allowUserConfigs: false, extendedPath: process.env.PATH, timeoutMs: 5000 },
        { enabled: true, ttlMs: 60_000 },
      );
      const codexRec = spawned.find((s) => s.bin === 'mock-codex');
      assert.ok(codexRec);
      assert.deepEqual(codexRec.args, ['app-server', '-c', 'features.shell_tool=false', '-c', 'mcp_servers={}']);
      assert.ok(codexRec.env.CODEX_HOME && codexRec.env.CODEX_HOME.startsWith(codexRec.cwd));
      const threadParams = JSON.parse(cdxRes.content);
      assert.equal(threadParams.sandbox, 'read-only');
      assert.equal(threadParams.approvalPolicy, 'never');
      assert.equal(threadParams.ephemeral, true);
      assert.equal(threadParams.webSearch, 'disabled');
    } finally {
      await pool.shutdown();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
