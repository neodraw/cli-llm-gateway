// Pure HTML renderer for the Stats tab (KPIs, extended telemetry, stacked 7-day bar chart, color-coded provider bars).

import { t } from './i18n.mjs';

const PROVIDER_COLORS = Object.freeze({
  opencode: '#0ea5e9',
  claudecode: '#d97706',
  kiro: '#7c3aed',
  codex: '#10b981',
  antigravity: '#2563eb',
  mistral: '#f97316',
});

function colorForProvider(id) {
  return PROVIDER_COLORS[id] || '#52525b';
}

function formatCompactNum(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(Math.round(num));
}

function formatLatency(ms, lang) {
  const val = Number(ms || 0);
  if (!val) return `0 ${t(lang, 'msUnit')}`;
  if (val >= 1000) return `${(val / 1000).toFixed(1)} ${t(lang, 'secUnit')}`;
  return `${Math.round(val)} ${t(lang, 'msUnit')}`;
}

function formatUsd(val) {
  const n = Number(val || 0);
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

export function renderStatsTab({ state, esc }) {
  const totals = state.stats?.totals || {
    requests: 0,
    totalTokens: 0,
    cacheReadTokens: 0,
    reasoningTokens: 0,
    savedUsd: 0,
    avgMs: 0,
    rateLimits429: 0,
  };

  // Show extended telemetry chips only when non-zero to avoid visual noise.
  const metaParts = [];
  if (totals.cacheReadTokens > 0) {
    metaParts.push(`${t(state.lang, 'metaCacheHits')}: <strong>${formatCompactNum(totals.cacheReadTokens)}</strong>`);
  }
  if (totals.reasoningTokens > 0) {
    metaParts.push(`${t(state.lang, 'metaReasoning')}: <strong>${formatCompactNum(totals.reasoningTokens)}</strong>`);
  }
  if (totals.savedUsd > 0) {
    metaParts.push(`${t(state.lang, 'metaSaved')}: <strong>${formatUsd(totals.savedUsd)}</strong>`);
  }
  const metaStripHtml = metaParts.length
    ? `<div class="stats-meta-strip">${metaParts.map((p) => `<span>${p}</span>`).join('')}</div>`
    : '';

  const metric = state.statsMetric === 'tokens' ? 'tokens' : 'requests';
  const daily = Array.isArray(state.stats?.daily) ? state.stats.daily : [];
  const getDayVal = (d) => Number(metric === 'tokens' ? d.tokens || 0 : d.requests || 0);
  const maxDayVal = Math.max(1, ...daily.map(getDayVal));
  const wdNames = t(state.lang, 'weekdays');
  const labelById = Object.fromEntries(state.providers.map((p) => [p.id, p.label]));

  const barsHtml = daily
    .map((d, idx) => {
      const val = getDayVal(d);
      const pct = val > 0 ? Math.max(10, Math.round((val / maxDayVal) * 100)) : 4;
      const isToday = idx === daily.length - 1;
      const dayIdx = new Date(`${d.date}T12:00:00`).getDay();
      const dayLbl = wdNames[dayIdx] || d.date.slice(5);

      const provMap = metric === 'tokens' ? d.tokensByProvider || {} : d.byProvider || {};
      const provSegments = Object.entries(provMap).filter(([, count]) => Number(count) > 0);
      const segmentsHtml =
        val > 0 && provSegments.length > 0
          ? provSegments
              .map(([pid, count]) => {
                const segPct = (Number(count) / val) * 100;
                return `<span class="bar-seg" style="height:${segPct.toFixed(2)}%;background:${colorForProvider(pid)}" title="${esc(labelById[pid] || pid)}: ${formatCompactNum(count)}"></span>`;
              })
              .join('')
          : '';

      const tooltip =
        provSegments.length > 0
          ? `${d.date}: ${formatCompactNum(val)} (${provSegments.map(([pid, c]) => `${labelById[pid] || pid} ${formatCompactNum(c)}`).join(', ')})`
          : `${d.date}: ${formatCompactNum(val)}`;

      return `
        <div class="bar-col ${isToday ? 'is-today' : ''}" title="${esc(tooltip)}">
          <span class="bar-num">${val > 0 ? formatCompactNum(val) : ''}</span>
          <div class="bar-fill ${segmentsHtml ? 'is-stacked' : ''}" style="height:${pct}%">${segmentsHtml}</div>
          <span class="bar-day">${esc(dayLbl)}</span>
        </div>
      `;
    })
    .join('');

  const getProvVal = (v) => Number(metric === 'tokens' ? v.totalTokens || 0 : v.requests || 0);
  const provStatsEntries = Object.entries(state.stats?.providers || {}).sort(
    (a, b) => getProvVal(b[1]) - getProvVal(a[1]),
  );
  const maxProvVal = Math.max(1, ...provStatsEntries.map(([, v]) => getProvVal(v)));

  const provBarsHtml = provStatsEntries.length
    ? provStatsEntries
        .map(([id, v]) => {
          const val = getProvVal(v);
          const pct = val > 0 ? Math.max(4, Math.round((val / maxProvVal) * 100)) : 0;
          const color = colorForProvider(id);
          const extra = [
            `${v.ok} ok`,
            v.errors ? `${v.errors} err` : '',
            v.totalTokens ? `${formatCompactNum(v.totalTokens)} tok` : '',
            v.cacheReadTokens ? `${formatCompactNum(v.cacheReadTokens)} cache` : '',
            v.savedUsd ? formatUsd(v.savedUsd) : '',
          ]
            .filter(Boolean)
            .join(' · ');
          return `
            <div class="prov-bar-row" title="${esc(id)}: ${esc(extra)}">
              <span class="prov-bar-name">
                <span class="prov-bar-dot" style="background:${color}"></span>
                <span>${esc(labelById[id] || id)}</span>
              </span>
              <div class="prov-bar-track"><div class="prov-bar-fill" style="width:${pct}%;background:${color}"></div></div>
              <span class="prov-bar-val">${esc(formatCompactNum(val))}</span>
            </div>
          `;
        })
        .join('')
    : `<div class="empty-note">${esc(t(state.lang, 'noStatsYet'))}</div>`;

  return `
    <div class="kpi-grid">
      <div>
        <div class="kpi-val">${esc(formatCompactNum(totals.requests))}</div>
        <div class="kpi-lbl">${esc(t(state.lang, 'kpiRequests'))}</div>
      </div>
      <div>
        <div class="kpi-val">${esc(formatCompactNum(totals.totalTokens))}</div>
        <div class="kpi-lbl">${esc(t(state.lang, 'kpiTokens'))}</div>
      </div>
      <div>
        <div class="kpi-val">${esc(formatLatency(totals.avgMs, state.lang))}</div>
        <div class="kpi-lbl">${esc(t(state.lang, 'kpiAvgLatency'))}</div>
      </div>
      <div>
        <div class="kpi-val ${totals.rateLimits429 > 0 ? 'is-warn' : ''}">${esc(totals.rateLimits429 || 0)}</div>
        <div class="kpi-lbl">${esc(t(state.lang, 'kpiErrors429'))}</div>
      </div>
    </div>

    ${metaStripHtml}

    <div class="chart-section">
      <div class="chart-head">
        <div class="chart-title">${esc(t(state.lang, 'chartTitle7d'))}</div>
        <div class="metric-switch" role="group">
          <button
            class="metric-btn ${metric === 'requests' ? 'is-active' : ''}"
            type="button"
            data-action="stats-metric"
            data-metric="requests"
          >${esc(t(state.lang, 'statsMetricRequests'))}</button>
          <button
            class="metric-btn ${metric === 'tokens' ? 'is-active' : ''}"
            type="button"
            data-action="stats-metric"
            data-metric="tokens"
          >${esc(t(state.lang, 'statsMetricTokens'))}</button>
        </div>
      </div>
      <div class="bar-chart">${barsHtml}</div>
    </div>

    <div class="prov-bars">${provBarsHtml}</div>
  `;
}
