# CLI LLM Gateway

**English** | [中文](./README.zh.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Deutsch](./README.de.md) | [Français](./README.fr.md) | [Português](./README.pt.md) | [Русский](./README.ru.md)

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-111827?style=flat-square)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-4b5563?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

Zero-dependency **local OpenAI-compatible HTTP gateway (CLI → OpenAI API proxy)** and minimalist web dashboard for Node.js 18+.

Use your locally installed and authenticated AI CLI tools — **Claude Code, Codex CLI, OpenCode, Kilo Code, Cursor CLI, Kiro CLI, Mistral Vibe, and Antigravity CLI** — through a single standard OpenAI `/v1/chat/completions` endpoint (SSE streaming, `response_format: { type: "json_object" }`, reasoning effort, base64 images) **without storing or passing provider API keys**.

**Ideal for:** pet projects, local widgets, personal Telegram/Discord bots, Obsidian plugins, Open WebUI, and roleplay frontends like **SillyTavern** — built for fast, sandboxed LLM completions rather than autonomous coding-agent sessions.

> **Near-IDE speed via Warm Mode (enabled by default):** unlike naive CLI wrappers that spawn a cold process on every request, the built-in Warm Worker Pool keeps 7 of 8 CLIs warm in the background (with automatic idle cooldown) — so response latency stays comparable to working directly inside your IDE or an open CLI session, with minimal gateway overhead.

![CLI LLM Gateway overview](./assets/overview.svg)

## Supported CLIs

| Provider | Binary | Features |
|---|---|---|
| **OpenCode** | `opencode` | Live SSE streaming (`opencode run --format json`), images (`--file ... --`), `--variant`, live models (`opencode models`), reasoning & cache telemetry |
| **Claude Code** | `claude` | Auto-translates OpenAI ↔ Anthropic `stream-json`, `-p --no-session-persistence`, `--tools ""` / `safe-web`, `--system-prompt`, `--effort`, base64 images, cache & USD telemetry |
| **Kiro CLI** | `kiro-cli` | `chat --no-interactive --trust-tools=`, `--effort`, live models (`--list-models --format json`), curated low-multiplier presets |
| **Codex CLI** | `codex` | `exec --json --skip-git-repo-check --sandbox read-only --ephemeral --no-subagents`, `--web-search`, `--ignore-user-config`, `--effort`, images (`--image`), live models (`~/.codex/models_cache.json`), cached token telemetry |
| **Antigravity CLI** | `agy` | Live SSE streaming (`-p --output-format stream-json`), image paths, live models (`agy models`) |
| **Mistral Vibe** | `vibe` | Live SSE streaming (`-p --output streaming`), `--max-turns 1` in pure mode, `--thinking`, live models (`~/.vibe/model_catalog_cache.json`), Mistral Free / Experiment tier |
| **Kilo Code** | `kilo` | Live SSE streaming (`kilo run --pure --format json` + deny config), images (`--file ... --`), `--variant`, live models (`kilo models`), built-in Auto Free router (`kilo/kilo-auto/free`) |
| **Cursor** | `agent` | Live SSE streaming (`agent -p --trust --output-format stream-json --stream-partial-output`), `--mode ask` in pure mode, live models (`agent --list-models`) |

![CLI LLM Gateway Dashboard — Providers](./assets/screenshots/providers.webp)

## Quick Start

```bash
# Run directly (no build, zero npm dependencies)
node src/server.mjs

# Or install as a background service (macOS launchd / Linux systemd --user / Windows Startup)
node src/server.mjs install
```

> **Note for npm distribution:** use `npx cli-llm-gateway` for one-off runs. For background autostart (`install`), install globally first (`npm i -g cli-llm-gateway && cli-llm-gateway install`) so `launchd` / `systemd` points to a permanent path instead of a temporary `_npx/` cache directory.

Open the built-in minimalist dashboard in your browser:

- **Dashboard UI:** `http://127.0.0.1:11435/ui` (9 languages: EN, ZH, JA, KO, ES, DE, FR, PT, RU)
- **OpenAI Base URL:** `http://127.0.0.1:11435/v1` (API Key: leave empty or pass `local`)

## Usage Examples

### `curl` (including strict JSON output)

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "response_format": { "type": "json_object" },
    "messages": [{ "role": "user", "content": "Return {\"status\":\"ok\"} as JSON" }]
  }'
```

### Python (`openai` SDK)

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="local")
resp = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "Summarize local-first architecture in 2 sentences."}],
)
print(resp.choices[0].message.content)
```

### Node.js (`fetch`)

```js
const res = await fetch('http://127.0.0.1:11435/v1/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: 'free:opencode',
    messages: [{ role: 'user', content: 'Hello from Node.js!' }],
  }),
});
const data = await res.json();
console.log(data.choices[0].message.content);
```

## Model Routing (`POST /v1/chat/completions`)

Pass any model directly with a `<provider>/<model>` prefix (zero heuristic rewriting), a curated preset, or `auto`:

| `model` field | Routed CLI | Passed to `--model` |
|---|---|---|
| `opencode/deepseek-v4.1-flash-free` | `opencode` | `opencode/deepseek-v4.1-flash-free` |
| `opencode/openrouter/z-ai/glm-5.3:free` | `opencode` | `openrouter/z-ai/glm-5.3:free` |
| `kilo/kilo-auto/free` | `kilo` | `kilo/kilo-auto/free` |
| `cursor/composer-2` | `cursor` | `composer-2` |
| `kiro/qwen3-coder-next` | `kiro` | `qwen3-coder-next` |
| `mistral/mistral-5-0-nano` *(or `vibe/...`)* | `mistral` | `mistral-5-0-nano` |
| `claude/haiku`, `claude/sonnet`, `claude/opus` | `claudecode` | `haiku` / `sonnet` / `opus` |
| `codex/gpt-6-luna` | `codex` | `gpt-6-luna` |
| `agy/gemini-4-hydrogen-low` | `antigravity` | `gemini-4-hydrogen-low` |
| `free:opencode`, `free:kilo`, `free:cursor`, `free:kiro-qwen`, `free:mistral`, `cheap:haiku`, `flagship:opus` | preset | preset target model |
| `auto` / `default` | first enabled & installed CLI | provider default (or configured in `/ui`) |

Short prefix aliases are also supported: `oc/`, `cc/`, `kr/`, `mv/` (`vibe/`), `cdx/`, `agy/`, `kl/`, `cr/`.

## Reasoning Effort

Pass a reasoning level via any of three channels (highest priority first):

1. **Model ID suffix** — append `(level)` or `#level` to any model ID (e.g. `opencode/deepseek-v4.1-flash-free#low`, `claude/opus(high)`, `free:mistral(off)`).
2. **OpenAI / OpenRouter request body** — `reasoning_effort: "low"` or `reasoning: { effort: "high" }`.
3. **Per-provider default** — configured in `/ui` → **Providers**.

Supported levels: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. Translated to each CLI's native flag (`opencode` / `kilo` `--variant`, `claude` / `kiro` / `codex` `--effort`, `vibe` `--thinking`; `antigravity` encodes effort directly in the model ID). If a model rejects the chosen level, the gateway automatically retries once without the reasoning flag.

## Warm Mode (Near-IDE Response Speed)

Naive CLI-to-HTTP wrappers suffer from a 5–10s cold-start penalty on every call (re-launching the CLI runtime, reloading configs, and re-establishing auth/TLS).

**Warm Mode** is enabled by default (`WARM_POOL_ENABLED=1`, 5-minute idle TTL) across **7 of 8 providers**. It keeps local CLI daemons or pre-warmed standby processes ready in the background so subsequent requests respond at **nearly the same speed as working directly inside your IDE or interactive CLI**, with minimal overhead — plus automatic idle cooldown and fail-safe fallback to cold spawn on any error:

| Provider | Warm Mechanism | Cold Spawn TTFT | Warm Mode TTFT |
|---|---|---:|---:|
| **Claude Code** (`claudecode`) | Pre-warmed standby (`stream-json`, 1 process = 1 request) | 3 015 ms | **829 ms** |
| **Codex CLI** (`codex`) | Persistent `codex app-server` (JSON-RPC 2.0, fresh `thread/start` per request) | 6 341 ms | **1 518 ms** |
| **OpenCode** (`opencode`) | Persistent `opencode serve` + direct local HTTP API | 8 110 ms | **2 171 ms** |
| **Kilo Code** (`kilo`) | Persistent `kilo serve` + direct local HTTP API | 13 502 ms | **3 061 ms** |
| **Cursor** (`cursor`) | Pre-warmed standby (`agent -p --output-format stream-json`) | 5 637 ms | **4 366 ms** |
| **Mistral Vibe** (`mistral`) | Pre-warmed standby (`vibe -p --output streaming`) | 9 267 ms | **5 624 ms** |
| **Antigravity CLI** (`antigravity`) | Pre-warmed standby (`agy --input-format stream-json`, low reasoning) | 8 100 ms | **5 300 ms** |

Configure idle TTL (`5 min` / `15 min` / `30 min`), cool down workers on demand, or switch to conservative cold-spawn mode in `/ui` → **Settings** (or via `POST /v1/config` / `POST /v1/admin/warm-pool/cooldown`).

## Isolation, Tool Modes & Security

Every CLI subprocess runs inside an empty temporary directory so local repository files, `CLAUDE.md`, or `AGENTS.md` are never ingested. Fine-grained controls are available per provider in `/ui` → **Providers** (or via `POST /v1/config`):

- **`toolMode` (`pure` | `safe-web`)** — defaults to `pure`, disabling CLI tools (filesystem, shell, MCP, web) for fast, predictable LLM responses (`--tools ""` in Claude Code, `--trust-tools=` in Kiro, `--sandbox read-only --web-search disabled --no-subagents` in Codex, `--max-turns 1` in Mistral Vibe, `--mode ask` in Cursor, `permission: { "*": "deny" }` in OpenCode). Switching a provider to `safe-web` enables read-only web search/fetch only (`WebSearch`/`WebFetch` in Claude Code, `web_search`/`web_fetch` in Kiro, `--web-search live` in Codex, `webfetch`/`websearch` in OpenCode) while keeping local filesystem and shell tools disabled. *Note:* **Antigravity CLI** (`agy`) keeps built-in read-only web search available even in `--sandbox --mode plan` (file writes and shell execution remain blocked).
- **`allowUserConfigs` (`false` | `true`)** — defaults to `false`, isolating API requests from your personal CLI configs and global MCP servers (`--ignore-user-config` in Codex, `OPENCODE_DISABLE_CLAUDE_CODE=1` and disabled global MCPs in OpenCode). Enable per provider if you explicitly want your local CLI config to apply.
- **Per-provider `enabled` (`true` | `false`)** — selectively disable an installed provider so it is skipped in routing, fallback chains, and `/v1/models` without uninstalling the CLI.
- **Per-provider `streaming` (`true` | `false`)** — enabled by default for streaming-capable CLIs (`opencode`, `claudecode`, `antigravity`, `mistral`, `kilo`, `cursor`); can be disabled per provider to force 1-shot JSON mode.
- **Optional `GATEWAY_API_KEY`** — empty by default for frictionless localhost use. Set via `GATEWAY_API_KEY` env var or `/ui` → **Settings** (24+ chars) to require `Authorization: Bearer <key>` or `x-api-key` on all `/v1/*` routes. Required when Wi-Fi / LAN access is enabled.

### API Key Recovery & Reset (Local CLI Only)

If you rotated your API key in another tab or forgot it, recover or reset it directly from your local terminal — **there is no HTTP reset endpoint** (so remote or browser clients can never trigger a reset):

```bash
# Print the current API key from your local 0600 config.json
node src/server.mjs show-key

# Generate a fresh 35-char API key (saved with mode 0600)
node src/server.mjs reset-key

# Clear the API key completely (also disables Wi-Fi / LAN access for safety)
node src/server.mjs reset-key --disable
```

After resetting, restart the running gateway (`node src/server.mjs install` on macOS/Linux/Windows autostart, or restart the terminal process).

- **Why no `sudo`?** `config.json` is stored under your OS user (`~/.config/cli-llm-gateway/config.json` on macOS/Linux with `0600` permissions, `%APPDATA%\cli-llm-gateway\config.json` on Windows). Running `reset-key` as `root`/`sudo` is intentionally blocked so config ownership stays with your user account. Non-interactive scripts must explicitly pass `--yes`.

## HTTP API

- `GET /ui` — Minimalist 5-tab web dashboard:
  - **Providers:** connected + uninstalled CLIs with OS-aware install tabs (`brew` / `curl` / `npm` / `uv` / `winget` / `ps1`) and login hints, per-provider `enabled` toggle, default/locked model, default reasoning level, `toolMode` (`pure` / `safe-web`), `allowUserConfigs`, `streaming` toggle & system prompt
  - **Models:** collapsible providers, OpenCode sub-provider groups (`opencode`, `opencode-go`, `openrouter`, …), per-provider live refresh (`opencode`, `kiro`, `codex`, `antigravity`, `mistral`, `kilo`, `cursor`), 1-click copy of canonical `<cli>/...` IDs, reasoning suffix cheat sheet
  - **Test:** built-in streaming chat with searchable modal model picker (provider chips, presets, live models, custom ID), reasoning selector (`auto / off / low / medium / high / max`), persistent last-used model, and base64 image picker
  - **Stats:** KPIs, 7-day stacked bar chart with `Requests | Tokens` toggle, and per-provider usage breakdown
  - **Settings:** 9-language selector (`EN, ZH, JA, KO, ES, DE, FR, PT, RU`), optional `GATEWAY_API_KEY`, **Provider fallback** chain (up to 3 backup providers on error/429/timeout), OS autostart toggle, pause/resume and restart controls
- `GET /health` — Health status, pause state, and detected CLIs
- `GET /v1/cli` — Detailed CLI discovery list with OS-aware install commands and login hints
- `GET /v1/models` — OpenAI-compatible models list (`?live=1` refreshes live models for `opencode`, `kiro`, `codex`, `antigravity`, `mistral`, `kilo`, `cursor` and persists to `models-cache.json`)
- `GET /v1/presets?available=1` — Curated presets filtered by installed CLIs
- `GET /v1/stats` — Request counts, 7-day daily buckets, 429 rate limits, latency, cache hits, reasoning tokens, and estimated USD saved
- `GET / POST /v1/config` — Persistent per-provider `enabled`, `defaultModel`, `defaultReasoning`, `forceModel` (hard lock), `toolMode`, `allowUserConfigs`, `streaming`, `systemPrompt`, `fallback` (`{ enabled, chain }`), `warmPool` (`{ enabled, ttlMs }`), `apiKey`, and UI `lang`
- `POST /v1/admin/pause`, `POST /v1/admin/restart`, `POST /v1/admin/warm-pool/cooldown`, `GET / POST /v1/admin/autostart`
- `POST /v1/chat/completions` — Universal OpenAI-compatible endpoint (with stream-bootstrap error buffering)
- `POST /v1/<provider>/chat/completions` — Direct provider endpoint

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `GATEWAY_HOST` | `127.0.0.1` | Bind address (refuses non-loopback without an API key) |
| `PORT` | `11435` | HTTP port |
| `GATEWAY_API_KEY` | *(empty)* | Optional API key (`Authorization: Bearer <key>` or `x-api-key` for all `/v1/*` routes; can also be set in `/ui` → Settings) |
| `GATEWAY_ALLOWED_ORIGINS` | *(empty)* | Comma-separated explicit browser CORS origins (can also be approved in `/ui` → Settings) |
| `GATEWAY_MAX_CONCURRENT` | `4` | Maximum concurrent CLI requests before returning HTTP 429 |
| `DEBUG_MODE` | `off` | Diagnostic logging to stderr: `off`, `errors` (failed requests), or `all` (every request; never logs API keys or base64 data) |
| `TIMEOUT_MS` | `180000` | Per-request CLI timeout (ms) |
| `WARM_POOL_ENABLED` | `1` *(enabled)* | Enable/disable Warm Worker Pool (`0` / `false` forces cold spawn) |
| `WARM_POOL_TTL_MS` | `300000` | Warm worker idle cooldown TTL in ms (30 000 – 3 600 000) |
| `CLI_CACHE_TTL_MS` | `30000` | CLI binary detection cache TTL (ms) |
| `LIVE_MODELS_TTL_MS` | `300000` | Live models refresh cache TTL (ms) |
| `CONFIG_PATH` | `~/.config/cli-llm-gateway/config.json` | Persistent dashboard config path |
| `STATS_LOG_PATH` | `~/.config/cli-llm-gateway/stats.jsonl` | Persistent JSONL telemetry log (empty string disables) |
| `MODELS_CACHE_PATH` | `~/.config/cli-llm-gateway/models-cache.json` | Persistent cache of fetched live CLI models |
| `CLI_GW_<NAME>_BIN` | *(binary name)* | Override binary path (`CLI_GW_OPENCODE_BIN`, `CLI_GW_CLAUDE_BIN`, `CLI_GW_KIRO_BIN`, `CLI_GW_CODEX_BIN`, `CLI_GW_MISTRAL_BIN`, `CLI_GW_AGY_BIN`, `CLI_GW_KILO_BIN`, `CLI_GW_CURSOR_BIN`) |

## Personal Use & Fair Use Notice

This project is a **personal local adapter** bound to `127.0.0.1` for your own already-authenticated CLI tools. It does not bypass authentication, quotas, or billing.

- **Fair Use:** intended strictly for personal local workflows (pet projects, bots, widgets, roleplay UIs). Do **not** expose the port to the public internet, resell or share subscriptions across multiple users, or abuse provider free tiers.
- Always review and follow the Terms of Service of your CLI providers.

## License

[MIT](./LICENSE)
