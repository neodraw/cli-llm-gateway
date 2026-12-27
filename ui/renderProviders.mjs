// Pure HTML renderer for the Providers tab (inline accordion + grayed-out uninstalled CLIs + autostart).

import { t } from './i18n.mjs';

export function renderProvidersTab({ state, esc, ico, getProviderModelOptions }) {
  const installed = state.providers.filter((p) => p.installed);
  const missing = state.providers.filter((p) => !p.installed);
  const ordered = [...installed, ...missing];

  const rowsHtml = ordered.length
    ? ordered
        .map((p) => {
          const isOpen = state.expandedProvider === p.id;

          if (!p.installed) {
            return `
              <div class="prov-row is-missing" data-provider="${esc(p.id)}">
                <button class="prov-head" type="button" data-action="toggle-provider" data-id="${esc(p.id)}">
                  <span class="prov-identity">
                    <span class="prov-status is-missing" aria-hidden="true">${ico('circle-empty', 16)}</span>
                    <span class="prov-name">${esc(p.label)}</span>
                  </span>
                  <span class="prov-summary">
                    <span class="prov-missing-badge">${esc(t(state.lang, 'notInstalled'))}</span>
                    <span class="prov-chev">${ico(isOpen ? 'up' : 'down', 16)}</span>
                  </span>
                </button>
                ${
                  isOpen
                    ? `
                  <div class="prov-panel prov-missing-panel">
                    <div class="prov-install-box">
                      <span class="prov-install-lbl">${esc(t(state.lang, 'installCmdLabel'))} (${esc(p.bin)})</span>
                      <code class="prov-install-cmd">${esc(p.installHint)}</code>
                    </div>
                    ${
                      p.loginHint
                        ? `
                      <div class="prov-install-box">
                        <span class="prov-install-lbl">${esc(t(state.lang, 'loginCmdLabel'))}</span>
                        <code class="prov-install-cmd">${esc(p.loginHint)}</code>
                      </div>
                    `
                        : ''
                    }
                  </div>
                `
                    : ''
                }
              </div>
            `;
          }

          const cfg = state.config?.providers?.[p.id] || {
            defaultModel: '',
            defaultReasoning: '',
            forceModel: false,
            systemPrompt: '',
            toolMode: 'pure',
            allowUserConfigs: false,
            streaming: true,
          };
          const options = getProviderModelOptions(p.id);
          const baseSummary = cfg.defaultModel || t(state.lang, 'defaultModelAuto');
          const summaryModel = cfg.defaultReasoning ? `${baseSummary} (${cfg.defaultReasoning})` : baseSummary;
          const isSaving = state.savingProvider === p.id;
          const reasoningLevels = ['off', 'low', 'medium', 'high', 'max'];

          return `
            <div class="prov-row" data-provider="${esc(p.id)}">
              <button class="prov-head" type="button" data-action="toggle-provider" data-id="${esc(p.id)}">
                <span class="prov-identity">
                  <span class="prov-status is-connected" aria-hidden="true">${ico('check-circle-filled', 16)}</span>
                  <span class="prov-name">${esc(p.label)}</span>
                </span>
                <span class="prov-summary">
                  ${cfg.forceModel && cfg.defaultModel ? `<span class="prov-lock" title="${esc(t(state.lang, 'forceModel'))}">${ico('lock', 13)}</span>` : ''}
                  ${!isOpen ? `<span class="prov-model-val">${esc(summaryModel)}</span>` : ''}
                  <span class="prov-chev">${ico(isOpen ? 'up' : 'down', 16)}</span>
                </span>
              </button>
              ${
                isOpen
                  ? `
                <div class="prov-panel">
                  <div class="field-row">
                    <div class="field-label-col">
                      <label class="field-label" for="mdl-sel-${esc(p.id)}">${esc(t(state.lang, 'defaultModel'))}</label>
                    </div>
                    <div class="field-control">
                      <div class="model-select-row">
                        ${
                          p.supportsLiveModels
                            ? `<button
                                class="icon-btn icon-btn-sm ${state.fetchingModelsProvider === p.id ? 'is-spinning' : ''}"
                                type="button"
                                data-action="fetch-provider-models"
                                data-id="${esc(p.id)}"
                                title="${esc(t(state.lang, 'refreshLiveModels'))}"
                                aria-label="${esc(t(state.lang, 'refreshLiveModels'))}"
                                ${state.fetchingModelsProvider ? 'disabled' : ''}
                              >${ico('refresh', 14)}</button>`
                            : ''
                        }
                        <select class="select" id="mdl-sel-${esc(p.id)}" data-field="defaultModelSelect" data-id="${esc(p.id)}">
                          <option value="">${esc(t(state.lang, 'defaultModelAuto'))}</option>
                          ${options
                            .map(
                              (opt) =>
                                `<option value="${esc(opt)}" ${opt === cfg.defaultModel ? 'selected' : ''}>${esc(opt)}</option>`,
                            )
                            .join('')}
                        </select>
                        <input
                          class="input"
                          type="text"
                          spellcheck="false"
                          autocomplete="off"
                          data-field="defaultModelInput"
                          data-id="${esc(p.id)}"
                          value="${esc(cfg.defaultModel)}"
                          placeholder="${esc(t(state.lang, 'customModelPlaceholder'))}"
                        />
                      </div>
                    </div>
                  </div>

                  <div class="field-row">
                    <div class="field-label-col">
                      <label class="field-label" for="rsn-sel-${esc(p.id)}">${esc(t(state.lang, 'defaultReasoning'))}</label>
                      <div class="field-hint">${esc(t(state.lang, 'defaultReasoningHint'))}</div>
                    </div>
                    <div class="field-control">
                      <select class="select" id="rsn-sel-${esc(p.id)}" data-field="defaultReasoning" data-id="${esc(p.id)}">
                        <option value="" ${!cfg.defaultReasoning ? 'selected' : ''}>${esc(t(state.lang, 'defaultReasoningAuto'))}</option>
                        ${reasoningLevels
                          .map(
                            (lvl) =>
                              `<option value="${lvl}" ${lvl === cfg.defaultReasoning ? 'selected' : ''}>${lvl}</option>`,
                          )
                          .join('')}
                      </select>
                    </div>
                  </div>

                  <div class="field-row is-toggle">
                    <div class="field-label-col">
                      <span class="field-label">${esc(t(state.lang, 'forceModel'))}</span>
                      <div class="field-hint">${esc(t(state.lang, 'forceModelHint'))}</div>
                    </div>
                    <label class="switch">
                      <input type="checkbox" data-field="forceModel" data-id="${esc(p.id)}" ${cfg.forceModel ? 'checked' : ''} />
                      <span class="switch-track"></span>
                    </label>
                  </div>

                  <div class="field-row">
                    <div class="field-label-col">
                      <label class="field-label" for="tm-sel-${esc(p.id)}">${esc(t(state.lang, 'toolMode'))}</label>
                      <div class="field-hint">${esc(t(state.lang, 'toolModeHint'))}</div>
                    </div>
                    <div class="field-control">
                      <select class="select" id="tm-sel-${esc(p.id)}" data-field="toolMode" data-id="${esc(p.id)}">
                        <option value="pure" ${cfg.toolMode !== 'safe-web' ? 'selected' : ''}>${esc(t(state.lang, 'toolModePure'))}</option>
                        <option value="safe-web" ${cfg.toolMode === 'safe-web' ? 'selected' : ''}>${esc(t(state.lang, 'toolModeSafeWeb'))}</option>
                      </select>
                    </div>
                  </div>

                  ${
                    p.supportsStreaming
                      ? `
                  <div class="field-row is-toggle">
                    <div class="field-label-col">
                      <span class="field-label">${esc(t(state.lang, 'streamingLabel'))}</span>
                      <div class="field-hint">${esc(t(state.lang, 'streamingHint'))}</div>
                    </div>
                    <label class="switch">
                      <input type="checkbox" data-field="streaming" data-id="${esc(p.id)}" ${cfg.streaming !== false ? 'checked' : ''} />
                      <span class="switch-track"></span>
                    </label>
                  </div>
                  `
                      : ''
                  }

                  <div class="field-row is-toggle">
                    <div class="field-label-col">
                      <span class="field-label">${esc(t(state.lang, 'allowUserConfigs'))}</span>
                      <div class="field-hint">${esc(t(state.lang, 'allowUserConfigsHint'))}</div>
                    </div>
                    <label class="switch">
                      <input type="checkbox" data-field="allowUserConfigs" data-id="${esc(p.id)}" ${cfg.allowUserConfigs ? 'checked' : ''} />
                      <span class="switch-track"></span>
                    </label>
                  </div>

                  <div class="field-stack">
                    <label class="field-label" for="sys-${esc(p.id)}">${esc(t(state.lang, 'systemPrompt'))}</label>
                    <textarea
                      class="textarea"
                      id="sys-${esc(p.id)}"
                      rows="2"
                      data-field="systemPrompt"
                      data-id="${esc(p.id)}"
                      placeholder="${esc(t(state.lang, 'systemPromptPlaceholder'))}"
                    >${esc(cfg.systemPrompt || '')}</textarea>
                  </div>

                  <div class="panel-footer">
                    <button class="btn-primary" type="button" data-action="save-provider" data-id="${esc(p.id)}" ${isSaving ? 'disabled' : ''}>
                      ${esc(t(state.lang, 'saveBtn'))}
                    </button>
                  </div>
                </div>
              `
                  : ''
              }
            </div>
          `;
        })
        .join('')
    : `<div class="empty-note">${esc(t(state.lang, 'noConnectedClis'))}</div>`;

  return rowsHtml;
}
