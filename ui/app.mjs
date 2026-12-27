// Dashboard coordinator: state, rendering shell, and DOM event delegation.

import { LANG_OPTIONS, detectBrowserLang, t } from './i18n.mjs';
import { renderProvidersTab } from './renderProviders.mjs';
import { renderModelsTab } from './renderModels.mjs';
import { renderTestTab } from './renderTest.mjs';
import { renderStatsTab } from './renderStats.mjs';
import { renderSettingsTab } from './renderSettings.mjs';
import {
  buildCopyableModelsByProvider,
  buildTestBaseModelGroups,
  getProviderModelOptions,
} from './modelCatalog.mjs';
import { createGatewayApi } from './api.mjs';
import { createTestChatRunner } from './testChat.mjs';

const UI_STORE_KEY = 'cli_llm_gateway_ui_v1';
const API_KEY_STORE_KEY = 'cli_llm_gateway_api_key_v1';
const HEALTH_POLL_MS = 15_000;

function loadStoredApiKey() {
  try {
    return String(localStorage.getItem(API_KEY_STORE_KEY) || '').trim();
  } catch {
    return '';
  }
}

function saveStoredApiKey(key) {
  try {
    const clean = String(key || '').trim();
    if (clean) localStorage.setItem(API_KEY_STORE_KEY, clean);
    else localStorage.removeItem(API_KEY_STORE_KEY);
  } catch {
    // ignore storage errors
  }
}

function loadUiState() {
  const defaults = {
    tab: 'providers',
    lang: detectBrowserLang(),
    expandedProvider: null,
    testModel: 'auto',
    testCustomModel: '',
    testReasoning: '',
  };
  try {
    const raw = localStorage.getItem(UI_STORE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const validLang = LANG_OPTIONS.some((o) => o.code === parsed.lang) ? parsed.lang : detectBrowserLang();
    return {
      tab: ['providers', 'models', 'test', 'stats', 'settings'].includes(parsed.tab) ? parsed.tab : 'providers',
      lang: validLang,
      expandedProvider: typeof parsed.expandedProvider === 'string' ? parsed.expandedProvider : null,
      testModel: typeof parsed.testModel === 'string' && parsed.testModel.trim() ? parsed.testModel : 'auto',
      testCustomModel: typeof parsed.testCustomModel === 'string' ? parsed.testCustomModel : '',
      testReasoning: typeof parsed.testReasoning === 'string' ? parsed.testReasoning : '',
    };
  } catch {
    return defaults;
  }
}

function saveUiState(patch) {
  try {
    localStorage.setItem(UI_STORE_KEY, JSON.stringify({ ...loadUiState(), ...patch }));
  } catch {
    // ignore storage errors
  }
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function ico(name, size = 16) {
  return `<svg width="${size}" height="${size}" aria-hidden="true"><use href="#ico-${name}"/></svg>`;
}

function generateGatewayApiKey() {
  const bytes = new Uint8Array(18);
  if (window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `gw-${hex}`;
}

const persisted = loadUiState();
const state = {
  tab: persisted.tab,
  lang: persisted.lang,
  expandedProvider: persisted.expandedProvider,
  expandedModelGroups: new Set(),
  expandedModelSubgroups: new Set(),
  lastRenderedTab: persisted.tab,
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
  apiKeyFromEnv: false,
  authLocked: false,
  providers: [],
  presets: [],
  liveModels: [],
  config: { lang: persisted.lang, providers: {}, fallback: { enabled: false, chain: ['', '', ''] } },
  stats: null,
  statsMetric: 'requests',
  testModel: persisted.testModel,
  testCustomModel: persisted.testCustomModel,
  testReasoning: persisted.testReasoning,
  testMessages: [],
  testInput: '',
  testAttachment: null,
  testSending: false,
  testAbort: null,
  toastText: '',
  toastError: false,
  toastTimer: null,
};

const root = document.getElementById('app');

function showToast(text, isError = false) {
  state.toastText = text;
  state.toastError = isError;
  clearTimeout(state.toastTimer);
  const el = root.querySelector('.toast');
  if (el) {
    el.textContent = text;
    el.classList.toggle('is-error', isError);
    el.classList.add('is-open');
  }
  state.toastTimer = setTimeout(() => {
    state.toastText = '';
    root.querySelector('.toast')?.classList.remove('is-open');
  }, 1800);
}

async function copyModelId(modelId) {
  try {
    await navigator.clipboard.writeText(modelId);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = modelId;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  state.copiedId = modelId;
  render();
  showToast(t(state.lang, 'copiedToast'));
  setTimeout(() => {
    if (state.copiedId === modelId) {
      state.copiedId = null;
      render();
    }
  }, 1500);
}

function render() {
  document.documentElement.lang = state.lang;
  const endpointUrl = `${window.location.origin || 'http://127.0.0.1:11435'}/v1`;
  const endpointCopied = state.copiedId === endpointUrl;
  const healthClass = !state.online ? 'is-offline' : state.paused ? 'is-paused' : '';
  const healthTitle = !state.online
    ? t(state.lang, 'statusOffline')
    : state.paused
      ? t(state.lang, 'statusPaused')
      : t(state.lang, 'statusOnline');

  const bodyHtml = state.authLocked
    ? `
      <div class="auth-lock-card">
        <div class="auth-lock-ico">${ico('lock', 22)}</div>
        <div class="auth-lock-title">${esc(t(state.lang, 'authUnlockTitle'))}</div>
        <div class="auth-lock-hint">${esc(t(state.lang, 'authUnlockHint'))}</div>
        <div class="auth-lock-row">
          <input
            class="input"
            type="password"
            autocomplete="off"
            data-field="authUnlockInput"
            placeholder="gw-..."
          />
          <button class="btn-primary" type="button" data-action="auth-unlock">
            ${esc(t(state.lang, 'authUnlockBtn'))}
          </button>
        </div>
      </div>
    `
    : state.tab === 'providers'
      ? renderProvidersTab({
          state,
          esc,
          ico,
          getProviderModelOptions: (id) => getProviderModelOptions(state, id),
        })
      : state.tab === 'models'
        ? renderModelsTab({ state, esc, ico, groups: buildCopyableModelsByProvider(state) })
        : state.tab === 'test'
          ? renderTestTab({ state, esc, ico, baseModelGroups: buildTestBaseModelGroups(state) })
          : state.tab === 'settings'
            ? renderSettingsTab({ state, esc, ico })
            : renderStatsTab({ state, esc });

  const activeEl = document.activeElement;
  const keepSearchFocus = activeEl?.dataset?.field === 'modelSearch';
  const selStart = keepSearchFocus ? activeEl.selectionStart : null;
  const sameTab = state.lastRenderedTab === state.tab;
  const prevBodyScroll = sameTab ? root.querySelector('.win-body')?.scrollTop || 0 : 0;
  const prevTestLogScroll = sameTab ? root.querySelector('[data-role="test-log"]')?.scrollTop || 0 : 0;
  state.lastRenderedTab = state.tab;

  root.innerHTML = `
    <header class="win-header">
      <div class="win-brand">
        <div class="win-title">
          <span class="win-title-ico" aria-hidden="true">${ico('bot', 18)}</span>
          <span>${esc(t(state.lang, 'title'))}</span>
          <a
            class="win-github-link"
            href="https://github.com"
            target="_blank"
            rel="noopener noreferrer"
            title="GitHub"
            aria-label="GitHub"
          >${ico('github', 14)}</a>
        </div>
        <button
          class="win-endpoint ${endpointCopied ? 'is-copied' : ''}"
          type="button"
          data-action="copy-endpoint"
          data-url="${esc(endpointUrl)}"
          title="${esc(t(state.lang, 'copyEndpointTitle'))}"
        >
          <span class="health-dot ${healthClass}" title="${esc(healthTitle)}"></span>
          <span class="win-endpoint-url">${esc(endpointUrl)}</span>
          <span class="win-endpoint-ico">${ico(endpointCopied ? 'check' : 'copy', 12)}</span>
        </button>
      </div>
      <div class="win-actions">
        <button
          class="icon-btn ${state.refreshing ? 'is-spinning' : ''}"
          type="button"
          data-action="refresh"
          title="${esc(t(state.lang, 'refreshTitle'))}"
          aria-label="${esc(t(state.lang, 'refreshTitle'))}"
        >
          ${ico('refresh', 15)}
        </button>
      </div>
    </header>

    <nav class="tabs" role="tablist">
      <button class="tab-btn ${state.tab === 'providers' ? 'is-active' : ''}" type="button" role="tab" data-action="tab" data-tab="providers">${esc(t(state.lang, 'tabProviders'))}</button>
      <button class="tab-btn ${state.tab === 'models' ? 'is-active' : ''}" type="button" role="tab" data-action="tab" data-tab="models">${esc(t(state.lang, 'tabModels'))}</button>
      <button class="tab-btn ${state.tab === 'test' ? 'is-active' : ''}" type="button" role="tab" data-action="tab" data-tab="test">${esc(t(state.lang, 'tabTest'))}</button>
      <button class="tab-btn ${state.tab === 'stats' ? 'is-active' : ''}" type="button" role="tab" data-action="tab" data-tab="stats">${esc(t(state.lang, 'tabStats'))}</button>
      <button class="tab-btn ${state.tab === 'settings' ? 'is-active' : ''}" type="button" role="tab" data-action="tab" data-tab="settings">${esc(t(state.lang, 'tabSettings'))}</button>
    </nav>

    <div class="win-body ${state.tab === 'test' ? 'is-test' : ''}">${bodyHtml}</div>
    <div class="toast ${state.toastText ? 'is-open' : ''} ${state.toastError ? 'is-error' : ''}" role="status">${esc(state.toastText)}</div>
  `;

  if (sameTab && prevBodyScroll > 0) {
    const bodyEl = root.querySelector('.win-body');
    if (bodyEl) bodyEl.scrollTop = prevBodyScroll;
  }
  if (sameTab && prevTestLogScroll > 0) {
    const logEl = root.querySelector('[data-role="test-log"]');
    if (logEl) logEl.scrollTop = prevTestLogScroll;
  }

  if (keepSearchFocus) {
    const input = root.querySelector('[data-field="modelSearch"]');
    if (input) {
      input.focus();
      if (typeof selStart === 'number') input.setSelectionRange(selStart, selStart);
    }
  }
}

const api = createGatewayApi({
  state,
  render,
  showToast,
  saveUiState,
  saveStoredApiKey,
  uiStoreKey: UI_STORE_KEY,
});
const { sendTestMessage } = createTestChatRunner({
  state,
  root,
  apiFetch: api.apiFetch,
  render,
});

function collectProviderDraft(providerId) {
  const row = root.querySelector(`.prov-row[data-provider="${providerId}"]`);
  if (!row) return null;
  const streamEl = row.querySelector('[data-field="streaming"]');
  return {
    defaultModel: String(row.querySelector('[data-field="defaultModelInput"]')?.value || '').trim(),
    defaultReasoning: String(row.querySelector('[data-field="defaultReasoning"]')?.value || '').trim(),
    forceModel: Boolean(row.querySelector('[data-field="forceModel"]')?.checked),
    toolMode: String(row.querySelector('[data-field="toolMode"]')?.value || 'pure').trim(),
    allowUserConfigs: Boolean(row.querySelector('[data-field="allowUserConfigs"]')?.checked),
    streaming: streamEl ? Boolean(streamEl.checked) : true,
    systemPrompt: String(row.querySelector('[data-field="systemPrompt"]')?.value || '').trim(),
  };
}

root.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn || btn.tagName === 'INPUT') return;
  const action = btn.dataset.action;

  if (action === 'refresh') return api.fetchAll({ refresh: true });
  if (action === 'pause') return api.togglePause();
  if (action === 'restart') return api.triggerRestart();
  if (action === 'tab') {
    state.tab = btn.dataset.tab;
    saveUiState({ tab: state.tab });
    return render();
  }
  if (action === 'toggle-provider') {
    const id = btn.dataset.id;
    state.expandedProvider = state.expandedProvider === id ? null : id;
    saveUiState({ expandedProvider: state.expandedProvider });
    return render();
  }
  if (action === 'save-provider') {
    const draft = collectProviderDraft(btn.dataset.id);
    if (draft) api.saveProviderConfig(btn.dataset.id, draft);
    return;
  }
  if (action === 'toggle-model-group') {
    const id = btn.dataset.id;
    if (state.expandedModelGroups.has(id)) state.expandedModelGroups.delete(id);
    else state.expandedModelGroups.add(id);
    return render();
  }
  if (action === 'toggle-model-subgroup') {
    const key = btn.dataset.key;
    if (state.expandedModelSubgroups.has(key)) state.expandedModelSubgroups.delete(key);
    else state.expandedModelSubgroups.add(key);
    return render();
  }
  if (action === 'fetch-provider-models') {
    return api.fetchProviderLiveModels(btn.dataset.id);
  }
  if (action === 'test-send') return sendTestMessage();
  if (action === 'test-stop') {
    state.testAbort?.abort();
    return;
  }
  if (action === 'test-clear') {
    state.testMessages = [];
    return render();
  }
  if (action === 'test-remove-file') {
    state.testAttachment = null;
    return render();
  }
  if (action === 'stats-metric') {
    state.statsMetric = btn.dataset.metric === 'tokens' ? 'tokens' : 'requests';
    return render();
  }
  if (action === 'copy-endpoint') return copyModelId(btn.dataset.url);
  if (action === 'copy-model') return copyModelId(btn.dataset.id);
  if (action === 'generate-api-key') {
    const input = root.querySelector('[data-field="apiKeyInput"]');
    if (input) input.value = generateGatewayApiKey();
    return;
  }
  if (action === 'copy-api-key') {
    const val = String(root.querySelector('[data-field="apiKeyInput"]')?.value || '').trim();
    if (val) copyModelId(val);
    return;
  }
  if (action === 'save-api-key') {
    const val = String(root.querySelector('[data-field="apiKeyInput"]')?.value || '').trim();
    return api.saveApiKey(val);
  }
  if (action === 'auth-unlock') {
    const val = String(root.querySelector('[data-field="authUnlockInput"]')?.value || '').trim();
    return api.unlockDashboardWithKey(val);
  }
});

root.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.field === 'langSelect') {
    api.setLang(el.value);
    return;
  }
  if (el.dataset.field === 'testPresetSelect') {
    if (el.value) {
      state.testModel = el.value;
      state.testCustomModel = '';
      saveUiState({ testModel: state.testModel, testCustomModel: '' });
      const input = root.querySelector('[data-field="testModelInput"]');
      if (input) input.value = '';
    }
    return;
  }
  if (el.dataset.field === 'testReasoningSelect') {
    state.testReasoning = el.value;
    saveUiState({ testReasoning: state.testReasoning });
    return;
  }
  if (el.dataset.field === 'testFile') {
    const file = el.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      state.testAttachment = { name: file.name, dataUrl: String(reader.result || '') };
      render();
    };
    reader.readAsDataURL(file);
    return;
  }
  if (el.dataset.action === 'toggle-autostart') {
    api.toggleAutostart(Boolean(el.checked));
    return;
  }
  if (el.dataset.action === 'toggle-fallback') {
    api.saveFallbackConfig({ enabled: Boolean(el.checked) });
    return;
  }
  if (el.dataset.field === 'fallbackSlot') {
    const idx = Number(el.dataset.slot);
    if (Number.isInteger(idx) && idx >= 0 && idx < 3) {
      const prevChain = Array.isArray(state.config?.fallback?.chain) ? state.config.fallback.chain : ['', '', ''];
      const chain = [0, 1, 2].map((i) => String(prevChain[i] || ''));
      chain[idx] = el.value;
      api.saveFallbackConfig({ chain });
    }
    return;
  }
  if (el.dataset.field === 'defaultModelSelect') {
    const row = root.querySelector(`.prov-row[data-provider="${el.dataset.id}"]`);
    const input = row?.querySelector('[data-field="defaultModelInput"]');
    if (input) input.value = el.value;
  }
});

root.addEventListener('input', (e) => {
  if (e.target.dataset.field === 'modelSearch') {
    state.searchQuery = e.target.value;
    render();
    return;
  }
  if (e.target.dataset.field === 'testModelInput') {
    state.testCustomModel = e.target.value;
    saveUiState({ testCustomModel: state.testCustomModel });
    return;
  }
  if (e.target.dataset.field === 'testInput') {
    state.testInput = e.target.value;
    const sendBtn = root.querySelector('[data-action="test-send"]');
    if (sendBtn) sendBtn.disabled = !state.testInput.trim() && !state.testAttachment;
  }
});

root.addEventListener('keydown', (e) => {
  if (e.target.dataset.field === 'testInput' && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendTestMessage();
  }
});

render();
api.fetchAll();
setInterval(api.pollHealth, HEALTH_POLL_MS);
