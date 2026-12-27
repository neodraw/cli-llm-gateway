// Pure routing, reasoning effort, config normalization, and fallback execution plan.

import {
  AUTO_PROVIDER_PRIORITY,
  MODEL_PRESETS,
  PROVIDER_IDS,
} from './presets.mjs';

const PROVIDER_PATTERN = PROVIDER_IDS.join('|');
const PROVIDER_CHAT_RE = new RegExp(
  `^\\/(?:api\\/cli-vlm|v1)\\/(${PROVIDER_PATTERN})\\/(?:v1\\/)?chat\\/completions\\/?$`,
  'i',
);
const PROVIDER_MODELS_RE = new RegExp(
  `^\\/(?:api\\/cli-vlm|v1)\\/(${PROVIDER_PATTERN})\\/(?:v1\\/)?models\\/?$`,
  'i',
);

export const PROVIDER_PREFIX_ALIASES = Object.freeze({
  opencode: 'opencode',
  oc: 'opencode',
  claude: 'claudecode',
  claudecode: 'claudecode',
  cc: 'claudecode',
  codex: 'codex',
  cdx: 'codex',
  mistral: 'mistral',
  vibe: 'mistral',
  mv: 'mistral',
  agy: 'antigravity',
  antigravity: 'antigravity',
  kiro: 'kiro',
  'kiro-cli': 'kiro',
  kr: 'kiro',
  kilo: 'kilo',
  kilocode: 'kilo',
  'kilo-cli': 'kilo',
  kl: 'kilo',
  cursor: 'cursor',
  'cursor-agent': 'cursor',
  cr: 'cursor',
});

export function getCanonicalProviderPrefix(providerId) {
  if (providerId === 'claudecode') return 'claude';
  if (providerId === 'antigravity') return 'agy';
  return String(providerId || '').trim().toLowerCase();
}

/**
 * Formats a provider-scoped model ID into an unambiguous universal gateway ID (`<cli>/...`).
 * For OpenCode:
 *  - "opencode/muse-ember-1.1-free" -> "opencode/muse-ember-1.1-free" (Zen native)
 *  - "openrouter/z-ai/glm-5.3:free" -> "opencode/openrouter/z-ai/glm-5.3:free"
 *  - "deepseek/deepseek-chat" -> "opencode/deepseek/deepseek-chat"
 */
export function formatCanonicalModelId(providerId, rawModelId) {
  const raw = String(rawModelId || '').trim();
  if (!raw) return '';
  const prefix = getCanonicalProviderPrefix(providerId);
  if (!prefix) return raw;
  const low = raw.toLowerCase();
  if (low.startsWith(`${prefix}/`)) return raw;
  return `${prefix}/${raw}`;
}

export function parseProviderFromChatPath(pathname) {
  const clean = String(pathname || '').split('?')[0];
  if (/^\/(?:v1|api\/cli-vlm)\/chat\/completions\/?$/i.test(clean)) {
    return { route: 'universal', provider: null };
  }
  const m = clean.match(PROVIDER_CHAT_RE);
  if (m) {
    return { route: 'provider', provider: m[1].toLowerCase() };
  }
  return null;
}

export function parseProviderFromModelsPath(pathname) {
  const clean = String(pathname || '').split('?')[0];
  if (/^\/(?:v1|api\/cli-vlm)\/models\/?$/i.test(clean)) {
    return { route: 'universal', provider: null };
  }
  const m = clean.match(PROVIDER_MODELS_RE);
  if (m) {
    return { route: 'provider', provider: m[1].toLowerCase() };
  }
  return null;
}

export function findPreset(modelName) {
  const key = String(modelName || '').trim().toLowerCase();
  if (!key) return null;
  for (const preset of MODEL_PRESETS) {
    if (preset.id.toLowerCase() === key) return preset;
    if (preset.aliases.some((a) => a.toLowerCase() === key)) return preset;
  }
  return null;
}

function normalizeExplicitModel(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (low === 'default' || low === 'auto') return null;
  return s;
}

function stripProviderPrefixForCli(provider, rawModel) {
  const explicit = normalizeExplicitModel(rawModel);
  if (!explicit) return null;

  const colonIdx = explicit.indexOf(':');
  if (colonIdx > 0) {
    const pref = explicit.slice(0, colonIdx).trim().toLowerCase();
    if (PROVIDER_PREFIX_ALIASES[pref] === provider) {
      return normalizeExplicitModel(explicit.slice(colonIdx + 1));
    }
  }

  const slashIdx = explicit.indexOf('/');
  if (slashIdx > 0) {
    const pref = explicit.slice(0, slashIdx).trim().toLowerCase();
    if (PROVIDER_PREFIX_ALIASES[pref] === provider) {
      const rest = normalizeExplicitModel(explicit.slice(slashIdx + 1));
      if (!rest) return null;
      if (provider === 'opencode') {
        return rest.includes('/') ? rest : `opencode/${rest}`;
      }
      if (provider === 'kilo') {
        return explicit;
      }
      return rest;
    }
  }

  return explicit;
}

/**
 * Resolves the target CLI provider and model without heuristic model-name rewriting.
 * Supports:
 *  1) Explicit provider in URL (/v1/<provider>/chat/completions)
 *  2) Preset ID or alias ("free:opencode", "cheap:haiku", "sonnet", "luna", ...)
 *  3) Slash prefix "<provider>/<model>":
 *     - "opencode/muse-ember-1.1-free" -> provider: "opencode", model: "opencode/muse-ember-1.1-free"
 *     - "opencode/deepseek/deepseek-chat" -> provider: "opencode", model: "deepseek/deepseek-chat"
 *     - "claude/claude-sonnet-4-6" -> provider: "claudecode", model: "claude-sonnet-4-6"
 *     - "kiro/qwen3-coder-next", "codex/o4-mini", "agy/default", ...
 *  4) Colon prefix "<provider>:<model>"
 *  5) "auto" / "default" / empty -> first installed CLI in AUTO_PROVIDER_PRIORITY.
 */
export function resolveRoute({ pathProvider = null, rawModel = '', availableProviders = {} } = {}) {
  const trimmed = String(rawModel || '').trim();
  const lower = trimmed.toLowerCase();
  const isDefaultModel = !trimmed || lower === 'default' || lower === 'auto';

  // 1. Explicit provider in URL path
  if (pathProvider) {
    const preset = !isDefaultModel ? findPreset(trimmed) : null;
    if (preset && preset.provider === pathProvider) {
      return { provider: pathProvider, model: preset.model, presetId: preset.id, error: null };
    }

    const explicitModel = stripProviderPrefixForCli(pathProvider, trimmed);
    return { provider: pathProvider, model: explicitModel, presetId: null, error: null };
  }

  // 2. Universal /v1/chat/completions endpoint
  if (!isDefaultModel) {
    const preset = findPreset(trimmed);
    if (preset) {
      return { provider: preset.provider, model: preset.model, presetId: preset.id, error: null };
    }

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx > 0) {
      const maybeProv = PROVIDER_PREFIX_ALIASES[trimmed.slice(0, colonIdx).trim().toLowerCase()];
      if (maybeProv) {
        const rest = normalizeExplicitModel(trimmed.slice(colonIdx + 1));
        return { provider: maybeProv, model: rest, presetId: null, error: null };
      }
    }

    const slashIdx = trimmed.indexOf('/');
    if (slashIdx > 0) {
      const maybeProv = PROVIDER_PREFIX_ALIASES[trimmed.slice(0, slashIdx).trim().toLowerCase()];
      if (maybeProv) {
        const rest = trimmed.slice(slashIdx + 1).trim();
        if (maybeProv === 'opencode') {
          const normalizedRest = normalizeExplicitModel(rest);
          const model = !normalizedRest
            ? null
            : normalizedRest.includes('/')
              ? normalizedRest
              : `opencode/${normalizedRest}`;
          return { provider: 'opencode', model, presetId: null, error: null };
        }
        if (maybeProv === 'kilo') {
          const normalizedRest = normalizeExplicitModel(rest);
          const model = !normalizedRest ? null : trimmed;
          return { provider: 'kilo', model, presetId: null, error: null };
        }
        return {
          provider: maybeProv,
          model: normalizeExplicitModel(rest),
          presetId: null,
          error: null,
        };
      }
    }

    if (PROVIDER_PREFIX_ALIASES[lower]) {
      return { provider: PROVIDER_PREFIX_ALIASES[lower], model: null, presetId: null, error: null };
    }
  }

  // 3. Auto-select first installed CLI by priority
  const picked = AUTO_PROVIDER_PRIORITY.find((id) => Boolean(availableProviders[id]));
  if (!picked) {
    return {
      provider: null,
      model: null,
      presetId: null,
      error: 'No supported CLI binaries found in PATH. Check GET /v1/cli for installation hints.',
    };
  }
  return {
    provider: picked,
    model: isDefaultModel ? null : trimmed,
    presetId: null,
    error: null,
  };
}

export const REASONING_LEVELS = Object.freeze(['off', 'low', 'medium', 'high', 'max']);

const VALID_REASONING_EFFORTS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

export function normalizeReasoningEffort(value) {
  const s = String(value || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'none') return 'off';
  return VALID_REASONING_EFFORTS.has(s) ? s : '';
}

/**
 * Extracts a trailing reasoning level from model IDs like:
 *  - "opencode/muse-ember-1.1-free(low)" -> { model: "opencode/muse-ember-1.1-free", reasoningEffort: "low" }
 *  - "opencode/muse-ember-1.1-free#high" -> { model: "opencode/muse-ember-1.1-free", reasoningEffort: "high" }
 *  - "free:mistral(off)"                 -> { model: "free:mistral", reasoningEffort: "off" }
 */
export function extractReasoningFromModelId(rawModel) {
  const trimmed = String(rawModel || '').trim();
  if (!trimmed) return { model: '', reasoningEffort: '' };

  const parenMatch = trimmed.match(/^(.*?)\(([^()]+)\)$/);
  if (parenMatch) {
    const level = normalizeReasoningEffort(parenMatch[2]);
    if (level) {
      return { model: parenMatch[1].trim(), reasoningEffort: level };
    }
  }

  const hashMatch = trimmed.match(/^(.*?)#([^#/\s]+)$/);
  if (hashMatch) {
    const level = normalizeReasoningEffort(hashMatch[2]);
    if (level) {
      return { model: hashMatch[1].trim(), reasoningEffort: level };
    }
  }

  return { model: trimmed, reasoningEffort: '' };
}

export function applyProviderConfigToRoute(route, providerConfigs = {}, requestReasoningEffort = '') {
  if (!route || !route.provider || route.error) return route;
  const cfg = providerConfigs?.[route.provider];
  const explicitReasoning = normalizeReasoningEffort(requestReasoningEffort || route.reasoningEffort);
  if (!cfg || typeof cfg !== 'object') {
    return { ...route, reasoningEffort: explicitReasoning };
  }
  const defaultModel = stripProviderPrefixForCli(route.provider, cfg.defaultModel);
  const forceModel = Boolean(cfg.forceModel);
  const defaultReasoning = normalizeReasoningEffort(cfg.defaultReasoning);
  const reasoningEffort = explicitReasoning || defaultReasoning;
  if (forceModel && defaultModel) {
    return { ...route, model: defaultModel, forced: true, reasoningEffort };
  }
  if (!route.model && defaultModel) {
    return { ...route, model: defaultModel, forced: false, reasoningEffort };
  }
  return { ...route, forced: false, reasoningEffort };
}

export function applyProviderSystemPrompt(parsed, providerSystemPrompt = '') {
  const extra = String(providerSystemPrompt || '').trim();
  if (!extra) return parsed;
  const systemPrompt = parsed.systemPrompt ? `${extra}\n\n${parsed.systemPrompt}` : extra;
  const combinedPrompt = `${systemPrompt}\n\n---\n${parsed.conversationPrompt}`;
  return { ...parsed, systemPrompt, combinedPrompt };
}

const SUPPORTED_LANGS = new Set(['en', 'ru', 'zh', 'ja', 'ko', 'es', 'de', 'fr', 'pt']);

export const DEFAULT_WARM_POOL_TTL_MS = 300_000;
export const MIN_WARM_POOL_TTL_MS = 30_000;
export const MAX_WARM_POOL_TTL_MS = 3_600_000;
export const WARM_POOL_SUPPORTED_PROVIDERS = Object.freeze([
  'opencode',
  'codex',
  'claudecode',
  'antigravity',
  'kilo',
  'mistral',
  'cursor',
]);

export function normalizeWarmPoolConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const enabled = src.enabled !== false;
  const rawTtl = Number(src.ttlMs);
  const ttlMs =
    Number.isFinite(rawTtl) && rawTtl > 0
      ? Math.min(MAX_WARM_POOL_TTL_MS, Math.max(MIN_WARM_POOL_TTL_MS, Math.round(rawTtl)))
      : DEFAULT_WARM_POOL_TTL_MS;
  return { enabled, ttlMs };
}

export function normalizeOriginUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || s === '*') return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.origin.toLowerCase();
  } catch {
    return '';
  }
}

export function normalizeNetworkConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const allowLan = Boolean(src.allowLan);
  const rawList = Array.isArray(src.allowedOrigins) ? src.allowedOrigins : [];
  const seen = new Set();
  const allowedOrigins = [];
  for (const item of rawList) {
    const norm = normalizeOriginUrl(item);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    allowedOrigins.push(norm);
    if (allowedOrigins.length >= 50) break;
  }
  return { allowLan, allowedOrigins };
}

export function normalizeToolMode(value) {
  const s = String(value || '').trim().toLowerCase();
  return s === 'safe-web' ? 'safe-web' : 'pure';
}

export function normalizeGatewayConfig(raw = {}) {
  const rawLang = String(raw?.lang || 'en').trim().toLowerCase().slice(0, 2);
  const lang = SUPPORTED_LANGS.has(rawLang) ? rawLang : 'en';
  const providers = {};
  const srcProviders = raw?.providers && typeof raw.providers === 'object' ? raw.providers : {};
  for (const id of PROVIDER_IDS) {
    const p = srcProviders[id];
    if (!p || typeof p !== 'object') continue;
    const defaultModel = String(p.defaultModel || '').trim();
    const forceModel = Boolean(p.forceModel);
    const systemPrompt = String(p.systemPrompt || '').trim();
    const defaultReasoning = normalizeReasoningEffort(p.defaultReasoning);
    const toolMode = normalizeToolMode(p.toolMode);
    const allowUserConfigs = Boolean(p.allowUserConfigs);
    const streaming = p.streaming !== false;
    const enabled = p.enabled !== false;
    if (
      defaultModel ||
      forceModel ||
      systemPrompt ||
      defaultReasoning ||
      toolMode !== 'pure' ||
      allowUserConfigs ||
      !streaming ||
      !enabled
    ) {
      providers[id] = {
        defaultModel,
        forceModel,
        systemPrompt,
        defaultReasoning,
        toolMode,
        allowUserConfigs,
        streaming,
        enabled,
      };
    }
  }
  const rawFallback = raw?.fallback && typeof raw.fallback === 'object' ? raw.fallback : {};
  const rawChain = Array.isArray(rawFallback.chain) ? rawFallback.chain : [];
  const chain = [0, 1, 2].map((i) => {
    const id = String(rawChain[i] || '').trim().toLowerCase();
    return PROVIDER_IDS.includes(id) ? id : '';
  });
  const fallback = {
    enabled: Boolean(rawFallback.enabled),
    chain,
  };
  const warmPool = normalizeWarmPoolConfig(raw?.warmPool);
  const network = normalizeNetworkConfig(raw?.network);
  const apiKey = String(raw?.apiKey || '').trim();
  return { lang, providers, fallback, warmPool, network, apiKey };
}

export function getEffectiveAvailableMap(detectedMap = {}, providerConfigs = {}) {
  const out = {};
  for (const id of PROVIDER_IDS) {
    out[id] = Boolean(detectedMap[id]) && providerConfigs?.[id]?.enabled !== false;
  }
  return out;
}

export function buildExecutionPlan({
  primaryRoute,
  fallbackConfig = null,
  availableProviders = {},
  providerConfigs = {},
  requestReasoningEffort = '',
} = {}) {
  const plan = [];
  const seen = new Set();

  if (primaryRoute && primaryRoute.provider && !primaryRoute.error && availableProviders[primaryRoute.provider]) {
    plan.push({ ...primaryRoute, isFallback: false });
    seen.add(primaryRoute.provider);
  }

  if (fallbackConfig?.enabled && Array.isArray(fallbackConfig.chain)) {
    for (const rawId of fallbackConfig.chain) {
      const id = String(rawId || '').trim().toLowerCase();
      if (!id || seen.has(id) || !PROVIDER_IDS.includes(id) || !availableProviders[id]) continue;
      const fbRoute = applyProviderConfigToRoute(
        { provider: id, model: null, presetId: null, error: null },
        providerConfigs,
        requestReasoningEffort,
      );
      plan.push({ ...fbRoute, isFallback: true });
      seen.add(id);
    }
  }

  return plan;
}
