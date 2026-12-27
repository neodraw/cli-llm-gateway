// Pure HTML renderer for the Stats screen (boxless KPIs, monochrome 7-day chart + breakdown, provider table).

import { t } from './i18n.mjs';
import { renderSegmentedControl } from './components.mjs';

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

  const metaParts = [];
  if (totals.cacheReadTokens > 0) {
    metaParts.push(`${t(state.lang, 'metaCacheHits')} ${formatCompactNum(totals.cacheReadTokens)}`);
  }
  if (totals.reasoningTokens > 0) {
    metaParts.push(`${t(state.lang, 'metaReasoning')} ${formatCompactNum(totals.reasoningTokens)}`);
  }
  if (totals.savedUsd > 0) {
    metaParts.push(`${t(state.lang, 'metaSaved')} ${formatUsd(totals.savedUsd)}`);
  }
  const metaLineHtml = metaParts.length
    ? `<div class="stats-meta-line">${esc(metaParts.join(' · '))}</div>`
    : '';

  const metric = state.statsMetric === 'tokens' ? 'tokens' : 'requests';
  const daily = Array.isArray(state.stats?.daily) ? state.stats.daily : [];
  const getDayVal = (d) => Number(metric === 'tokens' ? d.tokens || 0 : d.requests || 0);
  const maxDayVal = Math.max(1, ...daily.map(getDayVal));
  const wdNames = t(state.lang, 'weekdays');
  const labelById = Object.fromEntries((state.providers || []).map((p) => [p.id, p.label]));

  const selectedDay = daily.find((d) => d.date === state.statsSelectedDate) || null;

  const barsHtml = daily
    .map((d, idx) => {
      const val = getDayVal(d);
      const pct = val > 0 ? Math.max(10, Math.round((val / maxDayVal) * 100)) : 0;
      const isToday = idx === daily.length - 1;
      const isSelected = state.statsSelectedDate === d.date;
      const dayIdx = new Date(`${d.date}T12:00:00`).getDay();
      const dayLbl = wdNames[dayIdx] || d.date.slice(5);

      const provMap = metric === 'tokens' ? d.tokensByProvider || {} : d.byProvider || {};
      const provEntries = Object.entries(provMap)
        .filter(([, count]) => Number(count) > 0)
        .sort((a, b) => Number(b[1]) - Number(a[1]));

      const tooltip = provEntries.length
        ? `${d.date}: ${provEntries.map(([id, c]) => `${labelById[id] || id} ${metric === 'tokens' ? formatCompactNum(c) : c}`).join(', ')}`
        : `${d.date}: 0`;

      return `
        <button
          class="stats-day ${isSelected ? 'is-selected' : ''}"
          type="button"
          data-action="stats-select-day"
          data-date="${esc(d.date)}"
          title="${esc(tooltip)}"
          aria-pressed="${isSelected ? 'true' : 'false'}"
        >
          <span class="stats-bar-val">${val > 0 ? esc(metric === 'tokens' ? formatCompactNum(val) : String(val)) : ''}</span>
          <span class="stats-bar-track">
            <span
              class="stats-bar-fill ${isToday && val > 0 ? 'is-today' : ''} ${val === 0 ? 'is-zero' : ''}"
              style="height:${pct}%"
            ></span>
          </span>
          <span class="stats-day-lbl">${esc(dayLbl)}</span>
        </button>
      `;
    })
    .join('');

  let selectedDayHtml = '';
  if (selectedDay) {
    const provMap = metric === 'tokens' ? selectedDay.tokensByProvider || {} : selectedDay.byProvider || {};
    const entries = Object.entries(provMap)
      .filter(([, count]) => Number(count) > 0)
      .sort((a, b) => Number(b[1]) - Number(a[1]));
    selectedDayHtml = `
      <div class="stats-day-detail">
        <span class="stats-day-detail-date">${esc(selectedDay.date)}</span>
        ${
          entries.length
            ? entries
                .map(
                  ([id, c]) =>
                    `<span class="stats-day-detail-item">${esc(labelById[id] || id)} <strong>${esc(metric === 'tokens' ? formatCompactNum(c) : String(c))}</strong></span>`,
                )
                .join('')
            : `<span class="stats-day-detail-item">0</span>`
        }
      </div>
    `;
  }

  const byProv = state.stats?.providers || state.stats?.byProvider || {};
  const provRows = Object.entries(byProv)
    .map(([id, p]) => ({
      id,
      label: labelById[id] || id,
      requests: Number(p?.requests || 0),
      tokens: Number(p?.totalTokens || 0),
      errors: Number(p?.errors || 0),
    }))
    .filter((r) => r.requests > 0 || r.tokens > 0 || r.errors > 0)
    .sort((a, b) => b.requests - a.requests);

  const tableHtml = provRows.length
    ? `
      <table class="stats-table">
        <thead>
          <tr>
            <th>${esc(t(state.lang, 'statsColProvider'))}</th>
            <th class="is-num">${esc(t(state.lang, 'statsMetricRequests'))}</th>
            <th class="is-num">${esc(t(state.lang, 'statsMetricTokens'))}</th>
            <th class="is-num">${esc(t(state.lang, 'statsColErrors'))}</th>
          </tr>
        </thead>
        <tbody>
          ${provRows
            .map(
              (r) => `
                <tr>
                  <td>${esc(r.label)}</td>
                  <td class="is-num">${esc(String(r.requests))}</td>
                  <td class="is-num">${esc(formatCompactNum(r.tokens))}</td>
                  <td class="is-num ${r.errors > 0 ? 'is-err' : 'is-zero-err'}">${r.errors > 0 ? esc(String(r.errors)) : '–'}</td>
                </tr>
              `,
            )
            .join('')}
        </tbody>
      </table>
    `
    : `<div class="empty-note">${esc(t(state.lang, 'noStatsYet'))}</div>`;

  return `
    <div class="stats-kpis">
      <div class="kpi-item">
        <div class="kpi-num">${esc(String(totals.requests || 0))}</div>
        <div class="kpi-lbl">${esc(t(state.lang, 'kpiRequests'))}</div>
      </div>
      <div class="kpi-item">
        <div class="kpi-num">${esc(formatCompactNum(totals.totalTokens || 0))}</div>
        <div class="kpi-lbl">${esc(t(state.lang, 'kpiTokens'))}</div>
      </div>
      <div class="kpi-item">
        <div class="kpi-num">${esc(formatLatency(totals.avgMs || 0, state.lang))}</div>
        <div class="kpi-lbl">${esc(t(state.lang, 'kpiAvgLatency'))}</div>
      </div>
      <div class="kpi-item">
        <div class="kpi-num ${totals.rateLimits429 > 0 ? 'is-warn' : ''}">${esc(String(totals.rateLimits429 || 0))}</div>
        <div class="kpi-lbl">${esc(t(state.lang, 'kpiErrors429'))}</div>
      </div>
    </div>

    ${metaLineHtml}

    <div class="section-divider"></div>

    <div class="stats-chart-head">
      <span class="section-title" style="margin-bottom:0">${esc(t(state.lang, 'chartTitle7d'))}</span>
      ${renderSegmentedControl({
        action: 'stats-metric',
        dataKey: 'metric',
        value: metric,
        ariaLabel: t(state.lang, 'chartTitle7d'),
        esc,
        options: [
          { value: 'requests', label: t(state.lang, 'statsMetricRequests') },
          { value: 'tokens', label: t(state.lang, 'statsMetricTokens') },
        ],
      })}
    </div>

    <div class="stats-bars">${barsHtml}</div>
    ${selectedDayHtml}

    <div class="section-divider"></div>

    ${tableHtml}
  `;
}
