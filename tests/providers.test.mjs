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
  parseCursorModelsOutput,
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
  assert.ok(vibeWeb.args.includes('--max-turns'));
  assert.ok(vibeWeb.args.includes('--disabled-tools'));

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

test('[GW-UNIT-23] Kilo Code CLI: preset/prefix routing, invocation (--auto --format json --variant --file), NDJSON streaming, and live models', async () => {
  // 1. Preset and canonical prefix routing
  const rPreset = resolveRoute({ rawModel: 'free:kilo', availableProviders: { kilo: true } });
  assert.equal(rPreset.provider, 'kilo');
  assert.equal(rPreset.model, 'kilo/kilo-auto/free');

  const rPrefix = resolveRoute({ rawModel: 'kilo/kilo-auto/free', availableProviders: { kilo: true } });
  assert.equal(rPrefix.provider, 'kilo');
  assert.equal(rPrefix.model, 'kilo/kilo-auto/free');

  const rPathPrefix = resolveRoute({
    pathProvider: 'kilo',
    rawModel: 'kilo/aion-labs/aion-2.0',
    availableProviders: { kilo: true },
  });
  assert.equal(rPathPrefix.provider, 'kilo');
  assert.equal(rPathPrefix.model, 'kilo/aion-labs/aion-2.0');

  // 2. CLI invocation flags
  const parsed = parseMessages({ messages: [{ role: 'user', content: 'Hello Kilo' }] });
  const inv = buildInvocation('kilo', parsed, {
    model: 'kilo/kilo-auto/free',
    reasoningEffort: 'high',
    imagePaths: ['/tmp/test.png'],
  });
  assert.equal(inv.bin, 'kilo');
  assert.deepEqual(inv.args, [
    'run',
    '--format',
    'json',
    '--pure',
    '--model',
    'kilo/kilo-auto/free',
    '--variant',
    'high',
    '--file',
    '/tmp/test.png',
    '--',
    'Hello Kilo',
  ]);

  // 3. NDJSON streaming delta & full output parsing
  const deltaLine = JSON.stringify({ type: 'text', part: { text: 'Hello ' } });
  assert.equal(extractStreamDelta('kilo', deltaLine), 'Hello ');

  const ndjson = [
    JSON.stringify({ type: 'text', part: { text: 'Hello ' } }),
    JSON.stringify({ type: 'text', part: { text: 'world' } }),
    JSON.stringify({
      type: 'step_finish',
      part: { modelID: 'kilo-auto/free', tokens: { input: 10, output: 5, cache: { read: 4 }, reasoning: 2 } },
    }),
  ].join('\n');
  const out = parseOutput('kilo', ndjson);
  assert.equal(out.content, 'Hello world');
  assert.equal(out.model, 'kilo-auto/free');
  assert.equal(out.usage.prompt_tokens, 14);
  assert.equal(out.usage.completion_tokens, 7);
  assert.equal(out.telemetry.cacheReadTokens, 4);
  assert.equal(out.telemetry.reasoningTokens, 2);

  // 4. Live models discovery via /v1/models?live=1
  const handler = createGatewayHandler({
    detectFn: () => ({
      map: { kilo: true },
      details: {
        kilo: { id: 'kilo', bin: 'kilo', installed: true, binPath: '/usr/local/bin/kilo', supportsStreaming: true, supportsLiveModels: true },
      },
      checkedAt: '2026-12-27T00:00:00.000Z',
    }),
    liveKiloModelsFn: () => ['kilo-auto/free', 'nvidia/nemotron-3.5-super-vl'],
    statsLogPath: null,
    configPath: null,
    apiKey: '',
  });
  const res = await invokeHandler(handler, { method: 'GET', url: '/v1/kilo/models?live=1' });
  assert.equal(res.status, 200);
  const ids = res.json().data.map((m) => m.id);
  assert.ok(ids.includes('free:kilo'));
  assert.ok(ids.includes('kilo/kilo-auto/free'));
  assert.ok(ids.includes('kilo/nvidia/nemotron-3.5-super-vl'));
});

test('[GW-UNIT-24] Cursor CLI (agent): routing, invocation (-p --output-format stream-json --mode ask), NDJSON streaming, and live models', async () => {
  // 1. Preset and prefix routing
  const rPreset = resolveRoute({ rawModel: 'free:cursor', availableProviders: { cursor: true } });
  assert.equal(rPreset.provider, 'cursor');
  assert.equal(rPreset.model, null);

  const rPrefix = resolveRoute({ rawModel: 'cursor/composer-2', availableProviders: { cursor: true } });
  assert.equal(rPrefix.provider, 'cursor');
  assert.equal(rPrefix.model, 'composer-2');

  const rAlias = resolveRoute({ rawModel: 'cursor-agent/grok', availableProviders: { cursor: true } });
  assert.equal(rAlias.provider, 'cursor');
  assert.equal(rAlias.model, 'grok');

  // 2. CLI invocation flags (streaming + pure ask mode vs sync json + safe-web)
  const parsed = parseMessages({ messages: [{ role: 'user', content: 'Hello Cursor' }] });
  const invStream = buildInvocation('cursor', parsed, {
    model: 'composer-2',
    streaming: true,
    toolMode: 'pure',
  });
  assert.equal(invStream.bin, 'agent');
  assert.deepEqual(invStream.args, [
    '-p',
    '--trust',
    '--sandbox',
    'enabled',
    '--output-format',
    'stream-json',
    '--stream-partial-output',
    '--mode',
    'ask',
    '--model',
    'composer-2',
    '--',
    'Hello Cursor',
  ]);

  const invSync = buildInvocation('cursor', parsed, {
    model: 'grok',
    streaming: false,
    toolMode: 'safe-web',
  });
  assert.deepEqual(invSync.args, [
    '-p',
    '--trust',
    '--sandbox',
    'enabled',
    '--output-format',
    'json',
    '--mode',
    'ask',
    '--model',
    'grok',
    '--',
    'Hello Cursor',
  ]);

  // 3. NDJSON stream-json delta & full output parsing
  const deltaLine = JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Hello ' }] },
  });
  assert.equal(extractStreamDelta('cursor', deltaLine), 'Hello ');

  const ndjson = [
    JSON.stringify({ type: 'system', model: 'composer-2' }),
    deltaLine,
    JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Cursor!' }] },
    }),
    JSON.stringify({
      type: 'result',
      result: 'Hello Cursor!',
      usage: { input_tokens: 12, output_tokens: 4, cache_read_input_tokens: 3 },
      total_cost_usd: 0.001,
    }),
  ].join('\n');
  const out = parseOutput('cursor', ndjson);
  assert.equal(out.content, 'Hello Cursor!');
  assert.equal(out.model, 'composer-2');
  assert.equal(out.usage.prompt_tokens, 15);
  assert.equal(out.usage.completion_tokens, 4);
  assert.equal(out.telemetry.cacheReadTokens, 3);
  assert.equal(out.telemetry.costUsd, 0.001);

  // 3b. Cursor `--stream-partial-output` real NDJSON: skip final duplicate assistant summary (has session_id, no timestamp_ms)
  const partial1 = JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Hello' }] },
    session_id: 'ses-1',
    timestamp_ms: 1798408948830,
  });
  const partial2 = JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: ' world' }] },
    session_id: 'ses-1',
    timestamp_ms: 1798408948831,
  });
  const summaryDup = JSON.stringify({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Hello world' }] },
    session_id: 'ses-1',
  });
  assert.equal(extractStreamDelta('cursor', partial1), 'Hello');
  assert.equal(extractStreamDelta('cursor', partial2), ' world');
  assert.equal(extractStreamDelta('cursor', summaryDup), null);

  const camelUsageOut = parseOutput(
    'cursor',
    [
      partial1,
      partial2,
      summaryDup,
      JSON.stringify({
        type: 'result',
        result: 'Hello world',
        usage: { inputTokens: 100, outputTokens: 17, cacheReadTokens: 40, cacheWriteTokens: 0, reasoningTokens: 15 },
      }),
    ].join('\n'),
  );
  assert.equal(camelUsageOut.content, 'Hello world');
  assert.equal(camelUsageOut.usage.prompt_tokens, 140);
  assert.equal(camelUsageOut.usage.completion_tokens, 17);
  assert.equal(camelUsageOut.telemetry.cacheReadTokens, 40);
  assert.equal(camelUsageOut.telemetry.reasoningTokens, 15);

  // 4. --list-models parser (ANSI, spinner, auto skipped)
  const rawModels = [
    '\rLoading models...\rAvailable models',
    '',
    'auto - Auto',
    '\x1b[32mcomposer-2\x1b[0m - Composer 2  (default)',
    'grok - Grok',
    'sonnet-4.5 - Claude 4.5 Sonnet',
  ].join('\n');
  assert.deepEqual(parseCursorModelsOutput(rawModels), ['composer-2', 'grok', 'sonnet-4.5']);

  // 5. Live models discovery via /v1/cursor/models?live=1
  const handler = createGatewayHandler({
    detectFn: () => ({
      map: { cursor: true },
      details: {
        cursor: { id: 'cursor', bin: 'agent', installed: true, binPath: '/usr/local/bin/agent', supportsStreaming: true, supportsLiveModels: true },
      },
      checkedAt: '2026-12-27T00:00:00.000Z',
    }),
    liveCursorModelsFn: () => ['composer-2', 'grok'],
    statsLogPath: null,
    configPath: null,
    apiKey: '',
  });
  const res = await invokeHandler(handler, { method: 'GET', url: '/v1/cursor/models?live=1' });
  assert.equal(res.status, 200);
  const ids = res.json().data.map((m) => m.id);
  assert.ok(ids.includes('free:cursor'));
  assert.ok(ids.includes('cursor/composer-2'));
  assert.ok(ids.includes('cursor/grok'));
});
