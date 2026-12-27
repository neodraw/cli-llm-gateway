import test from "node:test";
import assert from "node:assert/strict";

import {
  applyProviderConfigToRoute,
  buildExecutionPlan,
  buildInvocation,
  buildOpenAiModelsList,
  buildOpenCodeEnv,
  buildPresetsList,
  classifyCliErrorStatus,
  extractReasoningFromModelId,
  extractStreamDelta,
  formatCanonicalModelId,
  isReasoningUnsupportedError,
  normalizeGatewayConfig,
  parseAntigravityModelsOutput,
  parseCodexModelsCache,
  parseKiroModelsOutput,
  parseMistralModelsCache,
  parseMessages,
  parseOpenCodeModelsOutput,
  parseOutput,
  parseProviderFromChatPath,
  parseProviderFromModelsPath,
  resolveRoute,
} from "../src/gatewayPure.mjs";
import {
  buildExtendedPath,
  getSpawnOptionsForBin,
  selectWindowsBinaryCandidate,
} from "../src/cliRunner.mjs";
import {
  createGatewayHandler,
  isDirectEntrypoint,
  resolveDefaultConfigDir,
} from "../src/server.mjs";
import { DICT, LANG_OPTIONS } from "../ui/i18n.mjs";
import { renderProvidersTab, isProviderDirty } from "../ui/renderProviders.mjs";
import { renderSettingsTab } from "../ui/renderSettings.mjs";
import { renderTestTab, resolveTestEffectiveModel } from "../ui/renderTest.mjs";
import { renderStatsTab } from "../ui/renderStats.mjs";
import { getOpenCodeSubgroup, buildModelPickerData } from "../ui/modelCatalog.mjs";
import { invokeHandler } from "./helpers.mjs";

test('[GW-UNIT-07] HTTP server exposes /health, /v1/cli, /v1/presets, /v1/models and streams /v1/chat/completions', async () => {
  const mockDetect = () => ({
    map: { opencode: true, claudecode: true, codex: false, mistral: false, antigravity: false },
    details: {
      opencode: { id: 'opencode', label: 'OpenCode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' },
      claudecode: { id: 'claudecode', label: 'Claude Code', bin: 'claude', installed: true, binPath: '/usr/local/bin/claude' },
    },
    checkedAt: '2026-12-26T00:00:00.000Z',
  });

  const mockRunCli = async ({ provider, model, onDelta }) => {
    if (onDelta) {
      onDelta('Hello ');
      onDelta('world');
    }
    return {
      content: 'Hello world',
      model: model || 'default',
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    };
  };

  const handler = createGatewayHandler({
    detectFn: mockDetect,
    runCliFn: mockRunCli,
    statsLogPath: null,
    configPath: null,
  });

  const health = (await invokeHandler(handler, { url: '/health' })).json();
  assert.equal(health.ok, true);
  assert.equal(health.providers.opencode, true);
  assert.equal(health.providers.codex, false);

  const cli = (await invokeHandler(handler, { url: '/v1/cli' })).json();
  assert.equal(cli.ok, true);
  assert.deepEqual(cli.available, ['opencode', 'claudecode']);

  const presets = (await invokeHandler(handler, { url: '/v1/presets?available=1' })).json();
  assert.equal(presets.ok, true);
  assert.ok(presets.presets.every((p) => p.available === true));
  assert.ok(presets.presets.some((p) => p.id === 'cheap:haiku'));
  assert.ok(presets.presets.some((p) => p.id === 'free:opencode'));

  const models = (await invokeHandler(handler, { url: '/v1/models' })).json();
  assert.equal(models.object, 'list');
  assert.ok(models.data.some((m) => m.id === 'auto'));
  assert.ok(models.data.some((m) => m.id === 'cheap:haiku'));

  // Non-stream completion
  const chatRes = (
    await invokeHandler(handler, {
      method: 'POST',
      url: '/v1/chat/completions',
      body: { model: 'cheap:haiku', messages: [{ role: 'user', content: 'Hi' }] },
    })
  ).json();
  assert.equal(chatRes.choices[0].message.content, 'Hello world');
  assert.equal(chatRes.model, 'claudecode:haiku');

  // Stream SSE completion
  const sseRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'free:opencode', stream: true, messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.equal(sseRes.headers['Content-Type'], 'text/event-stream; charset=utf-8');
  assert.match(sseRes.text, /"content":"Hello "/);
  assert.match(sseRes.text, /"content":"world"/);
  assert.match(sseRes.text, /data: \[DONE\]/);
});

test('[GW-UNIT-09] stream-bootstrap returns HTTP 429 JSON on early failure, /v1/stats tracks usage, /v1/models?live=1 merges live models, and kiro routes cleanly', async () => {
  assert.equal(classifyCliErrorStatus('opencode failed: 429 Free usage limit reached'), 429);
  assert.equal(classifyCliErrorStatus('claude timed out after 180s'), 504);
  assert.equal(classifyCliErrorStatus('Not logged in, run auth login'), 401);

  assert.deepEqual(
    parseOpenCodeModelsOutput('opencode/muse-ember-1.1-free   free\nopencode/big-pickle\nhttp://ignore\n'),
    ['opencode/muse-ember-1.1-free', 'opencode/big-pickle'],
  );

  assert.deepEqual(resolveRoute({ rawModel: 'free:kiro-haiku', availableProviders: { kiro: true } }), {
    provider: 'kiro',
    model: 'claude-haiku-4.5',
    presetId: 'free:kiro-haiku',
    error: null,
  });

  const kiroInv = buildInvocation('kiro', parseMessages({ messages: [{ role: 'user', content: 'Hi' }] }), {
    model: 'minimax-m2.1',
  });
  assert.equal(kiroInv.bin, 'kiro-cli');
  assert.ok(kiroInv.args.includes('--no-interactive'));
  assert.ok(kiroInv.args.includes('--trust-tools='));
  assert.ok(kiroInv.args.includes('minimax-m2.1'));

  const mockDetect = () => ({
    map: { opencode: true, kiro: true },
    details: {
      opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' },
      kiro: { id: 'kiro', bin: 'kiro-cli', installed: true, binPath: '/usr/local/bin/kiro-cli' },
    },
    checkedAt: '2026-12-27T00:00:00.000Z',
  });

  let callNum = 0;
  const mockRunCli = async ({ onDelta }) => {
    callNum += 1;
    if (callNum === 1) {
      throw new Error('opencode failed (exit 1): 429 Free usage limit reached');
    }
    if (onDelta) onDelta('OK');
    return { content: 'OK', model: 'opencode/muse-ember-1.1-free', usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } };
  };

  const handler = createGatewayHandler({
    detectFn: mockDetect,
    runCliFn: mockRunCli,
    liveOpenCodeModelsFn: () => ['opencode/muse-ember-1.1-free', 'opencode/glm-5.3-free'],
    statsLogPath: null,
    configPath: null,
  });

  // GET /v1 index
  const idx = await invokeHandler(handler, { url: '/v1' });
  assert.equal(idx.status, 200);
  assert.equal(idx.json().openaiBaseUrl, '/v1');

  // Stream-bootstrap: early 429 returns proper HTTP 429 JSON (not 200 text/event-stream)
  const errRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'opencode/muse-ember-1.1-free', stream: true, messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.equal(errRes.status, 429);
  assert.match(errRes.headers['Content-Type'], /application\/json/);

  // Second request succeeds
  const okRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'opencode/muse-ember-1.1-free', stream: true, messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.equal(okRes.status, 200);
  assert.match(okRes.text, /"content":"OK"/);

  // GET /v1/models?live=1 merges live opencode models
  const liveModels = (await invokeHandler(handler, { url: '/v1/models?live=1' })).json();
  assert.ok(liveModels.data.some((m) => m.id === 'opencode/muse-ember-1.1-free' && m.source === 'live'));
  assert.ok(liveModels.data.some((m) => m.id === 'free:kiro-haiku' && m.source === 'preset'));

  // GET /v1/stats returns request, 429, and token counters
  const stats = (await invokeHandler(handler, { url: '/v1/stats' })).json();
  assert.equal(stats.totals.requests, 2);
  assert.equal(stats.totals.ok, 1);
  assert.equal(stats.totals.errors, 1);
  assert.equal(stats.totals.rateLimits429, 1);
  assert.equal(stats.totals.totalTokens, 15);
  assert.equal(stats.daily.length, 7);
});

test('[GW-UNIT-10] /v1/config applies defaultModel, hard forceModel override, provider systemPrompt and serves /ui', async () => {
  const mockDetect = () => ({
    map: { opencode: true, kiro: true },
    details: {
      opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' },
      kiro: { id: 'kiro', bin: 'kiro-cli', installed: true, binPath: '/usr/local/bin/kiro-cli' },
    },
    checkedAt: '2026-12-27T00:00:00.000Z',
  });

  let captured = null;
  const mockRunCli = async ({ provider, model, parsed }) => {
    captured = { provider, model, systemPrompt: parsed.systemPrompt, combinedPrompt: parsed.combinedPrompt };
    return { content: 'Done', model: model || 'default', usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } };
  };

  const handler = createGatewayHandler({
    detectFn: mockDetect,
    runCliFn: mockRunCli,
    statsLogPath: null,
    configPath: null,
  });

  // Save config for opencode with forceModel=true and systemPrompt
  const saveRes = (
    await invokeHandler(handler, {
      method: 'POST',
      url: '/v1/config',
      body: {
        lang: 'en',
        providers: {
          opencode: {
            defaultModel: 'opencode/muse-ember-1.1-free',
            forceModel: true,
            systemPrompt: 'Stay strictly in character.',
          },
        },
      },
    })
  ).json();
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.config.lang, 'en');
  assert.equal(saveRes.config.providers.opencode.forceModel, true);

  // Request with a different model (opencode/big-pickle) must be overridden to opencode/muse-ember-1.1-free
  const chatRes = (
    await invokeHandler(handler, {
      method: 'POST',
      url: '/v1/chat/completions',
      body: {
        model: 'opencode/big-pickle',
        messages: [
          { role: 'system', content: 'Be brief.' },
          { role: 'user', content: 'Hi' },
        ],
      },
    })
  ).json();
  assert.equal(chatRes.choices[0].message.content, 'Done');
  assert.equal(captured.model, 'opencode/muse-ember-1.1-free');
  assert.match(captured.systemPrompt, /^Stay strictly in character\./);
  assert.match(captured.systemPrompt, /Be brief\./);

  // GET /ui serves the HTML dashboard
  const uiRes = await invokeHandler(handler, { url: '/ui' });
  assert.equal(uiRes.status, 200);
  assert.match(uiRes.headers['Content-Type'], /text\/html/);
  assert.match(uiRes.text, /CLI Gateway/);
});

test('[GW-UNIT-11] extracts extended telemetry (cache, reasoning, savedUsd), supports pause/autostart admin routes, and validates 10 i18n languages', async () => {
  const claudeOut = [
    JSON.stringify({
      type: 'result',
      result: 'Cached reply',
      total_cost_usd: 0.0125,
      usage: { input_tokens: 100, cache_read_input_tokens: 800, cache_creation_input_tokens: 50, output_tokens: 40 },
    }),
  ].join('\n');
  const parsedCl = parseOutput('claudecode', claudeOut);
  assert.equal(parsedCl.telemetry.cacheReadTokens, 800);
  assert.equal(parsedCl.telemetry.cacheWriteTokens, 50);
  assert.equal(parsedCl.telemetry.costUsd, 0.0125);

  const ocOut = [
    JSON.stringify({
      type: 'text',
      part: {
        text: 'Reasoned reply',
        cost: 0.004,
        tokens: { input: 20, output: 10, reasoning: 120, cache: { read: 300, write: 0 } },
      },
    }),
  ].join('\n');
  const parsedOc = parseOutput('opencode', ocOut);
  assert.equal(parsedOc.telemetry.reasoningTokens, 120);
  assert.equal(parsedOc.telemetry.cacheReadTokens, 300);
  assert.equal(parsedOc.telemetry.costUsd, 0.004);

  const mockDetect = () => ({
    map: { opencode: true },
    details: { opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' } },
    checkedAt: '2026-12-27T00:00:00.000Z',
  });
  const handler = createGatewayHandler({
    detectFn: mockDetect,
    runCliFn: async () => parsedOc,
    statsLogPath: null,
    configPath: null,
    autostartApi: {
      getAutostartStatus: () => ({ supported: true, platform: 'darwin', enabled: false, file: '/tmp/test.plist' }),
      installAutostart: async () => ({ supported: true, platform: 'darwin', enabled: true, file: '/tmp/test.plist' }),
      uninstallAutostart: async () => ({ supported: true, platform: 'darwin', enabled: false, file: '/tmp/test.plist' }),
    },
  });

  // Pause blocks /v1/chat/completions with 503
  const pauseRes = (await invokeHandler(handler, { method: 'POST', url: '/v1/admin/pause', body: { paused: true } })).json();
  assert.equal(pauseRes.paused, true);
  const blocked = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'auto', messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.equal(blocked.status, 503);

  // Resume allows request and records extended telemetry in /v1/stats
  await invokeHandler(handler, { method: 'POST', url: '/v1/admin/pause', body: { paused: false } });
  const ok = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'auto', messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.equal(ok.status, 200);
  const stats = (await invokeHandler(handler, { url: '/v1/stats' })).json();
  assert.equal(stats.totals.cacheReadTokens, 300);
  assert.equal(stats.totals.reasoningTokens, 120);
  assert.equal(stats.totals.savedUsd, 0.004);

  // Autostart toggle route works
  const autoOn = (await invokeHandler(handler, { method: 'POST', url: '/v1/admin/autostart', body: { enabled: true } })).json();
  assert.equal(autoOn.enabled, true);

  // All 10 i18n languages present with every English key covered
  assert.equal(LANG_OPTIONS.length, 10);
  const baseKeys = Object.keys(DICT.en);
  for (const { code } of LANG_OPTIONS) {
    assert.ok(DICT[code], `Missing i18n dictionary for ${code}`);
    for (const k of baseKeys) {
      assert.ok(DICT[code][k] !== undefined, `Missing key "${k}" in language "${code}"`);
    }
  }
});

test('[GW-UNIT-15] cross-platform helpers (Windows where/.cmd/PATH, npx symlinks, OS config dir)', () => {
  // 1. Windows `where` prefers .exe > .cmd > .bat over extensionless Unix shims
  assert.equal(
    selectWindowsBinaryCandidate([
      'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude',
      'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd',
    ]),
    'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd',
  );
  assert.equal(
    selectWindowsBinaryCandidate([
      'C:\\tools\\opencode.cmd',
      'C:\\tools\\opencode.exe',
    ]),
    'C:\\tools\\opencode.exe',
  );

  // 2. Spawn options enable shell only for .cmd/.bat on Windows
  assert.deepEqual(getSpawnOptionsForBin('C:\\npm\\claude.cmd', { platform: 'win32' }), {
    shell: true,
    windowsHide: true,
  });
  assert.deepEqual(getSpawnOptionsForBin('C:\\tools\\opencode.exe', { platform: 'win32' }), {
    windowsHide: true,
  });
  assert.deepEqual(getSpawnOptionsForBin('/usr/local/bin/claude', { platform: 'linux' }), {});

  // 3. Extended PATH on Windows includes APPDATA\npm and deduplicates case-insensitively
  const winPath = buildExtendedPath(undefined, {
    platform: 'win32',
    home: 'C:\\Users\\dev',
    env: {
      Path: 'C:\\Windows\\System32;c:\\users\\dev\\appdata\\roaming\\npm',
      APPDATA: 'C:\\Users\\dev\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
    },
  });
  assert.ok(winPath.includes(';'));
  assert.equal(
    winPath.split(';').filter((p) => p.toLowerCase() === 'c:\\users\\dev\\appdata\\roaming\\npm').length,
    1,
  );
  assert.ok(winPath.includes('C:\\Users\\dev\\.local\\bin'));

  // 4. Direct entrypoint handles npm i -g / npx symlinks and Windows drive-letter casing
  assert.equal(
    isDirectEntrypoint('/usr/local/bin/cli-llm-gateway', '/opt/pkg/src/server.mjs', {
      platform: 'linux',
      realpathFn: (p) => (p === '/usr/local/bin/cli-llm-gateway' ? '/opt/pkg/src/server.mjs' : p),
    }),
    true,
  );
  assert.equal(
    isDirectEntrypoint('c:\\pkg\\src\\server.mjs', 'C:\\pkg\\src\\server.mjs', {
      platform: 'win32',
      realpathFn: (p) => p,
    }),
    true,
  );

  // 5. Default config directory respects APPDATA on Windows and XDG_CONFIG_HOME on Linux
  assert.equal(
    resolveDefaultConfigDir({
      platform: 'win32',
      home: 'C:\\Users\\dev',
      env: { APPDATA: 'C:\\Users\\dev\\AppData\\Roaming' },
    }),
    'C:\\Users\\dev\\AppData\\Roaming\\cli-llm-gateway',
  );
  assert.equal(
    resolveDefaultConfigDir({
      platform: 'linux',
      home: '/home/dev',
      env: { XDG_CONFIG_HOME: '/home/dev/.xdg' },
    }),
    '/home/dev/.xdg/cli-llm-gateway',
  );
});

test('[GW-UNIT-19] optional Gateway API Key protects /v1/* (Bearer & x-api-key) while keeping /health and /ui open', async () => {
  const handler = createGatewayHandler({
    detectFn: () => ({
      map: { opencode: true },
      details: {
        opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' },
      },
      checkedAt: '2026-12-27T00:00:00.000Z',
    }),
    runCliFn: async () => ({
      content: 'Authorized reply',
      model: 'opencode/default',
      usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 },
    }),
    statsLogPath: null,
    configPath: null,
    apiKey: '',
  });

  // 1. Open by default
  const openRes = await invokeHandler(handler, { method: 'GET', url: '/v1/models' });
  assert.equal(openRes.status, 200);

  // 2. Set API key via /v1/config
  const setRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { apiKey: 'gw-secret-test-key' },
  });
  assert.equal(setRes.status, 200);
  assert.equal(setRes.json().config.apiKey, 'gw-secret-test-key');

  // 3. /health stays open and reports authRequired: true
  const healthRes = await invokeHandler(handler, { method: 'GET', url: '/health' });
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.json().authRequired, true);

  // 4. Unauthenticated or wrong key -> 401
  const noAuthRes = await invokeHandler(handler, { method: 'GET', url: '/v1/models' });
  assert.equal(noAuthRes.status, 401);

  const wrongAuthRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    headers: { authorization: 'Bearer wrong-key' },
    body: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(wrongAuthRes.status, 401);

  // 5. Valid Bearer and x-api-key -> 200
  const bearerRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    headers: { authorization: 'Bearer gw-secret-test-key' },
    body: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(bearerRes.status, 200);
  assert.equal(bearerRes.json().choices[0].message.content, 'Authorized reply');

  const xKeyRes = await invokeHandler(handler, {
    method: 'GET',
    url: '/v1/models',
    headers: { 'x-api-key': 'gw-secret-test-key' },
  });
  assert.equal(xKeyRes.status, 200);

  // 6. Env apiKey option locks auth and sets apiKeyFromEnv: true
  const envHandler = createGatewayHandler({
    detectFn: () => ({ map: {}, details: {}, checkedAt: '2026-12-27T00:00:00.000Z' }),
    statsLogPath: null,
    configPath: null,
    apiKey: 'gw-env-locked',
  });
  const envFail = await invokeHandler(envHandler, { method: 'GET', url: '/v1/config' });
  assert.equal(envFail.status, 401);
  const envOk = await invokeHandler(envHandler, {
    method: 'GET',
    url: '/v1/config',
    headers: { authorization: 'Bearer gw-env-locked' },
  });
  assert.equal(envOk.status, 200);
  assert.equal(envOk.json().apiKeyFromEnv, true);
});
