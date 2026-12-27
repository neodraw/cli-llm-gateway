// Pure model catalog helpers shared across Providers, Models, and Test tabs.

export function stripCanonicalPrefixForProvider(providerId, modelId) {
  const val = String(modelId || '').trim();
  if (!val) return '';
  if (providerId === 'antigravity' && val.startsWith('agy/')) return val.slice(4);
  if (providerId === 'claudecode' && val.startsWith('claude/')) return val.slice(7);
  if (providerId !== 'opencode' && val.startsWith(`${providerId}/`)) return val.slice(providerId.length + 1);
  return val;
}

export function formatCopyableModelId(providerId, rawModelId) {
  const raw = String(rawModelId || '').trim();
  if (!raw) return '';
  if (
    raw.startsWith('free:') ||
    raw.startsWith('cheap:') ||
    raw.startsWith('balanced:') ||
    raw.startsWith('flagship:')
  ) {
    return raw;
  }
  const prefix = providerId === 'claudecode' ? 'claude' : providerId === 'antigravity' ? 'agy' : providerId;
  if (raw.toLowerCase().startsWith(`${prefix}/`)) return raw;
  return `${prefix}/${raw}`;
}

/**
 * Single source of truth for all models of a provider across Providers, Models, and Test tabs.
 * Combines curated presets + live-discovered models + saved custom defaultModel, deduplicated by canonical ID.
 */
export function getProviderModels(state, providerId) {
  const seenCanonical = new Set();
  const entries = [];

  const pushEntry = (rawInput, { isPreset = false, isVirtualPreset = false } = {}) => {
    const rawTrimmed = String(rawInput || '').trim();
    if (!rawTrimmed) return;
    const canonical = formatCopyableModelId(providerId, rawTrimmed);
    if (!canonical || seenCanonical.has(canonical)) return;
    seenCanonical.add(canonical);
    entries.push({
      raw: isVirtualPreset ? '' : stripCanonicalPrefixForProvider(providerId, rawTrimmed),
      canonical,
      isPreset,
    });
  };

  for (const preset of state.presets || []) {
    if (preset.provider !== providerId) continue;
    if (preset.model) pushEntry(preset.model, { isPreset: true });
    else pushEntry(preset.id, { isPreset: true, isVirtualPreset: true });
  }

  for (const lm of state.liveModels || []) {
    if (lm.owned_by === providerId && lm.id) pushEntry(lm.id, { isPreset: false });
  }

  const customDef = state.config?.providers?.[providerId]?.defaultModel;
  if (customDef) pushEntry(customDef, { isPreset: false });

  return entries;
}

export function getProviderModelOptions(state, providerId) {
  const seen = new Set();
  const list = [];
  for (const entry of getProviderModels(state, providerId)) {
    if (!entry.raw || seen.has(entry.raw)) continue;
    seen.add(entry.raw);
    list.push(entry.raw);
  }
  return list;
}

function getOpenCodeSubgroup(copyId) {
  if (!copyId.startsWith('opencode/')) {
    return { id: 'opencode', label: 'opencode' };
  }
  const rest = copyId.slice('opencode/'.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0) {
    return { id: 'opencode', label: 'opencode' };
  }
  const vendor = rest.slice(0, slashIdx);
  return { id: vendor.toLowerCase(), label: vendor };
}

function sortOpenCodeSubgroups(subgroups) {
  const rank = (id) => {
    if (id === 'opencode') return 0;
    if (id === 'opencode-go') return 1;
    if (id === 'openrouter') return 2;
    return 10;
  };
  return subgroups.sort((a, b) => {
    const diff = rank(a.id) - rank(b.id);
    return diff !== 0 ? diff : a.label.localeCompare(b.label);
  });
}

export function buildCopyableModelsByProvider(state) {
  const installed = (state.providers || []).filter((p) => p.installed);
  const groups = [];
  const q = String(state.searchQuery || '').trim().toLowerCase();

  for (const prov of installed) {
    const items = [];
    const presetIdsSet = new Set();

    for (const entry of getProviderModels(state, prov.id)) {
      if (entry.isPreset) presetIdsSet.add(entry.canonical);
      if (q && !entry.canonical.toLowerCase().includes(q) && !prov.label.toLowerCase().includes(q)) continue;
      items.push(entry.canonical);
    }

    if (items.length === 0) continue;

    if (prov.id === 'opencode') {
      const baseItems = [];
      const map = new Map();
      for (const id of items) {
        if (presetIdsSet.has(id)) {
          baseItems.push(id);
          continue;
        }
        const sub = getOpenCodeSubgroup(id);
        if (!map.has(sub.id)) map.set(sub.id, { id: sub.id, label: sub.label, items: [] });
        map.get(sub.id).items.push(id);
      }
      const subgroups = sortOpenCodeSubgroups([...map.values()]);
      groups.push({
        id: prov.id,
        label: prov.label,
        supportsLiveModels: Boolean(prov.supportsLiveModels),
        totalCount: items.length,
        items,
        baseItems,
        subgroups,
      });
    } else {
      groups.push({
        id: prov.id,
        label: prov.label,
        supportsLiveModels: Boolean(prov.supportsLiveModels),
        totalCount: items.length,
        items,
        baseItems: null,
        subgroups: null,
      });
    }
  }
  return groups;
}

export function buildTestBaseModelGroups(state) {
  const installed = (state.providers || []).filter((p) => p.installed);
  const groups = [];
  for (const prov of installed) {
    const items = getProviderModels(state, prov.id).map((e) => e.canonical);
    if (items.length > 0) groups.push({ id: prov.id, label: prov.label, items });
  }
  return groups;
}
