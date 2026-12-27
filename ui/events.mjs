// Delegated DOM event handlers for the dashboard (click, change, input, keyboard).

import { t } from './i18n.mjs';
import { MODELS_CHUNK_SIZE } from './renderModels.mjs';
import { PICKER_CHUNK_SIZE } from './modelPicker.mjs';
import { getProviderDraft, isProviderDirty } from './renderProviders.mjs';
import { resolveTestEffectiveModel } from './renderTest.mjs';
import { stripCanonicalPrefixForProvider } from './modelCatalog.mjs';
import {
  VALID_SETTINGS_SECTIONS,
  VALID_TABS,
  generateGatewayApiKey,
  getActiveProviderId,
  saveUiState,
  updateProviderDraft,
} from './store.mjs';

export function bindDashboardEvents({
  root,
  state,
  api,
  render,
  copyText,
  sendTestMessage,
  guardUnsavedChanges,
}) {
  root.addEventListener('click', (e) => {
    if (state.openInfoId && !e.target.closest('.info-wrap')) {
      state.openInfoId = null;
      if (!e.target.closest('[data-action]')) {
        render();
        return;
      }
    }

    const stopBackdrop = e.target.closest('[data-stop-backdrop]');
    const btn = e.target.closest('[data-action]');
    if (stopBackdrop && (!btn || !stopBackdrop.contains(btn))) {
      return;
    }

    if (!btn || btn.tagName === 'INPUT') return;
    const action = btn.dataset.action;

    if (action === 'toggle-info') {
      const id = btn.dataset.infoId;
      state.openInfoId = state.openInfoId === id ? null : id;
      return render();
    }

    if (action === 'confirm-cancel') {
      state.confirmDialog = null;
      return render();
    }
    if (action === 'confirm-ok') {
      const fn = state.confirmDialog?.onConfirm;
      state.confirmDialog = null;
      if (fn) fn();
      else render();
      return;
    }

    if (action === 'picker-close') {
      state.picker = null;
      return render();
    }
    if (action === 'picker-filter') {
      if (state.picker) {
        state.picker.filterProvider = btn.dataset.provider || '';
        if (state.picker.mode === 'test') {
          state.lastTestPickerProvider = state.picker.filterProvider;
        }
        state.picker.limits = {};
        render();
      }
      return;
    }
    if (action === 'picker-more') {
      if (state.picker) {
        const grp = btn.dataset.group;
        state.picker.limits[grp] = (state.picker.limits[grp] || PICKER_CHUNK_SIZE) + PICKER_CHUNK_SIZE;
        render();
      }
      return;
    }
    if (action === 'picker-select') {
      if (!state.picker) return;
      const val = btn.dataset.value ?? '';
      if (state.picker.mode === 'provider') {
        const pid = state.picker.providerId;
        const cleaned = val ? stripCanonicalPrefixForProvider(pid, val) : '';
        updateProviderDraft(state, pid, { defaultModel: cleaned });
      } else if (state.picker.mode === 'test') {
        state.testModel = val || 'auto';
        state.testCustomModel = '';
        saveUiState({ testModel: state.testModel, testCustomModel: '' });
      }
      state.picker = null;
      return render();
    }

    if (action === 'open-model-picker') {
      const mode = btn.dataset.mode;
      state.openInfoId = null;
      if (mode === 'provider') {
        const pid = btn.dataset.providerId;
        const draft = getProviderDraft(state, pid);
        state.picker = {
          mode: 'provider',
          providerId: pid,
          currentValue: draft.defaultModel,
          filterProvider: pid,
          query: '',
          limits: {},
        };
      } else {
        const current = resolveTestEffectiveModel(state.testModel, state.testCustomModel, state.presets);
        state.picker = {
          mode: 'test',
          providerId: null,
          currentValue: current,
          filterProvider: state.lastTestPickerProvider || '',
          query: '',
          limits: {},
        };
      }
      render();
      root.querySelector('[data-field="pickerSearch"]')?.focus();
      return;
    }

    if (action === 'stats-clear') {
      state.confirmDialog = {
        title: t(state.lang, 'statsClearConfirmTitle'),
        message: t(state.lang, 'statsClearConfirmText'),
        cancelLabel: t(state.lang, 'closeBtn'),
        confirmLabel: t(state.lang, 'statsClearConfirmBtn'),
        onConfirm: () => {
          api.clearStats();
        },
      };
      return render();
    }

    if (action === 'refresh') return api.fetchAll({ refresh: true });
    if (action === 'restart') return api.triggerRestart();
    if (action === 'cooldown-warm-pool') return api.cooldownWarmPool();

    if (action === 'tab') {
      const nextTab = btn.dataset.tab;
      if (!VALID_TABS.includes(nextTab)) return;
      return guardUnsavedChanges(() => {
        state.openInfoId = null;
        state.tab = nextTab;
        if (nextTab === 'providers') state.mobileProviderDetail = false;
        if (nextTab === 'settings') {
          state.mobileSettingsDetail = false;
          state.apiKeyDraft = null;
          if (!state.authLocked) void api.refreshNetwork();
        }
        saveUiState({ tab: state.tab });
        render();
      });
    }

    if (action === 'select-settings-section') {
      const sec = btn.dataset.section;
      if (!VALID_SETTINGS_SECTIONS.includes(sec)) return;
      state.openInfoId = null;
      state.settingsSection = sec;
      state.mobileSettingsDetail = true;
      saveUiState({ settingsSection: sec });
      return render();
    }

    if (action === 'settings-back') {
      state.openInfoId = null;
      state.mobileSettingsDetail = false;
      return render();
    }

    if (action === 'select-provider') {
      const id = btn.dataset.id;
      const currentId = getActiveProviderId(state);
      if (id === currentId) {
        state.mobileProviderDetail = true;
        return render();
      }
      return guardUnsavedChanges(() => {
        state.openInfoId = null;
        state.selectedProvider = id;
        state.expandedProvider = id;
        state.mobileProviderDetail = true;
        saveUiState({ selectedProvider: id });
        render();
      });
    }

    if (action === 'provider-back') {
      return guardUnsavedChanges(() => {
        state.openInfoId = null;
        state.mobileProviderDetail = false;
        render();
      });
    }

    if (action === 'set-provider-toolmode') {
      const pid = getActiveProviderId(state);
      if (!pid) return;
      updateProviderDraft(state, pid, { toolMode: btn.dataset.mode === 'safe-web' ? 'safe-web' : 'pure' });
      return render();
    }

    if (action === 'save-provider') {
      const pid = btn.dataset.id;
      if (!pid) return;
      const draft = getProviderDraft(state, pid);
      api.saveProviderConfig(pid, draft).then((ok) => {
        if (ok) {
          delete state.providerDrafts[pid];
          render();
        }
      });
      return;
    }

    if (action === 'select-model-source') {
      state.selectedModelSource = btn.dataset.source;
      state.searchQuery = '';
      saveUiState({ selectedModelSource: state.selectedModelSource });
      return render();
    }

    if (action === 'models-show-more') {
      const key = btn.dataset.key;
      state.modelsRenderLimit[key] = (state.modelsRenderLimit[key] || MODELS_CHUNK_SIZE) + MODELS_CHUNK_SIZE;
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
    if (action === 'stats-select-day') {
      const date = btn.dataset.date;
      state.statsSelectedDate = state.statsSelectedDate === date ? null : date;
      return render();
    }

    if (action === 'copy-endpoint') return copyText(btn.dataset.url);
    if (action === 'copy-model') return copyText(btn.dataset.id);
    if (action === 'copy-command') {
      const cmd = btn.dataset.cmd;
      if (cmd) copyText(cmd);
      return;
    }
    if (action === 'select-install-method') {
      const pid = btn.dataset.id;
      const method = btn.dataset.method;
      if (pid && method) {
        state.installMethodByProvider = { ...(state.installMethodByProvider || {}), [pid]: method };
        render();
      }
      return;
    }

    if (action === 'generate-api-key') {
      state.apiKeyDraft = generateGatewayApiKey();
      return render();
    }
    if (action === 'copy-header-api-key') {
      const val = String(state.apiKey || '').trim();
      if (val) copyText(val);
      return;
    }
    if (action === 'copy-api-key') {
      const saved = state.apiKey || state.config?.apiKey || '';
      const val = (state.apiKeyDraft !== null ? state.apiKeyDraft : saved).trim();
      if (val) copyText(val);
      return;
    }
    if (action === 'save-api-key') {
      const val = (state.apiKeyDraft !== null ? state.apiKeyDraft : (state.config?.apiKey || '')).trim();
      api.saveApiKey(val).then((ok) => {
        if (ok) {
          state.apiKeyDraft = null;
          render();
        }
      });
      return;
    }
    if (action === 'auth-unlock') {
      const val = String(root.querySelector('[data-field="authUnlockInput"]')?.value || '').trim();
      return api.unlockDashboardWithKey(val);
    }
    if (action === 'approve-cors-origin' && btn.dataset.origin) {
      return api.approveOrigin(btn.dataset.origin);
    }
    if (action === 'dismiss-cors-origin' && btn.dataset.origin) {
      return api.dismissOrigin(btn.dataset.origin);
    }
    if (action === 'remove-cors-origin' && btn.dataset.origin) {
      return api.removeOrigin(btn.dataset.origin);
    }
    if (action === 'add-cors-origin') {
      const val = String(state.corsOriginDraft || '').trim();
      if (!val) return;
      api.approveOrigin(val).then((ok) => {
        if (ok) {
          state.corsOriginDraft = '';
          render();
        }
      });
      return;
    }
  });

  root.addEventListener('change', (e) => {
    const el = e.target;
    if (el.dataset.field === 'langSelect') {
      api.setLang(el.value);
      return;
    }
    if (el.dataset.field === 'modelsSourceSelect') {
      state.selectedModelSource = el.value;
      state.searchQuery = '';
      saveUiState({ selectedModelSource: state.selectedModelSource });
      render();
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
    if (el.dataset.action === 'toggle-warm-pool') {
      api.saveWarmPoolConfig({ enabled: Boolean(el.checked) });
      return;
    }
    if (el.dataset.action === 'toggle-allow-lan') {
      api.saveAllowLan(Boolean(el.checked));
      return;
    }
    if (el.dataset.field === 'warmPoolTtl') {
      api.saveWarmPoolConfig({ ttlMs: Number(el.value) || 300_000 });
      return;
    }
    if (el.dataset.action === 'toggle-accept-requests') {
      api.togglePause();
      return;
    }
    if (el.dataset.action === 'toggle-provider-enabled' && el.dataset.id) {
      api.saveProviderConfig(el.dataset.id, { enabled: Boolean(el.checked) });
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

    const pid = el.dataset.id;
    if (!pid) return;
    if (el.dataset.field === 'defaultReasoning') {
      updateProviderDraft(state, pid, { defaultReasoning: el.value });
      render();
    } else if (el.dataset.field === 'forceModel') {
      updateProviderDraft(state, pid, { forceModel: Boolean(el.checked) });
      render();
    } else if (el.dataset.field === 'allowUserConfigs') {
      updateProviderDraft(state, pid, { allowUserConfigs: Boolean(el.checked) });
      render();
    } else if (el.dataset.field === 'streaming') {
      updateProviderDraft(state, pid, { streaming: Boolean(el.checked) });
      render();
    }
  });

  root.addEventListener('input', (e) => {
    const el = e.target;
    if (el.dataset.field === 'modelSearch') {
      state.searchQuery = el.value;
      render();
      return;
    }
    if (el.dataset.field === 'pickerSearch') {
      if (state.picker) {
        state.picker.query = el.value;
        state.picker.limits = {};
        render();
      }
      return;
    }
    if (el.dataset.field === 'apiKeyInput') {
      state.apiKeyDraft = el.value;
      render();
      return;
    }
    if (el.dataset.field === 'corsOriginInput') {
      state.corsOriginDraft = el.value;
      const addBtn = root.querySelector('[data-action="add-cors-origin"]');
      if (addBtn) addBtn.disabled = !el.value.trim();
      return;
    }
    if (el.dataset.field === 'systemPrompt' && el.dataset.id) {
      const pid = el.dataset.id;
      const wasDirty = isProviderDirty(state, pid);
      updateProviderDraft(state, pid, { systemPrompt: el.value });
      const nowDirty = isProviderDirty(state, pid);
      if (wasDirty !== nowDirty) {
        const saveBtn = root.querySelector(`[data-action="save-provider"][data-id="${pid}"]`);
        if (saveBtn) saveBtn.disabled = !nowDirty || state.savingProvider === pid;
      }
      return;
    }
    if (el.dataset.field === 'testInput') {
      state.testInput = el.value;
      const sendBtn = root.querySelector('[data-action="test-send"]');
      if (sendBtn) sendBtn.disabled = !state.testInput.trim() && !state.testAttachment;
    }
  });

  root.addEventListener('keydown', (e) => {
    if (e.target.dataset.field === 'testInput' && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendTestMessage();
    }
    if (e.target.dataset.field === 'corsOriginInput' && e.key === 'Enter') {
      e.preventDefault();
      const val = String(state.corsOriginDraft || '').trim();
      if (val) {
        api.approveOrigin(val).then((ok) => {
          if (ok) {
            state.corsOriginDraft = '';
            render();
          }
        });
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (state.confirmDialog) {
      state.confirmDialog = null;
      render();
    } else if (state.picker) {
      state.picker = null;
      render();
    } else if (state.openInfoId) {
      state.openInfoId = null;
      render();
    }
  });
}
