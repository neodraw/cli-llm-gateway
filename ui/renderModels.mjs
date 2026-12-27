// Pure HTML renderer for the Models tab (search + collapsible providers + subcategories + per-provider fetch).

import { t } from './i18n.mjs';

function renderModelRow(id, { state, esc, ico }) {
  const isCopied = state.copiedId === id;
  return `
    <div class="model-row">
      <span class="model-id" title="${esc(id)}">${esc(id)}</span>
      <button
        class="copy-btn ${isCopied ? 'is-copied' : ''}"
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

export function renderModelsTab({ state, esc, ico, groups }) {
  const hasSearch = Boolean(state.searchQuery.trim());

  const listHtml = groups.length
    ? groups
        .map((g) => {
          const isOpen = hasSearch || state.expandedModelGroups.has(g.id);
          const isFetching = state.fetchingModelsProvider === g.id;

          let bodyHtml = '';
          if (isOpen) {
            const baseHtml =
              Array.isArray(g.baseItems) && g.baseItems.length > 0
                ? `<div class="model-base-list">${g.baseItems
                    .map((id) => renderModelRow(id, { state, esc, ico }))
                    .join('')}</div>`
                : '';

            const subgroupsHtml =
              Array.isArray(g.subgroups) && g.subgroups.length > 0
                ? g.subgroups
                    .map((sub) => {
                      const subKey = `${g.id}:${sub.id}`;
                      const subOpen = hasSearch || state.expandedModelSubgroups.has(subKey);
                      return `
                        <div class="model-subgroup">
                          <button
                            class="model-subgroup-head"
                            type="button"
                            data-action="toggle-model-subgroup"
                            data-key="${esc(subKey)}"
                          >
                            <span class="model-subgroup-name">${esc(sub.label)}</span>
                            <span class="model-group-meta">
                              <span class="model-group-count">${sub.items.length}</span>
                              <span class="prov-chev">${ico(subOpen ? 'up' : 'down', 14)}</span>
                            </span>
                          </button>
                          ${
                            subOpen
                              ? `<div class="model-subgroup-body">${sub.items
                                  .map((id) => renderModelRow(id, { state, esc, ico }))
                                  .join('')}</div>`
                              : ''
                          }
                        </div>
                      `;
                    })
                    .join('')
                : '';

            if (baseHtml || subgroupsHtml) {
              bodyHtml = `<div class="model-group-body">${baseHtml}${subgroupsHtml}</div>`;
            } else {
              bodyHtml = `
                <div class="model-group-body">
                  ${g.items.map((id) => renderModelRow(id, { state, esc, ico })).join('')}
                </div>
              `;
            }
          }

          return `
            <div class="model-group ${isOpen ? 'is-open' : ''}">
              <div class="model-group-bar">
                <button
                  class="model-group-toggle"
                  type="button"
                  data-action="toggle-model-group"
                  data-id="${esc(g.id)}"
                >
                  <span class="model-group-name">${esc(g.label)}</span>
                  <span class="model-group-count">${g.totalCount}</span>
                </button>
                <div class="model-group-actions">
                  ${
                    g.supportsLiveModels
                      ? `
                    <button
                      class="icon-btn model-fetch-btn ${isFetching ? 'is-spinning' : ''}"
                      type="button"
                      data-action="fetch-provider-models"
                      data-id="${esc(g.id)}"
                      title="${esc(t(state.lang, 'fetchModelsBtn'))}"
                      aria-label="${esc(t(state.lang, 'fetchModelsBtn'))}"
                      ${isFetching ? 'disabled' : ''}
                    >
                      ${ico('refresh', 14)}
                    </button>
                  `
                      : ''
                  }
                  <button
                    class="model-group-chev-btn"
                    type="button"
                    data-action="toggle-model-group"
                    data-id="${esc(g.id)}"
                    aria-label="${esc(g.label)}"
                  >
                    <span class="prov-chev">${ico(isOpen ? 'up' : 'down', 16)}</span>
                  </button>
                </div>
              </div>
              ${bodyHtml}
            </div>
          `;
        })
        .join('')
    : `<div class="empty-note">${esc(t(state.lang, 'noModelsFound'))}</div>`;

  return `
    <div class="models-toolbar">
      <div class="search-wrap">
        <span class="search-icon">${ico('search', 16)}</span>
        <input
          class="search-input"
          type="search"
          data-field="modelSearch"
          value="${esc(state.searchQuery)}"
          placeholder="${esc(t(state.lang, 'searchPlaceholder'))}"
        />
      </div>
    </div>
    ${listHtml}
    <div class="models-reasoning-hint">${esc(t(state.lang, 'modelsReasoningHint'))}</div>
  `;
}
