// Pure parsers for live CLI model catalogs and OpenAI /v1/models & /v1/presets builders.

import { MODEL_PRESETS, PROVIDER_IDS } from './presets.mjs';
import { formatCanonicalModelId } from './routingPure.mjs';
import { stripAnsi } from './outputParserPure.mjs';

export function buildPresetsList({ availableProviders = {}, onlyAvailable = false } = {}) {
  const list = MODEL_PRESETS.map((p) => ({
    ...p,
    available: Boolean(availableProviders[p.provider]),
  }));
  return onlyAvailable ? list.filter((p) => p.available) : list;
}

export function parseOpenCodeModelsOutput(stdout = '') {
  const seen = new Set();
  const models = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = stripAnsi(rawLine).trim();
    if (!line) continue;
    const token = line.split(/\s+/)[0];
    if (!token || !token.includes('/') || token.startsWith('http')) continue;
    if (!/^[a-z0-9._-]+\/[a-z0-9._:/-]+$/i.test(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    models.push(token);
  }
  return models;
}

export function parseKiroModelsOutput(stdout = '') {
  const cleaned = stripAnsi(stdout).trim();
  if (!cleaned) return [];
  try {
    const parsed = JSON.parse(cleaned);
    const list = Array.isArray(parsed?.models) ? parsed.models : Array.isArray(parsed) ? parsed : [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const id = String(item?.model_id || item?.model_name || item?.id || '').trim();
      if (!id || id.toLowerCase() === 'auto' || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  } catch {
    return [];
  }
}

export function parseCodexModelsCache(rawText = '') {
  const cleaned = String(rawText || '').trim();
  if (!cleaned) return [];
  try {
    const parsed = JSON.parse(cleaned);
    const list = Array.isArray(parsed?.models) ? parsed.models : Array.isArray(parsed) ? parsed : [];
    const listed = list.filter((m) => String(m?.visibility || '').toLowerCase() === 'list');
    const source = listed.length > 0 ? listed : list;
    const seen = new Set();
    const out = [];
    for (const item of source) {
      const slug = String(item?.slug || item?.id || '').trim();
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      out.push(slug);
    }
    return out;
  } catch {
    return [];
  }
}

export function parseAntigravityModelsOutput(stdout = '') {
  const seen = new Set();
  const out = [];
  for (const rawLine of String(stdout || '').split('\n')) {
    // Strip carriage-return spinner frames and ANSI sequences, keeping the final segment on the line.
    const lastSegment = rawLine.split('\r').pop() || '';
    const line = stripAnsi(lastSegment).trim();
    if (!line) continue;
    const token = line.split(/\s+/)[0];
    if (!token || !token.includes('-') || token.endsWith(':')) continue;
    if (!/^[a-z0-9][a-z0-9._-]{2,}$/i.test(token)) continue;
    // Exclude orchestrator wrappers and third-party Claude entries from Antigravity model list.
    if (/^(?:gemini-pro-orchestrator|claude-)/i.test(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

export function parseMistralModelsCache(rawText = '') {
  const cleaned = String(rawText || '').trim();
  if (!cleaned) return [];
  try {
    const parsed = JSON.parse(cleaned);
    let models = [];
    if (Array.isArray(parsed)) {
      models = parsed;
    } else if (Array.isArray(parsed?.models)) {
      models = parsed.models;
    } else if (parsed && typeof parsed === 'object') {
      const entries = Object.values(parsed)
        .filter((v) => v && typeof v === 'object' && Array.isArray(v?.payload?.models))
        .sort((a, b) => Number(b.stored_at_timestamp || 0) - Number(a.stored_at_timestamp || 0));
      if (entries.length > 0) models = entries[0].payload.models;
    }
    const availableFirst = [
      ...models.filter((m) => !m?.requires),
      ...models.filter((m) => Boolean(m?.requires)),
    ];
    const seen = new Set();
    const out = [];
    for (const item of availableFirst) {
      const id = String(item?.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  } catch {
    return [];
  }
}

export function parseCursorModelsOutput(stdout = '') {
  const seen = new Set();
  const out = [];
  for (const rawLine of String(stdout || '').split('\n')) {
    const lastSegment = rawLine.split('\r').pop() || '';
    const line = stripAnsi(lastSegment).trim();
    if (!line) continue;
    // Standard format: "sonnet-4.5 - Claude 4.5 Sonnet  (default)" or "composer-2 - Composer 2"
    const dashMatch = line.match(/^([a-z0-9][a-z0-9._/-]*)\s+-\s+/i);
    if (dashMatch) {
      const id = dashMatch[1].trim();
      if (id && id.toLowerCase() !== 'auto' && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
      continue;
    }
    // Fallback for plain slug-per-line output
    if (/^[a-z0-9][a-z0-9._/-]*$/i.test(line) && line.includes('-') && line.toLowerCase() !== 'auto') {
      if (!seen.has(line)) {
        seen.add(line);
        out.push(line);
      }
    }
  }
  return out;
}

export function buildOpenAiModelsList({
  availableProviders = {},
  filterProvider = null,
  liveModelsByProvider = null,
} = {}) {
  const created = Math.floor(Date.now() / 1000);
  const seen = new Set();
  const data = [];

  const pushModel = (id, ownedBy, source = 'preset') => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    data.push({ id, object: 'model', created, owned_by: ownedBy, source });
  };

  if (!filterProvider) {
    const anyAvailable = Object.values(availableProviders).some(Boolean);
    if (anyAvailable) pushModel('auto', 'cli-llm-gateway', 'builtin');
  }

  for (const preset of MODEL_PRESETS) {
    if (filterProvider && preset.provider !== filterProvider) continue;
    if (!availableProviders[preset.provider]) continue;
    pushModel(preset.id, preset.provider, 'preset');
  }

  if (liveModelsByProvider && typeof liveModelsByProvider === 'object') {
    for (const [prov, list] of Object.entries(liveModelsByProvider)) {
      if (filterProvider && prov !== filterProvider) continue;
      if (!availableProviders[prov] || !Array.isArray(list)) continue;
      for (const m of list) pushModel(formatCanonicalModelId(prov, m), prov, 'live');
    }
  }

  for (const id of PROVIDER_IDS) {
    if (filterProvider && id !== filterProvider) continue;
    if (!availableProviders[id]) continue;
    pushModel(`${id}:default`, id, 'default');
  }

  return { object: 'list', data };
}
