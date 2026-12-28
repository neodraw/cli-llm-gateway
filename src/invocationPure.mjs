// Pure OpenAI message parsing and CLI invocation command builders.

import { CLI_PROVIDERS } from './presets.mjs';
import {
  extractReasoningFromModelId,
  normalizeReasoningEffort,
  normalizeToolMode,
} from './routingPure.mjs';

const MODEL_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/;

export function isValidModelId(raw) {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.length > 129) return false;
  return MODEL_ID_REGEX.test(trimmed);
}

/**
 * Parses OpenAI `messages` preserving multi-turn dialogue (system / user / assistant)
 * and extracting inline base64 images (`image_url`).
 */
export function parseMessages(body = {}) {
  const safeBody = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const systemParts = [];
  const turns = [];
  const images = [];

  for (const msg of Array.isArray(safeBody.messages) ? safeBody.messages : []) {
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

  let responseFormat = '';
  let responseFormatError = '';
  if (safeBody.response_format !== undefined && safeBody.response_format !== null) {
    if (typeof safeBody.response_format !== 'object' || Array.isArray(safeBody.response_format)) {
      responseFormatError = 'Invalid response_format: expected an object with a type field';
    } else {
      const rfType = String(safeBody.response_format.type || '').trim().toLowerCase();
      if (rfType === '' || rfType === 'text') {
        responseFormat = '';
      } else if (rfType === 'json_object') {
        responseFormat = 'json_object';
        systemParts.push(
          'Respond ONLY with a single valid JSON object. Do not wrap the JSON in markdown code fences or add any text outside the JSON object.',
        );
      } else if (rfType === 'json_schema') {
        responseFormat = 'json_schema';
        const schemaObj = safeBody.response_format.json_schema?.schema;
        const schemaNote =
          schemaObj && typeof schemaObj === 'object'
            ? `\nFollow this JSON Schema strictly:\n${JSON.stringify(schemaObj)}`
            : '';
        systemParts.push(
          `Respond ONLY with a single valid JSON object. Do not wrap the JSON in markdown code fences or add any text outside the JSON object.${schemaNote}`,
        );
      } else {
        responseFormatError = `Unsupported response_format.type "${rfType}" (supported: text, json_object, json_schema)`;
      }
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

  const { model: cleanRawModel, reasoningEffort: modelReasoning } = extractReasoningFromModelId(safeBody.model);
  const bodyReasoning = normalizeReasoningEffort(
    safeBody.reasoning_effort ?? (typeof safeBody.reasoning === 'string' ? safeBody.reasoning : safeBody.reasoning?.effort),
  );
  const reasoningEffort = modelReasoning || bodyReasoning;

  return {
    systemPrompt,
    conversationPrompt,
    combinedPrompt,
    images,
    stream: Boolean(safeBody.stream),
    rawModel: cleanRawModel,
    reasoningEffort,
    responseFormat,
    responseFormatError,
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
    if (level === 'off' || level === 'minimal') return 'none';
    if (level === 'max') return 'xhigh';
    return level;
  }
  if (provider === 'opencode') {
    if (level === 'off') return '';
    if (level === 'xhigh') return 'max';
    return level;
  }
  if (provider === 'kilo') {
    if (level === 'off') return '';
    if (level === 'max') return 'xhigh';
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
 * Builds isolated environment variables for Kilo Code (OpenCode-derived CLI) according to toolMode and allowUserConfigs.
 */
export function buildKiloEnv({ toolMode = 'pure', allowUserConfigs = false } = {}) {
  const mode = normalizeToolMode(toolMode);
  const configObj = {
    permission:
      mode === 'safe-web'
        ? { '*': 'deny', webfetch: 'allow', websearch: 'allow' }
        : { '*': 'deny' },
  };
  const serialized = JSON.stringify(configObj);
  const env = {
    KILO_CONFIG_CONTENT: serialized,
    OPENCODE_CONFIG_CONTENT: serialized,
  };
  if (!allowUserConfigs) {
    env.OPENCODE_DISABLE_CLAUDE_CODE = '1';
    env.KILO_DISABLE_CLAUDE_CODE = '1';
  }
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
    promptViaStdin = false,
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
    if (!allowUserConfigs) {
      args.push('--strict-mcp-config', '--setting-sources', '');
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
      '-c',
      'features.shell_tool=false',
      '--web-search',
      mode === 'safe-web' ? 'live' : 'disabled',
    ];
    if (!allowUserConfigs) args.push('--ignore-user-config');
    if (model) args.push('--model', model);
    if (mappedReasoning) args.push('--effort', mappedReasoning);
    for (const p of imagePaths) args.push('--image', p);
    if (codexOutFile) args.push('--output-last-message', codexOutFile);
    args.push('-');
    return { bin, args, stdinData: parsed.combinedPrompt };
  }

  if (provider === 'antigravity') {
    if (promptViaStdin) {
      const args = [
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--sandbox',
        '--mode',
        'plan',
      ];
      if (model) args.push('--model', model);
      const stdinData = `${JSON.stringify({
        event: 'user',
        message: { content: parsed.combinedPrompt || '' },
      })}\n`;
      return { bin, args, stdinData };
    }
    const imgHint =
      imagePaths.length > 0 ? `\n\nAttached image files:\n${imagePaths.map((p) => `- ${p}`).join('\n')}` : '';
    const args = [
      '--output-format',
      streaming ? 'stream-json' : 'json',
      '--sandbox',
      '--mode',
      'plan',
    ];
    if (model) args.push('--model', model);
    args.push(`-p=${parsed.combinedPrompt}${imgHint}`);
    return { bin, args };
  }

  if (provider === 'mistral') {
    const args = [
      '-p',
      '--output',
      streaming ? 'streaming' : 'json',
      '--max-turns',
      '1',
      '--approval-policy',
      'ask',
      '--disabled-tools',
      '*',
    ];
    if (model) args.push('--model', model);
    if (mappedReasoning) args.push('--thinking', mappedReasoning);
    return { bin, args, stdinData: parsed.combinedPrompt };
  }

  if (provider === 'kiro') {
    const trustTools = mode === 'safe-web' ? '--trust-tools=web_search,web_fetch' : '--trust-tools=';
    const args = ['chat', '--no-interactive', trustTools];
    if (!allowUserConfigs) args.push('--workspace-trust=untrusted');
    if (model) args.push('--model', model);
    if (mappedReasoning) args.push('--effort', mappedReasoning);
    args.push('--', parsed.combinedPrompt);
    return { bin, args };
  }

  if (provider === 'kilo') {
    const args = ['run', '--format', 'json'];
    if (!allowUserConfigs) args.push('--pure');
    if (model) args.push('--model', model);
    if (mappedReasoning) args.push('--variant', mappedReasoning);
    for (const p of imagePaths) args.push('--file', p);
    args.push('--', parsed.combinedPrompt);
    return { bin, args };
  }

  if (provider === 'cursor') {
    const args = [
      '-p',
      '--trust',
      '--sandbox',
      'enabled',
      '--output-format',
      streaming ? 'stream-json' : 'json',
    ];
    if (streaming) args.push('--stream-partial-output');
    args.push('--mode', 'ask');
    if (model) args.push('--model', model);
    if (promptViaStdin) {
      return { bin, args, stdinData: parsed.combinedPrompt };
    }
    args.push('--', parsed.combinedPrompt);
    return { bin, args };
  }

  // Default: opencode
  const args = ['run', '--format', 'json'];
  if (model) args.push('--model', model);
  if (mappedReasoning) args.push('--variant', mappedReasoning);
  for (const p of imagePaths) args.push('--file', p);
  args.push('--', parsed.combinedPrompt);
  return { bin, args };
}
