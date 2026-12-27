// Pure logic for the local CLI-to-OpenAI gateway (zero I/O, unit-testable).

import {
  AUTO_PROVIDER_PRIORITY,
  CLI_PROVIDERS,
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

const SUPPORTED_LANGS = new Set(['en', 'ru', 'zh', 'ja', 'ko', 'es', 'de', 'fr', 'pt', 'uk']);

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
    if (
      defaultModel ||
      forceModel ||
      systemPrompt ||
      defaultReasoning ||
      toolMode !== 'pure' ||
      allowUserConfigs ||
      !streaming
    ) {
      providers[id] = { defaultModel, forceModel, systemPrompt, defaultReasoning, toolMode, allowUserConfigs, streaming };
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
  const apiKey = String(raw?.apiKey || '').trim();
  return { lang, providers, fallback, apiKey };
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

/**
 * Parses OpenAI `messages` preserving multi-turn dialogue (system / user / assistant)
 * and extracting inline base64 images (`image_url`).
 */
export function parseMessages(body = {}) {
  const systemParts = [];
  const turns = [];
  const images = [];

  for (const msg of Array.isArray(body.messages) ? body.messages : []) {
    const role = String(msg?.role || 'user').toLowerCase();
    const content = msg?.content;
    const textChunks = [];

    if (typeof content === 'string') {
      if (content.trim()) textChunks.push(content);
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
          textChunks.push(part.text);
        } else if (part?.type === 'image_url') {
          const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url || '';
          const m = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
          if (m) {
            const mime = m[1].toLowerCase();
            const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
            images.push({ mime, ext, base64: m[2].replace(/\s+/g, '') });
          }
        }
      }
    }

    const joined = textChunks.join('\n').trim();
    if (!joined) continue;

    if (role === 'system' || role === 'developer') {
      systemParts.push(joined);
    } else {
      turns.push({ role: role === 'assistant' ? 'assistant' : 'user', text: joined });
    }
  }

  const systemPrompt = systemParts.join('\n\n').trim();
  let conversationPrompt = '';

  if (turns.length === 0) {
    conversationPrompt = 'Continue.';
  } else if (turns.length === 1 && turns[0].role === 'user') {
    conversationPrompt = turns[0].text;
  } else {
    const transcript = turns
      .map((t) => `${t.role === 'assistant' ? 'Assistant' : 'User'}:\n${t.text}`)
      .join('\n\n');
    conversationPrompt = `${transcript}\n\nRespond as Assistant to the latest User message above. Output only the reply text.`;
  }

  const combinedPrompt = systemPrompt
    ? `${systemPrompt}\n\n---\n${conversationPrompt}`
    : conversationPrompt;

  const { model: cleanRawModel, reasoningEffort: modelReasoning } = extractReasoningFromModelId(body.model);
  const bodyReasoning = normalizeReasoningEffort(
    body.reasoning_effort ?? (typeof body.reasoning === 'string' ? body.reasoning : body.reasoning?.effort),
  );
  const reasoningEffort = modelReasoning || bodyReasoning;

  return {
    systemPrompt,
    conversationPrompt,
    combinedPrompt,
    images,
    stream: Boolean(body.stream),
    rawModel: cleanRawModel,
    reasoningEffort,
  };
}

function mapReasoningForProvider(provider, reasoningEffort) {
  const level = normalizeReasoningEffort(reasoningEffort);
  if (!level) return '';
  if (provider === 'mistral') {
    return level === 'minimal' ? 'low' : level;
  }
  if (provider === 'claudecode') {
    if (level === 'off') return '';
    if (level === 'minimal') return 'low';
    if (level === 'xhigh') return 'max';
    return level;
  }
  if (provider === 'kiro') {
    if (level === 'off') return '';
    if (level === 'minimal') return 'low';
    return level;
  }
  if (provider === 'codex') {
    if (level === 'off') return 'minimal';
    if (level === 'max') return 'xhigh';
    return level;
  }
  if (provider === 'opencode') {
    if (level === 'off') return '';
    if (level === 'xhigh') return 'max';
    return level;
  }
  // Antigravity encodes reasoning effort directly in the model ID (e.g. gemini-4-hydrogen-medium).
  return '';
}

/**
 * Builds isolated environment variables for OpenCode according to toolMode and allowUserConfigs.
 */
export function buildOpenCodeEnv({ toolMode = 'pure', allowUserConfigs = false, globalMcpNames = [] } = {}) {
  const mode = normalizeToolMode(toolMode);
  const env = {};
  const configObj = {
    permission:
      mode === 'safe-web'
        ? { '*': 'deny', webfetch: 'allow', websearch: 'allow' }
        : { '*': 'deny' },
  };
  if (!allowUserConfigs) {
    env.OPENCODE_DISABLE_CLAUDE_CODE = '1';
    if (Array.isArray(globalMcpNames) && globalMcpNames.length > 0) {
      configObj.mcp = Object.fromEntries(globalMcpNames.map((k) => [k, { enabled: false }]));
    }
  }
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(configObj);
  return env;
}

/**
 * Builds the CLI command invocation spec for a given provider.
 * Defaults to `pure` mode (no tools) and isolated user configs; `safe-web` enables read-only web search/fetch only.
 */
export function buildInvocation(
  provider,
  parsed,
  {
    binOverride = null,
    model = null,
    imagePaths = [],
    codexOutFile = null,
    reasoningEffort = '',
    toolMode = 'pure',
    allowUserConfigs = false,
    streaming = Boolean(parsed?.stream),
  } = {},
) {
  const spec = CLI_PROVIDERS[provider];
  if (!spec) throw new Error(`Unsupported CLI provider: ${provider}`);
  const bin = binOverride || spec.bin;
  const mappedReasoning = mapReasoningForProvider(provider, reasoningEffort || parsed?.reasoningEffort);
  const mode = normalizeToolMode(toolMode);

  if (provider === 'claudecode') {
    const args = ['-p', '--no-session-persistence'];
    if (mode === 'safe-web') {
      args.push('--tools', 'WebSearch,WebFetch', '--allowedTools', 'WebSearch,WebFetch');
    } else {
      args.push('--tools', '');
    }
    args.push(
      '--system-prompt',
      parsed.systemPrompt || 'You are a helpful assistant.',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
    );
    if (model) args.push('--model', model);
    if (mappedReasoning) args.push('--effort', mappedReasoning);
    const content = [
      ...parsed.images.map((img) => ({
        type: 'image',
        source: { type: 'base64', media_type: img.mime, data: img.base64 },
      })),
      { type: 'text', text: parsed.conversationPrompt },
    ];
    const stdinData = `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
    return { bin, args, stdinData };
  }

  if (provider === 'codex') {
    const args = [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--ephemeral',
      '--no-subagents',
      '--web-search',
      mode === 'safe-web' ? 'live' : 'disabled',
    ];
    if (!allowUserConfigs) args.push('--ignore-user-config');
    if (model) args.push('--model', model);
    if (mappedReasoning) args.push('-c', `model_reasoning_effort=${mappedReasoning}`);
    for (const p of imagePaths) args.push('--image', p);
    if (codexOutFile) args.push('--output-last-message', codexOutFile);
    args.push('-');
    return { bin, args, stdinData: parsed.combinedPrompt };
  }

  if (provider === 'antigravity') {
    const imgHint =
      imagePaths.length > 0 ? `\n\nAttached image files:\n${imagePaths.map((p) => `- ${p}`).join('\n')}` : '';
    const args = ['-p', `${parsed.combinedPrompt}${imgHint}`, '--output-format', streaming ? 'stream-json' : 'json'];
    if (model) args.push('--model', model);
    return { bin, args };
  }

  if (provider === 'mistral') {
    const args = ['-p', parsed.combinedPrompt, '--output', streaming ? 'streaming' : 'json'];
    if (mode === 'pure') args.push('--max-turns', '1');
    if (model) args.push('--model', model);
    if (mappedReasoning) args.push('--thinking', mappedReasoning);
    return { bin, args };
  }

  if (provider === 'kiro') {
    const trustTools = mode === 'safe-web' ? '--trust-tools=web_search,web_fetch' : '--trust-tools=';
    const args = ['chat', '--no-interactive', trustTools];
    if (model) args.push('--model', model);
    if (mappedReasoning) args.push('--effort', mappedReasoning);
    args.push(parsed.combinedPrompt);
    return { bin, args };
  }

  // Default: opencode
  const args = ['run', '--format', 'json'];
  if (model) {
    const ocModel = mappedReasoning && !model.includes('#') ? `${model}#${mappedReasoning}` : model;
    args.push('--model', ocModel);
  }
  for (const p of imagePaths) args.push('--file', p);
  args.push(parsed.combinedPrompt);
  return { bin, args };
}

/**
 * Extracts a text delta from a single NDJSON line during live streaming (opencode / claudecode).
 */
export function extractStreamDelta(provider, line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.startsWith('{')) return null;
  let o;
  try {
    o = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (provider === 'opencode') {
    const part = o.part || o.info || null;
    if (o.type === 'text' && typeof part?.text === 'string' && part.text) return part.text;
    if (o.type === 'text' && typeof o.text === 'string' && o.text) return o.text;
    if (part?.type === 'text' && typeof part.text === 'string' && part.text) return part.text;
    return null;
  }

  if (provider === 'claudecode') {
    if (o.type === 'assistant' && o.message && Array.isArray(o.message.content)) {
      const text = o.message.content
        .filter((b) => b?.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('');
      return text || null;
    }
    return null;
  }

  if (provider === 'antigravity') {
    if (
      o.event === 'step_update' &&
      o.step_update?.step_type === 'agent_response' &&
      typeof o.step_update.text_delta === 'string' &&
      o.step_update.text_delta
    ) {
      return o.step_update.text_delta;
    }
    return null;
  }

  if (provider === 'mistral') {
    if (o.type === 'message' && o.role === 'assistant') {
      if (typeof o.content === 'string' && o.content) return o.content;
      if (Array.isArray(o.content)) {
        const text = o.content
          .filter((b) => b && typeof b.text === 'string' && (!b.type || b.type === 'text' || b.type === 'output_text'))
          .map((b) => b.text)
          .join('');
        return text || null;
      }
    }
    return null;
  }

  return null;
}

/**
 * Parses full CLI stdout into { content, model, usage, telemetry }.
 * Telemetry captures cacheReadTokens, cacheWriteTokens, reasoningTokens, and costUsd when available.
 */
export function parseOutput(provider, stdout, { codexLastMsg = '' } = {}) {
  const raw = String(stdout || '');
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let model = null;
  const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const telemetry = {
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costUsd: 0,
  };

  if (provider === 'claudecode') {
    let finalText = '';
    let lastText = '';
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      try {
        const o = JSON.parse(line);
        if (o.type === 'system' && o.model) model = o.model;
        if (o.type === 'assistant' && o.message) {
          if (o.message.model) model = o.message.model;
          const t = (o.message.content || [])
            .filter((b) => b?.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n')
            .trim();
          if (t) lastText = t;
        }
        if (o.type === 'result') {
          if (typeof o.result === 'string' && o.result.trim()) finalText = o.result.trim();
          if (Number.isFinite(Number(o.total_cost_usd))) {
            telemetry.costUsd = Number(o.total_cost_usd);
          }
          if (o.usage) {
            const cacheRead = Number(o.usage.cache_read_input_tokens || 0);
            const cacheWrite = Number(o.usage.cache_creation_input_tokens || 0);
            telemetry.cacheReadTokens = cacheRead;
            telemetry.cacheWriteTokens = cacheWrite;
            usage.prompt_tokens = Number(o.usage.input_tokens || 0) + cacheRead + cacheWrite;
            usage.completion_tokens = Number(o.usage.output_tokens || 0);
            usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
          }
        }
      } catch {
        // ignore non-JSON lines
      }
    }
    return { content: finalText || lastText || raw.trim(), model, usage, telemetry };
  }

  if (provider === 'codex') {
    let lastAgent = '';
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      try {
        const o = JSON.parse(line);
        if (o.model) model = o.model;
        if (o.type === 'item.completed' && o.item?.type === 'agent_message' && o.item.text) {
          lastAgent = o.item.text.trim();
        }
        if (o.type === 'turn.completed' && o.usage) {
          const cached = Number(o.usage.cached_input_tokens || 0);
          telemetry.cacheReadTokens += cached;
          usage.prompt_tokens += Number(o.usage.input_tokens || 0) + cached;
          usage.completion_tokens += Number(o.usage.output_tokens || 0);
          usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
        }
      } catch {
        // ignore
      }
    }
    return { content: String(codexLastMsg || '').trim() || lastAgent || raw.trim(), model, usage, telemetry };
  }

  if (provider === 'mistral') {
    const cleaned = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
    const extractMistralText = (content) => {
      if (typeof content === 'string') return content.trim();
      if (Array.isArray(content)) {
        return content
          .map((part) => {
            if (typeof part === 'string') return part;
            if (part && typeof part === 'object' && typeof part.text === 'string') {
              if (!part.type || part.type === 'text' || part.type === 'output_text') return part.text;
            }
            return '';
          })
          .filter(Boolean)
          .join('\n')
          .trim();
      }
      return '';
    };
    const pickLastAssistant = (entries) => {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const m = entries[i];
        if (m?.role !== 'assistant') continue;
        const text = extractMistralText(m.content);
        if (text) return { text, model: m.model || null };
      }
      return null;
    };
    try {
      const parsedJson = JSON.parse(cleaned);
      if (Array.isArray(parsedJson)) {
        const picked = pickLastAssistant(parsedJson);
        if (picked) {
          return { content: picked.text, model: picked.model, usage, telemetry };
        }
      } else if (parsedJson && typeof parsedJson === 'object') {
        const msgs = Array.isArray(parsedJson.messages) ? parsedJson.messages : [];
        const picked = pickLastAssistant(msgs);
        const text =
          picked?.text ||
          extractMistralText(parsedJson.content) ||
          parsedJson.response ||
          parsedJson.result ||
          '';
        if (text) {
          return {
            content: String(text).trim(),
            model: picked?.model || parsedJson.model || null,
            usage,
            telemetry,
          };
        }
      }
    } catch {
      // NDJSON (--output streaming) or plain text fallback
      const ndjsonEntries = [];
      for (const line of lines) {
        if (!line.startsWith('{')) continue;
        try {
          ndjsonEntries.push(JSON.parse(line));
        } catch {
          // skip non-JSON line
        }
      }
      const picked = pickLastAssistant(ndjsonEntries);
      if (picked) {
        return { content: picked.text, model: picked.model, usage, telemetry };
      }
    }
    return { content: cleaned, model: null, usage, telemetry };
  }

  if (provider === 'antigravity') {
    // 1. Handle stream-json NDJSON events (`init`, `step_update`, `result`)
    let streamModel = null;
    let streamResultText = '';
    const streamDeltas = [];
    let sawStreamEvent = false;
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      try {
        const o = JSON.parse(line);
        if (o.event === 'init' && o.init?.model) {
          streamModel = o.init.model;
          sawStreamEvent = true;
        }
        if (o.event === 'step_update' && o.step_update) {
          sawStreamEvent = true;
          if (o.step_update.step_type === 'agent_response' && typeof o.step_update.text_delta === 'string') {
            streamDeltas.push(o.step_update.text_delta);
          }
          const u = o.step_update.usage;
          if (u && typeof u === 'object') {
            usage.prompt_tokens = Number(u.input_tokens || usage.prompt_tokens || 0);
            usage.completion_tokens = Number(u.output_tokens || usage.completion_tokens || 0);
            usage.total_tokens = Number(u.total_tokens || usage.prompt_tokens + usage.completion_tokens);
            if (Number(u.thinking_tokens || 0) > 0) telemetry.reasoningTokens = Number(u.thinking_tokens);
            if (Number(u.cache_read_tokens || 0) > 0) telemetry.cacheReadTokens = Number(u.cache_read_tokens);
          }
        }
        if (o.event === 'result' && o.result) {
          sawStreamEvent = true;
          if (typeof o.result.response === 'string' && o.result.response.trim()) {
            streamResultText = o.result.response.trim();
          }
          const u = o.result.usage;
          if (u && typeof u === 'object') {
            usage.prompt_tokens = Number(u.input_tokens || usage.prompt_tokens || 0);
            usage.completion_tokens = Number(u.output_tokens || usage.completion_tokens || 0);
            usage.total_tokens = Number(u.total_tokens || usage.prompt_tokens + usage.completion_tokens);
            if (Number(u.thinking_tokens || 0) > 0) telemetry.reasoningTokens = Number(u.thinking_tokens);
            if (Number(u.cache_read_tokens || 0) > 0) telemetry.cacheReadTokens = Number(u.cache_read_tokens);
          }
        }
      } catch {
        // ignore non-JSON line
      }
    }
    if (sawStreamEvent) {
      const content = streamResultText || streamDeltas.join('').trim();
      if (content) return { content, model: streamModel, usage, telemetry };
    }

    // 2. Legacy single-object --output-format json
    const candidates = [raw.trim(), ...lines.filter((l) => l.startsWith('{')).reverse()];
    for (const cand of candidates) {
      if (!cand.startsWith('{')) continue;
      try {
        const o = JSON.parse(cand);
        const text = o.response || o.result || o.text || o.content || o.message?.content || '';
        const stats = o.stats?.models || o.usage;
        if (stats && typeof stats === 'object') {
          if (typeof stats.prompt_tokens === 'number' || typeof stats.input_tokens === 'number') {
            usage.prompt_tokens = stats.prompt_tokens || stats.input_tokens || 0;
            usage.completion_tokens = stats.completion_tokens || stats.output_tokens || 0;
            usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
          }
        }
        if (text) {
          return { content: String(text).trim(), model: o.model || null, usage, telemetry };
        }
      } catch {
        // try next candidate
      }
    }
    return { content: raw.trim(), model: null, usage, telemetry };
  }

  if (provider === 'kiro') {
    const cleaned = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
    try {
      const o = JSON.parse(cleaned);
      const text = o.choices?.[0]?.message?.content || o.response || o.result || o.content || '';
      if (text) return { content: String(text).trim(), model: o.model || null, usage, telemetry };
    } catch {
      // plain text output
    }
    return { content: cleaned, model: null, usage, telemetry };
  }

  // OpenCode NDJSON
  const chunks = [];
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const o = JSON.parse(line);
      const part = o.part || o.info || null;
      const mid = part?.modelID || o.modelID || o.model || null;
      const pid = part?.providerID || o.providerID || null;
      if (mid) model = pid && !mid.includes('/') ? `${pid}/${mid}` : mid;
      if (o.type === 'text' && typeof part?.text === 'string') chunks.push(part.text);
      else if (o.type === 'text' && typeof o.text === 'string') chunks.push(o.text);
      else if (part?.type === 'text' && typeof part.text === 'string') chunks.push(part.text);

      const costVal = Number(part?.cost ?? o.cost ?? 0);
      if (Number.isFinite(costVal) && costVal > 0) telemetry.costUsd += costVal;

      const tok = part?.tokens || o.tokens || o.info?.tokens || part?.usage || o.usage;
      if (tok) {
        const cacheRead = Number(tok.cache?.read || 0);
        const cacheWrite = Number(tok.cache?.write || 0);
        const reasoning = Number(tok.reasoning || 0);
        telemetry.cacheReadTokens += cacheRead;
        telemetry.cacheWriteTokens += cacheWrite;
        telemetry.reasoningTokens += reasoning;
        usage.prompt_tokens += Number(tok.input || 0) + Number(tok.prompt_tokens || 0) + cacheRead + cacheWrite;
        usage.completion_tokens += Number(tok.output || 0) + Number(tok.completion_tokens || 0) + reasoning;
        usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
      }
    } catch {
      // ignore
    }
  }
  return { content: chunks.join('').trim() || raw.trim(), model, usage, telemetry };
}

export function estimateTokensFromText(text = '') {
  const len = String(text || '').trim().length;
  if (!len) return 0;
  return Math.max(1, Math.ceil(len / 3.5));
}

export function ensureEstimatedUsage(usage, promptText = '', completionText = '') {
  const p = Number(usage?.prompt_tokens || 0);
  const c = Number(usage?.completion_tokens || 0);
  const t = Number(usage?.total_tokens || 0);
  if (t > 0 || p > 0 || c > 0) {
    return {
      prompt_tokens: p,
      completion_tokens: c,
      total_tokens: t || p + c,
    };
  }
  const estPrompt = estimateTokensFromText(promptText);
  const estCompletion = estimateTokensFromText(completionText);
  return {
    prompt_tokens: estPrompt,
    completion_tokens: estCompletion,
    total_tokens: estPrompt + estCompletion,
  };
}

export function formatOpenAiCompletion({ id, provider, model, content, usage, created = Math.floor(Date.now() / 1000) }) {
  return {
    id,
    object: 'chat.completion',
    created,
    model: `${provider}:${model || 'default'}`,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

export function formatSseChunk({ id, model, content = null, finishReason = null, usage = null, created = Math.floor(Date.now() / 1000) }) {
  const payload = {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [
      {
        index: 0,
        delta: content !== null ? { content } : {},
        finish_reason: finishReason,
      },
    ],
  };
  if (usage) payload.usage = usage;
  return `data: ${JSON.stringify(payload)}\n\n`;
}

export function buildPresetsList({ availableProviders = {}, onlyAvailable = false } = {}) {
  const list = MODEL_PRESETS.map((p) => ({
    ...p,
    available: Boolean(availableProviders[p.provider]),
  }));
  return onlyAvailable ? list.filter((p) => p.available) : list;
}

export function classifyCliErrorStatus(errorMessage = '') {
  const low = String(errorMessage || '').toLowerCase();
  if (
    low.includes('429') ||
    low.includes('rate limit') ||
    low.includes('rate_limit') ||
    low.includes('too many requests') ||
    low.includes('free usage limit') ||
    low.includes('quota') ||
    low.includes('resource exhausted')
  ) {
    return 429;
  }
  if (
    low.includes('401') ||
    low.includes('unauthorized') ||
    low.includes('not logged in') ||
    low.includes('auth login') ||
    low.includes('authentication')
  ) {
    return 401;
  }
  if (low.includes('timed out') || low.includes('timeout')) {
    return 504;
  }
  return 502;
}

export function isReasoningUnsupportedError(errorMessage = '') {
  const msg = String(errorMessage || '');
  if (!msg) return false;
  if (classifyCliErrorStatus(msg) !== 502) return false;
  return /(reasoning|effort|thinking|variant|unsupported|not support|invalid[\s\w-]{0,20}(level|option|flag|value|param|argument)|unknown[\s\w-]{0,20}(flag|option|variant|level))/i.test(
    msg,
  );
}

export function parseOpenCodeModelsOutput(stdout = '') {
  const seen = new Set();
  const models = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trim();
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
  const cleaned = String(stdout || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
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
    const line = lastSegment.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').trim();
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
