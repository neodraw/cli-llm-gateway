// Dashboard entry point: shell renderer and module wiring.

import { t } from './i18n.mjs';
import { renderProvidersTab } from './renderProviders.mjs';
import { renderModelsTab } from './renderModels.mjs';
import { renderTestTab } from './renderTest.mjs';
import { renderStatsTab } from './renderStats.mjs';
import { renderSettingsTab } from './renderSettings.mjs';
import { renderModelPicker } from './modelPicker.mjs';
import { renderConfirmDialog } from './components.mjs';
import { buildCopyableModelsByProvider } from './modelCatalog.mjs';
import { createGatewayApi } from './api.mjs';
import { createTestChatRunner } from './testChat.mjs';
import { bindDashboardEvents } from './events.mjs';
import {
  UI_STORE_KEY,
  createGuardUnsavedChanges,
  createInitialState,
  esc,
  ico,
  saveStoredApiKey,
  saveUiState,
} from './store.mjs';

const HEALTH_POLL_MS = 15_000;
const state = createInitialState();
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

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  state.copiedId = text;
  render();
  showToast(t(state.lang, 'copiedToast'));
  setTimeout(() => {
    if (state.copiedId === text) {
      state.copiedId = null;
      render();
    }
  }, 1500);
}

function render() {
  document.documentElement.lang = state.lang;
  const rawOrigin = window.location.origin || 'http://127.0.0.1:11435';
  const endpointUrl = `${rawOrigin}/v1`;
  const endpointDisplay = endpointUrl.replace(/^https?:\/\//, '');
  const endpointCopied = state.copiedId === endpointUrl;
  const healthClass = !state.online ? 'is-offline' : state.paused ? 'is-paused' : '';
  const healthTitle = !state.online
    ? t(state.lang, 'statusOffline')
    : state.paused
      ? t(state.lang, 'statusPaused')
      : t(state.lang, 'statusOnline');

  const currentView = state.settingsOpen ? 'settings' : state.tab;
  const isSplitView = !state.authLocked && (currentView === 'providers' || currentView === 'models');

  let bodyHtml = '';
  if (state.authLocked) {
    bodyHtml = `
      <div class="auth-lock-card">
        <div class="auth-lock-ico">${ico('lock', 20)}</div>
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
    `;
  } else if (state.settingsOpen) {
    bodyHtml = renderSettingsTab({ state, esc, ico });
  } else if (state.tab === 'providers') {
    bodyHtml = renderProvidersTab({ state, esc, ico });
  } else if (state.tab === 'models') {
    const allGroups = buildCopyableModelsByProvider({ ...state, searchQuery: '' });
    const searchGroups = state.searchQuery.trim() ? buildCopyableModelsByProvider(state) : allGroups;
    bodyHtml = renderModelsTab({ state, esc, ico, allGroups, searchGroups });
  } else if (state.tab === 'test') {
    bodyHtml = renderTestTab({ state, esc, ico });
  } else {
    bodyHtml = renderStatsTab({ state, esc });
  }

  const activeEl = document.activeElement;
  const focusField = activeEl?.dataset?.field || null;
  const keepFocusFields = new Set(['modelSearch', 'pickerSearch', 'apiKeyInput']);
  const selStart = keepFocusFields.has(focusField) ? activeEl.selectionStart : null;
  const sameView = state.lastRenderedView === currentView;
  const prevBodyScroll = sameView ? root.querySelector('.win-body')?.scrollTop || 0 : 0;
  const prevMainScroll = sameView ? root.querySelector('.prov-scroll, .split-main')?.scrollTop || 0 : 0;
  const prevModelsListScroll = sameView ? root.querySelector('.models-list')?.scrollTop || 0 : 0;
  const prevTestLogScroll = sameView ? root.querySelector('[data-role="test-log"]')?.scrollTop || 0 : 0;
  state.lastRenderedView = currentView;

  const hasModal = Boolean(state.picker || state.confirmDialog);
  const bodyClasses = [
    'win-body',
    isSplitView ? 'is-split' : '',
    currentView === 'providers' && !state.authLocked ? 'is-providers-split' : '',
    currentView === 'providers' && state.mobileProviderDetail ? 'is-mobile-detail' : '',
    currentView === 'models' && !state.authLocked ? 'is-models-split' : '',
    currentView === 'test' && !state.authLocked ? 'is-test' : '',
  ]
    .filter(Boolean)
    .join(' ');

  root.innerHTML = `
    <div class="win-shell" ${hasModal ? 'inert' : ''}>
      <header class="win-header">
        <div class="win-head-left">
          <div class="win-title">
            <span class="win-title-ico" aria-hidden="true">${ico('bot', 18)}</span>
            <span>${esc(t(state.lang, 'title'))}</span>
          </div>
          <button
            class="win-endpoint ${endpointCopied ? 'is-copied' : ''}"
            type="button"
            data-action="copy-endpoint"
            data-url="${esc(endpointUrl)}"
            title="${esc(t(state.lang, 'copyEndpointTitle'))}"
          >
            <span class="health-dot ${healthClass}" title="${esc(healthTitle)}"></span>
            <span class="win-endpoint-url">${esc(endpointDisplay)}</span>
            <span class="win-endpoint-ico">${ico(endpointCopied ? 'check' : 'copy', 14)}</span>
          </button>
        </div>
        <div class="win-actions">
          <a
            class="icon-btn"
            href="https://github.com"
            target="_blank"
            rel="noopener noreferrer"
            title="GitHub"
            aria-label="GitHub"
          >${ico('github', 16)}</a>
          <button
            class="icon-btn ${state.refreshing ? 'is-spinning' : ''}"
            type="button"
            data-action="refresh"
            title="${esc(t(state.lang, 'refreshTitle'))}"
            aria-label="${esc(t(state.lang, 'refreshTitle'))}"
          >${ico('refresh', 16)}</button>
          <button
            class="icon-btn ${state.settingsOpen ? 'is-active' : ''}"
            type="button"
            data-action="toggle-settings"
            title="${esc(t(state.lang, 'tabSettings'))}"
            aria-label="${esc(t(state.lang, 'tabSettings'))}"
            aria-pressed="${state.settingsOpen ? 'true' : 'false'}"
          >${ico('sliders', 16)}</button>
        </div>
      </header>

      <nav class="tabs" role="tablist">
        <button class="tab-btn ${!state.settingsOpen && state.tab === 'providers' ? 'is-active' : ''}" type="button" role="tab" data-action="tab" data-tab="providers">${esc(t(state.lang, 'tabProviders'))}</button>
        <button class="tab-btn ${!state.settingsOpen && state.tab === 'models' ? 'is-active' : ''}" type="button" role="tab" data-action="tab" data-tab="models">${esc(t(state.lang, 'tabModels'))}</button>
        <button class="tab-btn ${!state.settingsOpen && state.tab === 'test' ? 'is-active' : ''}" type="button" role="tab" data-action="tab" data-tab="test">${esc(t(state.lang, 'tabTest'))}</button>
        <button class="tab-btn ${!state.settingsOpen && state.tab === 'stats' ? 'is-active' : ''}" type="button" role="tab" data-action="tab" data-tab="stats">${esc(t(state.lang, 'tabStats'))}</button>
      </nav>

      <div class="${bodyClasses}">${bodyHtml}</div>
    </div>

    ${renderModelPicker({ picker: state.picker, state, esc, ico })}
    ${renderConfirmDialog({ dialog: state.confirmDialog, esc })}
    <div class="toast ${state.toastText ? 'is-open' : ''} ${state.toastError ? 'is-error' : ''}" role="status">${esc(state.toastText)}</div>
  `;

  if (sameView && prevBodyScroll > 0) {
    const bodyEl = root.querySelector('.win-body');
    if (bodyEl) bodyEl.scrollTop = prevBodyScroll;
  }
  if (sameView && prevMainScroll > 0) {
    const mainEl = root.querySelector('.prov-scroll, .split-main');
    if (mainEl) mainEl.scrollTop = prevMainScroll;
  }
  if (sameView && prevModelsListScroll > 0) {
    const listEl = root.querySelector('.models-list');
    if (listEl) listEl.scrollTop = prevModelsListScroll;
  }
  if (sameView && prevTestLogScroll > 0) {
    const logEl = root.querySelector('[data-role="test-log"]');
    if (logEl) logEl.scrollTop = prevTestLogScroll;
  }

  if (keepFocusFields.has(focusField)) {
    const input = root.querySelector(`[data-field="${focusField}"]`);
    if (input) {
      input.focus();
      if (typeof selStart === 'number') input.setSelectionRange(selStart, selStart);
    }
  }

  const pop = root.querySelector('.info-popover');
  if (pop) {
    const winRect = root.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    if (popRect.bottom > winRect.bottom - 8) pop.classList.add('is-top');
    if (popRect.right > winRect.right - 8) pop.classList.add('is-right');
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

const guardUnsavedChanges = createGuardUnsavedChanges(state, render);

bindDashboardEvents({
  root,
  state,
  api,
  render,
  copyText,
  sendTestMessage,
  guardUnsavedChanges,
});

render();
api.fetchAll();
setInterval(api.pollHealth, HEALTH_POLL_MS);
