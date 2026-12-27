// Pure HTML renderer for the Test chat screen (clean transcript + model & reasoning inside composer).

import { t } from './i18n.mjs';

const KNOWN_PROVIDER_PREFIXES = new Set([
  'opencode',
  'oc',
  'claude',
  'claudecode',
  'cc',
  'codex',
  'cdx',
  'mistral',
  'vibe',
  'mv',
  'agy',
  'antigravity',
  'kiro',
  'kiro-cli',
  'kr',
  'kilo',
  'kilocode',
  'kilo-cli',
  'kl',
  'cursor',
  'cursor-agent',
  'cr',
]);

function hasExplicitProviderOrPreset(modelId) {
  const s = String(modelId || '').trim();
  if (!s) return false;
  const low = s.toLowerCase();
  if (low === 'auto' || low === 'default') return true;
  if (low.startsWith('free:') || low.startsWith('cheap:') || low.startsWith('balanced:') || low.startsWith('flagship:')) return true;
  if (KNOWN_PROVIDER_PREFIXES.has(low)) return true;
  const colonIdx = low.indexOf(':');
  if (colonIdx > 0 && KNOWN_PROVIDER_PREFIXES.has(low.slice(0, colonIdx))) return true;
  const slashIdx = low.indexOf('/');
  if (slashIdx > 0 && KNOWN_PROVIDER_PREFIXES.has(low.slice(0, slashIdx))) return true;
  return false;
}

function extractProviderPrefixFromSelection(selectedModel, presets = []) {
  const s = String(selectedModel || '').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  if (low === 'auto' || low === 'default') return '';
  const slashIdx = low.indexOf('/');
  if (slashIdx > 0 && KNOWN_PROVIDER_PREFIXES.has(low.slice(0, slashIdx))) {
    return low.slice(0, slashIdx);
  }
  const colonIdx = low.indexOf(':');
  if (colonIdx > 0 && KNOWN_PROVIDER_PREFIXES.has(low.slice(0, colonIdx))) {
    return low.slice(0, colonIdx);
  }
  const preset = (presets || []).find(
    (p) => p?.id?.toLowerCase() === low || p?.aliases?.some((a) => a.toLowerCase() === low),
  );
  if (preset?.provider) {
    if (preset.provider === 'claudecode') return 'claude';
    if (preset.provider === 'antigravity') return 'agy';
    return preset.provider;
  }
  return '';
}

export function resolveTestEffectiveModel(selectedModel, customModel, presets = []) {
  const custom = String(customModel || '').trim();
  const selected = String(selectedModel || '').trim() || 'auto';
  if (!custom) return selected;
  if (hasExplicitProviderOrPreset(custom)) return custom;
  const prefix = extractProviderPrefixFromSelection(selected, presets);
  return prefix ? `${prefix}/${custom}` : custom;
}

export function renderTestTab({ state, esc, ico }) {
  const activeModel = resolveTestEffectiveModel(state.testModel, state.testCustomModel, state.presets);
  const hasMessages = Array.isArray(state.testMessages) && state.testMessages.length > 0;
  const reasoningLevels = ['off', 'low', 'medium', 'high', 'max'];

  const messagesHtml = hasMessages
    ? state.testMessages
        .map((m) => {
          if (m.role === 'user') {
            return `
              <div class="test-msg is-user">
                ${m.imageDataUrl ? `<img class="test-msg-img" src="${esc(m.imageDataUrl)}" alt="${esc(m.imageName || 'image')}">` : ''}
                ${m.text ? `<div class="test-bubble-user">${esc(m.text)}</div>` : ''}
              </div>
            `;
          }
          return `
            <div class="test-msg is-assistant ${m.isError ? 'is-error' : ''}">
              <div class="test-msg-text">${
                m.text
                  ? esc(m.text)
                  : m.streaming
                    ? `<span class="test-spinner" aria-label="Loading">${ico('loader', 16)}</span>`
                    : ''
              }</div>
              ${m.meta ? `<div class="test-msg-meta">${esc(m.meta)}</div>` : ''}
              ${
                m.reasoningFallback
                  ? `<div class="test-msg-warn" title="${esc(m.reasoningFallback.reason || '')}">⚠ ${esc(
                      t(state.lang, 'testReasoningFallbackWarn'),
                    )} (${esc(m.reasoningFallback.requested)} → default)</div>`
                  : ''
              }
            </div>
          `;
        })
        .join('')
    : `<div class="test-empty">${esc(t(state.lang, 'testEmptyHint'))}</div>`;

  const attachmentHtml = state.testAttachment
    ? `
      <div class="composer-attachment">
        <img src="${esc(state.testAttachment.dataUrl)}" alt="${esc(state.testAttachment.name)}">
        <span>${esc(state.testAttachment.name)}</span>
        <button
          class="icon-btn"
          style="width:24px;height:24px"
          type="button"
          data-action="test-remove-file"
          aria-label="${esc(t(state.lang, 'closeBtn'))}"
        >${ico('x', 14)}</button>
      </div>
    `
    : '';

  const canSend = Boolean(String(state.testInput || '').trim() || state.testAttachment);

  return `
    ${
      hasMessages
        ? `
          <div class="test-top-bar">
            <button
              class="icon-btn"
              type="button"
              data-action="test-clear"
              title="${esc(t(state.lang, 'testClearBtn'))}"
              aria-label="${esc(t(state.lang, 'testClearBtn'))}"
              ${state.testSending ? 'disabled' : ''}
            >${ico('trash', 16)}</button>
          </div>
        `
        : ''
    }

    <div class="test-log" data-role="test-log">${messagesHtml}</div>

    <div class="composer">
      ${attachmentHtml}
      <textarea
        class="composer-input"
        rows="2"
        data-field="testInput"
        placeholder="${esc(t(state.lang, 'testInputPlaceholder'))}"
        ${state.testSending ? 'disabled' : ''}
      >${esc(state.testInput || '')}</textarea>

      <div class="composer-bar">
        <div class="composer-controls">
          <label
            class="icon-btn"
            title="${esc(t(state.lang, 'testAttachTitle'))}"
            aria-label="${esc(t(state.lang, 'testAttachTitle'))}"
          >
            ${ico('paperclip', 16)}
            <input type="file" accept="image/*" data-field="testFile" style="display:none" ${state.testSending ? 'disabled' : ''} />
          </label>

          <button
            class="composer-model-btn"
            type="button"
            data-action="open-model-picker"
            data-mode="test"
            data-value="${esc(activeModel)}"
            title="${esc(activeModel)}"
          >
            <span class="composer-model-prefix">${esc(t(state.lang, 'testModelPrefix'))}</span>
            <span class="composer-model-label">${esc(activeModel)}</span>
            ${ico('down', 14)}
          </button>

          <span class="composer-reasoning-wrap">
            <span class="composer-reasoning-prefix">${esc(t(state.lang, 'testReasoningPrefix'))}</span>
            <select
              class="select composer-reasoning-select"
              data-field="testReasoningSelect"
              aria-label="${esc(t(state.lang, 'defaultReasoning'))}"
            >
              <option value="" ${!state.testReasoning ? 'selected' : ''}>auto</option>
              ${reasoningLevels
                .map(
                  (lvl) =>
                    `<option value="${lvl}" ${lvl === state.testReasoning ? 'selected' : ''}>${lvl}</option>`,
                )
                .join('')}
            </select>
          </span>
        </div>

        ${
          state.testSending
            ? `
              <button
                class="composer-send-btn"
                type="button"
                data-action="test-stop"
                title="${esc(t(state.lang, 'testStopBtn'))}"
                aria-label="${esc(t(state.lang, 'testStopBtn'))}"
              >${ico('stop', 16)}</button>
            `
            : `
              <button
                class="composer-send-btn"
                type="button"
                data-action="test-send"
                title="${esc(t(state.lang, 'testSendBtn'))}"
                aria-label="${esc(t(state.lang, 'testSendBtn'))}"
                ${!canSend ? 'disabled' : ''}
              >${ico('send', 16)}</button>
            `
        }
      </div>
    </div>
  `;
}
