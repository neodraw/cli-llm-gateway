// Dashboard API client, health polling, config mutations, and server admin actions.

import { LANG_OPTIONS, t } from './i18n.mjs';

export function createGatewayApi({
  state,
  render,
  showToast,
  saveUiState,
  saveStoredApiKey,
  uiStoreKey,
  onWarmPoolUpdated,
}) {
  function apiFetch(url, options = {}) {
    const headers = new Headers(options.headers || {});
    if (state.apiKey) {
      headers.set('Authorization', `Bearer ${state.apiKey}`);
    }
    return fetch(url, { ...options, headers });
  }

  function warmPoolSig(wp) {
    if (!Array.isArray(wp?.active)) return '';
    return wp.active
      .map((a) => `${a.provider}:${a.ready === false ? 0 : 1}`)
      .sort()
      .join(',');
  }

  function applyWarmPool(nextWarmPool) {
    state.warmPool = nextWarmPool || null;
    state.warmPoolSyncedAt = Date.now();
    onWarmPoolUpdated?.();
  }

  async function pollHealth() {
    try {
      const res = await fetch('/health', { cache: 'no-store' });
      if (!res.ok) throw new Error('unhealthy');
      const json = await res.json();
      const prevWarmSig = warmPoolSig(state.warmPool);
      const nextWarmSig = warmPoolSig(json.warmPool);
      const changed = !state.online || state.paused !== Boolean(json.paused) || prevWarmSig !== nextWarmSig;
      state.online = true;
      state.paused = Boolean(json.paused);
      applyWarmPool(json.warmPool);
      if (state.tab === 'settings' && !state.authLocked) {
        void refreshNetwork();
      }
      if (changed) render();
    } catch {
      if (state.online) {
        state.online = false;
        render();
      }
    }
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
      applyWarmPool(healthRes?.warmPool);

      const cfgRaw = await apiFetch('/v1/config');
      if (cfgRaw.status === 401) {
        state.authLocked = true;
        return;
      }
      const cfgRes = await cfgRaw.json();
      state.authLocked = false;
      state.apiKeyFromEnv = Boolean(cfgRes?.apiKeyFromEnv);
      state.apiKeySet = Boolean(cfgRes?.apiKeySet);

      const [cliRes, presetsRes, statsRes, modelsRes, autoRes, netRes] = await Promise.all([
        apiFetch(`/v1/cli${qRefresh}`).then((r) => r.json()),
        apiFetch(`/v1/presets${qRefresh}`).then((r) => r.json()),
        apiFetch('/v1/stats').then((r) => r.json()),
        apiFetch('/v1/models').then((r) => r.json()),
        apiFetch('/v1/admin/autostart').then((r) => r.json()).catch(() => ({ supported: false, enabled: false })),
        apiFetch('/v1/admin/network').then((r) => r.json()).catch(() => null),
      ]);
      if (netRes?.ok) state.network = netRes;

      state.providers = Array.isArray(cliRes?.providers) ? cliRes.providers : [];
      state.presets = Array.isArray(presetsRes?.presets) ? presetsRes.presets : [];
      if (cfgRes?.config) {
        state.config = cfgRes.config;
        if (cfgRes.config.apiKey && !state.apiKey) {
          state.apiKey = cfgRes.config.apiKey;
          saveStoredApiKey(state.apiKey);
        }
        if (!localStorage.getItem(uiStoreKey) && LANG_OPTIONS.some((o) => o.code === cfgRes.config.lang)) {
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

  function extractErrorMessage(res, json, fallbackKey = 'errorSave') {
    const serverMsg = typeof json?.error?.message === 'string' ? json.error.message.trim() : '';
    if (res?.status === 401) {
      state.authLocked = true;
      return serverMsg || t(state.lang, 'authInvalidToast');
    }
    return serverMsg || t(state.lang, fallbackKey);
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
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(extractErrorMessage(res, json));
      state.config = json.config;
      showToast(t(state.lang, 'savedToast'));
      return true;
    } catch (err) {
      showToast(err?.message || t(state.lang, 'errorSave'), true);
      return false;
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
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(extractErrorMessage(res, json));
      state.config = json.config;
      state.apiKeySet = Boolean(json.apiKeySet);
      state.apiKey = cleanKey;
      saveStoredApiKey(cleanKey);
      showToast(t(state.lang, 'savedToast'));
      return true;
    } catch (err) {
      showToast(err?.message || t(state.lang, 'errorSave'), true);
      return false;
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
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(extractErrorMessage(res, json));
      state.paused = Boolean(json.paused);
      render();
      showToast(t(state.lang, state.paused ? 'pausedToast' : 'resumedToast'));
    } catch (err) {
      showToast(err?.message || t(state.lang, 'errorSave'), true);
      render();
    }
  }

  async function triggerRestart() {
    showToast(t(state.lang, 'restartingToast'));
    try {
      await apiFetch('/v1/admin/restart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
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
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(extractErrorMessage(res, json));
      state.autostart = { supported: Boolean(json.supported), enabled: Boolean(json.enabled) };
      showToast(t(state.lang, state.autostart.enabled ? 'autostartOnToast' : 'autostartOffToast'));
    } catch (err) {
      showToast(err?.message || t(state.lang, 'errorSave'), true);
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
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(extractErrorMessage(res, json));
      if (json.config) state.config = json.config;
      render();
      showToast(t(state.lang, 'savedToast'));
    } catch (err) {
      state.config = { ...state.config, fallback: prev };
      render();
      showToast(err?.message || t(state.lang, 'errorSave'), true);
    }
  }

  async function saveWarmPoolConfig(patch) {
    const prev = state.config?.warmPool || { enabled: true, ttlMs: 300_000 };
    const nextWarm = {
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : Boolean(prev.enabled),
      ttlMs: Number(patch.ttlMs) > 0 ? Number(patch.ttlMs) : prev.ttlMs || 300_000,
    };
    state.config = { ...state.config, warmPool: nextWarm };
    render();
    try {
      const res = await apiFetch('/v1/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ warmPool: nextWarm }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(extractErrorMessage(res, json));
      if (json.config) state.config = json.config;
      await pollHealth();
      render();
      showToast(t(state.lang, 'savedToast'));
    } catch (err) {
      state.config = { ...state.config, warmPool: prev };
      render();
      showToast(err?.message || t(state.lang, 'errorSave'), true);
    }
  }

  async function cooldownWarmPool() {
    try {
      const res = await apiFetch('/v1/admin/warm-pool/cooldown', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(extractErrorMessage(res, json));
      applyWarmPool(json.warmPool);
      render();
      showToast(t(state.lang, 'savedToast'));
    } catch (err) {
      showToast(err?.message || t(state.lang, 'errorSave'), true);
      render();
    }
  }

  async function refreshNetwork() {
    try {
      const res = await apiFetch('/v1/admin/network');
      if (!res.ok) return;
      const json = await res.json();
      if (json?.ok) {
        const prevSig = JSON.stringify(state.network || {});
        const nextSig = JSON.stringify(json);
        state.network = json;
        if (prevSig !== nextSig) render();
      }
    } catch {
      // ignore background poll errors
    }
  }

  async function saveAllowLan(allowLan) {
    try {
      const res = await apiFetch('/v1/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network: { allowLan: Boolean(allowLan) } }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json?.error?.message || 'save_failed');
      if (json.config) state.config = json.config;
      await refreshNetwork();
      render();
      if (state.network?.restartRequired) {
        await triggerRestart();
      } else {
        showToast(t(state.lang, 'savedToast'));
      }
    } catch (err) {
      showToast(err?.message || t(state.lang, 'errorSave'), true);
      render();
    }
  }

  async function mutateOrigin(endpoint, origin) {
    const clean = String(origin || '').trim();
    if (!clean) return false;
    try {
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin: clean }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json?.error?.message || 'save_failed');
      state.network = json;
      if (state.config) {
        state.config = {
          ...state.config,
          network: { ...(state.config.network || {}), allowedOrigins: json.allowedOrigins || [] },
        };
      }
      render();
      showToast(t(state.lang, 'savedToast'));
      return true;
    } catch (err) {
      showToast(err?.message || t(state.lang, 'errorSave'), true);
      return false;
    }
  }

  async function clearStats() {
    try {
      const res = await apiFetch('/v1/admin/stats/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error('clear_stats_failed');
      state.stats = json.stats || null;
      state.statsSelectedDate = null;
      render();
      showToast(t(state.lang, 'statsClearedToast'));
    } catch {
      showToast(t(state.lang, 'errorSave'), true);
    }
  }

  return {
    apiFetch,
    pollHealth,
    fetchAll,
    fetchProviderLiveModels,
    saveProviderConfig,
    saveApiKey,
    unlockDashboardWithKey,
    togglePause,
    triggerRestart,
    toggleAutostart,
    setLang,
    saveFallbackConfig,
    saveWarmPoolConfig,
    cooldownWarmPool,
    clearStats,
    refreshNetwork,
    saveAllowLan,
    approveOrigin: (origin) => mutateOrigin('/v1/admin/network/origins/approve', origin),
    dismissOrigin: (origin) => mutateOrigin('/v1/admin/network/origins/dismiss', origin),
    removeOrigin: (origin) => mutateOrigin('/v1/admin/network/origins/remove', origin),
  };
}
