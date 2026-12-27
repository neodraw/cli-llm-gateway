# CLI LLM Gateway

Zero-dependency local **CLI → OpenAI** HTTP gateway and minimalist web dashboard (Node.js 18+).

Routes standard OpenAI `/v1/chat/completions` requests (including SSE streaming and base64 images) to locally installed and authenticated AI CLI tools — **without storing or passing API keys**.

![CLI LLM Gateway overview](./assets/overview.svg)

## Supported CLIs

| Provider | Binary | Features |
|---|---|---|
| **OpenCode** | `opencode` | Live SSE streaming, images, live model discovery (`?live=1`), reasoning & cache telemetry |
| **Claude Code** | `claude` | Auto-translates OpenAI ↔ Anthropic `stream-json`, `--tools ""`, `--system-prompt`, cache & USD telemetry |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools=`, live model discovery (`--list-models --format json`), curated low-multiplier presets |
| **Codex CLI** | `codex` | `--sandbox read-only`, images, cached token telemetry |
| **Antigravity CLI** | `agy` | 1-shot JSON mode with image paths |
| **Mistral Vibe** | `vibe` | `-p --output json --max-turns 1`, Mistral Free / Experiment tier |

## Quick Start

```bash
# Run directly (no build, zero npm dependencies)
node src/server.mjs

# Or install as a background service (macOS launchd / Linux systemd --user / Windows Startup)
node src/server.mjs install
```

> **Note for npm distribution:** use `npx cli-llm-gateway` for one-off runs. For background autostart (`install`), install globally first (`npm i -g cli-llm-gateway && cli-llm-gateway install`) so `launchd` / `systemd` points to a permanent path instead of a temporary `_npx/` cache directory.

Open the built-in minimalist dashboard in your browser:

- **Dashboard UI:** `http://127.0.0.1:11435/ui` (10 languages: EN, RU, ZH, JA, KO, ES, DE, FR, PT, UK)
- **OpenAI Base URL:** `http://127.0.0.1:11435/v1` (API Key: leave empty or pass `local`)

## Model Routing (`POST /v1/chat/completions`)

Pass any model directly with a `<provider>/<model>` prefix (zero heuristic rewriting), a curated preset, or `auto`:

| `model` field | Routed CLI | Passed to `--model` |
|---|---|---|
| `opencode/muse-ember-1.1-free` | `opencode` | `opencode/muse-ember-1.1-free` |
| `opencode/openrouter/z-ai/glm-5.3:free` | `opencode` | `openrouter/z-ai/glm-5.3:free` |
| `kiro/qwen3-coder-next` | `kiro` | `qwen3-coder-next` |
| `mistral/mistral-small-latest` *(or `vibe/...`)* | `mistral` | `mistral-small-latest` |
| `claude/claude-sonnet-4-6` | `claudecode` | `claude-sonnet-4-6` |
| `claude/haiku`, `claude/sonnet`, `claude/opus` | `claudecode` | `haiku` / `sonnet` / `opus` |
| `codex/o4-mini` | `codex` | `o4-mini` |
| `free:opencode`, `free:kiro-qwen`, `free:mistral`, `cheap:haiku`, `flagship:opus` | preset | preset target model |
| `auto` / `default` | first installed CLI | provider default (or configured in `/ui`) |

Short prefix aliases are also supported: `oc/`, `cc/`, `kr/`, `mv/` (`vibe/`), `cdx/`, `agy/`.

## Reasoning Effort

Pass a reasoning level via any of three channels (highest priority first):

1. **Model ID suffix** — append `(level)` or `#level` to any model ID (e.g. `opencode/deepseek-v4.1-flash#low`, `claude/opus(high)`, `free:mistral(off)`).
2. **OpenAI / OpenRouter request body** — `reasoning_effort: "low"` or `reasoning: { effort: "high" }`.
3. **Per-provider default** — configured in `/ui` → **Providers**.

Supported levels: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. Translated to each CLI's native flag (`opencode` `#variant`, `claude` / `kiro` `--effort`, `vibe` `--thinking`, `codex` `-c model_reasoning_effort=...`). If a model rejects the chosen level, the gateway automatically retries once without the reasoning flag.

## HTTP API

- `GET /ui` — Minimalist 5-tab web dashboard:
  - **Providers:** connected + grayed-out uninstalled CLIs with install/login hints, per-provider default/locked model, default reasoning level & system prompt
  - **Models:** collapsible providers, OpenCode sub-provider groups (`opencode`, `opencode-go`, `openrouter`, …), per-provider live refresh (`opencode`, `kiro`), 1-click copy of canonical `<cli>/...` IDs, reasoning suffix cheat sheet
  - **Test:** built-in streaming chat with base presets + custom model ID override, reasoning selector (`auto / off / low / medium / high / max`), persistent last-used model, and base64 image picker
  - **Stats:** KPIs, 7-day stacked bar chart with provider color breakdown and `Requests | Tokens` toggle
  - **Settings:** 10-language selector, **Provider fallback** chain (up to 3 backup providers on error/429/timeout), OS autostart toggle, pause/resume and restart controls
- `GET /health` — Health status, pause state, and detected CLIs
- `GET /v1/cli` — Detailed CLI discovery list with install/login hints
- `GET /v1/models` — OpenAI-compatible models list (`?live=1` refreshes `opencode` / `kiro` and persists to `models-cache.json`)
- `GET /v1/presets?available=1` — Curated presets filtered by installed CLIs
- `GET /v1/stats` — Request counts, 7-day daily buckets, 429 rate limits, latency, cache hits, reasoning tokens, and estimated USD saved
- `GET / POST /v1/config` — Persistent per-provider `defaultModel`, `defaultReasoning`, `forceModel` (hard lock), `systemPrompt`, `fallback` (`{ enabled, chain }`), and UI `lang`
- `POST /v1/admin/pause`, `POST /v1/admin/restart`, `GET / POST /v1/admin/autostart`
- `POST /v1/chat/completions` — Universal OpenAI-compatible endpoint (with stream-bootstrap error buffering)
- `POST /v1/<provider>/chat/completions` — Direct provider endpoint

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `HOST` | `127.0.0.1` | Bind address (never expose publicly) |
| `PORT` | `11435` | HTTP port |
| `GATEWAY_API_KEY` | *(empty)* | Optional API key (`Authorization: Bearer <key>` or `x-api-key` for all `/v1/*` routes; can also be set in `/ui` → Settings) |
| `TIMEOUT_MS` | `180000` | Per-request CLI timeout (ms) |
| `CONFIG_PATH` | `~/.config/cli-llm-gateway/config.json` | Persistent dashboard config path |
| `STATS_LOG_PATH` | `~/.config/cli-llm-gateway/stats.jsonl` | Persistent JSONL telemetry log (empty string disables) |
| `MODELS_CACHE_PATH` | `~/.config/cli-llm-gateway/models-cache.json` | Persistent cache of fetched live CLI models |
| `CLI_GW_<NAME>_BIN` | *(binary name)* | Override binary path (`CLI_GW_OPENCODE_BIN`, `CLI_GW_CLAUDE_BIN`, `CLI_GW_KIRO_BIN`, ...) |

## Personal Use & ToS Notice

This project is a **personal local adapter** bound to `127.0.0.1` for your own already-authenticated CLI tools. It does not bypass authentication, quotas, or billing. Do **not** expose the port to the internet, share a single CLI session across multiple users, or use it as a commercial proxy. Always review the Terms of Service of your CLI providers.

## License

[MIT](./LICENSE)
