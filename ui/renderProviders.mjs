// Pure HTML renderer for the Providers screen (desktop split + mobile 2-screen + dirty state).

import { t } from './i18n.mjs';
import { renderInfoButton, renderSegmentedControl } from './components.mjs';
import { formatCopyableModelId } from './modelCatalog.mjs';

export function getSavedProviderConfig(state, providerId) {
  const raw = state.config?.providers?.[providerId] || {};
  return {
    defaultModel: String(raw.defaultModel || '').trim(),
    defaultReasoning: String(raw.defaultReasoning || '').trim(),
    forceModel: Boolean(raw.forceModel),
    toolMode: raw.toolMode === 'safe-web' ? 'safe-web' : 'pure',
    allowUserConfigs: Boolean(raw.allowUserConfigs),
    streaming: raw.streaming !== false,
    systemPrompt: String(raw.systemPrompt || '').trim(),
  };
}

export function getProviderDraft(state, providerId) {
  const saved = getSavedProviderConfig(state, providerId);
  const draft = state.providerDrafts?.[providerId];
  if (!draft) return saved;
  return { ...saved, ...draft };
}

export function isProviderDirty(state, providerId) {
  if (!providerId) return false;
  const saved = getSavedProviderConfig(state, providerId);
  const draft = getProviderDraft(state, providerId);
  return (
    draft.defaultModel.trim() !== saved.defaultModel.trim() ||
    draft.defaultReasoning !== saved.defaultReasoning ||
    Boolean(draft.forceModel) !== Boolean(saved.forceModel) ||
    draft.toolMode !== saved.toolMode ||
    Boolean(draft.allowUserConfigs) !== Boolean(saved.allowUserConfigs) ||
    Boolean(draft.streaming) !== Boolean(saved.streaming) ||
    draft.systemPrompt.trim() !== saved.systemPrompt.trim()
  );
}

export function renderProvidersTab({ state, esc, ico }) {
  const providers = Array.isArray(state.providers) ? state.providers : [];
  const installed = providers.filter((p) => p.installed);
  const missing = providers.filter((p) => !p.installed);

  const requestedId = state.selectedProvider || state.expandedProvider;
  const selected =
    providers.find((p) => p.id === requestedId) || installed[0] || missing[0] || null;

  const installedListHtml = installed
    .map((p) => {
      const active = selected?.id === p.id;
      const enabled = state.config?.providers?.[p.id]?.enabled !== false;
      const cfg = getSavedProviderConfig(state, p.id);
      const summary = cfg.defaultModel || '';
      return `
        <button
          class="side-item ${active ? 'is-active' : ''} ${!enabled ? 'is-disabled' : ''}"
          type="button"
          data-action="select-provider"
          data-id="${esc(p.id)}"
        >
          <span class="side-item-head">
            <span class="prov-dot ${enabled ? 'is-on' : 'is-off'}" aria-hidden="true"></span>
            <span class="side-item-label">${esc(p.label)}</span>
          </span>
          <span class="side-item-meta">
            ${enabled && cfg.forceModel && cfg.defaultModel ? `<span title="${esc(t(state.lang, 'forceModel'))}">${ico('lock', 12)}</span>` : ''}
            ${enabled && summary ? `<span class="prov-side-model">${esc(summary)}</span>` : ''}
            <span class="prov-side-chev" aria-hidden="true">${ico('right', 16)}</span>
          </span>
        </button>
      `;
    })
    .join('');

  const missingSectionHtml = missing.length
    ? missing
        .map((p) => {
          const active = selected?.id === p.id;
          return `
            <button
              class="side-item is-disabled ${active ? 'is-active' : ''}"
              type="button"
              data-action="select-provider"
              data-id="${esc(p.id)}"
            >
              <span class="side-item-head">
                <span class="prov-dot is-missing" aria-hidden="true"></span>
                <span class="side-item-label">${esc(p.label)}</span>
              </span>
              <span class="side-item-meta">
                <span class="prov-side-chev" aria-hidden="true">${ico('right', 16)}</span>
              </span>
            </button>
          `;
        })
        .join('')
    : '';

  let detailHtml = `<div class="empty-note">${esc(t(state.lang, 'noConnectedClis'))}</div>`;

  if (selected && !selected.installed) {
    detailHtml = `
      <div class="prov-mobile-back">
        <button class="icon-btn" type="button" data-action="provider-back" aria-label="${esc(t(state.lang, 'backBtn'))}">
          ${ico('left', 16)}
        </button>
        <h2 class="prov-heading" style="margin-bottom:0">${esc(selected.label)}</h2>
      </div>
      <h2 class="prov-heading is-desktop-only">${esc(selected.label)}</h2>
      <div class="prov-missing-box">
        <div class="prov-cmd-block">
          <div class="section-title" style="margin-bottom:0">${esc(t(state.lang, 'installCmdLabel'))} (${esc(selected.bin)})</div>
          <code class="prov-cmd-code">${esc(selected.installHint)}</code>
        </div>
        ${
          selected.loginHint
            ? `
              <div class="prov-cmd-block">
                <div class="section-title" style="margin-bottom:0">${esc(t(state.lang, 'loginCmdLabel'))}</div>
                <code class="prov-cmd-code">${esc(selected.loginHint)}</code>
              </div>
            `
            : ''
        }
      </div>
    `;
  } else if (selected && selected.installed) {
    const draft = getProviderDraft(state, selected.id);
    const dirty = isProviderDirty(state, selected.id);
    const isSaving = state.savingProvider === selected.id;
    const displayModel = draft.defaultModel
      ? formatCopyableModelId(selected.id, draft.defaultModel)
      : '';
    const reasoningLevels = ['off', 'low', 'medium', 'high', 'max'];

    const refreshModelsBtnHtml = selected.supportsLiveModels
      ? `
        <button
          class="icon-btn ${state.fetchingModelsProvider === selected.id ? 'is-spinning' : ''}"
          type="button"
          data-action="fetch-provider-models"
          data-id="${esc(selected.id)}"
          title="${esc(t(state.lang, 'fetchModelsBtn'))}"
          aria-label="${esc(t(state.lang, 'fetchModelsBtn'))}"
          ${state.fetchingModelsProvider ? 'disabled' : ''}
        >${ico('refresh', 16)}</button>
      `
      : '';

    const enabled = state.config?.providers?.[selected.id]?.enabled !== false;
    const enabledToggleHtml = `
      <label class="switch" title="${esc(t(state.lang, 'providerEnabledHint'))}">
        <input
          type="checkbox"
          data-action="toggle-provider-enabled"
          data-id="${esc(selected.id)}"
          aria-label="${esc(t(state.lang, 'providerEnabledLabel'))}"
          ${enabled ? 'checked' : ''}
        />
        <span class="switch-track"></span>
      </label>
    `;

    const settingsBodyHtml = enabled
      ? `
      <div class="section-title"><span class="heading-ico" aria-hidden="true">${ico('cpu', 14)}</span><span>${esc(t(state.lang, 'providerSectionModel'))}</span></div>

      <div class="field-row">
        <span class="field-label">${esc(t(state.lang, 'defaultModelShort'))}</span>
        <div class="field-control is-model">
          <button
            class="model-trigger"
            type="button"
            data-action="open-model-picker"
            data-mode="provider"
            data-provider-id="${esc(selected.id)}"
          >
            <span class="model-trigger-val ${displayModel ? '' : 'is-placeholder'}">
              ${esc(displayModel || t(state.lang, 'defaultModelAuto'))}
            </span>
            ${ico('down', 14)}
          </button>
        </div>
      </div>

      <div class="field-row">
        <span class="field-label-wrap">
          <label class="field-label" for="rsn-sel-${esc(selected.id)}">${esc(t(state.lang, 'defaultReasoning'))}</label>
          ${renderInfoButton({
            id: `prov-reasoning-${selected.id}`,
            label: t(state.lang, 'defaultReasoning'),
            text: t(state.lang, 'defaultReasoningHint'),
            openInfoId: state.openInfoId,
            esc,
            ico,
          })}
        </span>
        <div class="field-control is-select">
          <select class="select" id="rsn-sel-${esc(selected.id)}" data-field="defaultReasoning" data-id="${esc(selected.id)}">
            <option value="" ${!draft.defaultReasoning ? 'selected' : ''}>${esc(t(state.lang, 'defaultReasoningAuto'))}</option>
            ${reasoningLevels
              .map(
                (lvl) =>
                  `<option value="${lvl}" ${lvl === draft.defaultReasoning ? 'selected' : ''}>${lvl}</option>`,
              )
              .join('')}
          </select>
        </div>
      </div>

      <div class="field-row">
        <span class="field-label-wrap">
          <span class="field-label">${esc(t(state.lang, 'forceModel'))}</span>
          ${renderInfoButton({
            id: `prov-force-${selected.id}`,
            label: t(state.lang, 'forceModel'),
            text: t(state.lang, 'forceModelHint'),
            openInfoId: state.openInfoId,
            esc,
            ico,
          })}
        </span>
        <label class="switch">
          <input type="checkbox" data-field="forceModel" data-id="${esc(selected.id)}" ${draft.forceModel ? 'checked' : ''} />
          <span class="switch-track"></span>
        </label>
      </div>

      <div class="section-divider"></div>
      <div class="section-title"><span class="heading-ico" aria-hidden="true">${ico('shield', 14)}</span><span>${esc(t(state.lang, 'providerSectionAccess'))}</span></div>

      <div class="field-row">
        <span class="field-label-wrap">
          <span class="field-label">${esc(t(state.lang, 'toolMode'))}</span>
          ${renderInfoButton({
            id: `prov-tools-${selected.id}`,
            label: t(state.lang, 'toolMode'),
            text: t(state.lang, 'toolModeHint'),
            openInfoId: state.openInfoId,
            esc,
            ico,
          })}
        </span>
        ${renderSegmentedControl({
          action: 'set-provider-toolmode',
          dataKey: 'mode',
          value: draft.toolMode,
          ariaLabel: t(state.lang, 'toolMode'),
          esc,
          options: [
            { value: 'pure', label: t(state.lang, 'toolModeNone') },
            { value: 'safe-web', label: t(state.lang, 'toolModeWebOnly') },
          ],
        })}
      </div>

      <div class="field-row">
        <span class="field-label-wrap">
          <span class="field-label">${esc(t(state.lang, 'allowUserConfigs'))}</span>
          ${renderInfoButton({
            id: `prov-configs-${selected.id}`,
            label: t(state.lang, 'allowUserConfigs'),
            text: t(state.lang, 'allowUserConfigsHint'),
            openInfoId: state.openInfoId,
            esc,
            ico,
          })}
        </span>
        <label class="switch">
          <input type="checkbox" data-field="allowUserConfigs" data-id="${esc(selected.id)}" ${draft.allowUserConfigs ? 'checked' : ''} />
          <span class="switch-track"></span>
        </label>
      </div>

      ${
        selected.supportsStreaming
          ? `
            <div class="field-row">
              <span class="field-label-wrap">
                <span class="field-label">${esc(t(state.lang, 'streamingLabel'))}</span>
                ${renderInfoButton({
                  id: `prov-stream-${selected.id}`,
                  label: t(state.lang, 'streamingLabel'),
                  text: t(state.lang, 'streamingHint'),
                  openInfoId: state.openInfoId,
                  esc,
                  ico,
                })}
              </span>
              <label class="switch">
                <input type="checkbox" data-field="streaming" data-id="${esc(selected.id)}" ${draft.streaming ? 'checked' : ''} />
                <span class="switch-track"></span>
              </label>
            </div>
          `
          : ''
      }

      <div class="section-divider"></div>
      <div class="section-title"><span class="heading-ico" aria-hidden="true">${ico('file-text', 14)}</span><span>${esc(t(state.lang, 'systemPrompt'))}</span></div>

      <textarea
        class="textarea"
        id="sys-${esc(selected.id)}"
        rows="3"
        data-field="systemPrompt"
        data-id="${esc(selected.id)}"
        placeholder="${esc(t(state.lang, 'systemPromptPlaceholder'))}"
      >${esc(draft.systemPrompt)}</textarea>

      <div class="prov-footer">
        <button
          class="btn-primary"
          type="button"
          data-action="save-provider"
          data-id="${esc(selected.id)}"
          ${!dirty || isSaving ? 'disabled' : ''}
        >${esc(t(state.lang, 'saveBtn'))}</button>
      </div>
      `
      : `<div class="empty-note">${esc(t(state.lang, 'providerEnabledHint'))}</div>`;

    detailHtml = `
      <div class="prov-mobile-back">
        <button class="icon-btn" type="button" data-action="provider-back" aria-label="${esc(t(state.lang, 'backBtn'))}">
          ${ico('left', 16)}
        </button>
        <h2 class="prov-heading" style="margin-bottom:0">${esc(selected.label)}</h2>
        ${enabled ? refreshModelsBtnHtml : ''}
        <span class="prov-head-spacer"></span>
        ${enabledToggleHtml}
      </div>
      <div class="prov-head-row is-desktop-only">
        <h2 class="prov-heading" style="margin-bottom:0">${esc(selected.label)}</h2>
        ${enabled ? refreshModelsBtnHtml : ''}
        <span class="prov-head-spacer"></span>
        ${enabledToggleHtml}
      </div>
      ${settingsBodyHtml}
    `;
  }

  return `
    <aside class="split-sidebar" aria-label="${esc(t(state.lang, 'tabProviders'))}">
      ${installedListHtml || `<div class="empty-note">${esc(t(state.lang, 'noConnectedClis'))}</div>`}
      ${missingSectionHtml}
    </aside>
    <div class="split-main">
      ${detailHtml}
    </div>
  `;
}
