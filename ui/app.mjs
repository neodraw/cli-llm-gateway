// Dashboard coordinator: state, API calls, auto-health polling, and DOM event delegation.

import { LANG_OPTIONS, detectBrowserLang, t } from './i18n.mjs';
import { renderProvidersTab } from './renderProviders.mjs';
import { renderModelsTab } from './renderModels.mjs';
import { renderTestTab, resolveTestEffectiveModel } from './renderTest.mjs';
import { renderStatsTab } from './renderStats.mjs';
import { renderSettingsTab } from './renderSettings.mjs';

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

async function pollHealth() {
  try {
    const res = await fetch('/health', { cache: 'no-store' });
    if (!res.ok) throw new Error('unhealthy');
    const json = await res.json();
    const changed = !state.online || state.paused !== Boolean(json.paused);
    state.online = true;
    state.paused = Boolean(json.paused);
    if (changed) render();
  } catch {
    if (state.online) {
      state.online = false;
      render();
    }
  }
}

function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.apiKey) {
    headers.set('Authorization', `Bearer ${state.apiKey}`);
  }
  return fetch(url, { ...options, headers });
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

async function fetchAll({ refresh = false } = {}) {
  state.refreshing = true;
  render();

  const qRefresh = refresh ? '?refresh=1' : '';
  try {
    const healthRaw = await fetch(`/health${qRefresh}`, { cache: 'no-store' });
    const healthRes = await healthRaw.json();
    state.online = Boolean(healthRes?.ok);
    state.paused = Boolean(healthRes?.paused);

    const cfgRaw = await apiFetch('/v1/config');
    if (cfgRaw.status === 401) {
      state.authLocked = true;
      return;
    }
    const cfgRes = await cfgRaw.json();
    state.authLocked = false;
    state.apiKeyFromEnv = Boolean(cfgRes?.apiKeyFromEnv);

    const [cliRes, presetsRes, statsRes, modelsRes, autoRes] = await Promise.all([
      apiFetch(`/v1/cli${qRefresh}`).then((r) => r.json()),
      apiFetch(`/v1/presets${qRefresh}`).then((r) => r.json()),
      apiFetch('/v1/stats').then((r) => r.json()),
      apiFetch('/v1/models').then((r) => r.json()),
      apiFetch('/v1/admin/autostart').then((r) => r.json()).catch(() => ({ supported: false, enabled: false })),
    ]);

    state.providers = Array.isArray(cliRes?.providers) ? cliRes.providers : [];
    state.presets = Array.isArray(presetsRes?.presets) ? presetsRes.presets : [];
    if (cfgRes?.config) {
      state.config = cfgRes.config;
      if (cfgRes.config.apiKey && !state.apiKey) {
        state.apiKey = cfgRes.config.apiKey;
        saveStoredApiKey(state.apiKey);
      }
      if (!localStorage.getItem(UI_STORE_KEY) && LANG_OPTIONS.some((o) => o.code === cfgRes.config.lang)) {
        state.lang = cfgRes.config.lang;
      }
    }
    state.stats = statsRes || null;
    state.autostart = { supported: Boolean(autoRes?.supported), enabled: Boolean(autoRes?.enabled) };
    if (Array.isArray(modelsRes?.data)) {
      const liveFromAll = modelsRes.data.filter((m) => m.source === 'live');
      if (liveFromAll.length > 0) state.liveModels = liveFromAll;
    }

    const allIds = state.providers.map((p) => p.id);
    if (state.expandedProvider && !allIds.includes(state.expandedProvider)) {
      state.expandedProvider = null;
    }
  } catch {
    state.online = false;
    showToast(t(state.lang, 'errorLoad'), true);
  } finally {
    state.refreshing = false;
    render();
  }
}

async function fetchProviderLiveModels(providerId) {
  if (!providerId || state.fetchingModelsProvider) return;
  state.fetchingModelsProvider = providerId;
  render();
  try {
    const res = await apiFetch(`/v1/${encodeURIComponent(providerId)}/models?live=1&refresh=1`);
    const json = await res.json();
    if (!res.ok) throw new Error('fetch_models_failed');
    const fetched = Array.isArray(json?.data) ? json.data.filter((m) => m.source === 'live') : [];
    state.liveModels = [
      ...state.liveModels.filter((m) => m.owned_by !== providerId),
      ...fetched,
    ];
    state.expandedModelGroups.add(providerId);
    showToast(t(state.lang, 'liveLoadedToast'));
  } catch {
    showToast(t(state.lang, 'errorLoad'), true);
  } finally {
    state.fetchingModelsProvider = null;
    render();
  }
}

function stripCanonicalPrefixForProvider(providerId, modelId) {
  const val = String(modelId || '').trim();
  if (!val) return '';
  if (providerId === 'antigravity' && val.startsWith('agy/')) return val.slice(4);
  if (providerId === 'claudecode' && val.startsWith('claude/')) return val.slice(7);
  if (providerId !== 'opencode' && val.startsWith(`${providerId}/`)) return val.slice(providerId.length + 1);
  return val;
}

/**
 * Single source of truth for all models of a provider across Providers, Models, and Test tabs.
 * Combines curated presets + live-discovered models + saved custom defaultModel, deduplicated by canonical ID.
 */
function getProviderModels(providerId) {
  const seenCanonical = new Set();
  const entries = [];

  const pushEntry = (rawInput, { isPreset = false, isVirtualPreset = false } = {}) => {
    const rawTrimmed = String(rawInput || '').trim();
    if (!rawTrimmed) return;
    const canonical = formatCopyableModelId(providerId, rawTrimmed);
    if (!canonical || seenCanonical.has(canonical)) return;
    seenCanonical.add(canonical);
    entries.push({
      raw: isVirtualPreset ? '' : stripCanonicalPrefixForProvider(providerId, rawTrimmed),
      canonical,
      isPreset,
    });
  };

  for (const preset of state.presets) {
    if (preset.provider !== providerId) continue;
    if (preset.model) pushEntry(preset.model, { isPreset: true });
    else pushEntry(preset.id, { isPreset: true, isVirtualPreset: true });
  }

  for (const lm of state.liveModels) {
    if (lm.owned_by === providerId && lm.id) pushEntry(lm.id, { isPreset: false });
  }

  const customDef = state.config?.providers?.[providerId]?.defaultModel;
  if (customDef) pushEntry(customDef, { isPreset: false });

  return entries;
}

function getProviderModelOptions(providerId) {
  const seen = new Set();
  const list = [];
  for (const entry of getProviderModels(providerId)) {
    if (!entry.raw || seen.has(entry.raw)) continue;
    seen.add(entry.raw);
    list.push(entry.raw);
  }
  return list;
}

function formatCopyableModelId(providerId, rawModelId) {
  const raw = String(rawModelId || '').trim();
  if (!raw) return '';
  if (raw.startsWith('free:') || raw.startsWith('cheap:') || raw.startsWith('balanced:')) return raw;
  const prefix = providerId === 'claudecode' ? 'claude' : providerId === 'antigravity' ? 'agy' : providerId;
  if (raw.toLowerCase().startsWith(`${prefix}/`)) return raw;
  return `${prefix}/${raw}`;
}

function getOpenCodeSubgroup(copyId) {
  if (!copyId.startsWith('opencode/')) {
    return { id: 'opencode', label: 'opencode' };
  }
  const rest = copyId.slice('opencode/'.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0) {
    return { id: 'opencode', label: 'opencode' };
  }
  const vendor = rest.slice(0, slashIdx);
  return { id: vendor.toLowerCase(), label: vendor };
}

function sortOpenCodeSubgroups(subgroups) {
  const rank = (id) => {
    if (id === 'opencode') return 0;
    if (id === 'opencode-go') return 1;
    if (id === 'openrouter') return 2;
    return 10;
  };
  return subgroups.sort((a, b) => {
    const diff = rank(a.id) - rank(b.id);
    return diff !== 0 ? diff : a.label.localeCompare(b.label);
  });
}

function isOpenCodeFreeBase(copyId, presetIdsSet) {
  return presetIdsSet.has(copyId);
}

function buildCopyableModelsByProvider() {
  const installed = state.providers.filter((p) => p.installed);
  const groups = [];
  const q = state.searchQuery.trim().toLowerCase();

  for (const prov of installed) {
    const items = [];
    const presetIdsSet = new Set();

    for (const entry of getProviderModels(prov.id)) {
      if (entry.isPreset) presetIdsSet.add(entry.canonical);
      if (q && !entry.canonical.toLowerCase().includes(q) && !prov.label.toLowerCase().includes(q)) continue;
      items.push(entry.canonical);
    }

    if (items.length === 0) continue;

    if (prov.id === 'opencode') {
      const baseItems = [];
      const map = new Map();
      for (const id of items) {
        if (isOpenCodeFreeBase(id, presetIdsSet)) {
          baseItems.push(id);
          continue;
        }
        const sub = getOpenCodeSubgroup(id);
        if (!map.has(sub.id)) map.set(sub.id, { id: sub.id, label: sub.label, items: [] });
        map.get(sub.id).items.push(id);
      }
      const subgroups = sortOpenCodeSubgroups([...map.values()]);
      groups.push({
        id: prov.id,
        label: prov.label,
        supportsLiveModels: Boolean(prov.supportsLiveModels),
        totalCount: items.length,
        items,
        baseItems,
        subgroups,
      });
    } else {
      groups.push({
        id: prov.id,
        label: prov.label,
        supportsLiveModels: Boolean(prov.supportsLiveModels),
        totalCount: items.length,
        items,
        baseItems: null,
        subgroups: null,
      });
    }
  }
  return groups;
}

async function saveProviderConfig(providerId, patch) {
  state.savingProvider = providerId;
  render();
  try {
    const res = await apiFetch('/v1/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providers: { [providerId]: patch } }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json?.error?.message || 'save_failed');
    state.config = json.config;
    showToast(t(state.lang, 'savedToast'));
  } catch {
    showToast(t(state.lang, 'errorSave'), true);
  } finally {
    state.savingProvider = null;
    render();
  }
}

async function saveApiKey(nextKey) {
  state.savingApiKey = true;
  render();
  const cleanKey = String(nextKey || '').trim();
  try {
    const res = await apiFetch('/v1/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: cleanKey }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json?.error?.message || 'save_failed');
    state.config = json.config;
    state.apiKey = cleanKey;
    saveStoredApiKey(cleanKey);
    showToast(t(state.lang, 'savedToast'));
  } catch {
    showToast(t(state.lang, 'errorSave'), true);
  } finally {
    state.savingApiKey = false;
    render();
  }
}

async function unlockDashboardWithKey(candidateKey) {
  const clean = String(candidateKey || '').trim();
  if (!clean) return;
  state.apiKey = clean;
  saveStoredApiKey(clean);
  await fetchAll({ refresh: true });
  if (state.authLocked) {
    state.apiKey = '';
    saveStoredApiKey('');
    showToast(t(state.lang, 'authInvalidToast'), true);
  }
}

async function togglePause() {
  try {
    const res = await apiFetch('/v1/admin/pause', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paused: !state.paused }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error('pause_failed');
    state.paused = Boolean(json.paused);
    render();
    showToast(t(state.lang, state.paused ? 'pausedToast' : 'resumedToast'));
  } catch {
    showToast(t(state.lang, 'errorSave'), true);
  }
}

async function triggerRestart() {
  showToast(t(state.lang, 'restartingToast'));
  try {
    await apiFetch('/v1/admin/restart', { method: 'POST' });
  } catch {
    // Connection may close immediately as the process exits.
  }
  setTimeout(async () => {
    await fetchAll({ refresh: true });
    if (state.online) showToast(t(state.lang, 'restartedToast'));
  }, 1100);
}

async function toggleAutostart(enabled) {
  state.autostartBusy = true;
  render();
  try {
    const res = await apiFetch('/v1/admin/autostart', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error('autostart_failed');
    state.autostart = { supported: Boolean(json.supported), enabled: Boolean(json.enabled) };
    showToast(t(state.lang, state.autostart.enabled ? 'autostartOnToast' : 'autostartOffToast'));
  } catch {
    showToast(t(state.lang, 'errorSave'), true);
  } finally {
    state.autostartBusy = false;
    render();
  }
}

async function setLang(nextLang) {
  if (!LANG_OPTIONS.some((o) => o.code === nextLang)) return;
  state.lang = nextLang;
  document.documentElement.lang = state.lang;
  saveUiState({ lang: state.lang });
  render();
  apiFetch('/v1/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lang: state.lang }),
  }).catch(() => {});
}

async function saveFallbackConfig(patch) {
  const prev = state.config?.fallback || { enabled: false, chain: ['', '', ''] };
  const prevChain = Array.isArray(prev.chain) ? prev.chain : ['', '', ''];
  const nextFallback = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : Boolean(prev.enabled),
    chain: Array.isArray(patch.chain)
      ? [0, 1, 2].map((i) => String(patch.chain[i] || ''))
      : [0, 1, 2].map((i) => String(prevChain[i] || '')),
  };
  state.config = { ...state.config, fallback: nextFallback };
  render();
  try {
    const res = await apiFetch('/v1/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fallback: nextFallback }),
    });
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error('save_failed');
    if (json.config) state.config = json.config;
    render();
    showToast(t(state.lang, 'savedToast'));
  } catch {
    state.config = { ...state.config, fallback: prev };
    render();
    showToast(t(state.lang, 'errorSave'), true);
  }
}

function buildTestBaseModelGroups() {
  const installed = state.providers.filter((p) => p.installed);
  const groups = [];
  for (const prov of installed) {
    const items = getProviderModels(prov.id).map((e) => e.canonical);
    if (items.length > 0) groups.push({ id: prov.id, label: prov.label, items });
  }
  return groups;
}

function buildOpenAiHistoryForTest() {
  return state.testMessages
    .filter((m) => !m.isError && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => {
      if (m.role === 'user' && m.imageDataUrl) {
        const parts = [];
        if (m.text) parts.push({ type: 'text', text: m.text });
        parts.push({ type: 'image_url', image_url: { url: m.imageDataUrl } });
        return { role: 'user', content: parts };
      }
      return { role: m.role, content: m.text };
    });
}

function scrollTestLogToBottom() {
  const log = root.querySelector('[data-role="test-log"]');
  if (log) log.scrollTop = log.scrollHeight;
}

async function sendTestMessage() {
  if (state.testSending) return;
  const text = state.testInput.trim();
  const attachment = state.testAttachment;
  if (!text && !attachment) return;

  state.testMessages.push({
    role: 'user',
    text: text || (attachment ? 'Describe this image.' : ''),
    imageDataUrl: attachment?.dataUrl || null,
    imageName: attachment?.name || null,
  });

  const payloadMessages = buildOpenAiHistoryForTest();
  const assistantMsg = { role: 'assistant', text: '', streaming: true, meta: '', isError: false };
  state.testMessages.push(assistantMsg);
  state.testInput = '';
  state.testAttachment = null;
  state.testSending = true;
  const controller = new AbortController();
  state.testAbort = controller;
  render();
  scrollTestLogToBottom();

  const effectiveModel = resolveTestEffectiveModel(state.testModel, state.testCustomModel, state.presets);
  const reqPayload = {
    model: effectiveModel,
    stream: true,
    messages: payloadMessages,
  };
  if (state.testReasoning) {
    reqPayload.reasoning_effort = state.testReasoning;
  }
  const t0 = performance.now();
  try {
    const res = await apiFetch('/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqPayload),
      signal: controller.signal,
    });

    const ct = res.headers.get('content-type') || '';
    if (!res.ok) {
      let errText = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        errText = j?.error?.message || errText;
      } catch {
        // ignore parse error
      }
      throw new Error(errText);
    }

    let resolvedModel = effectiveModel;
    if (ct.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          try {
            const chunk = JSON.parse(dataStr);
            if (chunk.model) resolvedModel = chunk.model;
            const delta = chunk.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta) {
              assistantMsg.text += delta;
              const nodes = root.querySelectorAll('.test-msg-text');
              const lastNode = nodes[nodes.length - 1];
              if (lastNode) lastNode.textContent = assistantMsg.text;
              scrollTestLogToBottom();
            }
          } catch {
            // ignore non-JSON SSE line
          }
        }
      }
    } else {
      const json = await res.json();
      if (json.model) resolvedModel = json.model;
      assistantMsg.text = json.choices?.[0]?.message?.content || '';
    }

    const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
    assistantMsg.meta = `${resolvedModel} · ${elapsedSec}${t(state.lang, 'secUnit')}`;
    assistantMsg.streaming = false;
  } catch (err) {
    assistantMsg.streaming = false;
    if (err?.name === 'AbortError') {
      if (!assistantMsg.text) assistantMsg.text = '—';
    } else {
      assistantMsg.isError = true;
      assistantMsg.text = err?.message || 'Request failed';
    }
  } finally {
    state.testSending = false;
    state.testAbort = null;
    render();
    scrollTestLogToBottom();
    apiFetch('/v1/stats')
      .then((r) => r.json())
      .then((s) => {
        state.stats = s;
      })
      .catch(() => {});
  }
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
      ? renderProvidersTab({ state, esc, ico, getProviderModelOptions })
      : state.tab === 'models'
        ? renderModelsTab({ state, esc, ico, groups: buildCopyableModelsByProvider() })
        : state.tab === 'test'
          ? renderTestTab({ state, esc, ico, baseModelGroups: buildTestBaseModelGroups() })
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

  if (action === 'refresh') return fetchAll({ refresh: true });
  if (action === 'pause') return togglePause();
  if (action === 'restart') return triggerRestart();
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
    if (draft) saveProviderConfig(btn.dataset.id, draft);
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
    return fetchProviderLiveModels(btn.dataset.id);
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
    return saveApiKey(val);
  }
  if (action === 'auth-unlock') {
    const val = String(root.querySelector('[data-field="authUnlockInput"]')?.value || '').trim();
    return unlockDashboardWithKey(val);
  }
});

root.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.field === 'langSelect') {
    setLang(el.value);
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
    toggleAutostart(Boolean(el.checked));
    return;
  }
  if (el.dataset.action === 'toggle-fallback') {
    saveFallbackConfig({ enabled: Boolean(el.checked) });
    return;
  }
  if (el.dataset.field === 'fallbackSlot') {
    const idx = Number(el.dataset.slot);
    if (Number.isInteger(idx) && idx >= 0 && idx < 3) {
      const prevChain = Array.isArray(state.config?.fallback?.chain) ? state.config.fallback.chain : ['', '', ''];
      const chain = [0, 1, 2].map((i) => String(prevChain[i] || ''));
      chain[idx] = el.value;
      saveFallbackConfig({ chain });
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
fetchAll();
setInterval(pollHealth, HEALTH_POLL_MS);
