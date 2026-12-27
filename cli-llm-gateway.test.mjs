import test from 'node:test';
import assert from 'node:assert/strict';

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
} from './src/gatewayPure.mjs';
import { EventEmitter } from 'node:events';
import {
  buildExtendedPath,
  getSpawnOptionsForBin,
  selectWindowsBinaryCandidate,
} from './src/cliRunner.mjs';
import {
  createGatewayHandler,
  isDirectEntrypoint,
  resolveDefaultConfigDir,
} from './src/server.mjs';
import { DICT, LANG_OPTIONS } from './ui/i18n.mjs';
import { renderProvidersTab } from './ui/renderProviders.mjs';
import { renderSettingsTab } from './ui/renderSettings.mjs';
import { renderTestTab, resolveTestEffectiveModel } from './ui/renderTest.mjs';

function invokeHandler(handler, { method = 'GET', url = '/', body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.headers = headers;
    req.destroy = () => {};

    const res = new EventEmitter();
    res.statusCode = 200;
    res.headers = {};
    res.writableEnded = false;
    let rawBody = '';

    res.writeHead = (status, headers = {}) => {
      res.statusCode = status;
      res.headers = headers;
    };
    res.write = (chunk) => {
      rawBody += String(chunk);
    };
    res.end = (chunk = '') => {
      if (chunk) rawBody += String(chunk);
      res.writableEnded = true;
      resolve({ status: res.statusCode, headers: res.headers, text: rawBody, json: () => JSON.parse(rawBody) });
    };

    Promise.resolve(handler(req, res)).catch(reject);

    queueMicrotask(() => {
      if (body !== null) {
        const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
        req.emit('data', buf);
      }
      req.emit('end');
    });
  });
}

test('[GW-UNIT-01] parseProviderFromChatPath recognizes universal, v1 provider and legacy paths', () => {
  assert.deepEqual(parseProviderFromChatPath('/v1/chat/completions'), { route: 'universal', provider: null });
  assert.deepEqual(parseProviderFromChatPath('/v1/opencode/chat/completions'), { route: 'provider', provider: 'opencode' });
  assert.deepEqual(parseProviderFromChatPath('/v1/claudecode/v1/chat/completions'), { route: 'provider', provider: 'claudecode' });
  assert.deepEqual(parseProviderFromChatPath('/api/cli-vlm/codex/chat/completions'), { route: 'provider', provider: 'codex' });
  assert.deepEqual(parseProviderFromChatPath('/v1/mistral/chat/completions'), { route: 'provider', provider: 'mistral' });
  assert.equal(parseProviderFromChatPath('/v1/unknown/chat/completions'), null);
});

test('[GW-UNIT-02] parseProviderFromModelsPath recognizes universal and provider models paths', () => {
  assert.deepEqual(parseProviderFromModelsPath('/v1/models'), { route: 'universal', provider: null });
  assert.deepEqual(parseProviderFromModelsPath('/v1/opencode/models'), { route: 'provider', provider: 'opencode' });
  assert.equal(parseProviderFromModelsPath('/v1/unknown/models'), null);
});

test('[GW-UNIT-03] resolveRoute routes by preset, alias, provider:model prefix, and auto priority', () => {
  const avail = { opencode: true, claudecode: true, codex: false, mistral: false };

  assert.deepEqual(resolveRoute({ rawModel: 'cheap:haiku', availableProviders: avail }), {
    provider: 'claudecode',
    model: 'haiku',
    presetId: 'cheap:haiku',
    error: null,
  });

  assert.deepEqual(resolveRoute({ rawModel: 'sonnet', availableProviders: avail }), {
    provider: 'claudecode',
    model: 'sonnet',
    presetId: 'balanced:sonnet',
    error: null,
  });

  assert.deepEqual(resolveRoute({ rawModel: 'muse-ember', availableProviders: avail }), {
    provider: 'opencode',
    model: 'opencode/muse-ember-1.1-free',
    presetId: 'free:opencode-muse-ember',
    error: null,
  });

  assert.deepEqual(resolveRoute({ rawModel: 'opencode:opencode/big-pickle', availableProviders: avail }), {
    provider: 'opencode',
    model: 'opencode/big-pickle',
    presetId: null,
    error: null,
  });

  // Slash routing for arbitrary custom models without normalization
  assert.deepEqual(resolveRoute({ rawModel: 'opencode/muse-ember-1.1-free', availableProviders: avail }), {
    provider: 'opencode',
    model: 'opencode/muse-ember-1.1-free',
    presetId: null,
    error: null,
  });

  assert.deepEqual(resolveRoute({ rawModel: 'opencode/deepseek/deepseek-chat', availableProviders: avail }), {
    provider: 'opencode',
    model: 'deepseek/deepseek-chat',
    presetId: null,
    error: null,
  });

  assert.deepEqual(resolveRoute({ rawModel: 'claude/claude-sonnet-4-6', availableProviders: avail }), {
    provider: 'claudecode',
    model: 'claude-sonnet-4-6',
    presetId: null,
    error: null,
  });

  assert.deepEqual(resolveRoute({ rawModel: 'claude/haiku', availableProviders: avail }), {
    provider: 'claudecode',
    model: 'haiku',
    presetId: null,
    error: null,
  });

  assert.deepEqual(resolveRoute({ rawModel: 'codex/o4-mini', availableProviders: avail }), {
    provider: 'codex',
    model: 'o4-mini',
    presetId: null,
    error: null,
  });

  assert.deepEqual(resolveRoute({ rawModel: 'agy/default', availableProviders: avail }), {
    provider: 'antigravity',
    model: null,
    presetId: null,
    error: null,
  });

  assert.deepEqual(resolveRoute({ rawModel: 'auto', availableProviders: avail }), {
    provider: 'opencode',
    model: null,
    presetId: null,
    error: null,
  });

  const none = resolveRoute({ rawModel: 'auto', availableProviders: {} });
  assert.equal(none.provider, null);
  assert.ok(none.error);
});

test('[GW-UNIT-04] parseMessages preserves multi-turn roleplay history and extracts base64 images', () => {
  const parsed = parseMessages({
    model: 'cheap:haiku',
    stream: true,
    messages: [
      { role: 'system', content: 'You are Alice.' },
      { role: 'user', content: 'Hi!' },
      { role: 'assistant', content: 'Hello there.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Look at this' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        ],
      },
    ],
  });

  assert.equal(parsed.systemPrompt, 'You are Alice.');
  assert.equal(parsed.stream, true);
  assert.equal(parsed.images.length, 1);
  assert.equal(parsed.images[0].ext, 'png');
  assert.match(parsed.conversationPrompt, /User:\nHi!/);
  assert.match(parsed.conversationPrompt, /Assistant:\nHello there\./);
  assert.match(parsed.conversationPrompt, /User:\nLook at this/);
  assert.match(parsed.conversationPrompt, /Respond as Assistant/);
});

test('[GW-UNIT-05] buildInvocation translates OpenAI request into Anthropic stream-json for claudecode with --system-prompt and --tools ""', () => {
  const parsed = parseMessages({
    messages: [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Ping' },
    ],
  });
  const inv = buildInvocation('claudecode', parsed, { model: 'haiku' });
  assert.equal(inv.bin, 'claude');
  assert.ok(inv.args.includes('--tools'));
  assert.ok(inv.args.includes(''));
  assert.ok(inv.args.includes('--system-prompt'));
  assert.ok(inv.args.includes('Be brief.'));
  assert.ok(inv.args.includes('--model'));
  assert.ok(inv.args.includes('haiku'));
  const stdinObj = JSON.parse(inv.stdinData.trim());
  assert.equal(stdinObj.type, 'user');
  assert.equal(stdinObj.message.role, 'user');
  assert.equal(stdinObj.message.content[0].text, 'Ping');
});

test('[GW-UNIT-06] parseOutput and extractStreamDelta handle opencode and claudecode NDJSON', () => {
  const opencodeStdout = [
    JSON.stringify({ type: 'text', part: { text: 'Привет, ', modelID: 'big-pickle', providerID: 'opencode' } }),
    JSON.stringify({ type: 'text', part: { text: 'мир!', tokens: { input: 10, output: 4 } } }),
  ].join('\n');

  assert.equal(extractStreamDelta('opencode', opencodeStdout.split('\n')[0]), 'Привет, ');
  const resOc = parseOutput('opencode', opencodeStdout);
  assert.equal(resOc.content, 'Привет, мир!');
  assert.equal(resOc.model, 'opencode/big-pickle');
  assert.equal(resOc.usage.prompt_tokens, 10);
  assert.equal(resOc.usage.completion_tokens, 4);

  const claudeStdout = [
    JSON.stringify({ type: 'system', model: 'claude-3-5-haiku' }),
    JSON.stringify({ type: 'assistant', message: { model: 'claude-3-5-haiku', content: [{ type: 'text', text: 'Pong!' }] } }),
    JSON.stringify({ type: 'result', result: 'Pong!', usage: { input_tokens: 12, output_tokens: 3 } }),
  ].join('\n');

  assert.equal(extractStreamDelta('claudecode', claudeStdout.split('\n')[1]), 'Pong!');
  const resCl = parseOutput('claudecode', claudeStdout);
  assert.equal(resCl.content, 'Pong!');
  assert.equal(resCl.model, 'claude-3-5-haiku');
  assert.equal(resCl.usage.total_tokens, 15);
});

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

test('[GW-UNIT-08] buildPresetsList and buildOpenAiModelsList filter by availability', () => {
  const presets = buildPresetsList({ availableProviders: { mistral: true }, onlyAvailable: true });
  assert.deepEqual(presets.map((p) => p.id), ['free:mistral', 'free:mistral-small']);

  const models = buildOpenAiModelsList({ availableProviders: { mistral: true }, filterProvider: 'mistral' });
  assert.ok(models.data.some((m) => m.id === 'free:mistral'));
  assert.ok(models.data.some((m) => m.id === 'mistral:default'));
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

test('[GW-UNIT-12] canonical model IDs prevent cross-provider conflicts and support short aliases', () => {
  const avail = { opencode: true, claudecode: true, mistral: true, kiro: true, codex: true };

  // Canonicalization of live OpenCode models from nested sub-providers
  assert.equal(formatCanonicalModelId('opencode', 'opencode/muse-ember-1.1-free'), 'opencode/muse-ember-1.1-free');
  assert.equal(formatCanonicalModelId('opencode', 'openrouter/z-ai/glm-5.3:free'), 'opencode/openrouter/z-ai/glm-5.3:free');
  assert.equal(formatCanonicalModelId('opencode', 'opencode-go/claude-haiku-5-5'), 'opencode/opencode-go/claude-haiku-5-5');
  assert.equal(formatCanonicalModelId('opencode', 'anthropic/claude-sonnet-4-6'), 'opencode/anthropic/claude-sonnet-4-6');
  assert.equal(formatCanonicalModelId('opencode', 'deepseek/deepseek-chat'), 'opencode/deepseek/deepseek-chat');

  // Round-trip routing: nested OpenCode providers never collide with DeepSeek CLI or Claude Code
  assert.deepEqual(resolveRoute({ rawModel: 'opencode/openrouter/z-ai/glm-5.3:free', availableProviders: avail }), {
    provider: 'opencode',
    model: 'openrouter/z-ai/glm-5.3:free',
    presetId: null,
    error: null,
  });
  assert.deepEqual(resolveRoute({ rawModel: 'opencode/opencode-go/claude-haiku-5-5', availableProviders: avail }), {
    provider: 'opencode',
    model: 'opencode-go/claude-haiku-5-5',
    presetId: null,
    error: null,
  });
  assert.deepEqual(resolveRoute({ rawModel: 'opencode/anthropic/claude-sonnet-4-6', availableProviders: avail }), {
    provider: 'opencode',
    model: 'anthropic/claude-sonnet-4-6',
    presetId: null,
    error: null,
  });
  assert.deepEqual(resolveRoute({ rawModel: 'opencode/deepseek/deepseek-chat', availableProviders: avail }), {
    provider: 'opencode',
    model: 'deepseek/deepseek-chat',
    presetId: null,
    error: null,
  });

  // Short aliases (oc/, cc/, kr/, cdx/)
  assert.deepEqual(resolveRoute({ rawModel: 'oc/muse-ember-1.1-free', availableProviders: avail }), {
    provider: 'opencode',
    model: 'opencode/muse-ember-1.1-free',
    presetId: null,
    error: null,
  });
  assert.deepEqual(resolveRoute({ rawModel: 'oc/openrouter/z-ai/glm-5.3:free', availableProviders: avail }), {
    provider: 'opencode',
    model: 'openrouter/z-ai/glm-5.3:free',
    presetId: null,
    error: null,
  });
  assert.deepEqual(resolveRoute({ rawModel: 'cc/sonnet', availableProviders: avail }), {
    provider: 'claudecode',
    model: 'sonnet',
    presetId: null,
    error: null,
  });
  assert.deepEqual(resolveRoute({ rawModel: 'kr/qwen3-coder-next', availableProviders: avail }), {
    provider: 'kiro',
    model: 'qwen3-coder-next',
    presetId: null,
    error: null,
  });

  // Mistral Vibe routing & JSON output parsing
  assert.deepEqual(resolveRoute({ rawModel: 'vibe/mistral-small-latest', availableProviders: { mistral: true } }), {
    provider: 'mistral',
    model: 'mistral-small-latest',
    presetId: null,
    error: null,
  });
  const vibeSpec = buildInvocation('mistral', { combinedPrompt: 'Hello', images: [] }, { model: 'mistral-small-latest' });
  assert.equal(vibeSpec.bin, 'vibe');
  assert.ok(vibeSpec.args.includes('--output') && vibeSpec.args.includes('json'));
  const vibeParsed = parseOutput('mistral', JSON.stringify([{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Hi from Vibe!' }]));
  assert.equal(vibeParsed.content, 'Hi from Vibe!');
  const vibeBlocksParsed = parseOutput(
    'mistral',
    JSON.stringify([
      { type: 'message', role: 'user', content: [{ type: 'text', text: 'привет' }] },
      { type: 'reasoning', text: 'Internal thinking...' },
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'Привет! Я Mistral Vibe.' }],
      },
    ]),
  );
  assert.equal(vibeBlocksParsed.content, 'Привет! Я Mistral Vibe.');

  // Kiro live models JSON parser (free + pro models, skips "auto")
  const kiroLive = parseKiroModelsOutput(
    JSON.stringify({
      models: [
        { model_id: 'auto' },
        { model_id: 'claude-opus-5.5' },
        { model_id: 'claude-sonnet-4.5' },
        { model_id: 'qwen3-coder-next' },
      ],
    }),
  );
  assert.deepEqual(kiroLive, ['claude-opus-5.5', 'claude-sonnet-4.5', 'qwen3-coder-next']);

  // Default model config with canonical prefix strips outer CLI prefix before passing to CLI
  const configured = applyProviderConfigToRoute(
    { provider: 'opencode', model: null, presetId: null, error: null },
    { opencode: { defaultModel: 'opencode/openrouter/z-ai/glm-5.3:free', forceModel: false } },
  );
  assert.equal(configured.model, 'openrouter/z-ai/glm-5.3:free');

  // Curated free OpenCode Zen presets exist (without tidepool/iceman)
  const ocPresets = buildPresetsList({ availableProviders: avail }).filter((p) => p.provider === 'opencode' && p.model);
  const models = new Set(ocPresets.map((p) => p.model));
  for (const expected of [
    'opencode/muse-ember-1.1-free',
    'opencode/deepseek-v4.1-flash-free',
    'opencode/flint-v1.1-free',
    'opencode/hy4-flash-free',
    'opencode/mimo-v2.6-flash-free',
    'opencode/nemotron-3.5-lightning-free',
    'opencode/nemotron-3.5-super-vl-free',
  ]) {
    assert.ok(models.has(expected), `Missing OpenCode free preset: ${expected}`);
  }
  assert.ok(!models.has('opencode/tidepool-alpha-free'));
  assert.ok(!models.has('opencode/iceman-free'));
});

test('[GW-UNIT-13] provider fallback config, execution plan, HTTP/SSE failover, and Settings UI', async () => {
  // 1. Config normalization defaults & invalid slot sanitization
  const defCfg = normalizeGatewayConfig({});
  assert.deepEqual(defCfg.fallback, { enabled: false, chain: ['', '', ''] });
  const normCfg = normalizeGatewayConfig({
    fallback: { enabled: true, chain: ['kiro', 'unknown-cli', 'mistral'] },
  });
  assert.deepEqual(normCfg.fallback, { enabled: true, chain: ['kiro', '', 'mistral'] });

  // 2. Execution plan deduplicates primary, skips empty/uninstalled, applies fallback defaultModel
  const plan = buildExecutionPlan({
    primaryRoute: { provider: 'opencode', model: 'opencode/muse-ember-1.1-free', presetId: null, error: null },
    fallbackConfig: { enabled: true, chain: ['opencode', 'kiro', 'mistral'] },
    availableProviders: { opencode: true, kiro: true, mistral: false },
    providerConfigs: { kiro: { defaultModel: 'kiro/qwen3-coder-next', forceModel: false } },
  });
  assert.equal(plan.length, 2);
  assert.equal(plan[0].provider, 'opencode');
  assert.equal(plan[0].model, 'opencode/muse-ember-1.1-free');
  assert.equal(plan[1].provider, 'kiro');
  assert.equal(plan[1].model, 'qwen3-coder-next');
  assert.equal(plan[1].isFallback, true);

  // 3. End-to-end HTTP + SSE fallback when primary fails with 429
  const mockDetect = () => ({
    map: { opencode: true, kiro: true, mistral: true, claudecode: false, codex: false, antigravity: false },
    details: {
      opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' },
      kiro: { id: 'kiro', bin: 'kiro-cli', installed: true, binPath: '/usr/local/bin/kiro-cli' },
      mistral: { id: 'mistral', bin: 'vibe', installed: true, binPath: '/usr/local/bin/vibe' },
    },
    checkedAt: '2026-12-27T00:00:00.000Z',
  });

  const calls = [];
  const handler = createGatewayHandler({
    detectFn: mockDetect,
    runCliFn: async ({ provider, model }) => {
      calls.push({ provider, model });
      if (provider === 'opencode') throw new Error('HTTP 429 rate limit exceeded');
      if (provider === 'kiro') throw new Error('kiro timed out');
      return {
        content: `Fallback answer from ${provider}`,
        model: model || 'devstral-2',
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      };
    },
    statsLogPath: null,
    configPath: null,
  });

  const cfgRes = (
    await invokeHandler(handler, {
      method: 'POST',
      url: '/v1/config',
      body: { fallback: { enabled: true, chain: ['kiro', 'mistral', ''] } },
    })
  ).json();
  assert.deepEqual(cfgRes.config.fallback, { enabled: true, chain: ['kiro', 'mistral', ''] });

  // Non-streaming failover: opencode -> kiro -> mistral
  const resp = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'opencode/muse-ember-1.1-free', messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.equal(resp.status, 200);
  assert.equal(resp.json().choices[0].message.content, 'Fallback answer from mistral');
  assert.equal(resp.json().model, 'mistral:devstral-2');
  assert.deepEqual(
    calls.map((c) => c.provider),
    ['opencode', 'kiro', 'mistral'],
  );

  // Streaming failover before first delta
  calls.length = 0;
  const sseResp = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'opencode/muse-ember-1.1-free', stream: true, messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.equal(sseResp.status, 200);
  assert.ok(sseResp.text.includes('Fallback answer from mistral'));
  assert.ok(sseResp.text.includes('data: [DONE]'));
  assert.deepEqual(
    calls.map((c) => c.provider),
    ['opencode', 'kiro', 'mistral'],
  );

  // 4. Settings UI renders checkbox, hides chain when off, shows 3 selects + 2 arrows when on
  const esc = (s) => String(s ?? '');
  const ico = (name) => `<svg data-ico="${name}"></svg>`;
  const baseState = {
    lang: 'ru',
    paused: false,
    autostart: { supported: false, enabled: false },
    providers: [
      { id: 'opencode', label: 'OpenCode', installed: true },
      { id: 'kiro', label: 'Kiro CLI', installed: true },
      { id: 'codex', label: 'Codex', installed: false },
    ],
    config: { fallback: { enabled: false, chain: ['', '', ''] } },
  };
  const htmlOff = renderSettingsTab({ state: baseState, esc, ico });
  assert.ok(htmlOff.includes('data-action="toggle-fallback"'));
  assert.ok(!htmlOff.includes('data-field="fallbackSlot"'));

  const htmlOn = renderSettingsTab({
    state: { ...baseState, config: { fallback: { enabled: true, chain: ['kiro', '', ''] } } },
    esc,
    ico,
  });
  assert.equal((htmlOn.match(/data-field="fallbackSlot"/g) || []).length, 3);
  assert.equal((htmlOn.match(/data-ico="arrow-right"/g) || []).length, 2);
  assert.ok(htmlOn.includes('>OpenCode</option>'));
  assert.ok(htmlOn.includes('>Kiro CLI</option>'));
  assert.ok(!htmlOn.includes('>Codex</option>'));

  // 5. Test tab preserves selected provider when typing a custom model ID
  assert.equal(resolveTestEffectiveModel('mistral/mistral-small-latest', 'devstral-2'), 'mistral/devstral-2');
  assert.equal(
    resolveTestEffectiveModel('opencode/muse-ember-1.1-free', 'openrouter/z-ai/glm-5.3:free'),
    'opencode/openrouter/z-ai/glm-5.3:free',
  );
  assert.equal(
    resolveTestEffectiveModel('free:mistral', 'mistral-large-latest', [{ id: 'free:mistral', provider: 'mistral', aliases: [] }]),
    'mistral/mistral-large-latest',
  );
  assert.equal(resolveTestEffectiveModel('kiro/qwen3-coder-next', 'claude/sonnet'), 'claude/sonnet');
  const testHtml = renderTestTab({
    state: {
      lang: 'ru',
      testModel: 'mistral/mistral-small-latest',
      testCustomModel: 'devstral-2',
      testMessages: [],
      testInput: '',
      testAttachment: null,
      testSending: false,
    },
    esc,
    ico,
    baseModelGroups: [{ id: 'mistral', label: 'Mistral Vibe', items: ['mistral/mistral-small-latest'] }],
  });
  assert.ok(testHtml.includes('value="mistral/mistral-small-latest" selected'));
});

test('[GW-UNIT-14] reasoning effort parsing (model ID, API body, provider default), CLI flags, and UI selectors', async () => {
  // 1. Model ID suffix extraction ((level) and #level) without breaking :free
  assert.deepEqual(extractReasoningFromModelId('opencode/muse-ember-1.1-free(low)'), {
    model: 'opencode/muse-ember-1.1-free',
    reasoningEffort: 'low',
  });
  assert.deepEqual(extractReasoningFromModelId('opencode/openrouter/z-ai/glm-5.3:free#high'), {
    model: 'opencode/openrouter/z-ai/glm-5.3:free',
    reasoningEffort: 'high',
  });
  assert.deepEqual(extractReasoningFromModelId('free:mistral(off)'), {
    model: 'free:mistral',
    reasoningEffort: 'off',
  });
  assert.deepEqual(extractReasoningFromModelId('opencode/some-model(beta)'), {
    model: 'opencode/some-model(beta)',
    reasoningEffort: '',
  });

  // 2. parseMessages priority: model suffix > reasoning_effort > reasoning.effort
  const pSuffix = parseMessages({
    model: 'claude/sonnet(low)',
    reasoning_effort: 'high',
    messages: [{ role: 'user', content: 'Hi' }],
  });
  assert.equal(pSuffix.rawModel, 'claude/sonnet');
  assert.equal(pSuffix.reasoningEffort, 'low');

  const pBody = parseMessages({
    model: 'kiro/qwen3-coder-next',
    reasoning: { effort: 'max' },
    messages: [{ role: 'user', content: 'Hi' }],
  });
  assert.equal(pBody.reasoningEffort, 'max');

  // 3. Native CLI flags per provider
  const dummyParsed = { systemPrompt: '', conversationPrompt: 'Hi', combinedPrompt: 'Hi', images: [] };
  const ocInv = buildInvocation('opencode', dummyParsed, {
    model: 'opencode/muse-ember-1.1-free',
    reasoningEffort: 'low',
  });
  assert.ok(ocInv.args.includes('opencode/muse-ember-1.1-free#low'));

  const ccInv = buildInvocation('claudecode', dummyParsed, { model: 'sonnet', reasoningEffort: 'high' });
  assert.deepEqual(ccInv.args.slice(ccInv.args.indexOf('--effort'), ccInv.args.indexOf('--effort') + 2), [
    '--effort',
    'high',
  ]);
  const ccOff = buildInvocation('claudecode', dummyParsed, { model: 'sonnet', reasoningEffort: 'off' });
  assert.ok(!ccOff.args.includes('--effort'));

  const kiroInv = buildInvocation('kiro', dummyParsed, { model: 'qwen3-coder-next', reasoningEffort: 'max' });
  assert.deepEqual(kiroInv.args.slice(kiroInv.args.indexOf('--effort'), kiroInv.args.indexOf('--effort') + 2), [
    '--effort',
    'max',
  ]);

  const vibeInv = buildInvocation('mistral', dummyParsed, { model: 'devstral-2', reasoningEffort: 'off' });
  assert.deepEqual(vibeInv.args.slice(vibeInv.args.indexOf('--thinking'), vibeInv.args.indexOf('--thinking') + 2), [
    '--thinking',
    'off',
  ]);

  const codexInv = buildInvocation('codex', dummyParsed, { model: 'o4-mini', reasoningEffort: 'max' });
  assert.ok(codexInv.args.includes('model_reasoning_effort=xhigh'));

  // 4. End-to-end provider defaultReasoning & model-suffix override
  const mockDetect = () => ({
    map: { opencode: true, mistral: true, kiro: false, claudecode: false, codex: false, antigravity: false },
    details: {
      opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' },
      mistral: { id: 'mistral', bin: 'vibe', installed: true, binPath: '/usr/local/bin/vibe' },
    },
    checkedAt: '2026-12-27T00:00:00.000Z',
  });

  let lastCall = null;
  const handler = createGatewayHandler({
    detectFn: mockDetect,
    runCliFn: async (opts) => {
      lastCall = { provider: opts.provider, model: opts.model, reasoningEffort: opts.reasoningEffort };
      return { content: 'ok', model: opts.model || 'default', usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } };
    },
    statsLogPath: null,
    configPath: null,
  });

  await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { providers: { mistral: { defaultModel: 'devstral-2', defaultReasoning: 'medium' } } },
  });

  // Uses provider defaultReasoning when not specified in request
  await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'mistral/devstral-2', messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.deepEqual(lastCall, { provider: 'mistral', model: 'devstral-2', reasoningEffort: 'medium' });

  // Model ID suffix overrides provider defaultReasoning
  await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'mistral/devstral-2(off)', messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.deepEqual(lastCall, { provider: 'mistral', model: 'devstral-2', reasoningEffort: 'off' });

  // 5. UI renders defaultReasoning in Providers tab and testReasoningSelect in Test tab
  const esc = (s) => String(s ?? '');
  const ico = (name) => `<svg data-ico="${name}"></svg>`;
  const provHtml = renderProvidersTab({
    state: {
      lang: 'ru',
      expandedProvider: 'mistral',
      savingProvider: null,
      providers: [{ id: 'mistral', label: 'Mistral Vibe', installed: true }],
      config: { providers: { mistral: { defaultModel: 'devstral-2', defaultReasoning: 'low', forceModel: false, systemPrompt: '' } } },
    },
    esc,
    ico,
    getProviderModelOptions: () => ['devstral-2'],
  });
  assert.ok(provHtml.includes('data-field="defaultReasoning"'));
  assert.ok(provHtml.includes('<option value="low" selected>low</option>'));

  const testHtml = renderTestTab({
    state: {
      lang: 'ru',
      testModel: 'auto',
      testCustomModel: '',
      testReasoning: 'high',
      testMessages: [],
      testInput: '',
      testAttachment: null,
      testSending: false,
    },
    esc,
    ico,
    baseModelGroups: [],
  });
  assert.ok(testHtml.includes('data-field="testReasoningSelect"'));
  assert.ok(testHtml.includes('<option value="high" selected>high</option>'));

  // 6. Auto-retry without reasoning flag when CLI rejects unsupported level (no false provider fallback)
  assert.equal(isReasoningUnsupportedError('Unsupported effort level: max'), true);
  assert.equal(isReasoningUnsupportedError('Unknown variant #high for model'), true);
  assert.equal(isReasoningUnsupportedError('HTTP 429 rate limit'), false);
  assert.equal(isReasoningUnsupportedError('vibe timed out after 180s'), false);

  const retryCalls = [];
  const retryHandler = createGatewayHandler({
    detectFn: mockDetect,
    runCliFn: async (opts) => {
      retryCalls.push({ provider: opts.provider, model: opts.model, reasoningEffort: opts.reasoningEffort });
      if (opts.provider === 'mistral' && opts.reasoningEffort) {
        throw new Error('vibe failed (exit 2): Model does not support thinking level max');
      }
      return { content: 'downgraded ok', model: opts.model || 'devstral-2', usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } };
    },
    statsLogPath: null,
    configPath: null,
  });

  await invokeHandler(retryHandler, {
    method: 'POST',
    url: '/v1/config',
    body: {
      providers: { mistral: { defaultModel: 'devstral-2', defaultReasoning: 'max' } },
      fallback: { enabled: true, chain: ['opencode', '', ''] },
    },
  });

  const retryResp = await invokeHandler(retryHandler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'mistral/devstral-2', messages: [{ role: 'user', content: 'Hi' }] },
  });
  assert.equal(retryResp.status, 200);
  assert.equal(retryResp.json().choices[0].message.content, 'downgraded ok');
  assert.deepEqual(retryCalls, [
    { provider: 'mistral', model: 'devstral-2', reasoningEffort: 'max' },
    { provider: 'mistral', model: 'devstral-2', reasoningEffort: '' },
  ]);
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

test('[GW-UNIT-16] toolMode (pure vs safe-web), allowUserConfigs, and Codex live models cache', async () => {
  // 1. Codex models_cache.json parser prefers visibility="list"
  const codexRaw = JSON.stringify({
    models: [
      { slug: 'gpt-reserve', visibility: 'hide' },
      { slug: 'gpt-6-luna', visibility: 'list' },
      { slug: 'gpt-5.6-luna', visibility: 'list' },
    ],
  });
  assert.deepEqual(parseCodexModelsCache(codexRaw), ['gpt-6-luna', 'gpt-5.6-luna']);

  // 2. buildInvocation respects pure vs safe-web and allowUserConfigs
  const parsed = parseMessages({ messages: [{ role: 'user', content: 'Latest news?' }] });

  const ccPure = buildInvocation('claudecode', parsed, { toolMode: 'pure' });
  assert.equal(ccPure.args[ccPure.args.indexOf('--tools') + 1], '');
  assert.ok(!ccPure.args.includes('--allowedTools'));

  const ccWeb = buildInvocation('claudecode', parsed, { toolMode: 'safe-web' });
  assert.equal(ccWeb.args[ccWeb.args.indexOf('--tools') + 1], 'WebSearch,WebFetch');
  assert.equal(ccWeb.args[ccWeb.args.indexOf('--allowedTools') + 1], 'WebSearch,WebFetch');

  const cdxPure = buildInvocation('codex', parsed, { toolMode: 'pure', allowUserConfigs: false });
  assert.equal(cdxPure.args[cdxPure.args.indexOf('--web-search') + 1], 'disabled');
  assert.ok(cdxPure.args.includes('--ignore-user-config'));
  assert.ok(cdxPure.args.includes('--ephemeral'));

  const cdxWeb = buildInvocation('codex', parsed, { toolMode: 'safe-web', allowUserConfigs: true });
  assert.equal(cdxWeb.args[cdxWeb.args.indexOf('--web-search') + 1], 'live');
  assert.ok(!cdxWeb.args.includes('--ignore-user-config'));

  const kiroWeb = buildInvocation('kiro', parsed, { toolMode: 'safe-web' });
  assert.ok(kiroWeb.args.includes('--trust-tools=web_search,web_fetch'));

  const vibePure = buildInvocation('mistral', parsed, { toolMode: 'pure' });
  assert.ok(vibePure.args.includes('--max-turns'));
  const vibeWeb = buildInvocation('mistral', parsed, { toolMode: 'safe-web' });
  assert.ok(!vibeWeb.args.includes('--max-turns'));

  // 3. OpenCode env isolation & permissions
  const ocPure = buildOpenCodeEnv({ toolMode: 'pure', allowUserConfigs: false, globalMcpNames: ['fs', 'git'] });
  assert.equal(ocPure.OPENCODE_DISABLE_CLAUDE_CODE, '1');
  const ocPureCfg = JSON.parse(ocPure.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(ocPureCfg.permission, { '*': 'deny' });
  assert.deepEqual(ocPureCfg.mcp, { fs: { enabled: false }, git: { enabled: false } });

  const ocWebAllow = buildOpenCodeEnv({ toolMode: 'safe-web', allowUserConfigs: true, globalMcpNames: ['fs'] });
  assert.equal(ocWebAllow.OPENCODE_DISABLE_CLAUDE_CODE, undefined);
  const ocWebCfg = JSON.parse(ocWebAllow.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(ocWebCfg.permission, { '*': 'deny', webfetch: 'allow', websearch: 'allow' });
  assert.equal(ocWebCfg.mcp, undefined);

  // 4. Config normalization & HTTP propagation + live Codex models endpoint
  const mockDetect = () => ({
    map: { codex: true },
    details: {
      codex: { id: 'codex', bin: 'codex', installed: true, binPath: '/usr/local/bin/codex', supportsLiveModels: true },
    },
    checkedAt: '2026-12-27T00:00:00.000Z',
  });
  let capturedOpts = null;
  const handler = createGatewayHandler({
    detectFn: mockDetect,
    liveCodexModelsFn: () => ['gpt-6-luna', 'gpt-5.6-luna'],
    runCliFn: async (opts) => {
      capturedOpts = opts;
      return { content: 'ok', model: opts.model || 'gpt-6-luna', usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } };
    },
    statsLogPath: null,
    configPath: null,
  });

  const cfgRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { providers: { codex: { toolMode: 'safe-web', allowUserConfigs: true } } },
  });
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.json().config.providers.codex.toolMode, 'safe-web');
  assert.equal(cfgRes.json().config.providers.codex.allowUserConfigs, true);

  const chatRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'free:codex-luna', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(chatRes.status, 200);
  assert.equal(capturedOpts.model, 'gpt-6-luna');
  assert.equal(capturedOpts.toolMode, 'safe-web');
  assert.equal(capturedOpts.allowUserConfigs, true);

  const modelsRes = await invokeHandler(handler, { method: 'GET', url: '/v1/models?live=1' });
  assert.equal(modelsRes.status, 200);
  const ids = modelsRes.json().data.map((m) => m.id);
  assert.ok(ids.includes('codex/gpt-6-luna'));
  assert.ok(ids.includes('codex/gpt-5.6-luna'));
});

test('[GW-UNIT-17] Antigravity CLI live models parser (spinner + orchestrator/claude filter), --effort flag, and /v1/models?live=1', async () => {
  const rawAgy = [
    '\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high            Gemini Neon (High)',
    'gemini-4-carbon-medium        Gemini Carbon (Medium)',
    'gemini-4-hydrogen-medium      Gemini Hydrogen (Medium)',
    'gemini-pro-orchestrator-neon  Orchestrator (Neon)',
    'gemini-pro-orchestrator       Orchestrator (Carbon)',
    'claude-opus-5-5-high          Claude Opus 5.5 (High)',
    'claude-sonnet-5-5-high        Claude Sonnet 5.5 (High)',
    'gemini-4-neon-high            Gemini Neon (High)',
  ].join('\n');
  assert.deepEqual(parseAntigravityModelsOutput(rawAgy), [
    'gemini-4-neon-high',
    'gemini-4-carbon-medium',
    'gemini-4-hydrogen-medium',
  ]);

  const parsed = parseMessages({ messages: [{ role: 'user', content: 'Hi' }] });
  const inv = buildInvocation('antigravity', parsed, { model: 'gemini-4-hydrogen-medium', reasoningEffort: 'low' });
  assert.equal(inv.args[inv.args.indexOf('--model') + 1], 'gemini-4-hydrogen-medium');
  assert.ok(!inv.args.includes('--effort'));

  const handler = createGatewayHandler({
    detectFn: () => ({
      map: { antigravity: true },
      details: {
        antigravity: { id: 'antigravity', bin: 'agy', installed: true, binPath: '/usr/local/bin/agy', supportsLiveModels: true },
      },
      checkedAt: '2026-12-27T00:00:00.000Z',
    }),
    liveAntigravityModelsFn: () => ['gemini-4-neon-high', 'claude-sonnet-5-5-high'],
    statsLogPath: null,
    configPath: null,
  });

  const modelsRes = await invokeHandler(handler, { method: 'GET', url: '/v1/models?live=1&provider=antigravity' });
  assert.equal(modelsRes.status, 200);
  const ids = modelsRes.json().data.map((m) => m.id);
  assert.ok(ids.includes('agy/gemini-4-neon-high'));
  assert.ok(ids.includes('agy/claude-sonnet-5-5-high'));
});

test('[GW-UNIT-18] Mistral Vibe live models cache parser and /v1/models?live=1&provider=mistral', async () => {
  const rawVibe = JSON.stringify({
    'oidc:v1:old': {
      stored_at_timestamp: 100,
      payload: { models: [{ id: 'old-model', requires: null }] },
    },
    'oidc:v1:new': {
      stored_at_timestamp: 200,
      payload: {
        models: [
          { id: 'mistral-large-4-0', requires: { kind: 'higher_plan' } },
          { id: 'mistral-5-0-nano', requires: null },
          { id: 'mistral-medium-latest', requires: null },
        ],
      },
    },
  });
  assert.deepEqual(parseMistralModelsCache(rawVibe), [
    'mistral-5-0-nano',
    'mistral-medium-latest',
    'mistral-large-4-0',
  ]);

  const handler = createGatewayHandler({
    detectFn: () => ({
      map: { mistral: true },
      details: {
        mistral: { id: 'mistral', bin: 'vibe', installed: true, binPath: '/usr/local/bin/vibe', supportsLiveModels: true },
      },
      checkedAt: '2026-12-27T00:00:00.000Z',
    }),
    liveMistralModelsFn: () => ['mistral-5-0-nano', 'mistral-medium-latest'],
    statsLogPath: null,
    configPath: null,
  });

  const res = await invokeHandler(handler, { method: 'GET', url: '/v1/models?live=1&provider=mistral' });
  assert.equal(res.status, 200);
  const ids = res.json().data.map((m) => m.id);
  assert.ok(ids.includes('mistral/mistral-5-0-nano'));
  assert.ok(ids.includes('mistral/mistral-medium-latest'));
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

test('[GW-UNIT-20] Antigravity & Mistral live streaming NDJSON parsing and per-provider streaming toggle', async () => {
  // 1. Antigravity stream-json delta & full parseOutput (with reasoning/cache telemetry)
  const agyLines = [
    JSON.stringify({ event: 'init', init: { model: 'gemini-4-hydrogen-medium' } }),
    JSON.stringify({
      event: 'step_update',
      step_update: { step_type: 'agent_response', text_delta: 'Hello ' },
    }),
    JSON.stringify({
      event: 'step_update',
      step_update: { step_type: 'agent_response', text_delta: 'world!' },
    }),
    JSON.stringify({
      event: 'result',
      result: {
        status: 'SUCCESS',
        response: 'Hello world!',
        usage: { input_tokens: 100, output_tokens: 20, thinking_tokens: 12, cache_read_tokens: 40, total_tokens: 120 },
      },
    }),
  ];
  assert.equal(extractStreamDelta('antigravity', agyLines[1]), 'Hello ');
  assert.equal(extractStreamDelta('antigravity', agyLines[2]), 'world!');
  const agyParsed = parseOutput('antigravity', agyLines.join('\n'));
  assert.equal(agyParsed.content, 'Hello world!');
  assert.equal(agyParsed.model, 'gemini-4-hydrogen-medium');
  assert.equal(agyParsed.usage.prompt_tokens, 100);
  assert.equal(agyParsed.telemetry.reasoningTokens, 12);
  assert.equal(agyParsed.telemetry.cacheReadTokens, 40);

  // 2. Mistral Vibe --output streaming NDJSON delta & parseOutput
  const vibeLines = [
    'Reading API keys from the macOS Keychain',
    JSON.stringify({ type: 'reasoning', text: 'internal thought' }),
    JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'text', text: '1, 2, 3.' }] }),
  ];
  assert.equal(extractStreamDelta('mistral', vibeLines[1]), null);
  assert.equal(extractStreamDelta('mistral', vibeLines[2]), '1, 2, 3.');
  const vibeParsed = parseOutput('mistral', vibeLines.join('\n'));
  assert.equal(vibeParsed.content, '1, 2, 3.');

  // 3. buildInvocation toggles output format by streaming flag
  const parsed = parseMessages({ messages: [{ role: 'user', content: 'Hi' }] });
  const agyStream = buildInvocation('antigravity', parsed, { streaming: true });
  assert.equal(agyStream.args[agyStream.args.indexOf('--output-format') + 1], 'stream-json');
  const agyBuf = buildInvocation('antigravity', parsed, { streaming: false });
  assert.equal(agyBuf.args[agyBuf.args.indexOf('--output-format') + 1], 'json');

  const vibeStream = buildInvocation('mistral', parsed, { streaming: true });
  assert.equal(vibeStream.args[vibeStream.args.indexOf('--output') + 1], 'streaming');
  const vibeBuf = buildInvocation('mistral', parsed, { streaming: false });
  assert.equal(vibeBuf.args[vibeBuf.args.indexOf('--output') + 1], 'json');

  // 4. Per-provider streaming=false buffers response & disables onDelta while returning valid SSE
  const calls = [];
  const handler = createGatewayHandler({
    detectFn: () => ({
      map: { antigravity: true },
      details: {
        antigravity: { id: 'antigravity', bin: 'agy', installed: true, binPath: '/usr/local/bin/agy', supportsStreaming: true },
      },
      checkedAt: '2026-12-27T00:00:00.000Z',
    }),
    runCliFn: async (opts) => {
      calls.push({ streaming: opts.streaming, hasOnDelta: typeof opts.onDelta === 'function' });
      return { content: 'Buffered SSE reply', model: 'gemini-4-hydrogen-medium', usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 } };
    },
    statsLogPath: null,
    configPath: null,
    apiKey: '',
  });

  // Default (streaming=true) -> live stream enabled
  await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'agy/gemini-4-hydrogen-medium', stream: true, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.deepEqual(calls[0], { streaming: true, hasOnDelta: true });

  // Disable streaming for antigravity -> buffered SSE, no onDelta
  const cfgRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { providers: { antigravity: { streaming: false } } },
  });
  assert.equal(cfgRes.json().config.providers.antigravity.streaming, false);

  const sseRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'agy/gemini-4-hydrogen-medium', stream: true, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(sseRes.status, 200);
  assert.deepEqual(calls[1], { streaming: false, hasOnDelta: false });
  assert.ok(sseRes.text.includes('Buffered SSE reply'));
  assert.ok(sseRes.text.includes('data: [DONE]'));
});
