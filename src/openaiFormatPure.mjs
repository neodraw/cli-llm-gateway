// Pure OpenAI response formatting, fallback token estimation, and CLI error classification.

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

export function formatOpenAiCompletion({
  id,
  provider,
  model,
  content,
  usage,
  gatewayMeta = null,
  created = Math.floor(Date.now() / 1000),
}) {
  const payload = {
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
  if (gatewayMeta) payload.x_gateway = gatewayMeta;
  return payload;
}

export function formatSseChunk({
  id,
  model,
  content = null,
  finishReason = null,
  usage = null,
  gatewayMeta = null,
  created = Math.floor(Date.now() / 1000),
}) {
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
  if (gatewayMeta) payload.x_gateway = gatewayMeta;
  return `data: ${JSON.stringify(payload)}\n\n`;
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
