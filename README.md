# CLI LLM Gateway

Zero-dependency local **CLI → OpenAI** HTTP gateway and minimalist web dashboard (Node.js 18+).

Routes standard OpenAI `/v1/chat/completions` requests (including SSE streaming and base64 images) to locally installed and authenticated AI CLI tools — **without storing or passing API keys**.

![CLI LLM Gateway overview](./assets/overview.svg)

## Supported CLIs

| Provider | Binary | Features |
|---|---|---|
| **OpenCode** | `opencode` | Live SSE streaming, images, live model discovery (`opencode models`), reasoning & cache telemetry |
| **Claude Code** | `claude` | Auto-translates OpenAI ↔ Anthropic `stream-json`, `--tools ""` / `safe-web`, `--system-prompt`, cache & USD telemetry |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools=`, live model discovery (`--list-models --format json`), curated low-multiplier presets |
| **Codex CLI** | `codex` | `--sandbox read-only --ephemeral --no-subagents`, images, live models (`~/.codex/models_cache.json`), cached token telemetry |
| **Antigravity CLI** | `agy` | Live SSE streaming (`--output-format stream-json`), image paths, live model discovery (`agy models`) |
| **Mistral Vibe** | `vibe` | Live SSE streaming (`--output streaming`), live models (`~/.vibe/model_catalog_cache.json`), `--thinking`, Mistral Free / Experiment tier |
| **Kilo Code** | `kilo` | Live SSE streaming (`kilo run --auto --format json`), images (`--file`), live models (`kilo models`), `--variant`, built-in Auto Free router (`kilo-auto/free`) |
| **Cursor** | `agent` | Live SSE streaming (`agent -p --output-format stream-json --stream-partial-output`), `--mode ask` in pure mode, live models (`agent --list-models`) |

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

## Isolation, Tool Modes & Security

Every CLI subprocess runs inside an empty temporary directory so local repository files, `CLAUDE.md`, or `AGENTS.md` are never ingested. Fine-grained controls are available per provider in `/ui` → **Providers** (or via `POST /v1/config`):

- **`toolMode` (`pure` | `safe-web`)** — defaults to `pure`, disabling all CLI tools (filesystem, shell, MCP, web) for fast, predictable LLM responses. Switching a provider to `safe-web` enables read-only web search/fetch only (`WebSearch`/`WebFetch` in Claude Code, `web_search`/`web_fetch` in Kiro, `--web-search live` in Codex, `webfetch`/`websearch` in OpenCode) while keeping local filesystem and shell tools disabled.
- **`allowUserConfigs` (`false` | `true`)** — defaults to `false`, isolating API requests from your personal CLI configs and global MCP servers (`--ignore-user-config` in Codex, `OPENCODE_DISABLE_CLAUDE_CODE=1` and disabled global MCPs in OpenCode). Enable per provider if you explicitly want your local CLI config to apply.
- **Per-provider `streaming` (`true` | `false`)** — enabled by default for streaming-capable CLIs (`opencode`, `claudecode`, `antigravity`, `mistral`); can be disabled per provider to force 1-shot JSON mode.
- **Optional `GATEWAY_API_KEY`** — empty by default for frictionless localhost use. Set via `GATEWAY_API_KEY` env var or `/ui` → **Settings** to require `Authorization: Bearer <key>` or `x-api-key` on all `/v1/*` routes.

## HTTP API

- `GET /ui` — Minimalist 5-tab web dashboard:
  - **Providers:** connected + grayed-out uninstalled CLIs with install/login hints, per-provider default/locked model, default reasoning level, `toolMode` (`pure` / `safe-web`), `allowUserConfigs`, `streaming` toggle & system prompt
  - **Models:** collapsible providers, OpenCode sub-provider groups (`opencode`, `opencode-go`, `openrouter`, …), per-provider live refresh (`opencode`, `kiro`, `codex`, `antigravity`, `mistral`), 1-click copy of canonical `<cli>/...` IDs, reasoning suffix cheat sheet
  - **Test:** built-in streaming chat with base presets + custom model ID override, reasoning selector (`auto / off / low / medium / high / max`), persistent last-used model, and base64 image picker
  - **Stats:** KPIs, 7-day stacked bar chart with provider color breakdown and `Requests | Tokens` toggle
  - **Settings:** 10-language selector, optional `GATEWAY_API_KEY`, **Provider fallback** chain (up to 3 backup providers on error/429/timeout), OS autostart toggle, pause/resume and restart controls
- `GET /health` — Health status, pause state, and detected CLIs
- `GET /v1/cli` — Detailed CLI discovery list with install/login hints
- `GET /v1/models` — OpenAI-compatible models list (`?live=1` refreshes live models for `opencode`, `kiro`, `codex`, `antigravity`, `mistral` and persists to `models-cache.json`)
- `GET /v1/presets?available=1` — Curated presets filtered by installed CLIs
- `GET /v1/stats` — Request counts, 7-day daily buckets, 429 rate limits, latency, cache hits, reasoning tokens, and estimated USD saved
- `GET / POST /v1/config` — Persistent per-provider `defaultModel`, `defaultReasoning`, `forceModel` (hard lock), `toolMode`, `allowUserConfigs`, `streaming`, `systemPrompt`, `fallback` (`{ enabled, chain }`), `apiKey`, and UI `lang`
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
