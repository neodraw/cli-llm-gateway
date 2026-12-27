// Barrel facade for pure gateway logic (zero I/O, unit-testable).
// Re-exports all symbols from the focused pure modules for backwards compatibility.

export {
  DEFAULT_WARM_POOL_TTL_MS,
  PROVIDER_PREFIX_ALIASES,
  REASONING_LEVELS,
  WARM_POOL_SUPPORTED_PROVIDERS,
  applyProviderConfigToRoute,
  applyProviderSystemPrompt,
  buildExecutionPlan,
  extractReasoningFromModelId,
  findPreset,
  formatCanonicalModelId,
  getCanonicalProviderPrefix,
  getEffectiveAvailableMap,
  normalizeGatewayConfig,
  normalizeNetworkConfig,
  normalizeOriginUrl,
  normalizeReasoningEffort,
  normalizeToolMode,
  normalizeWarmPoolConfig,
  parseProviderFromChatPath,
  parseProviderFromModelsPath,
  resolveRoute,
} from './routingPure.mjs';

export {
  buildInvocation,
  buildKiloEnv,
  buildOpenCodeEnv,
  isValidModelId,
  parseMessages,
} from './invocationPure.mjs';

export {
  extractStreamDelta,
  parseOutput,
  stripAnsi,
} from './outputParserPure.mjs';

export {
  buildOpenAiModelsList,
  buildPresetsList,
  parseAntigravityModelsOutput,
  parseCodexModelsCache,
  parseCursorModelsOutput,
  parseKiroModelsOutput,
  parseMistralModelsCache,
  parseOpenCodeModelsOutput,
} from './modelsCatalogPure.mjs';

export {
  classifyCliErrorStatus,
  ensureEstimatedUsage,
  estimateTokensFromText,
  formatOpenAiCompletion,
  formatSseChunk,
  isReasoningUnsupportedError,
  normalizeDebugMode,
  normalizeJsonObjectContent,
  sanitizeApiErrorMessage,
} from './openaiFormatPure.mjs';
