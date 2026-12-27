#!/usr/bin/env node
// Controlled live benchmark: Cold vs Warm TTFT and Total latency for CLI providers.
// Usage: node scripts/bench-warm-pool.mjs [opencode] [codex] [antigravity]

import { createWarmPool } from '../src/warmPool.mjs';
import { buildExtendedPath, detectInstalledClis, runCliProcess } from '../src/cliRunner.mjs';
import { parseMessages } from '../src/gatewayPure.mjs';

const rawArgs = process.argv.slice(2);
let cliModel = null;
const targets = [];
for (let i = 0; i < rawArgs.length; i++) {
  if (rawArgs[i] === '--model' && rawArgs[i + 1]) {
    cliModel = rawArgs[++i];
  } else {
    targets.push(rawArgs[i]);
  }
}
const providers = targets.length > 0 ? targets : ['opencode', 'codex', 'antigravity'];

const extendedPath = buildExtendedPath();
const det = detectInstalledClis({ extendedPath });

async function measureRun(pool, { provider, binPath, model = null, prompt, warmEnabled, ttlMs = 120_000 }) {
  const t0 = Date.now();
  let ttftMs = null;
  const parsed = parseMessages({
    messages: [{ role: 'user', content: prompt }],
    stream: true,
  });

  try {
    const res = await pool.run(
      {
        provider,
        binPath,
        parsed,
        model,
        reasoningEffort: '',
        toolMode: 'pure',
        allowUserConfigs: false,
        streaming: true,
        extendedPath,
        timeoutMs: 60_000,
        onDelta: () => {
          if (ttftMs === null) ttftMs = Date.now() - t0;
        },
      },
      { enabled: warmEnabled, ttlMs },
    );
    const totalMs = Date.now() - t0;
    return {
      ok: true,
      ttftMs: ttftMs ?? totalMs,
      totalMs,
      preview: String(res.content || '').replace(/\s+/g, ' ').slice(0, 40),
    };
  } catch (err) {
    return {
      ok: false,
      ttftMs: null,
      totalMs: Date.now() - t0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

console.log('=== Warm Pool Live Benchmark ===');
console.log('Providers:', providers.join(', '));
console.log('');

const summary = [];

for (const provider of providers) {
  const info = det.details[provider];
  if (!info?.installed) {
    console.log(`[${provider}] SKIP — not installed in PATH`);
    continue;
  }

  const pool = createWarmPool({ runColdFn: runCliProcess });
  console.log(`[${provider}] bin=${info.binPath}`);

  try {
    const cold = await measureRun(pool, {
      provider,
      binPath: info.binPath,
      model: cliModel,
      prompt: 'Reply with exactly one word: OK',
      warmEnabled: false,
    });
    console.log(`  Cold     : ${cold.ok ? `TTFT=${cold.ttftMs}ms Total=${cold.totalMs}ms ("${cold.preview}")` : `ERR ${cold.error}`}`);

    const warm1 = await measureRun(pool, {
      provider,
      binPath: info.binPath,
      model: cliModel,
      prompt: 'Reply with exactly one word: READY',
      warmEnabled: true,
    });
    console.log(`  Warm #1  : ${warm1.ok ? `TTFT=${warm1.ttftMs}ms Total=${warm1.totalMs}ms ("${warm1.preview}")` : `ERR ${warm1.error}`}`);

    // Brief pause so background standby (for antigravity/claude) finishes spawning.
    await new Promise((r) => setTimeout(r, 1500));

    const warm2 = await measureRun(pool, {
      provider,
      binPath: info.binPath,
      model: cliModel,
      prompt: 'Reply with exactly one word: FAST',
      warmEnabled: true,
    });
    const st = pool.status();
    console.log(
      `  Warm #2  : ${warm2.ok ? `TTFT=${warm2.ttftMs}ms Total=${warm2.totalMs}ms ("${warm2.preview}")` : `ERR ${warm2.error}`} | hits=${st.stats.hits} fallbacks=${st.stats.fallbacks}`,
    );

    summary.push({ provider, cold, warm1, warm2, stats: st.stats });
  } finally {
    await pool.shutdown();
  }
  console.log('');
}

console.log('=== Summary ===');
for (const row of summary) {
  const speedup =
    row.cold.ok && row.warm2.ok && row.warm2.ttftMs > 0
      ? `${(row.cold.ttftMs / row.warm2.ttftMs).toFixed(2)}x`
      : 'n/a';
  console.log(
    `${row.provider.padEnd(12)} | Cold TTFT: ${String(row.cold.ttftMs ?? 'err').padStart(5)}ms | Warm#2 TTFT: ${String(row.warm2.ttftMs ?? 'err').padStart(5)}ms | Speedup: ${speedup} | hits=${row.stats.hits} fallbacks=${row.stats.fallbacks}`,
  );
}
