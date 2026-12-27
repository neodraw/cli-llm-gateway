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

test('[GW-UNIT-21] UI redesign helpers: apikey-fan grouping, model picker data, provider dirty state, monochrome stats', () => {
  const esc = (s) => String(s ?? '');
  const ico = (name) => `<svg data-ico="${name}"></svg>`;

  // 1. apikey-fan-* subgroups merge into single apikey-fan group
  assert.deepEqual(getOpenCodeSubgroup('opencode/apikey-fan-1/gpt-5'), { id: 'apikey-fan', label: 'apikey-fan' });
  assert.deepEqual(getOpenCodeSubgroup('opencode/apikey-fan-eu/claude'), { id: 'apikey-fan', label: 'apikey-fan' });
  assert.deepEqual(getOpenCodeSubgroup('opencode/openrouter/z-ai/glm-5'), { id: 'openrouter', label: 'openrouter' });

  // 2. Model picker builds recommended, grouped models, and custom ID option
  const pickerState = {
    providers: [
      { id: 'opencode', label: 'OpenCode', installed: true },
      { id: 'claudecode', label: 'Claude Code', installed: true },
    ],
    presets: [{ id: 'free:opencode', provider: 'opencode', model: 'opencode/flint-v1.1-free' }],
    liveModels: [
      { id: 'opencode/apikey-fan-a/m1', owned_by: 'opencode', source: 'live' },
      { id: 'opencode/apikey-fan-b/m2', owned_by: 'opencode', source: 'live' },
    ],
    config: { providers: {} },
  };
  const pickerAll = buildModelPickerData({ state: pickerState, mode: 'test', query: '' });
  assert.equal(pickerAll.recommended.length, 1);
  assert.equal(pickerAll.groups.length, 1);
  assert.equal(pickerAll.groups[0].id, 'apikey-fan');
  assert.equal(pickerAll.groups[0].items.length, 2);

  const pickerCustom = buildModelPickerData({ state: pickerState, mode: 'test', query: 'claude/custom-id' });
  assert.equal(pickerCustom.customValue, 'claude/custom-id');

  // 3. Provider dirty state & collapsed missing providers row
  const provState = {
    lang: 'ru',
    selectedProvider: 'opencode',
    showMissingProviders: false,
    providerDrafts: {},
    savingProvider: null,
    providers: [
      { id: 'opencode', label: 'OpenCode', installed: true, supportsStreaming: true },
      { id: 'kiro', label: 'Kiro CLI', installed: false, bin: 'kiro-cli', installHint: 'brew install kiro' },
    ],
    config: { providers: { opencode: { defaultModel: '', defaultReasoning: '', forceModel: false, toolMode: 'pure', allowUserConfigs: false, streaming: true, systemPrompt: '' } } },
  };
  assert.equal(isProviderDirty(provState, 'opencode'), false);
  const cleanHtml = renderProvidersTab({ state: provState, esc, ico });
  assert.ok(cleanHtml.includes('Kiro CLI'));
  assert.ok(cleanHtml.includes('prov-dot is-on'));
  assert.ok(cleanHtml.includes('prov-dot is-missing'));
  assert.ok(cleanHtml.includes('data-action="toggle-provider-enabled"'));
  assert.ok(cleanHtml.includes('data-action="save-provider"'));
  assert.ok(cleanHtml.includes('disabled'));

  provState.providerDrafts.opencode = { defaultModel: 'opencode/flint-v1.1-free' };
  assert.equal(isProviderDirty(provState, 'opencode'), true);

  // 4. Stats screen renders monochrome table from real /v1/stats `providers` key & does not color zero errors
  const statsHtml = renderStatsTab({
    state: {
      lang: 'ru',
      statsMetric: 'requests',
      statsSelectedDate: null,
      providers: [{ id: 'opencode', label: 'OpenCode', installed: true }],
      stats: {
        totals: { requests: 12, totalTokens: 5400, avgMs: 1200, rateLimits429: 0, cacheReadTokens: 0, reasoningTokens: 0, savedUsd: 0 },
        daily: [{ date: '2026-12-27', requests: 12, tokens: 5400, byProvider: { opencode: 12 }, tokensByProvider: { opencode: 5400 } }],
        providers: { opencode: { requests: 12, totalTokens: 5400, errors: 0 } },
      },
    },
    esc,
  });
  assert.ok(!statsHtml.includes('is-warn'));
  assert.ok(statsHtml.includes('is-zero-err'));
  assert.ok(statsHtml.includes('<table class="stats-table">'));
  assert.ok(statsHtml.includes('OpenCode'));
});
