// In-memory + JSONL persistent statistics store with 7-day daily buckets
// and extended telemetry (cacheReadTokens, reasoningTokens, savedUsd).

import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';

import { sanitizeApiErrorMessage } from './openaiFormatPure.mjs';

function dayKeyOf(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function roundUsd(v) {
  return Math.round(Number(v || 0) * 10000) / 10000;
}

export function createStatsStore(statsLogPath) {
  const startedAt = new Date().toISOString();
  const startedAtMs = Date.now();
  const byProvider = {};
  const byDay = {};

  const ensureProvider = (provider) => {
    if (!byProvider[provider]) {
      byProvider[provider] = {
        requests: 0,
        ok: 0,
        errors: 0,
        rateLimits429: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        savedUsd: 0,
        totalMs: 0,
        avgMs: 0,
        lastStatus: null,
        lastModel: null,
        lastError: null,
        lastUsedAt: null,
      };
    }
    return byProvider[provider];
  };

  const applyEntry = (entry) => {
    if (!entry || !entry.provider) return;
    const s = ensureProvider(entry.provider);
    s.requests += 1;
    if (entry.ok) s.ok += 1;
    else s.errors += 1;
    if (entry.status === 429) s.rateLimits429 += 1;
    s.promptTokens += Number(entry.promptTokens || 0);
    s.completionTokens += Number(entry.completionTokens || 0);
    s.totalTokens += Number(entry.totalTokens || 0);
    s.cacheReadTokens += Number(entry.cacheReadTokens || 0);
    s.cacheWriteTokens += Number(entry.cacheWriteTokens || 0);
    s.reasoningTokens += Number(entry.reasoningTokens || 0);
    s.savedUsd = roundUsd(s.savedUsd + Number(entry.costUsd || 0));
    s.totalMs += Number(entry.ms || 0);
    s.avgMs = s.requests > 0 ? Math.round(s.totalMs / s.requests) : 0;
    s.lastStatus = entry.status ?? null;
    s.lastModel = entry.model ?? s.lastModel;
    s.lastError = entry.ok ? null : (entry.error || s.lastError);
    s.lastUsedAt = entry.ts || new Date().toISOString();

    const dk = dayKeyOf(entry.ts);
    if (!byDay[dk]) {
      byDay[dk] = { date: dk, requests: 0, tokens: 0, errors: 0, byProvider: {}, tokensByProvider: {} };
    }
    byDay[dk].requests += 1;
    const tokCount = Number(entry.totalTokens || 0);
    byDay[dk].tokens += tokCount;
    byDay[dk].byProvider[entry.provider] = (byDay[dk].byProvider[entry.provider] || 0) + 1;
    byDay[dk].tokensByProvider[entry.provider] = (byDay[dk].tokensByProvider[entry.provider] || 0) + tokCount;
    if (!entry.ok) byDay[dk].errors += 1;
  };

  // Hydrate counters from existing JSONL log on startup.
  if (statsLogPath) {
    try {
      if (fsSync.existsSync(statsLogPath)) {
        const raw = fsSync.readFileSync(statsLogPath, 'utf8');
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            applyEntry(JSON.parse(line));
          } catch {
            // Skip malformed lines.
          }
        }
      }
    } catch {
      // Ignore read failures.
    }
  }

  return {
    record(entry) {
      const normalized = {
        ts: new Date().toISOString(),
        provider: entry.provider,
        model: entry.model || 'default',
        ok: Boolean(entry.ok),
        status: entry.status ?? (entry.ok ? 200 : 502),
        ms: Math.max(0, Math.round(Number(entry.ms || 0))),
        promptTokens: Number(entry.usage?.prompt_tokens || 0),
        completionTokens: Number(entry.usage?.completion_tokens || 0),
        totalTokens: Number(entry.usage?.total_tokens || 0),
        cacheReadTokens: Number(entry.telemetry?.cacheReadTokens || 0),
        cacheWriteTokens: Number(entry.telemetry?.cacheWriteTokens || 0),
        reasoningTokens: Number(entry.telemetry?.reasoningTokens || 0),
        costUsd: roundUsd(entry.telemetry?.costUsd || 0),
        ...(entry.error ? { error: sanitizeApiErrorMessage(entry.error, { maxLength: 200 }) } : {}),
      };
      applyEntry(normalized);
      if (statsLogPath) {
        fs.mkdir(path.dirname(statsLogPath), { recursive: true })
          .then(() => fs.appendFile(statsLogPath, `${JSON.stringify(normalized)}\n`, 'utf8'))
          .catch(() => {});
      }
    },

    snapshot() {
      const totals = {
        requests: 0,
        ok: 0,
        errors: 0,
        rateLimits429: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        savedUsd: 0,
        avgMs: 0,
      };
      let totalMsSum = 0;
      for (const s of Object.values(byProvider)) {
        totals.requests += s.requests;
        totals.ok += s.ok;
        totals.errors += s.errors;
        totals.rateLimits429 += s.rateLimits429;
        totals.promptTokens += s.promptTokens;
        totals.completionTokens += s.completionTokens;
        totals.totalTokens += s.totalTokens;
        totals.cacheReadTokens += s.cacheReadTokens;
        totals.cacheWriteTokens += s.cacheWriteTokens;
        totals.reasoningTokens += s.reasoningTokens;
        totals.savedUsd = roundUsd(totals.savedUsd + s.savedUsd);
        totalMsSum += s.totalMs;
      }
      totals.avgMs = totals.requests > 0 ? Math.round(totalMsSum / totals.requests) : 0;

      const daily = [];
      const today = new Date();
      for (let i = 6; i >= 0; i--) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        const dk = dayKeyOf(d.toISOString());
        const b = byDay[dk] || { date: dk, requests: 0, tokens: 0, errors: 0, byProvider: {}, tokensByProvider: {} };
        daily.push({
          date: dk,
          requests: b.requests,
          tokens: b.tokens,
          errors: b.errors,
          byProvider: { ...(b.byProvider || {}) },
          tokensByProvider: { ...(b.tokensByProvider || {}) },
        });
      }

      return {
        ok: true,
        startedAt,
        uptimeSec: Math.round((Date.now() - startedAtMs) / 1000),
        persisted: Boolean(statsLogPath),
        totals,
        daily,
        providers: byProvider,
      };
    },

    async clear() {
      for (const k of Object.keys(byProvider)) delete byProvider[k];
      for (const k of Object.keys(byDay)) delete byDay[k];
      if (statsLogPath) {
        await fs.rm(statsLogPath, { force: true }).catch(() => {});
      }
      return this.snapshot();
    },
  };
}
