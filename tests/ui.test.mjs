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
import {
  CLI_PROVIDERS,
  PROVIDER_IDS,
  getDefaultInstallHint,
  getProviderInstallCommands,
} from "../src/presets.mjs";
import { DICT, LANG_OPTIONS } from "../ui/i18n.mjs";
import { renderProvidersTab, isProviderDirty } from "../ui/renderProviders.mjs";
import { bindDashboardEvents } from "../ui/events.mjs";
import { renderSettingsTab } from "../ui/renderSettings.mjs";
import {
  getProviderWarmRemainingMs,
  isProviderWarm,
  getNextWarmExpiryDelayMs,
} from "../ui/store.mjs";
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

test('[GW-UNIT-22] OS-aware install commands, clean copyable syntax, and provider install tabs + copy buttons', () => {
  const esc = (s) => String(s ?? '');
  const ico = (name) => `<svg data-ico="${name}"></svg>`;

  for (const id of PROVIDER_IDS) {
    const spec = CLI_PROVIDERS[id];
    assert.ok(!spec.loginHint.includes('#'), `${id} loginHint must not contain inline # comment`);
    for (const platform of ['darwin', 'linux', 'win32']) {
      const cmds = getProviderInstallCommands(id, platform);
      assert.ok(cmds.length > 0, `${id} must have install commands for ${platform}`);
      for (const item of cmds) {
        assert.ok(item.id && item.label && item.cmd, `${id}/${platform} command entry must have id, label, cmd`);
        assert.ok(!item.cmd.includes('#'), `${id}/${platform}/${item.id} cmd must not contain inline # comment`);
      }
      if (platform === 'win32') {
        assert.ok(
          cmds.every((c) => !c.cmd.startsWith('brew ') && !c.cmd.includes('| bash')),
          `${id}/win32 must not suggest brew or bash pipe`,
        );
      }
    }
  }

  // macOS prefers brew where officially supported
  assert.equal(getProviderInstallCommands('kilo', 'darwin')[0].id, 'brew');
  assert.equal(getDefaultInstallHint('kilo', 'darwin'), 'brew install Kilo-Org/tap/kilo');
  assert.equal(getProviderInstallCommands('opencode', 'darwin')[0].id, 'brew');
  assert.equal(getProviderInstallCommands('claudecode', 'darwin')[0].id, 'brew');
  assert.equal(getProviderInstallCommands('codex', 'darwin')[0].id, 'brew');

  // Missing provider with multiple methods renders tabs + copy buttons
  const multiState = {
    lang: 'ru',
    selectedProvider: 'kilo',
    installMethodByProvider: {},
    copiedId: null,
    providers: [
      {
        id: 'kilo',
        label: 'Kilo Code',
        installed: false,
        bin: 'kilo',
        installHint: 'brew install Kilo-Org/tap/kilo',
        installCommands: getProviderInstallCommands('kilo', 'darwin'),
        loginHint: 'kilo auth login',
      },
    ],
    config: { providers: {} },
  };
  const defaultHtml = renderProvidersTab({ state: multiState, esc, ico });
  assert.ok(defaultHtml.includes('data-action="select-install-method"'));
  assert.ok(defaultHtml.includes('brew install Kilo-Org/tap/kilo'));
  assert.ok(defaultHtml.includes('data-action="copy-command"'));
  assert.ok(defaultHtml.includes('kilo auth login'));

  // Switching tab updates displayed & copyable command
  multiState.installMethodByProvider = { kilo: 'npm' };
  multiState.copiedId = 'npm install -g @kilocode/cli';
  const npmHtml = renderProvidersTab({ state: multiState, esc, ico });
  assert.ok(npmHtml.includes('npm install -g @kilocode/cli'));
  assert.ok(npmHtml.includes('prov-cmd-copy is-copied'));

  // Single-method provider hides method tabs but keeps copy button
  const singleState = {
    lang: 'ru',
    selectedProvider: 'kiro',
    installMethodByProvider: {},
    copiedId: null,
    providers: [
      {
        id: 'kiro',
        label: 'Kiro CLI',
        installed: false,
        bin: 'kiro-cli',
        installHint: 'curl -fsSL https://cli.kiro.dev/install | bash',
        installCommands: getProviderInstallCommands('kiro', 'darwin'),
        loginHint: 'kiro-cli login',
      },
    ],
    config: { providers: {} },
  };
  const singleHtml = renderProvidersTab({ state: singleState, esc, ico });
  assert.ok(!singleHtml.includes('data-action="select-install-method"'));
  assert.ok(singleHtml.includes('data-action="copy-command"'));
});

test('[GW-UNIT-25] Model picker: clicking search input inside modal does not trigger backdrop close', () => {
  const listeners = {};
  const root = {
    addEventListener(type, fn) {
      listeners[type] = fn;
    },
    querySelector() {
      return null;
    },
  };

  // Minimal DOM tree: backdrop[data-action=picker-close] > modalCard[data-stop-backdrop] > (searchInput, filterBtn)
  const backdrop = { tagName: 'DIV', dataset: { action: 'picker-close' }, contains: () => true };
  const searchInput = { tagName: 'INPUT', dataset: { field: 'pickerSearch' } };
  const filterBtn = { tagName: 'BUTTON', dataset: { action: 'picker-filter', provider: 'kilo' } };
  const modalCard = {
    tagName: 'DIV',
    dataset: { stopBackdrop: 'true' },
    contains(node) {
      return node === modalCard || node === searchInput || node === filterBtn;
    },
  };

  searchInput.closest = (sel) => {
    if (sel === '[data-stop-backdrop]') return modalCard;
    if (sel === '[data-action]') return backdrop;
    return null;
  };
  filterBtn.closest = (sel) => {
    if (sel === '[data-stop-backdrop]') return modalCard;
    if (sel === '[data-action]') return filterBtn;
    return null;
  };
  backdrop.closest = (sel) => (sel === '[data-action]' ? backdrop : null);

  const state = {
    openInfoId: null,
    picker: { mode: 'test', providerId: null, currentValue: 'auto', filterProvider: '', query: '', limits: {} },
  };
  let renders = 0;
  const prevDoc = globalThis.document;
  globalThis.document = { addEventListener() {} };

  try {
    bindDashboardEvents({
      root,
      state,
      api: {},
      render: () => {
        renders += 1;
      },
      copyText: () => {},
      sendTestMessage: () => {},
      guardUnsavedChanges: (fn) => fn(),
    });

    // 1. Click provider chip -> filters provider and keeps picker open
    listeners.click({ target: filterBtn });
    assert.ok(state.picker);
    assert.equal(state.picker.filterProvider, 'kilo');
    assert.equal(renders, 1);

    // 2. Click search input inside modal -> must NOT close picker
    listeners.click({ target: searchInput });
    assert.ok(state.picker);
    assert.equal(state.picker.filterProvider, 'kilo');
    assert.equal(renders, 1);

    // 3. Click backdrop outside modalCard -> closes picker
    listeners.click({ target: backdrop });
    assert.equal(state.picker, null);
    assert.equal(renders, 2);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('[GW-UNIT-26] Warm provider dot timing & 2-column Settings sections across all 9 languages', () => {
  const esc = (s) => String(s ?? '');
  const ico = (name) => `<svg data-ico="${name}"></svg>`;
  const t0 = 1_700_000_000_000;

  // 1. Warm remaining TTL calculation without polling providers
  const warmState = {
    lang: 'ru',
    selectedProvider: 'opencode',
    warmPoolSyncedAt: t0,
    warmPool: {
      enabled: true,
      ttlMs: 300_000,
      active: [
        { provider: 'opencode', ready: true, idleMs: 60_000, ttlMs: 300_000 },
        { provider: 'codex', ready: false, idleMs: 10_000, ttlMs: 300_000 },
      ],
    },
    providers: [
      { id: 'opencode', label: 'OpenCode', installed: true },
      { id: 'codex', label: 'Codex', installed: true },
    ],
    config: { warmPool: { enabled: true, ttlMs: 300_000 }, providers: {} },
  };

  assert.equal(getProviderWarmRemainingMs(warmState, 'opencode', t0), 240_000);
  assert.equal(isProviderWarm(warmState, 'opencode', t0 + 100_000), true);
  assert.equal(isProviderWarm(warmState, 'opencode', t0 + 240_000), false);
  assert.equal(isProviderWarm(warmState, 'codex', t0), false);
  assert.equal(getNextWarmExpiryDelayMs(warmState, t0), 240_120);
  assert.equal(getNextWarmExpiryDelayMs(warmState, t0 + 250_000), null);

  // 2. renderProvidersTab highlights warm provider with .prov-dot.is-warm and reverts when expired
  const liveWarmHtml = renderProvidersTab({
    state: { ...warmState, warmPoolSyncedAt: Date.now() },
    esc,
    ico,
  });
  assert.ok(liveWarmHtml.includes('prov-dot is-warm'));

  const expiredWarmHtml = renderProvidersTab({
    state: { ...warmState, warmPoolSyncedAt: Date.now() - 400_000 },
    esc,
    ico,
  });
  assert.ok(!expiredWarmHtml.includes('prov-dot is-warm'));
  assert.ok(expiredWarmHtml.includes('prov-dot is-on'));

  // 3. Two-column Settings renders sidebar + 4 distinct sections
  const baseSettings = {
    lang: 'ru',
    paused: false,
    autostart: { supported: true, enabled: true },
    providers: [{ id: 'opencode', label: 'OpenCode', installed: true }],
    config: { fallback: { enabled: false, chain: ['', '', ''] }, warmPool: { enabled: false, ttlMs: 300_000 } },
    network: { pendingOrigins: [{ origin: 'http://192.168.1.5:3000', ip: '192.168.1.5', count: 1 }] },
  };

  const ifaceHtml = renderSettingsTab({ state: { ...baseSettings, settingsSection: 'interface' }, esc, ico });
  assert.ok(ifaceHtml.includes('split-sidebar'));
  assert.ok(ifaceHtml.includes('data-field="langSelect"'));
  assert.ok(ifaceHtml.includes('settings-pending-count'));

  const provHtml = renderSettingsTab({ state: { ...baseSettings, settingsSection: 'providers' }, esc, ico });
  assert.ok(provHtml.includes('data-action="toggle-fallback"'));
  assert.ok(provHtml.includes('data-action="toggle-warm-pool"'));

  const secHtml = renderSettingsTab({ state: { ...baseSettings, settingsSection: 'security' }, esc, ico });
  assert.ok(secHtml.includes('data-field="apiKeyInput"'));
  assert.ok(secHtml.includes('data-action="toggle-allow-lan"'));
  assert.ok(secHtml.includes('data-field="corsOriginInput"'));

  const ctrlHtml = renderSettingsTab({ state: { ...baseSettings, settingsSection: 'control' }, esc, ico });
  assert.ok(ctrlHtml.includes('data-action="toggle-autostart"'));
  assert.ok(ctrlHtml.includes('data-action="toggle-accept-requests"'));
  assert.ok(ctrlHtml.includes('data-action="restart"'));

  // 4. All 9 languages contain new i18n keys
  const newKeys = [
    'providerWarmTitle',
    'settingsGroupInterface',
    'settingsGroupProviders',
    'settingsGroupSecurity',
    'settingsGroupControl',
  ];
  for (const { code } of LANG_OPTIONS) {
    for (const key of newKeys) {
      assert.ok(DICT[code]?.[key], `Missing i18n key ${key} for ${code}`);
    }
  }
});

test('[GW-UNIT-24] header and settings API key copy actions copy saved state.apiKey', () => {
  const listeners = new Map();
  const root = {
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    querySelector() {
      return null;
    },
  };
  const copied = [];
  const state = {
    apiKey: 'gw-header-copy-test-key-0123456789',
    apiKeyDraft: null,
    apiKeyFromEnv: false,
    config: { apiKey: '' },
    openInfoId: null,
  };
  const prevDocument = globalThis.document;
  globalThis.document = { addEventListener() {} };
  try {
    bindDashboardEvents({
      root,
      state,
      api: {},
      render() {},
      copyText(val) {
        copied.push(val);
      },
      sendTestMessage() {},
      guardUnsavedChanges(fn) {
        fn();
      },
    });
  } finally {
    globalThis.document = prevDocument;
  }

  const click = listeners.get('click');
  const makeTarget = (action) => ({
    closest(sel) {
      if (sel === '[data-action]') return { tagName: 'BUTTON', dataset: { action } };
      return null;
    },
  });

  click({ target: makeTarget('copy-header-api-key') });
  click({ target: makeTarget('copy-api-key') });
  assert.deepEqual(copied, [
    'gw-header-copy-test-key-0123456789',
    'gw-header-copy-test-key-0123456789',
  ]);
});
