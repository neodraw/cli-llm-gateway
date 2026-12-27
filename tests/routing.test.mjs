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

test('[GW-UNIT-08] buildPresetsList and buildOpenAiModelsList filter by availability', () => {
  const presets = buildPresetsList({ availableProviders: { mistral: true }, onlyAvailable: true });
  assert.deepEqual(presets.map((p) => p.id), ['free:mistral']);

  const models = buildOpenAiModelsList({ availableProviders: { mistral: true }, filterProvider: 'mistral' });
  assert.ok(models.data.some((m) => m.id === 'free:mistral'));
  assert.ok(models.data.some((m) => m.id === 'mistral:default'));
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
    settingsSection: 'providers',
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
  assert.ok(testHtml.includes('data-action="open-model-picker"'));
  assert.ok(testHtml.includes('data-value="mistral/devstral-2"'));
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
    imagePaths: ['/tmp/img-0.png'],
  });
  assert.deepEqual(ocInv.args, [
    'run',
    '--format',
    'json',
    '--model',
    'opencode/muse-ember-1.1-free',
    '--variant',
    'low',
    '--file',
    '/tmp/img-0.png',
    '--',
    'Hi',
  ]);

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
  assert.deepEqual(codexInv.args.slice(codexInv.args.indexOf('--effort'), codexInv.args.indexOf('--effort') + 2), [
    '--effort',
    'xhigh',
  ]);

  const codexOffInv = buildInvocation('codex', dummyParsed, { model: 'gpt-6-luna', reasoningEffort: 'off' });
  assert.deepEqual(codexOffInv.args.slice(codexOffInv.args.indexOf('--effort'), codexOffInv.args.indexOf('--effort') + 2), [
    '--effort',
    'none',
  ]);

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

test('[GW-UNIT-22] Selective provider disable (enabled: false) skips provider in routing, fallback, and /v1/models', async () => {
  const calls = [];
  const handler = createGatewayHandler({
    detectFn: () => ({
      map: { opencode: true, mistral: true },
      details: {
        opencode: { id: 'opencode', bin: 'opencode', installed: true, binPath: '/usr/local/bin/opencode' },
        mistral: { id: 'mistral', bin: 'vibe', installed: true, binPath: '/usr/local/bin/vibe' },
      },
      checkedAt: '2026-12-27T00:00:00.000Z',
    }),
    runCliFn: async (opts) => {
      calls.push(opts.provider);
      return { content: `ok from ${opts.provider}`, model: opts.model || 'default', usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 } };
    },
    statsLogPath: null,
    configPath: null,
    apiKey: '',
  });

  // Disable opencode via /v1/config (fallback off)
  const cfgRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { providers: { opencode: { enabled: false } }, fallback: { enabled: false, chain: ['opencode', 'mistral', ''] } },
  });
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.json().config.providers.opencode.enabled, false);

  // /v1/models excludes disabled opencode
  const modelsRes = await invokeHandler(handler, { method: 'GET', url: '/v1/models' });
  assert.ok(!modelsRes.json().data.some((m) => m.owned_by === 'opencode'));
  assert.ok(modelsRes.json().data.some((m) => m.owned_by === 'mistral'));

  // Explicit request to disabled opencode returns 503 disabled when fallback is off
  const explicitRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'opencode/flint-v1.1-free', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(explicitRes.status, 503);
  assert.ok(explicitRes.json().error.message.includes('disabled'));

  // auto skips disabled opencode and routes to mistral
  const autoRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(autoRes.status, 200);
  assert.deepEqual(calls, ['mistral']);

  // With fallback enabled, disabled opencode is skipped in failover chain and falls back to mistral
  await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/config',
    body: { fallback: { enabled: true, chain: ['opencode', 'mistral', ''] } },
  });
  const fbRes = await invokeHandler(handler, {
    method: 'POST',
    url: '/v1/chat/completions',
    body: { model: 'opencode/flint-v1.1-free', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(fbRes.status, 200);
  assert.deepEqual(calls, ['mistral', 'mistral']);
});
