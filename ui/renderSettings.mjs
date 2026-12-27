// Pure HTML renderer for Settings tab (2-column split on desktop, 2-screen on mobile).

import { LANG_OPTIONS, t } from './i18n.mjs';
import { renderInfoButton } from './components.mjs';

const SETTINGS_SECTIONS = [
  { id: 'interface', icon: 'globe', labelKey: 'settingsGroupInterface' },
  { id: 'providers', icon: 'zap', labelKey: 'settingsGroupProviders' },
  { id: 'security', icon: 'shield', labelKey: 'settingsGroupSecurity' },
  { id: 'control', icon: 'server', labelKey: 'settingsGroupControl' },
];

export function renderSettingsTab({ state, esc, ico }) {
  const activeSectionId = SETTINGS_SECTIONS.some((s) => s.id === state.settingsSection)
    ? state.settingsSection
    : 'interface';
  const activeSection = SETTINGS_SECTIONS.find((s) => s.id === activeSectionId) || SETTINGS_SECTIONS[0];

  const net = state.network || {};
  const pendingOrigins = Array.isArray(net.pendingOrigins) ? net.pendingOrigins : [];

  const sidebarHtml = SETTINGS_SECTIONS.map((sec) => {
    const isActive = sec.id === activeSection.id;
    const pendingCount = sec.id === 'security' ? pendingOrigins.length : 0;
    return `
      <button
        class="side-item ${isActive ? 'is-active' : ''}"
        type="button"
        data-action="select-settings-section"
        data-section="${sec.id}"
      >
        <span class="side-item-head">
          <span class="heading-ico" aria-hidden="true">${ico(sec.icon, 14)}</span>
          <span class="side-item-label">${esc(t(state.lang, sec.labelKey))}</span>
        </span>
        <span class="side-item-meta">
          ${pendingCount > 0 ? `<span class="settings-pending-count">${pendingCount}</span>` : ''}
          <span class="prov-side-chev" aria-hidden="true">${ico('right', 16)}</span>
        </span>
      </button>
    `;
  }).join('');

  let sectionBodyHtml = '';
  if (activeSection.id === 'interface') {
    sectionBodyHtml = renderInterfaceSection({ state, esc, ico });
  } else if (activeSection.id === 'providers') {
    sectionBodyHtml = renderProvidersSection({ state, esc, ico });
  } else if (activeSection.id === 'security') {
    sectionBodyHtml = renderSecuritySection({ state, esc, ico, net, pendingOrigins });
  } else {
    sectionBodyHtml = renderControlSection({ state, esc, ico });
  }

  const sectionTitle = t(state.lang, activeSection.labelKey);

  return `
    <aside class="split-sidebar" aria-label="${esc(t(state.lang, 'tabSettings'))}">
      ${sidebarHtml}
    </aside>
    <div class="split-main">
      <div class="prov-scroll">
        <div class="prov-mobile-back">
          <button class="icon-btn" type="button" data-action="settings-back" aria-label="${esc(t(state.lang, 'backBtn'))}">
            ${ico('left', 16)}
          </button>
          <h2 class="prov-heading" style="margin-bottom:0">${esc(sectionTitle)}</h2>
        </div>
        <h2 class="prov-heading is-desktop-only">${esc(sectionTitle)}</h2>
        <div class="settings-view">
          ${sectionBodyHtml}
        </div>
      </div>
    </div>
  `;
}

function renderInterfaceSection({ state, esc, ico }) {
  return `
    <div class="settings-row">
      <span class="field-label-wrap">
        <span class="heading-ico" aria-hidden="true">${ico('globe', 14)}</span>
        <span class="field-label">${esc(t(state.lang, 'settingsLangLabel'))}</span>
      </span>
      <select class="select settings-select" data-field="langSelect" aria-label="${esc(t(state.lang, 'settingsLangLabel'))}">
        ${LANG_OPTIONS.map(
          (o) => `<option value="${o.code}" ${o.code === state.lang ? 'selected' : ''}>${o.label}</option>`,
        ).join('')}
      </select>
    </div>
  `;
}

function renderProvidersSection({ state, esc, ico }) {
  const fb = state.config?.fallback || { enabled: false, chain: ['', '', ''] };
  const fbChain = Array.isArray(fb.chain) ? fb.chain : ['', '', ''];
  const wp = state.config?.warmPool || { enabled: false, ttlMs: 300_000 };
  const wpActive = Array.isArray(state.warmPool?.active) ? state.warmPool.active : [];
  const installedProviders = (state.providers || []).filter(
    (p) => p.installed && state.config?.providers?.[p.id]?.enabled !== false,
  );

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

  return `
    <div class="settings-row settings-row-stack">
      <div class="settings-row-head">
        <span class="field-label-wrap">
          <span class="heading-ico" aria-hidden="true">${ico('repeat', 14)}</span>
          <span class="field-label">${esc(t(state.lang, 'settingsFallbackLabel'))}</span>
          ${renderInfoButton({
            id: 'settings-fallback',
            label: t(state.lang, 'settingsFallbackLabel'),
            text: t(state.lang, 'settingsFallbackHint'),
            openInfoId: state.openInfoId,
            esc,
            ico,
          })}
        </span>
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

    <div class="section-divider"></div>

    <div class="settings-row settings-row-stack">
      <div class="settings-row-head">
        <span class="field-label-wrap">
          <span class="heading-ico" aria-hidden="true">${ico('zap', 14)}</span>
          <span class="field-label">${esc(t(state.lang, 'settingsWarmPoolLabel'))}</span>
          ${renderInfoButton({
            id: 'settings-warmpool',
            label: t(state.lang, 'settingsWarmPoolLabel'),
            text: t(state.lang, 'settingsWarmPoolHint'),
            openInfoId: state.openInfoId,
            esc,
            ico,
          })}
        </span>
        <label class="switch">
          <input
            type="checkbox"
            data-action="toggle-warm-pool"
            ${wp.enabled ? 'checked' : ''}
          />
          <span class="switch-track"></span>
        </label>
      </div>
      ${
        wp.enabled
          ? `
            <div class="fallback-chain">
              <select class="select settings-select" data-field="warmPoolTtl" aria-label="${esc(t(state.lang, 'settingsWarmPoolTtl'))}">
                <option value="300000" ${(wp.ttlMs || 300_000) === 300_000 ? 'selected' : ''}>5 min</option>
                <option value="900000" ${wp.ttlMs === 900_000 ? 'selected' : ''}>15 min</option>
                <option value="1800000" ${wp.ttlMs === 1_800_000 ? 'selected' : ''}>30 min</option>
              </select>
              ${
                wpActive.length > 0
                  ? `<span class="field-hint">${esc(t(state.lang, 'settingsWarmPoolActive'))}: ${esc(wpActive.map((a) => a.provider).join(', '))}</span>`
                  : ''
              }
              <button class="btn-ghost" type="button" data-action="cooldown-warm-pool" ${wpActive.length === 0 ? 'disabled' : ''}>
                ${esc(t(state.lang, 'settingsWarmPoolCooldown'))}
              </button>
            </div>
          `
          : ''
      }
    </div>
  `;
}

function renderSecuritySection({ state, esc, ico, net, pendingOrigins }) {
  const savedApiKey = state.apiKeyFromEnv ? (state.apiKey || '') : (state.apiKey || state.config?.apiKey || '');
  const hasApiKey = Boolean(state.apiKeySet || state.apiKeyFromEnv || savedApiKey.trim());
  const draftApiKey = state.apiKeyDraft !== undefined && state.apiKeyDraft !== null ? state.apiKeyDraft : savedApiKey;
  const apiKeyDirty = !state.apiKeyFromEnv && draftApiKey.trim() !== savedApiKey.trim();
  const apiKeyCopied = Boolean(draftApiKey.trim()) && state.copiedId === draftApiKey.trim();

  const allowLan = Boolean(net.allowLan ?? state.config?.network?.allowLan);
  const lanUrls = Array.isArray(net.lanUrls) ? net.lanUrls : [];
  const primaryLanUrl = net.primaryLanUrl || lanUrls[0] || '';
  const allowedOrigins = Array.isArray(net.allowedOrigins)
    ? net.allowedOrigins
    : Array.isArray(state.config?.network?.allowedOrigins)
      ? state.config.network.allowedOrigins
      : [];
  const corsDraft = String(state.corsOriginDraft || '');

  const apiKeyInlineHtml = state.apiKeyFromEnv
    ? draftApiKey.trim()
      ? `
        <div class="api-key-inline-actions">
          <button
            class="icon-btn ${apiKeyCopied ? 'is-copied' : ''}"
            type="button"
            data-action="copy-api-key"
            title="${esc(t(state.lang, 'settingsApiKeyCopy'))}"
            aria-label="${esc(t(state.lang, 'settingsApiKeyCopy'))}"
          >${ico(apiKeyCopied ? 'check' : 'copy', 16)}</button>
        </div>
      `
      : ''
    : draftApiKey.trim()
      ? `
        <div class="api-key-inline-actions">
          <button
            class="icon-btn ${apiKeyCopied ? 'is-copied' : ''}"
            type="button"
            data-action="copy-api-key"
            title="${esc(t(state.lang, 'settingsApiKeyCopy'))}"
            aria-label="${esc(t(state.lang, 'settingsApiKeyCopy'))}"
          >${ico(apiKeyCopied ? 'check' : 'copy', 16)}</button>
          <button
            class="icon-btn"
            type="button"
            data-action="generate-api-key"
            title="${esc(t(state.lang, 'settingsApiKeyReplace'))}"
            aria-label="${esc(t(state.lang, 'settingsApiKeyReplace'))}"
          >${ico('rotate', 16)}</button>
        </div>
      `
      : `
        <button
          class="api-key-inline-btn"
          type="button"
          data-action="generate-api-key"
        >${esc(t(state.lang, 'settingsApiKeyGenerate'))}</button>
      `;

  return `
    <div class="settings-row settings-row-stack">
      <span class="field-label-wrap">
        <span class="heading-ico" aria-hidden="true">${ico('key', 14)}</span>
        <span class="field-label">${esc(t(state.lang, 'settingsApiKeyLabel'))}</span>
        ${renderInfoButton({
          id: 'settings-apikey',
          label: t(state.lang, 'settingsApiKeyLabel'),
          text: t(state.lang, state.apiKeyFromEnv ? 'settingsApiKeyEnvNote' : 'settingsApiKeyHint'),
          openInfoId: state.openInfoId,
          esc,
          ico,
        })}
      </span>
      <div class="api-key-control is-full">
        <div class="api-key-box">
          <input
            class="input api-key-input"
            type="text"
            spellcheck="false"
            autocomplete="off"
            data-field="apiKeyInput"
            value="${esc(draftApiKey)}"
            placeholder="${esc(t(state.lang, 'settingsApiKeyOff'))}"
            ${state.apiKeyFromEnv ? 'disabled' : ''}
          />
          ${apiKeyInlineHtml}
        </div>
        ${
          !state.apiKeyFromEnv
            ? `<button
                class="btn-primary"
                type="button"
                data-action="save-api-key"
                ${!apiKeyDirty || state.savingApiKey ? 'disabled' : ''}
              >${esc(t(state.lang, 'saveBtn'))}</button>`
            : ''
        }
      </div>
    </div>

    <div class="section-divider"></div>

    <div class="settings-row settings-row-stack">
      <div class="settings-row-head">
        <span class="field-label-wrap">
          <span class="heading-ico" aria-hidden="true">${ico('globe', 14)}</span>
          <span class="field-label">${esc(t(state.lang, 'settingsLanLabel'))}</span>
          ${renderInfoButton({
            id: 'settings-lan',
            label: t(state.lang, 'settingsLanLabel'),
            text: t(state.lang, 'settingsLanHint'),
            openInfoId: state.openInfoId,
            esc,
            ico,
          })}
        </span>
        <label class="switch">
          <input
            type="checkbox"
            data-action="toggle-allow-lan"
            ${allowLan ? 'checked' : ''}
            ${!hasApiKey && !allowLan ? 'disabled' : ''}
          />
          <span class="switch-track"></span>
        </label>
      </div>
      ${!hasApiKey ? `<span class="field-hint">${esc(t(state.lang, 'settingsLanNeedsKey'))}</span>` : ''}
      ${
        allowLan && primaryLanUrl
          ? `
            <div class="network-origins-list">
              <div class="network-origin-row">
                <span class="network-origin-url">${esc(primaryLanUrl)}</span>
                <button
                  class="icon-btn ${state.copiedId === primaryLanUrl ? 'is-copied' : ''}"
                  type="button"
                  data-action="copy-endpoint"
                  data-url="${esc(primaryLanUrl)}"
                  title="${esc(t(state.lang, 'copyEndpointTitle'))}"
                >${ico(state.copiedId === primaryLanUrl ? 'check' : 'copy', 15)}</button>
              </div>
            </div>
          `
          : ''
      }
    </div>

    <div class="section-divider"></div>

    <div class="settings-row settings-row-stack">
      <span class="field-label-wrap">
        <span class="heading-ico" aria-hidden="true">${ico('shield', 14)}</span>
        <span class="field-label">${esc(t(state.lang, 'settingsCorsLabel'))}</span>
        ${renderInfoButton({
          id: 'settings-cors',
          label: t(state.lang, 'settingsCorsLabel'),
          text: t(state.lang, 'settingsCorsHint'),
          openInfoId: state.openInfoId,
          esc,
          ico,
        })}
      </span>
      ${
        pendingOrigins.length > 0
          ? `
            <div class="network-pending-block">
              <div class="network-subhead">${esc(t(state.lang, 'settingsCorsPending'))}</div>
              <div class="network-origins-list">
                ${pendingOrigins
                  .map(
                    (item) => `
                      <div class="network-origin-row is-pending">
                        <div class="network-origin-info">
                          <span class="network-origin-url">${esc(item.origin)}</span>
                          <span class="network-origin-meta">${esc(item.ip || '')}${item.count > 1 ? ` · ×${item.count}` : ''}</span>
                        </div>
                        <div class="network-origin-actions">
                          <button
                            class="btn-primary btn-sm"
                            type="button"
                            data-action="approve-cors-origin"
                            data-origin="${esc(item.origin)}"
                          >${esc(t(state.lang, 'settingsCorsApprove'))}</button>
                          <button
                            class="icon-btn"
                            type="button"
                            data-action="dismiss-cors-origin"
                            data-origin="${esc(item.origin)}"
                            aria-label="${esc(t(state.lang, 'closeBtn'))}"
                          >${ico('x', 14)}</button>
                        </div>
                      </div>
                    `,
                  )
                  .join('')}
              </div>
            </div>
          `
          : ''
      }
      ${
        allowedOrigins.length > 0
          ? `
            <div class="network-origins-list">
              ${allowedOrigins
                .map(
                  (origin) => `
                    <div class="network-origin-row">
                      <span class="network-origin-url">${esc(origin)}</span>
                      <button
                        class="icon-btn"
                        type="button"
                        data-action="remove-cors-origin"
                        data-origin="${esc(origin)}"
                        aria-label="${esc(t(state.lang, 'closeBtn'))}"
                      >${ico('x', 14)}</button>
                    </div>
                  `,
                )
                .join('')}
            </div>
          `
          : `<span class="field-hint">${esc(t(state.lang, 'settingsCorsEmpty'))}</span>`
      }
      <div class="api-key-control is-full">
        <input
          class="input network-origin-input"
          type="text"
          spellcheck="false"
          autocomplete="off"
          data-field="corsOriginInput"
          value="${esc(corsDraft)}"
          placeholder="${esc(t(state.lang, 'settingsCorsPlaceholder'))}"
        />
        <button
          class="btn-ghost"
          type="button"
          data-action="add-cors-origin"
          ${!corsDraft.trim() ? 'disabled' : ''}
        >${esc(t(state.lang, 'settingsCorsAdd'))}</button>
      </div>
    </div>
  `;
}

function renderControlSection({ state, esc, ico }) {
  const autostartHtml = state.autostart?.supported
    ? `
      <div class="settings-row">
        <span class="field-label-wrap">
          <span class="heading-ico" aria-hidden="true">${ico('power', 14)}</span>
          <span class="field-label">${esc(t(state.lang, 'autostartLabel'))}</span>
        </span>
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
    ${autostartHtml}

    <div class="settings-row">
      <span class="field-label-wrap">
        <span class="heading-ico" aria-hidden="true">${ico('activity', 14)}</span>
        <span class="field-label">${esc(t(state.lang, 'settingsPauseLabel'))}</span>
      </span>
      <label class="switch">
        <input
          type="checkbox"
          data-action="toggle-accept-requests"
          ${!state.paused ? 'checked' : ''}
        />
        <span class="switch-track"></span>
      </label>
    </div>

    <div class="settings-row">
      <span class="field-label-wrap">
        <span class="heading-ico" aria-hidden="true">${ico('server', 14)}</span>
        <span class="field-label">${esc(t(state.lang, 'settingsRestartLabel'))}</span>
      </span>
      <button class="btn-ghost" type="button" data-action="restart">
        ${esc(t(state.lang, 'settingsRestartBtn'))}
      </button>
    </div>
  `;
}
