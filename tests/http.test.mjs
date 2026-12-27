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
  normalizeDebugMode,
  normalizeGatewayConfig,
  normalizeJsonObjectContent,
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
  sanitizeApiErrorMessage,
} from "../src/gatewayPure.mjs";
import {
  buildExtendedPath,
  buildProcessEnv,
  getSpawnOptionsForBin,
  resolveWindowsCmdShim,
  selectWindowsBinaryCandidate,
} from "../src/cliRunner.mjs";
import {
  createGatewayHandler,
  isDirectEntrypoint,
  isLoopbackHost,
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

test('[GW-UNIT-11] extracts extended telemetry (cache, reasoning, savedUsd), supports pause/autostart admin routes, and validates 9 i18n languages', async () => {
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

  // All 9 i18n languages present with every English key covered
  assert.equal(LANG_OPTIONS.length, 9);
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

  // 2. Spawn options NEVER enable shell: true on Windows (cmd.exe injection protection)
  assert.deepEqual(getSpawnOptionsForBin('C:\\npm\\claude.cmd', { platform: 'win32' }), {
    windowsHide: true,
  });
  assert.deepEqual(getSpawnOptionsForBin('C:\\tools\\opencode.exe', { platform: 'win32' }), {
    windowsHide: true,
  });
  assert.deepEqual(getSpawnOptionsForBin('/usr/local/bin/claude', { platform: 'linux' }), {});

  // 2b. Windows .cmd npm shims resolve directly to node + JS entrypoint without cmd.exe
  const shimResolved = resolveWindowsCmdShim('C:\\npm\\claude.cmd', {
    platform: 'win32',
    execPath: 'C:\\Program Files\\nodejs\\node.exe',
    readFileSyncFn: () => '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n',
  });
  assert.deepEqual(shimResolved, {
    bin: 'C:\\Program Files\\nodejs\\node.exe',
    prefixArgs: ['C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js'],
  });
  assert.throws(
    () =>
      resolveWindowsCmdShim('C:\\npm\\evil.cmd', {
        platform: 'win32',
        readFileSyncFn: () => '@ECHO off\r\ncalc.exe %*\r\n',
      }),
    /Refusing to execute Windows batch shim/,
  );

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

  // 2. Set API key via /v1/config (short key rejected; 24+ char key accepted and never echoed back)
  const shortRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { apiKey: 'too-short' },
  });
  assert.equal(shortRes.status, 400);

  const testKey = 'gw-secret-test-key-0123456789abcdef';
  const setRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { apiKey: testKey },
  });
  assert.equal(setRes.status, 200);
  assert.equal(setRes.json().apiKeySet, true);
  assert.equal(setRes.json().config.apiKey, '');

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
    headers: { authorization: `Bearer ${testKey}` },
    body: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(bearerRes.status, 200);
  assert.equal(bearerRes.json().choices[0].message.content, 'Authorized reply');

  const xKeyRes = await invokeHandler(handler, {
    method: 'GET',
    url: '/v1/models',
    headers: { 'x-api-key': testKey },
  });
  assert.equal(xKeyRes.status, 200);

  // 6. Env apiKey option locks auth and sets apiKeyFromEnv: true
  const envHandler = createGatewayHandler({
    detectFn: () => ({ map: {}, details: {}, checkedAt: '2026-12-27T00:00:00.000Z' }),
    statsLogPath: null,
    configPath: null,
    apiKey: 'gw-env-locked-secret-0123456789abcdef',
  });
  const envFail = await invokeHandler(envHandler, { method: 'GET', url: '/v1/config' });
  assert.equal(envFail.status, 401);
  const envOk = await invokeHandler(envHandler, {
    method: 'GET',
    url: '/v1/config',
    headers: { authorization: 'Bearer gw-env-locked-secret-0123456789abcdef' },
  });
  assert.equal(envOk.status, 200);
  assert.equal(envOk.json().apiKeyFromEnv, true);
  assert.equal(envOk.json().apiKeySet, true);
  assert.equal(envOk.json().config.apiKey, '');
});

test('[GW-SEC-01] Host/Origin/Content-Type/CORS hardening, crash resilience, model validation, and env hygiene', async () => {
  const handler = createGatewayHandler({
    detectFn: () => ({
      map: { opencode: true, claudecode: true, kiro: true, cursor: true, kilo: true },
      details: {
        opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' },
        claudecode: { id: 'claudecode', bin: 'claude', installed: true, binPath: '/usr/local/bin/claude' },
        kiro: { id: 'kiro', bin: 'kiro-cli', installed: true, binPath: '/usr/local/bin/kiro-cli' },
        cursor: { id: 'cursor', bin: 'agent', installed: true, binPath: '/usr/local/bin/agent' },
        kilo: { id: 'kilo', bin: 'kilo', installed: true, binPath: '/usr/local/bin/kilo' },
      },
      checkedAt: '2026-12-27T00:00:00.000Z',
    }),
    runCliFn: async () => ({ content: 'ok', model: 'default' }),
    statsLogPath: null,
    configPath: null,
    apiKey: '',
  });

  // 1. DNS rebinding (Host check)
  const badHost = await invokeHandler(handler, { url: '/v1/config', headers: { host: 'evil.com:11435' } });
  assert.equal(badHost.status, 403);
  const missingHost = await invokeHandler(handler, { url: '/v1/config', headers: { host: undefined } });
  assert.equal(missingHost.status, 403);
  for (const goodHost of ['127.0.0.1:11435', 'localhost:11435', '[::1]:11435']) {
    const ok = await invokeHandler(handler, { url: '/health', headers: { host: goodHost } });
    assert.equal(ok.status, 200, `Expected 200 for host ${goodHost}`);
    assert.equal(ok.headers['Access-Control-Allow-Origin'], undefined);
  }

  // 2. Origin & CORS check
  const evilOpt = await invokeHandler(handler, {
    method: 'OPTIONS',
    url: '/v1/config',
    headers: { origin: 'https://evil.com' },
  });
  assert.equal(evilOpt.status, 403);
  assert.equal(evilOpt.headers['Access-Control-Allow-Origin'], undefined);

  const evilPost = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    headers: { origin: 'https://evil.com', 'content-type': 'text/plain' },
    body: '{}',
  });
  assert.equal(evilPost.status, 403);

  const sameOrigin = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    headers: { host: '127.0.0.1:11435', origin: 'http://127.0.0.1:11435', 'content-type': 'application/json' },
    body: {},
  });
  assert.equal(sameOrigin.status, 200);
  assert.equal(sameOrigin.headers['Access-Control-Allow-Origin'], undefined);

  // Explicit allowedOrigins allowlist echoes only that origin
  const corsHandler = createGatewayHandler({
    detectFn: () => ({ map: {}, details: {}, checkedAt: '2026-12-27T00:00:00.000Z' }),
    statsLogPath: null,
    configPath: null,
    allowedOrigins: 'https://trusted.example',
  });
  const trustedOpt = await invokeHandler(corsHandler, {
    method: 'OPTIONS',
    url: '/v1/chat/completions',
    headers: { origin: 'https://trusted.example' },
  });
  assert.equal(trustedOpt.status, 204);
  assert.equal(trustedOpt.headers['Access-Control-Allow-Origin'], 'https://trusted.example');

  // 3. Content-Type check (415 for text/plain, 200 for empty POST /v1/admin/restart)
  const textPlain = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    headers: { 'content-type': 'text/plain' },
    body: '{}',
  });
  assert.equal(textPlain.status, 415);

  const restartEmpty = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/admin/restart',
    headers: { 'content-length': '0' },
  });
  assert.equal(restartEmpty.status, 200);

  // 4. Crash resilience: GET // and POST null / []
  const badUrl = await invokeHandler(handler, { method: 'GET', url: '//' });
  assert.equal(badUrl.status, 400);

  const nullBody = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: 'null',
  });
  assert.equal(nullBody.status, 400);

  const arrayBody = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: '[]',
  });
  assert.equal(arrayBody.status, 400);

  // 5. Model flag injection rejected with 400
  for (const badModel of ['--help', 'claude/--version', 'codex/foo;id', 'opencode/$(whoami)', 'x\n--help']) {
    const res = await invokeHandler(handler, {
      method: 'POST',
      url: '/v1/chat/completions',
      body: { model: badModel, messages: [{ role: 'user', content: 'hi' }] },
    });
    assert.equal(res.status, 400, `Expected 400 for model=${JSON.stringify(badModel)}`);
  }

  // 6. Kiro & Cursor place `--` before positional prompt
  const flagPrompt = parseMessages({ messages: [{ role: 'user', content: '--trust-all-tools' }] });
  const kiroInv = buildInvocation('kiro', flagPrompt);
  assert.equal(kiroInv.args[kiroInv.args.length - 2], '--');
  assert.equal(kiroInv.args[kiroInv.args.length - 1], '--trust-all-tools');
  const cursorInv = buildInvocation('cursor', flagPrompt);
  assert.equal(cursorInv.args[cursorInv.args.length - 2], '--');
  assert.equal(cursorInv.args[cursorInv.args.length - 1], '--trust-all-tools');

  // 7. GATEWAY_API_KEY stripped from child process env
  const childEnv = buildProcessEnv('/usr/bin', null, {
    baseEnv: { PATH: '/usr/bin', GATEWAY_API_KEY: 'top-secret', OTHER: 'ok' },
  });
  assert.equal(childEnv.GATEWAY_API_KEY, undefined);
  assert.equal(childEnv.OTHER, 'ok');
});

test('[GW-SEC-02] Concurrency limit (429), unauth /health refresh block, UI security headers, CLI isolation flags, and loopback host guard', async () => {
  let detectCalls = 0;
  let releaseCli;
  const cliGate = new Promise((r) => {
    releaseCli = r;
  });

  const handler = createGatewayHandler({
    maxConcurrent: 2,
    detectFn: () => {
      detectCalls += 1;
      return {
        map: { opencode: true },
        details: { opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' } },
        checkedAt: '2026-12-27T00:00:00.000Z',
      };
    },
    runCliFn: async () => {
      await cliGate;
      return { content: 'ok', model: 'default' };
    },
    statsLogPath: null,
    configPath: null,
    apiKey: 'gw-test-api-key-0123456789abcdef',
  });

  // 1. /health?refresh=1 does not force re-detection when unauthenticated
  await invokeHandler(handler, { url: '/health' });
  assert.equal(detectCalls, 1);
  await invokeHandler(handler, { url: '/health?refresh=1' });
  assert.equal(detectCalls, 1);
  await invokeHandler(handler, {
    url: '/health?refresh=1',
    headers: { authorization: 'Bearer gw-test-api-key-0123456789abcdef' },
  });
  assert.equal(detectCalls, 2);

  // 2. UI responses include CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy
  const uiRes = await invokeHandler(handler, { url: '/ui' });
  assert.equal(uiRes.status, 200);
  assert.equal(uiRes.headers['X-Frame-Options'], 'DENY');
  assert.equal(uiRes.headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(uiRes.headers['Referrer-Policy'], 'no-referrer');
  assert.match(uiRes.headers['Content-Security-Policy'], /default-src 'self'/);

  // 3. Concurrency limit returns 429 when maxConcurrent is reached
  const authHeaders = { authorization: 'Bearer gw-test-api-key-0123456789abcdef' };
  const p1 = invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    headers: authHeaders,
    body: { model: 'auto', messages: [{ role: 'user', content: '1' }] },
  });
  const p2 = invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    headers: authHeaders,
    body: { model: 'auto', messages: [{ role: 'user', content: '2' }] },
  });
  await new Promise((r) => setTimeout(r, 20));
  const p3 = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    headers: authHeaders,
    body: { model: 'auto', messages: [{ role: 'user', content: '3' }] },
  });
  assert.equal(p3.status, 429);
  releaseCli();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);

  // 4. Loopback host guard helper
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('::1'), true);
  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('0.0.0.0'), false);
  assert.equal(isLoopbackHost('192.168.1.50'), false);

  // 5. CLI isolation flags for claude, mistral, antigravity
  const parsed = parseMessages({ messages: [{ role: 'user', content: 'hi' }] });
  const claudeIso = buildInvocation('claudecode', parsed, { toolMode: 'pure', allowUserConfigs: false });
  assert.ok(claudeIso.args.includes('--strict-mcp-config'));
  assert.ok(claudeIso.args.includes('--setting-sources'));
  const vibeIso = buildInvocation('mistral', parsed, { toolMode: 'pure' });
  assert.ok(vibeIso.args.includes('--approval-policy'));
  assert.ok(vibeIso.args.includes('--disabled-tools'));
  const agyIso = buildInvocation('antigravity', parsed, { toolMode: 'pure' });
  assert.ok(agyIso.args.includes('--sandbox'));
  assert.ok(agyIso.args.includes('--mode'));
  assert.equal(agyIso.args[agyIso.args.indexOf('--mode') + 1], 'plan');
});

test('[GW-SEC-03] LAN (Wi-Fi) access guard, private Host allowlist, and CORS pending -> approve -> revoke flow', async () => {
  const apiKey = 'gw-lan-secret-key-0123456789abcdef';
  const auth = { authorization: `Bearer ${apiKey}` };
  const handler = createGatewayHandler({
    detectFn: () => ({ map: {}, details: {}, checkedAt: '2026-12-27T00:00:00.000Z' }),
    statsLogPath: null,
    configPath: null,
    apiKey: '',
  });

  // 1. Cannot enable allowLan without API key
  const noKeyLan = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { network: { allowLan: true } },
  });
  assert.equal(noKeyLan.status, 400);

  // 2. Set API key, then enable allowLan
  const setKey = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { apiKey, network: { allowLan: true } },
  });
  assert.equal(setKey.status, 200);

  // 3. Private LAN Host accepted, public Host still rejected
  const lanHostOk = await invokeHandler(handler, {
    url: '/health',
    headers: { host: '192.168.1.42:11435' },
  });
  assert.equal(lanHostOk.status, 200);

  const evilHost = await invokeHandler(handler, {
    url: '/health',
    headers: { host: 'evil.com:11435' },
  });
  assert.equal(evilHost.status, 403);

  // 4. Unknown browser Origin is blocked (403) and recorded in pendingOrigins
  const phoneOrigin = 'http://192.168.1.42:8789';
  const blockedReq = await invokeHandler(handler, {
    method: 'OPTIONS',
    url: '/v1/models',
    headers: { host: '192.168.1.42:11435', origin: phoneOrigin },
  });
  assert.equal(blockedReq.status, 403);

  const netBefore = (
    await invokeHandler(handler, { url: '/v1/admin/network', headers: auth })
  ).json();
  assert.equal(netBefore.allowLan, true);
  assert.ok(netBefore.pendingOrigins.some((p) => p.origin === phoneOrigin));

  // 5. Approve origin -> disappears from pending, added to allowedOrigins, CORS now works
  const approved = (
    await invokeHandler(handler, {
      method: 'POST',
      url: '/v1/admin/network/origins/approve',
      headers: auth,
      body: { origin: phoneOrigin },
    })
  ).json();
  assert.ok(approved.allowedOrigins.includes(phoneOrigin));
  assert.ok(!approved.pendingOrigins.some((p) => p.origin === phoneOrigin));

  const allowedOpt = await invokeHandler(handler, {
    method: 'OPTIONS',
    url: '/v1/models',
    headers: { host: '192.168.1.42:11435', origin: phoneOrigin },
  });
  assert.equal(allowedOpt.status, 204);
  assert.equal(allowedOpt.headers['Access-Control-Allow-Origin'], phoneOrigin);

  // 6. Remove origin -> blocked again
  await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/admin/network/origins/remove',
    headers: auth,
    body: { origin: phoneOrigin },
  });
  const blockedAgain = await invokeHandler(handler, {
    method: 'OPTIONS',
    url: '/v1/models',
    headers: { host: '192.168.1.42:11435', origin: phoneOrigin },
  });
  assert.equal(blockedAgain.status, 403);

  // 7. Settings UI renders LAN & pending Approve button
  const esc = (s) => String(s ?? '');
  const ico = (name) => `<svg data-ico="${name}"></svg>`;
  const html = renderSettingsTab({
    state: {
      lang: 'ru',
      settingsSection: 'security',
      apiKeySet: true,
      config: { network: { allowLan: true, allowedOrigins: [phoneOrigin] } },
      network: {
        allowLan: true,
        lanUrls: ['http://192.168.1.42:11435/v1'],
        allowedOrigins: [phoneOrigin],
        pendingOrigins: [{ origin: 'http://192.168.1.42:5174', ip: '192.168.1.105', count: 1 }],
      },
    },
    esc,
    ico,
  });
  assert.ok(html.includes('data-action="toggle-allow-lan"'));
  assert.ok(html.includes('data-action="approve-cors-origin"'));
  assert.ok(html.includes('http://192.168.1.42:5174'));
  assert.ok(html.includes('http://192.168.1.42:11435/v1'));
});

test('[GW-SEC-04] Section 7 hardening: safe-web lockdown, LAN key removal block, localhost-only admin/config, rate-limit lockout, live-models dedup', async () => {
  // 1. safe-web is ignored for antigravity, mistral, cursor (always pure restrictions + safe prompt passing)
  const parsed = parseMessages({ messages: [{ role: 'user', content: '--help' }] });
  const agy = buildInvocation('antigravity', parsed, { toolMode: 'safe-web' });
  assert.ok(agy.args.includes('--mode'));
  assert.equal(agy.args[agy.args.indexOf('--mode') + 1], 'plan');
  assert.equal(agy.args[agy.args.length - 1], '-p=--help');

  const mistral = buildInvocation('mistral', parsed, { toolMode: 'safe-web' });
  assert.ok(mistral.args.includes('--disabled-tools'));
  assert.ok(mistral.args.includes('--approval-policy'));
  assert.equal(mistral.stdinData, '--help');
  assert.ok(!mistral.args.includes('--help'));

  const cursor = buildInvocation('cursor', parsed, { toolMode: 'safe-web' });
  assert.ok(cursor.args.includes('--mode'));
  assert.equal(cursor.args[cursor.args.indexOf('--mode') + 1], 'ask');

  // 2. LAN socket: cannot remove API key while LAN active; /v1/config & /v1/admin/* blocked from non-loopback IP even with valid key
  const apiKey = 'gw-sec04-secret-key-0123456789abcdef';
  const auth = { authorization: `Bearer ${apiKey}` };
  let liveCalls = 0;
  const handler = createGatewayHandler({
    host: '0.0.0.0',
    detectFn: () => ({
      map: { opencode: true },
      details: { opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: 'opencode' } },
      checkedAt: '2026-12-27T00:00:00.000Z',
    }),
    liveOpenCodeModelsFn: async () => {
      liveCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return ['opencode/test-model'];
    },
    runCliFn: async () => ({ content: 'ok', model: 'default' }),
    statsLogPath: null,
    configPath: null,
    apiKey: '',
  });

  await invokeHandler(handler, { method: 'POST', url: '/v1/config', body: { apiKey, network: { allowLan: true } } });

  // Removing API key while bound on 0.0.0.0 / allowLan=true -> 400
  const rmKey = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    headers: auth,
    body: { apiKey: '' },
  });
  assert.equal(rmKey.status, 400);

  // Non-loopback client with valid API key can call /v1/models, but CANNOT access /v1/config or /v1/admin/*
  const lanModels = await invokeHandler(handler, {
    url: '/v1/models',
    headers: { ...auth, host: '192.168.1.42:11435' },
    remoteAddress: '192.168.1.105',
  });
  assert.equal(lanModels.status, 200);

  const lanConfig = await invokeHandler(handler, {
    url: '/v1/config',
    headers: { ...auth, host: '192.168.1.42:11435' },
    remoteAddress: '192.168.1.105',
  });
  assert.equal(lanConfig.status, 403);

  const lanAdmin = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/admin/pause',
    headers: { ...auth, host: '192.168.1.42:11435' },
    remoteAddress: '192.168.1.105',
    body: { paused: true },
  });
  assert.equal(lanAdmin.status, 403);

  // Disabling allowLan immediately blocks non-loopback clients even before restart
  await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    headers: auth,
    body: { network: { allowLan: false } },
  });
  const blockedImmediately = await invokeHandler(handler, {
    url: '/v1/models',
    headers: { ...auth, host: '192.168.1.42:11435' },
    remoteAddress: '192.168.1.105',
  });
  assert.equal(blockedImmediately.status, 403);

  // 3. Deduplication of concurrent /v1/models?live=1&refresh=1
  await Promise.all([
    invokeHandler(handler, { url: '/v1/models?live=1&refresh=1', headers: auth }),
    invokeHandler(handler, { url: '/v1/models?live=1&refresh=1', headers: auth }),
    invokeHandler(handler, { url: '/v1/models?live=1&refresh=1', headers: auth }),
  ]);
  assert.equal(liveCalls, 1);

  // 4. Auth rate-limit locks out even valid key after 20 failures
  for (let i = 0; i < 20; i++) {
    const r = await invokeHandler(handler, { url: '/v1/models', headers: { authorization: 'Bearer wrong' } });
    assert.equal(r.status, 401);
  }
  const lockedEvenValid = await invokeHandler(handler, { url: '/v1/models', headers: auth });
  assert.equal(lockedEvenValid.status, 429);
});

test('[GW-SEC-05] Section 9.2: approved cross-origin website cannot access /v1/config, /api/cli/config, or /v1/admin/* even from localhost', async () => {
  const apiKey = 'gw-sec05-secret-key-0123456789abcdef';
  const auth = { authorization: `Bearer ${apiKey}` };
  const approvedOrigin = 'http://localhost:5173';
  const handler = createGatewayHandler({
    detectFn: () => ({ map: {}, details: {}, checkedAt: '2026-12-28T00:00:00.000Z' }),
    statsLogPath: null,
    configPath: null,
    apiKey: '',
  });

  // Set API key and approve an external browser origin.
  const cfg = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { apiKey, network: { allowedOrigins: [approvedOrigin] } },
  });
  assert.equal(cfg.status, 200);

  // Approved cross-origin CAN call data endpoints like /v1/models with CORS headers.
  const modelsOk = await invokeHandler(handler, {
    url: '/v1/models',
    headers: { ...auth, origin: approvedOrigin },
  });
  assert.equal(modelsOk.status, 200);
  assert.equal(modelsOk.headers['Access-Control-Allow-Origin'], approvedOrigin);

  // Approved cross-origin CANNOT access /v1/config, /api/cli/config, or /v1/admin/* (GET, POST, or OPTIONS) even from 127.0.0.1.
  for (const req of [
    { method: 'GET', url: '/v1/config' },
    { method: 'POST', url: '/v1/config', body: { systemPrompt: 'pwned' } },
    { method: 'OPTIONS', url: '/v1/config' },
    { method: 'GET', url: '/api/cli/config' },
    { method: 'POST', url: '/v1/admin/pause', body: { paused: true } },
    { method: 'OPTIONS', url: '/v1/admin/pause' },
    { method: 'GET', url: '/v1/admin/network' },
  ]) {
    const res = await invokeHandler(handler, {
      ...req,
      headers: { ...auth, origin: approvedOrigin },
    });
    assert.equal(res.status, 403, `Expected 403 for ${req.method} ${req.url} with cross-origin`);
    assert.equal(res.headers['Access-Control-Allow-Origin'], undefined);
  }

  // Same-origin (dashboard UI) and no-Origin (local CLI) requests from localhost STILL succeed.
  const sameOriginCfg = await invokeHandler(handler, {
    url: '/v1/config',
    headers: { ...auth, host: '127.0.0.1:11435', origin: 'http://127.0.0.1:11435' },
  });
  assert.equal(sameOriginCfg.status, 200);

  const noOriginAdmin = await invokeHandler(handler, {
    url: '/v1/admin/network',
    headers: auth,
  });
  assert.equal(noOriginAdmin.status, 200);
});

test('[GW-UNIT-27] response_format json_object/json_schema, DEBUG_MODE (off/errors/all), and P.11 API error/path sanitization', async () => {
  // 1. Pure helpers: normalizeJsonObjectContent, normalizeDebugMode, sanitizeApiErrorMessage
  assert.equal(normalizeJsonObjectContent('```json\n{"ok":true,"n":1}\n```'), '{"ok":true,"n":1}');
  assert.equal(normalizeJsonObjectContent('Sure! Here is JSON:\n{"a":"b","nested":{"c":2}}\nDone.'), '{"a":"b","nested":{"c":2}}');
  assert.equal(normalizeDebugMode(''), 'off');
  assert.equal(normalizeDebugMode('errors'), 'errors');
  assert.equal(normalizeDebugMode('ALL'), 'all');

  const dirtyErr = '\u001b[31mFailed at /Users/alice/.config/secret and /tmp/cli-gw-abc123/img.png and C:\\Users\\bob\\file.txt\u001b[0m';
  const cleanErr = sanitizeApiErrorMessage(dirtyErr);
  assert.ok(!cleanErr.includes('/Users/alice'));
  assert.ok(!cleanErr.includes('/tmp/cli-gw-abc123'));
  assert.ok(!cleanErr.includes('C:\\Users\\bob'));
  assert.ok(!cleanErr.includes('\u001b'));
  assert.ok(cleanErr.includes('~/.config/secret'));
  assert.ok(cleanErr.includes('<tmp>'));
  assert.ok(sanitizeApiErrorMessage('x'.repeat(800), { maxLength: 500 }).length <= 500);

  // 2. HTTP: response_format json_object (sync + stream), validation (400), DEBUG_MODE, and redacted /v1/cli + /v1/stats
  const debugEvents = [];
  let failNext = false;
  let capturedPrompt = '';
  const handler = createGatewayHandler({
    detectFn: () => ({
      map: { opencode: true },
      details: {
        opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/Users/alice/.local/bin/opencode', supportsStreaming: true },
      },
      checkedAt: '2026-12-28T00:00:00.000Z',
    }),
    runCliFn: async ({ parsed }) => {
      capturedPrompt = parsed.combinedPrompt;
      if (failNext) {
        throw new Error('CLI crashed reading /Users/alice/private/key.pem');
      }
      return {
        content: '```json\n{"answer": 42}\n```',
        model: 'opencode/default',
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      };
    },
    statsLogPath: null,
    configPath: null,
    apiKey: '',
    debugMode: 'all',
    debugLogger: (ev) => debugEvents.push(ev),
  });

  // Invalid response_format -> 400
  const badRf = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'auto', response_format: { type: 'xml' }, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(badRf.status, 400);

  // Valid json_object (sync) strips markdown fences and injects JSON instruction
  const jsonSync = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'auto', response_format: { type: 'json_object' }, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(jsonSync.status, 200);
  assert.equal(jsonSync.json().choices[0].message.content, '{"answer": 42}');
  assert.match(capturedPrompt, /Respond ONLY with a single valid JSON object/);

  // Valid json_object (stream) buffers & emits clean JSON
  const jsonStream = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'auto', stream: true, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(jsonStream.status, 200);
  assert.match(jsonStream.text, /\\"answer\\": 42/);
  assert.ok(!jsonStream.text.includes('```json'));

  // Error response sanitizes local home path; debug log still receives raw error
  failNext = true;
  const errRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(errRes.status, 502);
  assert.ok(!errRes.json().error.message.includes('/Users/alice'));
  assert.ok(errRes.json().error.message.includes('~/private/key.pem'));

  assert.equal(debugEvents.length, 3);
  assert.equal(debugEvents[0].ok, true);
  assert.equal(debugEvents[0].responseFormat, 'json_object');
  assert.equal(debugEvents[2].ok, false);
  assert.ok(debugEvents[2].error.includes('/Users/alice/private/key.pem'));

  // /v1/cli omits binPath and /v1/stats omits statsLogPath
  const cliRes = (await invokeHandler(handler, { url: '/v1/cli' })).json();
  assert.equal(cliRes.providers[0].binPath, undefined);
  const statsRes = (await invokeHandler(handler, { url: '/v1/stats' })).json();
  assert.equal(statsRes.statsLogPath, undefined);
  assert.equal(statsRes.persisted, false);
});
