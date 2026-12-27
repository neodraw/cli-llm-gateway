// Pure HTML renderer for the Settings tab (language, provider fallback, autostart, pause/resume, restart).

import { LANG_OPTIONS, t } from './i18n.mjs';

export function renderSettingsTab({ state, esc, ico }) {
  const fb = state.config?.fallback || { enabled: false, chain: ['', '', ''] };
  const fbChain = Array.isArray(fb.chain) ? fb.chain : ['', '', ''];
  const installedProviders = (state.providers || []).filter((p) => p.installed);

  const fallbackSlotsHtml = fb.enabled
    ? `
      <div class="fallback-chain">
        ${[0, 1, 2]
          .map((slotIdx) => {
            const selected = fbChain[slotIdx] || '';
            const slotLabel = `${t(state.lang, 'settingsFallbackSlotLabel')} ${slotIdx + 1}`;
            const optionsHtml = [
              `<option value="" ${!selected ? 'selected' : ''}>—</option>`,
              ...installedProviders.map(
                (p) =>
                  `<option value="${esc(p.id)}" ${p.id === selected ? 'selected' : ''}>${esc(p.label)}</option>`,
              ),
            ].join('');
            const arrowHtml =
              slotIdx < 2
                ? `<span class="fallback-arrow" aria-hidden="true">${ico ? ico('arrow-right', 14) : '→'}</span>`
                : '';
            return `
              <select
                class="select fallback-select"
                data-field="fallbackSlot"
                data-slot="${slotIdx}"
                aria-label="${esc(slotLabel)}"
              >
                ${optionsHtml}
              </select>
              ${arrowHtml}
            `;
          })
          .join('')}
      </div>
    `
    : '';

  const autostartHtml = state.autostart?.supported
    ? `
      <div class="settings-row">
        <span class="field-label">${esc(t(state.lang, 'autostartLabel'))}</span>
        <label class="switch">
          <input
            type="checkbox"
            data-action="toggle-autostart"
            ${state.autostart.enabled ? 'checked' : ''}
            ${state.autostartBusy ? 'disabled' : ''}
          />
          <span class="switch-track"></span>
        </label>
      </div>
    `
    : '';

  return `
    <div class="settings-list">
      <div class="settings-row">
        <span class="field-label">${esc(t(state.lang, 'settingsLangLabel'))}</span>
        <select class="select settings-select" data-field="langSelect" aria-label="${esc(t(state.lang, 'settingsLangLabel'))}">
          ${LANG_OPTIONS.map(
            (o) => `<option value="${o.code}" ${o.code === state.lang ? 'selected' : ''}>${o.label}</option>`,
          ).join('')}
        </select>
      </div>

      <div class="settings-row settings-row-stack">
        <div class="settings-row-head">
          <div class="field-label-col">
            <span class="field-label">${esc(t(state.lang, 'settingsFallbackLabel'))}</span>
            <div class="field-hint">${esc(t(state.lang, 'settingsFallbackHint'))}</div>
          </div>
          <label class="switch">
            <input
              type="checkbox"
              data-action="toggle-fallback"
              ${fb.enabled ? 'checked' : ''}
            />
            <span class="switch-track"></span>
          </label>
        </div>
        ${fallbackSlotsHtml}
      </div>

      <div class="settings-row settings-row-stack">
        <div class="field-label-col">
          <span class="field-label">${esc(t(state.lang, 'settingsApiKeyLabel'))}</span>
          <div class="field-hint">
            ${esc(t(state.lang, state.apiKeyFromEnv ? 'settingsApiKeyEnvNote' : 'settingsApiKeyHint'))}
          </div>
        </div>
        <div class="api-key-row">
          <input
            class="input api-key-input"
            type="text"
            spellcheck="false"
            autocomplete="off"
            data-field="apiKeyInput"
            value="${esc(state.apiKeyFromEnv ? state.apiKey : (state.config?.apiKey || ''))}"
            placeholder="${esc(t(state.lang, 'settingsApiKeyPlaceholder'))}"
            ${state.apiKeyFromEnv ? 'disabled' : ''}
          />
          ${
            !state.apiKeyFromEnv
              ? `<button class="btn-ghost" type="button" data-action="generate-api-key">
                  ${esc(t(state.lang, 'settingsApiKeyGenerate'))}
                </button>`
              : ''
          }
          <button class="btn-ghost" type="button" data-action="copy-api-key">
            ${esc(t(state.lang, 'settingsApiKeyCopy'))}
          </button>
          ${
            !state.apiKeyFromEnv
              ? `<button class="btn-primary" type="button" data-action="save-api-key" ${state.savingApiKey ? 'disabled' : ''}>
                  ${esc(t(state.lang, 'saveBtn'))}
                </button>`
              : ''
          }
        </div>
      </div>

      ${autostartHtml}

      <div class="settings-row">
        <div class="field-label-col">
          <span class="field-label">${esc(t(state.lang, 'settingsPauseLabel'))}</span>
          <div class="field-hint">${esc(t(state.lang, state.paused ? 'statusPaused' : 'statusOnline'))}</div>
        </div>
        <button
          class="btn-ghost ${state.paused ? 'is-warn' : ''}"
          type="button"
          data-action="pause"
        >
          ${esc(t(state.lang, state.paused ? 'settingsResumeBtn' : 'settingsPauseBtn'))}
        </button>
      </div>

      <div class="settings-row">
        <span class="field-label">${esc(t(state.lang, 'settingsRestartLabel'))}</span>
        <button class="btn-ghost" type="button" data-action="restart">
          ${esc(t(state.lang, 'settingsRestartBtn'))}
        </button>
      </div>
    </div>
  `;
}
