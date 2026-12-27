// Pure HTML renderer for the Test chat tab (base presets select + custom model input + chat transcript + image picker).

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
]);

function hasExplicitProviderOrPreset(modelId) {
  const s = String(modelId || '').trim();
  if (!s) return false;
  const low = s.toLowerCase();
  if (low === 'auto' || low === 'default') return true;
  if (low.startsWith('free:') || low.startsWith('cheap:') || low.startsWith('balanced:')) return true;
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

export function renderTestTab({ state, esc, ico, baseModelGroups }) {
  const selectValue = state.testModel || 'auto';

  const optionsHtml = [
    `<option value="auto" ${selectValue === 'auto' ? 'selected' : ''}>auto</option>`,
    ...baseModelGroups.map(
      (g) => `
        <optgroup label="${esc(g.label)}">
          ${g.items
            .map(
              (id) =>
                `<option value="${esc(id)}" ${selectValue === id ? 'selected' : ''}>${esc(id)}</option>`,
            )
            .join('')}
        </optgroup>
      `,
    ),
  ].join('');

  const messagesHtml = state.testMessages.length
    ? state.testMessages
        .map((m) => {
          const roleClass = m.role === 'user' ? 'is-user' : m.isError ? 'is-error' : 'is-assistant';
          const roleLabel =
            m.role === 'user'
              ? t(state.lang, 'testRoleUser')
              : m.isError
                ? t(state.lang, 'testRoleError')
                : m.meta || t(state.lang, 'testRoleAssistant');
          const imgHtml = m.imageDataUrl
            ? `<img class="test-msg-img" src="${esc(m.imageDataUrl)}" alt="${esc(m.imageName || 'image')}" />`
            : '';
          return `
            <div class="test-msg ${roleClass}">
              <div class="test-msg-meta">${esc(roleLabel)}</div>
              ${imgHtml}
              <div class="test-msg-text">${esc(m.text || (m.streaming ? '…' : ''))}</div>
            </div>
          `;
        })
        .join('')
    : `<div class="empty-note">${esc(t(state.lang, 'testEmptyHint'))}</div>`;

  const logBarHtml = state.testMessages.length
    ? `
      <div class="test-log-bar">
        <span class="test-log-title">${esc(t(state.lang, 'testChatLabel'))} · ${state.testMessages.length}</span>
        <button
          class="test-clear-btn"
          type="button"
          data-action="test-clear"
          ${state.testSending ? 'disabled' : ''}
        >
          ${ico('x', 13)}
          <span>${esc(t(state.lang, 'testClearBtn'))}</span>
        </button>
      </div>
    `
    : '';

  const attachPreviewHtml = state.testAttachment
    ? `
      <div class="test-attach-bar">
        <img class="test-attach-thumb" src="${esc(state.testAttachment.dataUrl)}" alt="" />
        <span class="test-attach-name">${esc(state.testAttachment.name)}</span>
        <button
          class="icon-btn"
          type="button"
          data-action="test-remove-file"
          title="${esc(t(state.lang, 'testRemoveFile'))}"
          aria-label="${esc(t(state.lang, 'testRemoveFile'))}"
        >
          ${ico('x', 14)}
        </button>
      </div>
    `
    : '';

  const reasoningLevels = ['off', 'low', 'medium', 'high', 'max'];
  const selectedReasoning = state.testReasoning || '';
  const reasoningOptionsHtml = [
    `<option value="" ${!selectedReasoning ? 'selected' : ''}>auto</option>`,
    ...reasoningLevels.map(
      (lvl) => `<option value="${lvl}" ${selectedReasoning === lvl ? 'selected' : ''}>${lvl}</option>`,
    ),
  ].join('');

  return `
    <div class="test-wrap">
      <div class="test-toolbar">
        <select class="select test-preset-select" data-field="testPresetSelect" aria-label="${esc(t(state.lang, 'testModelLabel'))}">
          ${optionsHtml}
        </select>
        <input
          class="input test-model-input"
          type="text"
          spellcheck="false"
          autocomplete="off"
          data-field="testModelInput"
          value="${esc(state.testCustomModel)}"
          placeholder="${esc(t(state.lang, 'testModelPlaceholder'))}"
        />
        <select class="select test-reasoning-select" data-field="testReasoningSelect" aria-label="${esc(t(state.lang, 'testReasoningLabel'))}">
          ${reasoningOptionsHtml}
        </select>
      </div>

      <div class="test-log-box">
        ${logBarHtml}
        <div class="test-log" data-role="test-log">${messagesHtml}</div>
      </div>

      <div class="test-composer">
        ${attachPreviewHtml}
        <div class="test-input-row">
          <input
            type="file"
            accept="image/*"
            data-field="testFile"
            class="sr-only"
            id="test-file-input"
          />
          <label
            class="icon-btn test-attach-btn"
            for="test-file-input"
            title="${esc(t(state.lang, 'testAttachTitle'))}"
            aria-label="${esc(t(state.lang, 'testAttachTitle'))}"
          >
            ${ico('paperclip', 16)}
          </label>
          <textarea
            class="textarea test-input"
            rows="1"
            data-field="testInput"
            placeholder="${esc(t(state.lang, 'testInputPlaceholder'))}"
            ${state.testSending ? 'disabled' : ''}
          >${esc(state.testInput)}</textarea>
          ${
            state.testSending
              ? `
            <button
              class="btn-primary test-send-btn is-stop"
              type="button"
              data-action="test-stop"
              title="${esc(t(state.lang, 'testStopBtn'))}"
            >
              ${ico('stop', 15)}
            </button>
          `
              : `
            <button
              class="btn-primary test-send-btn"
              type="button"
              data-action="test-send"
              title="${esc(t(state.lang, 'testSendBtn'))}"
              ${!state.testInput.trim() && !state.testAttachment ? 'disabled' : ''}
            >
              ${ico('send', 15)}
            </button>
          `
          }
        </div>
      </div>
    </div>
  `;
}
