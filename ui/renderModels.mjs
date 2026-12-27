// Pure HTML renderer for the Models screen (sources sidebar / mobile dropdown + global search + flat list).

import { t } from './i18n.mjs';
import { renderInfoButton } from './components.mjs';

export const MODELS_CHUNK_SIZE = 60;

function flattenSources(groups, lang) {
  const sources = [];
  for (const g of groups) {
    if (g.id === 'opencode') {
      if (Array.isArray(g.baseItems) && g.baseItems.length > 0) {
        sources.push({
          key: 'opencode:recommended',
          providerId: 'opencode',
          label: t(lang, 'pickerRecommended'),
          mobileLabel: `${g.label} · ${t(lang, 'pickerRecommended')}`,
          items: g.baseItems,
          supportsLiveModels: g.supportsLiveModels,
          isOpenCodeChild: true,
        });
      }
      for (const sub of g.subgroups || []) {
        sources.push({
          key: `opencode:${sub.id}`,
          providerId: 'opencode',
          label: sub.label,
          mobileLabel: `${g.label} · ${sub.label}`,
          items: sub.items,
          supportsLiveModels: g.supportsLiveModels,
          isOpenCodeChild: true,
        });
      }
    } else {
      sources.push({
        key: g.id,
        providerId: g.id,
        label: g.label,
        mobileLabel: g.label,
        items: g.items,
        supportsLiveModels: g.supportsLiveModels,
        isOpenCodeChild: false,
      });
    }
  }
  return sources;
}

function renderModelRow(id, { state, esc, ico }) {
  const isCopied = state.copiedId === id;
  return `
    <div class="model-row">
      <span class="model-id" title="${esc(id)}">${esc(id)}</span>
      <button
        class="icon-btn ${isCopied ? 'is-copied' : ''}"
        type="button"
        data-action="copy-model"
        data-id="${esc(id)}"
        title="${esc(t(state.lang, 'copyTitle'))}"
        aria-label="${esc(t(state.lang, 'copyTitle'))}"
      >
        ${ico(isCopied ? 'check' : 'copy', 16)}
      </button>
    </div>
  `;
}

export function renderModelsTab({ state, esc, ico, allGroups, searchGroups }) {
  const groups = Array.isArray(allGroups) ? allGroups : [];
  const sources = flattenSources(groups, state.lang);
  const activeSource = sources.find((s) => s.key === state.selectedModelSource) || sources[0] || null;
  const hasSearch = Boolean(String(state.searchQuery || '').trim());

  const ocGroup = groups.find((g) => g.id === 'opencode');
  const otherSources = sources.filter((s) => !s.isOpenCodeChild);
  const ocSources = sources.filter((s) => s.isOpenCodeChild);

  const sidebarHtml = `
    <aside class="split-sidebar" aria-label="${esc(t(state.lang, 'tabModels'))}">
      ${
        ocGroup
          ? `
            <div class="side-group-head">
              <span>${esc(ocGroup.label)}</span>
              <span class="side-item-meta">${ocGroup.totalCount}</span>
            </div>
            ${ocSources
              .map(
                (s) => `
                  <button
                    class="side-item is-indent ${!hasSearch && activeSource?.key === s.key ? 'is-active' : ''}"
                    type="button"
                    data-action="select-model-source"
                    data-source="${esc(s.key)}"
                  >
                    <span class="side-item-label">${esc(s.label)}</span>
                    <span class="side-item-meta">${s.items.length}</span>
                  </button>
                `,
              )
              .join('')}
            ${otherSources.length ? '<div class="side-divider"></div>' : ''}
          `
          : ''
      }
      ${otherSources
        .map(
          (s) => `
            <button
              class="side-item ${!hasSearch && activeSource?.key === s.key ? 'is-active' : ''}"
              type="button"
              data-action="select-model-source"
              data-source="${esc(s.key)}"
            >
              <span class="side-item-label">${esc(s.label)}</span>
              <span class="side-item-meta">${s.items.length}</span>
            </button>
          `,
        )
        .join('')}
    </aside>
  `;

  let visibleItems = [];
  if (hasSearch) {
    const seen = new Set();
    for (const g of searchGroups || []) {
      for (const id of g.items || []) {
        if (!seen.has(id)) {
          seen.add(id);
          visibleItems.push(id);
        }
      }
    }
  } else if (activeSource) {
    visibleItems = activeSource.items;
  }

  const limitKey = hasSearch ? '__search__' : activeSource?.key || '__none__';
  const limit = state.modelsRenderLimit?.[limitKey] || MODELS_CHUNK_SIZE;
  const sliced = visibleItems.slice(0, limit);
  const remaining = visibleItems.length - sliced.length;

  const canRefresh = Boolean(activeSource?.supportsLiveModels);
  const isFetching = Boolean(activeSource && state.fetchingModelsProvider === activeSource.providerId);
  const refreshBtnHtml = (extraClass = '') =>
    canRefresh
      ? `
        <button
          class="icon-btn ${extraClass} ${isFetching ? 'is-spinning' : ''}"
          type="button"
          data-action="fetch-provider-models"
          data-id="${esc(activeSource.providerId)}"
          title="${esc(t(state.lang, 'fetchModelsBtn'))}"
          aria-label="${esc(t(state.lang, 'fetchModelsBtn'))}"
          ${state.fetchingModelsProvider ? 'disabled' : ''}
        >${ico('refresh', 16)}</button>
      `
      : '';

  const mobileSourceHtml = sources.length
    ? `
      <div class="models-mobile-source">
        <select
          class="select models-source-select"
          data-field="modelsSourceSelect"
          aria-label="${esc(t(state.lang, 'tabModels'))}"
        >
          ${sources
            .map(
              (s) =>
                `<option value="${esc(s.key)}" ${activeSource?.key === s.key ? 'selected' : ''}>${esc(s.mobileLabel)} (${s.items.length})</option>`,
            )
            .join('')}
        </select>
        ${refreshBtnHtml()}
      </div>
    `
    : '';

  const listHtml = sliced.length
    ? `
      ${sliced.map((id) => renderModelRow(id, { state, esc, ico })).join('')}
      ${
        remaining > 0
          ? `
            <div class="models-more-wrap">
              <button
                class="btn-ghost"
                type="button"
                data-action="models-show-more"
                data-key="${esc(limitKey)}"
              >${esc(t(state.lang, 'showMoreCount').replace('{n}', String(remaining)))}</button>
            </div>
          `
          : ''
      }
    `
    : `<div class="empty-note">${esc(t(state.lang, 'noModelsFound'))}</div>`;

  return `
    ${sidebarHtml}
    <div class="split-main">
      <div class="models-toolbar">
        <div class="search-box">
          <span class="search-box-ico" aria-hidden="true">${ico('search', 16)}</span>
          <input
            class="search-input"
            type="search"
            spellcheck="false"
            autocomplete="off"
            data-field="modelSearch"
            value="${esc(state.searchQuery)}"
            placeholder="${esc(t(state.lang, 'searchPlaceholder'))}"
          />
        </div>
        ${refreshBtnHtml('models-desktop-refresh')}
      </div>
      ${mobileSourceHtml}
      <div class="models-list">${listHtml}</div>
      <div class="models-hint">
        ${renderInfoButton({
          id: 'models-reasoning-hint',
          label: t(state.lang, 'defaultReasoning'),
          text: t(state.lang, 'modelsReasoningHint'),
          openInfoId: state.openInfoId,
          placement: 'top',
          esc,
          ico,
        })}
        <span>${esc(t(state.lang, 'modelsReasoningShort'))}</span>
      </div>
    </div>
  `;
}
