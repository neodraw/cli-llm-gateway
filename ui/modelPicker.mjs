// Shared Model Picker modal used by Providers and Test screens.

import { t } from './i18n.mjs';
import { buildModelPickerData } from './modelCatalog.mjs';

export const PICKER_CHUNK_SIZE = 40;

export function renderModelPicker({ picker, state, esc, ico }) {
  if (!picker) return '';
  const { mode, providerId, currentValue, filterProvider, query, limits } = picker;
  const data = buildModelPickerData({
    state,
    mode,
    providerId,
    filterProvider: mode === 'test' ? filterProvider : '',
    query,
  });

  const isDefaultSelected = mode === 'provider' ? !currentValue : !currentValue || currentValue === 'auto';
  const defaultValue = mode === 'provider' ? '' : 'auto';
  const defaultLabel = mode === 'provider' ? t(state.lang, 'defaultModelAuto') : 'auto';

  const chipsHtml =
    mode === 'test' && data.providers.length > 1
      ? `
        <div class="picker-chips">
          <button
            class="chip ${!filterProvider ? 'is-active' : ''}"
            type="button"
            data-action="picker-filter"
            data-provider=""
          >${esc(t(state.lang, 'pickerAllProviders'))}</button>
          ${data.providers
            .map(
              (p) => `
                <button
                  class="chip ${filterProvider === p.id ? 'is-active' : ''}"
                  type="button"
                  data-action="picker-filter"
                  data-provider="${esc(p.id)}"
                >${esc(p.label)}</button>
              `,
            )
            .join('')}
        </div>
      `
      : '';

  const customHtml = data.customValue
    ? `
      <button
        class="picker-option"
        type="button"
        data-action="picker-select"
        data-value="${esc(data.customValue)}"
      >
        <span class="picker-option-main is-text">${esc(t(state.lang, 'pickerUseCustom'))} <code>${esc(data.customValue)}</code></span>
      </button>
    `
    : '';

  const defaultHtml = !query.trim()
    ? `
      <button
        class="picker-option"
        type="button"
        data-action="picker-select"
        data-value="${esc(defaultValue)}"
      >
        <span class="picker-option-main is-text">${esc(defaultLabel)}</span>
        ${isDefaultSelected ? `<span class="picker-option-check">${ico('check', 16)}</span>` : ''}
      </button>
    `
    : '';

  const renderOption = (item) => {
    const selected = item.value === currentValue;
    return `
      <button
        class="picker-option"
        type="button"
        data-action="picker-select"
        data-value="${esc(item.value)}"
      >
        <span class="picker-option-main" title="${esc(item.label)}">${esc(item.label)}</span>
        ${selected ? `<span class="picker-option-check">${ico('check', 16)}</span>` : ''}
      </button>
    `;
  };

  const recommendedHtml = data.recommended.length
    ? `
      <div class="picker-section-lbl">${esc(t(state.lang, 'pickerRecommended'))}</div>
      ${data.recommended.map(renderOption).join('')}
    `
    : '';

  const groupsHtml = data.groups
    .map((g) => {
      const limit = limits?.[g.id] || PICKER_CHUNK_SIZE;
      const visible = g.items.slice(0, limit);
      const remaining = g.items.length - visible.length;
      return `
        <div class="picker-section-lbl">${esc(g.label)} · ${g.items.length}</div>
        ${visible.map(renderOption).join('')}
        ${
          remaining > 0
            ? `
              <div class="models-more-wrap">
                <button
                  class="btn-ghost"
                  type="button"
                  data-action="picker-more"
                  data-group="${esc(g.id)}"
                >${esc(t(state.lang, 'showMoreCount').replace('{n}', String(remaining)))}</button>
              </div>
            `
            : ''
        }
      `;
    })
    .join('');

  const hasAny = Boolean(customHtml || defaultHtml || recommendedHtml || groupsHtml);

  return `
    <div class="modal-backdrop" data-action="picker-close">
      <div
        class="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="picker-title"
        data-stop-backdrop="true"
      >
        <div class="modal-head">
          <h2 class="modal-title" id="picker-title">${esc(t(state.lang, 'pickerTitle'))}</h2>
          <button
            class="icon-btn"
            type="button"
            data-action="picker-close"
            aria-label="${esc(t(state.lang, 'closeBtn'))}"
            title="${esc(t(state.lang, 'closeBtn'))}"
          >${ico('x', 16)}</button>
        </div>

        <div class="picker-controls">
          <div class="search-box">
            <span class="search-box-ico" aria-hidden="true">${ico('search', 16)}</span>
            <input
              class="search-input"
              type="search"
              spellcheck="false"
              autocomplete="off"
              data-field="pickerSearch"
              value="${esc(query)}"
              placeholder="${esc(t(state.lang, 'pickerSearchPlaceholder'))}"
            />
          </div>
          ${chipsHtml}
        </div>

        <div class="picker-list">
          ${customHtml}
          ${defaultHtml}
          ${recommendedHtml}
          ${groupsHtml}
          ${!hasAny ? `<div class="empty-note">${esc(t(state.lang, 'noModelsFound'))}</div>` : ''}
        </div>
      </div>
    </div>
  `;
}
