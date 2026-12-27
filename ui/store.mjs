// Dashboard state store, localStorage persistence, helpers, and unsaved-changes guard.

import { LANG_OPTIONS, detectBrowserLang, t } from './i18n.mjs';
import { getProviderDraft, isProviderDirty } from './renderProviders.mjs';

export const UI_STORE_KEY = 'cli_llm_gateway_ui_v1';
export const API_KEY_STORE_KEY = 'cli_llm_gateway_api_key_v1';
export const VALID_TABS = ['providers', 'models', 'test', 'stats', 'settings'];
export const VALID_SETTINGS_SECTIONS = ['interface', 'providers', 'security', 'control'];

export function loadStoredApiKey() {
  try {
    return String(localStorage.getItem(API_KEY_STORE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function saveStoredApiKey(key) {
  try {
    const clean = String(key || '').trim();
    if (clean) localStorage.setItem(API_KEY_STORE_KEY, clean);
    else localStorage.removeItem(API_KEY_STORE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function loadUiState() {
  const defaults = {
    tab: 'providers',
    lang: detectBrowserLang(),
    selectedProvider: null,
    selectedModelSource: null,
    settingsSection: 'interface',
    testModel: 'auto',
    testCustomModel: '',
    testReasoning: '',
  };
  try {
    const raw = localStorage.getItem(UI_STORE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const validLang = LANG_OPTIONS.some((o) => o.code === parsed.lang) ? parsed.lang : detectBrowserLang();
    const tab = VALID_TABS.includes(parsed.tab) ? parsed.tab : 'providers';
    const settingsSection = VALID_SETTINGS_SECTIONS.includes(parsed.settingsSection)
      ? parsed.settingsSection
      : 'interface';
    const selectedProvider =
      typeof parsed.selectedProvider === 'string'
        ? parsed.selectedProvider
        : typeof parsed.expandedProvider === 'string'
          ? parsed.expandedProvider
          : null;
    return {
      tab,
      lang: validLang,
      selectedProvider,
      selectedModelSource: typeof parsed.selectedModelSource === 'string' ? parsed.selectedModelSource : null,
      settingsSection,
      testModel: typeof parsed.testModel === 'string' && parsed.testModel.trim() ? parsed.testModel : 'auto',
      testCustomModel: typeof parsed.testCustomModel === 'string' ? parsed.testCustomModel : '',
      testReasoning: typeof parsed.testReasoning === 'string' ? parsed.testReasoning : '',
    };
  } catch {
    return defaults;
  }
}

export function saveUiState(patch) {
  try {
    localStorage.setItem(UI_STORE_KEY, JSON.stringify({ ...loadUiState(), ...patch }));
  } catch {
    // ignore storage errors
  }
}

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function ico(name, size = 16) {
  return `<svg width="${size}" height="${size}" aria-hidden="true"><use href="#ico-${name}"/></svg>`;
}

export function generateGatewayApiKey() {
  const bytes = new Uint8Array(18);
  if (window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `gw-${hex}`;
}

export function createInitialState() {
  const persisted = loadUiState();
  return {
    tab: persisted.tab,
    lang: persisted.lang,
    selectedProvider: persisted.selectedProvider,
    expandedProvider: persisted.selectedProvider,
    mobileProviderDetail: false,
    settingsSection: persisted.settingsSection,
    mobileSettingsDetail: false,
    warmPool: null,
    warmPoolSyncedAt: 0,
    warmExpiryTimer: null,
    showMissingProviders: false,
    installMethodByProvider: {},
    providerDrafts: {},
    selectedModelSource: persisted.selectedModelSource,
    modelsRenderLimit: {},
    expandedModelGroups: new Set(),
    expandedModelSubgroups: new Set(),
    lastRenderedView: persisted.tab,
    online: true,
    paused: false,
    refreshing: false,
    fetchingModelsProvider: null,
    autostart: { supported: false, enabled: false },
    autostartBusy: false,
    searchQuery: '',
    copiedId: null,
    savingProvider: null,
    savingApiKey: false,
    apiKey: loadStoredApiKey(),
    apiKeyDraft: null,
    apiKeyFromEnv: false,
    authLocked: false,
    providers: [],
    presets: [],
    liveModels: [],
    config: { lang: persisted.lang, providers: {}, fallback: { enabled: false, chain: ['', '', ''] } },
    stats: null,
    statsMetric: 'requests',
    statsSelectedDate: null,
    testModel: persisted.testModel,
    testCustomModel: persisted.testCustomModel,
    testReasoning: persisted.testReasoning,
    testMessages: [],
    testInput: '',
    testAttachment: null,
    testSending: false,
    testAbort: null,
    openInfoId: null,
    picker: null,
    confirmDialog: null,
    toastText: '',
    toastError: false,
    toastTimer: null,
  };
}

export function getActiveProviderId(state) {
  const providers = Array.isArray(state.providers) ? state.providers : [];
  const installed = providers.filter((p) => p.installed);
  const missing = providers.filter((p) => !p.installed);
  const req = state.selectedProvider || state.expandedProvider;
  const found = providers.find((p) => p.id === req) || installed[0] || missing[0] || null;
  return found?.id || null;
}

export function updateProviderDraft(state, providerId, patch) {
  const current = getProviderDraft(state, providerId);
  state.providerDrafts[providerId] = { ...current, ...patch };
}

export function getProviderWarmRemainingMs(state, providerId, now = Date.now()) {
  if (!providerId || !state?.warmPool) return 0;
  if (state.config?.warmPool && state.config.warmPool.enabled === false) return 0;
  const active = Array.isArray(state.warmPool.active) ? state.warmPool.active : [];
  const entry = active.find((a) => a && a.provider === providerId && a.ready !== false);
  if (!entry) return 0;
  const ttlMs = Number(entry.ttlMs) || Number(state.warmPool.ttlMs) || 0;
  if (ttlMs <= 0) return 0;
  const idleMs = Math.max(0, Number(entry.idleMs) || 0);
  const syncedAt = Number(state.warmPoolSyncedAt) || now;
  const elapsedSinceSync = Math.max(0, now - syncedAt);
  return Math.max(0, ttlMs - idleMs - elapsedSinceSync);
}

export function isProviderWarm(state, providerId, now = Date.now()) {
  return getProviderWarmRemainingMs(state, providerId, now) > 0;
}

export function getNextWarmExpiryDelayMs(state, now = Date.now()) {
  const active = Array.isArray(state?.warmPool?.active) ? state.warmPool.active : [];
  let minMs = Infinity;
  for (const entry of active) {
    if (!entry?.provider) continue;
    const rem = getProviderWarmRemainingMs(state, entry.provider, now);
    if (rem > 0 && rem < minMs) minMs = rem;
  }
  return Number.isFinite(minMs) ? minMs + 120 : null;
}

export function createGuardUnsavedChanges(state, render) {
  return function guardUnsavedChanges(nextAction) {
    const activeId = getActiveProviderId(state);
    if (state.tab === 'providers' && activeId && isProviderDirty(state, activeId)) {
      state.confirmDialog = {
        title: t(state.lang, 'confirmLeaveTitle'),
        message: t(state.lang, 'confirmLeaveText'),
        cancelLabel: t(state.lang, 'confirmStayBtn'),
        confirmLabel: t(state.lang, 'confirmDiscardBtn'),
        onConfirm: () => {
          delete state.providerDrafts[activeId];
          state.confirmDialog = null;
          nextAction();
        },
      };
      render();
      return;
    }
    nextAction();
  };
}
