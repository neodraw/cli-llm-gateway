// Registry of supported local CLI providers and free/low-cost model presets.
// Zero-dependency pure module: easy to edit as providers update their free tiers.

export const CLI_PROVIDERS = Object.freeze({
  opencode: Object.freeze({
    id: 'opencode',
    label: 'OpenCode',
    bin: 'opencode',
    envBinOverride: 'CLI_GW_OPENCODE_BIN',
    supportsStreaming: true,
    supportsImages: true,
    supportsLiveModels: true,
    installHint: 'brew install anomalyco/tap/opencode-v2',
    installCommands: Object.freeze({
      darwin: Object.freeze([
        Object.freeze({ id: 'brew', label: 'brew', cmd: 'brew install anomalyco/tap/opencode-v2' }),
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://opencode.ai/v2/install | bash' }),
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @opencode/cli' }),
      ]),
      linux: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://opencode.ai/v2/install | bash' }),
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @opencode/cli' }),
        Object.freeze({ id: 'brew', label: 'brew', cmd: 'brew install anomalyco/tap/opencode-v2' }),
      ]),
      win32: Object.freeze([
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @opencode/cli' }),
      ]),
    }),
    loginHint: 'opencode auth login',
    modelsHint: 'opencode models',
    tierNote: 'Rotating free models via OpenCode Console (no credit card required)',
  }),
  claudecode: Object.freeze({
    id: 'claudecode',
    label: 'Claude Code',
    bin: 'claude',
    envBinOverride: 'CLI_GW_CLAUDE_BIN',
    supportsStreaming: true,
    supportsImages: true,
    installHint: 'curl -fsSL https://claude.ai/install.sh | bash',
    installCommands: Object.freeze({
      darwin: Object.freeze([
        Object.freeze({ id: 'brew', label: 'brew', cmd: 'brew install --cask claude-code' }),
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://claude.ai/install.sh | bash' }),
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @anthropic-ai/claude-code' }),
      ]),
      linux: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://claude.ai/install.sh | bash' }),
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @anthropic-ai/claude-code' }),
      ]),
      win32: Object.freeze([
        Object.freeze({ id: 'winget', label: 'winget', cmd: 'winget install Anthropic.ClaudeCode' }),
        Object.freeze({ id: 'powershell', label: 'ps1', cmd: 'irm https://claude.ai/install.ps1 | iex' }),
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @anthropic-ai/claude-code' }),
      ]),
    }),
    loginHint: 'claude',
    modelsHint: 'haiku, sonnet, opus, or full Anthropic model ID',
    tierNote: 'Auto-translates OpenAI <-> Anthropic stream-json with --tools "" and --system-prompt',
  }),
  codex: Object.freeze({
    id: 'codex',
    label: 'Codex CLI',
    bin: 'codex',
    envBinOverride: 'CLI_GW_CODEX_BIN',
    supportsStreaming: false,
    supportsImages: true,
    supportsLiveModels: true,
    installHint: 'npm install -g @openai/codex',
    installCommands: Object.freeze({
      darwin: Object.freeze([
        Object.freeze({ id: 'brew', label: 'brew', cmd: 'brew install --cask codex' }),
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @openai/codex' }),
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh' }),
      ]),
      linux: Object.freeze([
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @openai/codex' }),
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh' }),
      ]),
      win32: Object.freeze([
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @openai/codex' }),
        Object.freeze({
          id: 'powershell',
          label: 'ps1',
          cmd: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
        }),
      ]),
    }),
    loginHint: 'codex login',
    modelsHint: 'gpt-6-luna, gpt-5.6-luna (live from ~/.codex/models_cache.json)',
    tierNote: 'ChatGPT Free / Plus / Pro subscription or API key, runs with --sandbox read-only',
  }),
  mistral: Object.freeze({
    id: 'mistral',
    label: 'Mistral Vibe',
    bin: 'vibe',
    envBinOverride: 'CLI_GW_MISTRAL_BIN',
    supportsStreaming: true,
    supportsImages: false,
    supportsLiveModels: true,
    installHint: 'curl -LsSf https://mistral.ai/vibe/install.sh | bash',
    installCommands: Object.freeze({
      darwin: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -LsSf https://mistral.ai/vibe/install.sh | bash' }),
        Object.freeze({ id: 'uv', label: 'uv', cmd: 'uv tool install --python 3.14 mistral-vibe' }),
      ]),
      linux: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -LsSf https://mistral.ai/vibe/install.sh | bash' }),
        Object.freeze({ id: 'uv', label: 'uv', cmd: 'uv tool install --python 3.14 mistral-vibe' }),
      ]),
      win32: Object.freeze([
        Object.freeze({ id: 'uv', label: 'uv', cmd: 'uv tool install --python 3.14 mistral-vibe' }),
        Object.freeze({ id: 'pip', label: 'pip', cmd: 'pip install mistral-vibe' }),
      ]),
    }),
    loginHint: 'vibe --setup',
    modelsHint: 'mistral-5-0-nano, mistral-medium-latest (live from ~/.vibe/model_catalog_cache.json)',
    tierNote: 'Mistral Free / Experiment tier via Mistral Studio account or local models',
  }),
  antigravity: Object.freeze({
    id: 'antigravity',
    label: 'Antigravity CLI',
    bin: 'agy',
    envBinOverride: 'CLI_GW_AGY_BIN',
    supportsStreaming: true,
    supportsImages: true,
    supportsLiveModels: true,
    installHint: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    installCommands: Object.freeze({
      darwin: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' }),
      ]),
      linux: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' }),
      ]),
      win32: Object.freeze([
        Object.freeze({ id: 'powershell', label: 'ps1', cmd: 'irm https://antigravity.google/cli/install.ps1 | iex' }),
      ]),
    }),
    loginHint: 'agy',
    modelsHint: 'agy models (live discovery: gemini-4-neon-*, gemini-4-carbon-*, gemini-4-hydrogen-*, claude-*)',
    tierNote: 'Google Antigravity free individual / subscription rolling quota',
  }),
  kiro: Object.freeze({
    id: 'kiro',
    label: 'Kiro CLI',
    bin: 'kiro-cli',
    envBinOverride: 'CLI_GW_KIRO_BIN',
    supportsStreaming: false,
    supportsImages: false,
    supportsLiveModels: true,
    installHint: 'curl -fsSL https://cli.kiro.dev/install | bash',
    installCommands: Object.freeze({
      darwin: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://cli.kiro.dev/install | bash' }),
      ]),
      linux: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://cli.kiro.dev/install | bash' }),
      ]),
      win32: Object.freeze([
        Object.freeze({ id: 'powershell', label: 'ps1', cmd: "irm 'https://cli.kiro.dev/install.ps1' | iex" }),
      ]),
    }),
    loginHint: 'kiro-cli login',
    modelsHint: 'qwen3-coder-next (0.05x), minimax-m2.1 (0.15x), deepseek-3.2 (0.25x), minimax-m2.5 (0.25x), claude-haiku-4.5 (0.40x), glm-5 (0.50x), claude-sonnet-4.5 (1.30x)',
    tierNote: '50 free credits/mo; lowest multipliers: qwen3-coder-next (0.05x), minimax-m2.1 (0.15x)',
  }),
  kilo: Object.freeze({
    id: 'kilo',
    label: 'Kilo Code',
    bin: 'kilo',
    envBinOverride: 'CLI_GW_KILO_BIN',
    supportsStreaming: true,
    supportsImages: true,
    supportsLiveModels: true,
    installHint: 'brew install Kilo-Org/tap/kilo',
    installCommands: Object.freeze({
      darwin: Object.freeze([
        Object.freeze({ id: 'brew', label: 'brew', cmd: 'brew install Kilo-Org/tap/kilo' }),
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @kilocode/cli' }),
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://kilo.ai/cli/install | bash' }),
      ]),
      linux: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl -fsSL https://kilo.ai/cli/install | bash' }),
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @kilocode/cli' }),
        Object.freeze({ id: 'brew', label: 'brew', cmd: 'brew install Kilo-Org/tap/kilo' }),
      ]),
      win32: Object.freeze([
        Object.freeze({ id: 'npm', label: 'npm', cmd: 'npm install -g @kilocode/cli' }),
      ]),
    }),
    loginHint: 'kilo auth login',
    modelsHint: 'kilo-auto/free (live discovery via kilo models)',
    tierNote: 'Built-in Auto Free router (kilo-auto/free: Nemotron 3.5 Super VL, Nemotron 3 Ultra, rotating free models)',
  }),
  cursor: Object.freeze({
    id: 'cursor',
    label: 'Cursor',
    bin: 'agent',
    envBinOverride: 'CLI_GW_CURSOR_BIN',
    supportsStreaming: true,
    supportsImages: false,
    supportsLiveModels: true,
    installHint: 'curl https://cursor.com/install -fsS | bash',
    installCommands: Object.freeze({
      darwin: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl https://cursor.com/install -fsS | bash' }),
      ]),
      linux: Object.freeze([
        Object.freeze({ id: 'curl', label: 'curl', cmd: 'curl https://cursor.com/install -fsS | bash' }),
      ]),
      win32: Object.freeze([
        Object.freeze({ id: 'powershell', label: 'ps1', cmd: "irm 'https://cursor.com/install?win32=true' | iex" }),
      ]),
    }),
    loginHint: 'agent login',
    modelsHint: 'auto, composer-2, grok, sonnet-4.5 (live discovery via agent --list-models)',
    tierNote: 'Cursor Free tier (limited quota) or Pro / Ultra subscription via agent login',
  }),
});

export function normalizePlatform(platform = process.platform) {
  if (platform === 'darwin') return 'darwin';
  if (platform === 'win32') return 'win32';
  return 'linux';
}

export function getProviderInstallCommands(providerId, platform = process.platform) {
  const spec = CLI_PROVIDERS[providerId];
  if (!spec) return [];
  const osKey = normalizePlatform(platform);
  const list = spec.installCommands?.[osKey];
  if (Array.isArray(list) && list.length > 0) return list;
  return spec.installHint ? [{ id: 'default', label: 'cli', cmd: spec.installHint }] : [];
}

export function getDefaultInstallHint(providerId, platform = process.platform) {
  const cmds = getProviderInstallCommands(providerId, platform);
  return cmds[0]?.cmd || CLI_PROVIDERS[providerId]?.installHint || '';
}

export const PROVIDER_IDS = Object.freeze(Object.keys(CLI_PROVIDERS));

// Default priority order when model is "auto" or "default" on /v1/chat/completions.
export const AUTO_PROVIDER_PRIORITY = Object.freeze([
  'opencode',
  'antigravity',
  'kiro',
  'mistral',
  'kilo',
  'cursor',
  'claudecode',
  'codex',
]);

// Curated presets for free and cost-efficient models.
export const MODEL_PRESETS = Object.freeze([
  Object.freeze({
    id: 'free:opencode',
    aliases: Object.freeze(['opencode-free', 'opencode:free']),
    provider: 'opencode',
    model: null,
    tier: 'free',
    description: 'OpenCode default model (current free tier)',
  }),
  Object.freeze({
    id: 'free:kilo',
    aliases: Object.freeze(['kilo-free', 'kilo:free', 'kilo-auto/free', 'kilo/kilo-auto/free']),
    provider: 'kilo',
    model: 'kilo/kilo-auto/free',
    tier: 'free',
    description: 'Kilo Code — Auto Free router (kilo/kilo-auto/free)',
  }),
  Object.freeze({
    id: 'free:cursor',
    aliases: Object.freeze(['cursor-free', 'cursor:free', 'cursor-auto']),
    provider: 'cursor',
    model: null,
    tier: 'free',
    description: 'Cursor CLI default model (Free tier / Auto)',
  }),
  Object.freeze({
    id: 'free:opencode-muse-ember',
    aliases: Object.freeze(['muse-ember', 'opencode:muse-ember']),
    provider: 'opencode',
    model: 'opencode/muse-ember-1.1-free',
    tier: 'free',
    description: 'OpenCode Zen — Muse Ember 1.1 Free',
  }),
  Object.freeze({
    id: 'free:opencode-deepseek',
    aliases: Object.freeze(['opencode:deepseek-v4.1', 'opencode:deepseek-flash']),
    provider: 'opencode',
    model: 'opencode/deepseek-v4.1-flash-free',
    tier: 'free',
    description: 'OpenCode Zen — DeepSeek V4.1 Flash 1214 Free',
  }),
  Object.freeze({
    id: 'free:opencode-flint',
    aliases: Object.freeze(['flint', 'opencode:flint']),
    provider: 'opencode',
    model: 'opencode/flint-v1.1-free',
    tier: 'free',
    description: 'OpenCode Zen — Flint 1.1 Free',
  }),
  Object.freeze({
    id: 'free:opencode-hy4',
    aliases: Object.freeze(['hy4', 'opencode:hy4']),
    provider: 'opencode',
    model: 'opencode/hy4-flash-free',
    tier: 'free',
    description: 'OpenCode Zen — Hy4.1 Flash Free',
  }),
  Object.freeze({
    id: 'free:opencode-mimo',
    aliases: Object.freeze(['mimo', 'opencode:mimo']),
    provider: 'opencode',
    model: 'opencode/mimo-v2.6-flash-free',
    tier: 'free',
    description: 'OpenCode Zen — MiMo-V2.6-Flash Free',
  }),
  Object.freeze({
    id: 'free:opencode-nemotron-lightning',
    aliases: Object.freeze(['nemotron-lightning', 'opencode:nemotron-lightning']),
    provider: 'opencode',
    model: 'opencode/nemotron-3.5-lightning-free',
    tier: 'free',
    description: 'OpenCode Zen — Nemotron 3.5 Lightning Free',
  }),
  Object.freeze({
    id: 'free:opencode-nemotron-vl',
    aliases: Object.freeze(['nemotron-vl', 'opencode:nemotron-vl']),
    provider: 'opencode',
    model: 'opencode/nemotron-3.5-super-vl-free',
    tier: 'free',
    description: 'OpenCode Zen — Nemotron 3.5 Super VL Free',
  }),
  Object.freeze({
    id: 'cheap:haiku',
    aliases: Object.freeze(['haiku', 'claude:haiku']),
    provider: 'claudecode',
    model: 'haiku',
    tier: 'cheap',
    description: 'Claude Haiku via Claude Code — fast and lightweight',
  }),
  Object.freeze({
    id: 'balanced:sonnet',
    aliases: Object.freeze(['sonnet', 'claude:sonnet']),
    provider: 'claudecode',
    model: 'sonnet',
    tier: 'balanced',
    description: 'Claude Sonnet via Claude Code — high quality dialogue',
  }),
  Object.freeze({
    id: 'flagship:opus',
    aliases: Object.freeze(['opus', 'claude:opus']),
    provider: 'claudecode',
    model: 'opus',
    tier: 'flagship',
    description: 'Claude Opus via Claude Code — maximum reasoning and quality',
  }),
  Object.freeze({
    id: 'free:mistral',
    aliases: Object.freeze(['mistral-free', 'vibe', 'vibe:default']),
    provider: 'mistral',
    model: null,
    tier: 'free',
    description: 'Mistral Vibe CLI default model (Mistral Free / Experiment tier)',
  }),
  Object.freeze({
    id: 'free:mistral-small',
    aliases: Object.freeze(['mistral:small']),
    provider: 'mistral',
    model: 'mistral-small-latest',
    tier: 'free',
    description: 'Mistral Vibe — Mistral Small (fast free-tier model)',
  }),
  Object.freeze({
    id: 'free:antigravity',
    aliases: Object.freeze(['agy-free', 'antigravity:default']),
    provider: 'antigravity',
    model: null,
    tier: 'free',
    description: 'Antigravity CLI (agy) default model (Hydrogen on Free tier)',
  }),
  Object.freeze({
    id: 'free:agy-hydrogen',
    aliases: Object.freeze(['agy-hydrogen', 'agy:hydrogen', 'gemini-4-hydrogen-medium']),
    provider: 'antigravity',
    model: 'gemini-4-hydrogen-medium',
    tier: 'free',
    description: 'Antigravity CLI — Gemini 4 Hydrogen (Medium, available on Free tier)',
  }),
  Object.freeze({
    id: 'free:kiro-qwen',
    aliases: Object.freeze(['kiro-qwen', 'kiro:qwen']),
    provider: 'kiro',
    model: 'qwen3-coder-next',
    tier: 'free',
    description: 'Kiro CLI — Qwen3 Coder Next (0.05x, ~1,000 turns per 50 free credits)',
  }),
  Object.freeze({
    id: 'free:kiro-minimax-fast',
    aliases: Object.freeze(['kiro-minimax-2.1', 'kiro:minimax-m2.1']),
    provider: 'kiro',
    model: 'minimax-m2.1',
    tier: 'free',
    description: 'Kiro CLI — MiniMax M2.1 (0.15x, ~330 turns per 50 free credits)',
  }),
  Object.freeze({
    id: 'free:kiro-deepseek',
    aliases: Object.freeze(['kiro-deepseek', 'kiro:deepseek']),
    provider: 'kiro',
    model: 'deepseek-3.2',
    tier: 'free',
    description: 'Kiro CLI — DeepSeek 3.2 (0.25x, ~200 turns per 50 free credits)',
  }),
  Object.freeze({
    id: 'free:kiro-minimax',
    aliases: Object.freeze(['kiro-minimax', 'kiro:minimax']),
    provider: 'kiro',
    model: 'minimax-m2.5',
    tier: 'free',
    description: 'Kiro CLI — MiniMax M2.5 (0.25x, ~200 turns per 50 free credits)',
  }),
  Object.freeze({
    id: 'free:kiro-haiku',
    aliases: Object.freeze(['kiro-haiku', 'kiro:haiku']),
    provider: 'kiro',
    model: 'claude-haiku-4.5',
    tier: 'free',
    description: 'Kiro CLI — Claude Haiku 4.5 (0.40x, ~125 turns per 50 free credits)',
  }),
  Object.freeze({
    id: 'free:kiro-glm',
    aliases: Object.freeze(['kiro-glm', 'kiro:glm']),
    provider: 'kiro',
    model: 'glm-5',
    tier: 'free',
    description: 'Kiro CLI — GLM-5 (0.50x, ~100 turns per 50 free credits)',
  }),
  Object.freeze({
    id: 'balanced:kiro-sonnet',
    aliases: Object.freeze(['kiro-sonnet', 'kiro:sonnet']),
    provider: 'kiro',
    model: 'claude-sonnet-4.5',
    tier: 'balanced',
    description: 'Kiro CLI — Claude Sonnet 4.5 (1.30x, ~38 turns per 50 free credits)',
  }),
  Object.freeze({
    id: 'free:codex',
    aliases: Object.freeze(['codex-default', 'codex:default']),
    provider: 'codex',
    model: null,
    tier: 'free',
    description: 'Codex CLI default model (matches your ChatGPT/Codex tier)',
  }),
  Object.freeze({
    id: 'free:codex-luna',
    aliases: Object.freeze(['codex-luna', 'codex:luna', 'gpt-6-luna']),
    provider: 'codex',
    model: 'gpt-6-luna',
    tier: 'free',
    description: 'Codex CLI — GPT-6 Luna',
  }),
  Object.freeze({
    id: 'cheap:codex',
    aliases: Object.freeze(['codex-mini', 'codex:5.6-luna', 'gpt-5.6-luna']),
    provider: 'codex',
    model: 'gpt-5.6-luna',
    tier: 'cheap',
    description: 'Codex CLI — GPT-5.6 Luna',
  }),
]);
