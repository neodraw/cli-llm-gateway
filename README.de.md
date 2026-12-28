# CLI LLM Gateway

[English](./README.md) | [中文](./README.zh.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | **Deutsch** | [Français](./README.fr.md) | [Português](./README.pt.md) | [Русский](./README.ru.md)

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-111827?style=flat-square)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-4b5563?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

Lokales **CLI → OpenAI-kompatibles HTTP-Gateway** ohne externe Abhängigkeiten mit minimalistischem Web-Dashboard (Node.js 18+).

Leitet Standard-OpenAI-Anfragen an `/v1/chat/completions` (SSE-Streaming, `response_format: { type: "json_object" }`, Reasoning Effort, Base64-Bilder) an lokal installierte und angemeldete KI-CLI-Tools weiter (**Claude Code, Codex CLI, OpenCode, Kilo Code, Cursor CLI, Kiro CLI, Mistral Vibe, Antigravity CLI**) — **ohne Provider-API-Keys zu speichern oder zu übergeben**.

Ideal für **Nebenprojekte, lokale Widgets, persönliche Bots, Obsidian-Plugins, Open WebUI und Rollenspiel-Clients wie SillyTavern**.

> **IDE-nahe Geschwindigkeit durch Warm Mode (standardmäßig aktiv):** hält 7 von 8 CLIs im Hintergrund vorgewärmt (mit automatischem Idle-Cooldown) und verkürzt die Time-to-First-Token um das 3–5-Fache.

![CLI LLM Gateway overview](./assets/overview.svg)

## Unterstützte CLIs

| Anbieter | Befehl | Funktionen |
|---|---|---|
| **OpenCode** | `opencode` | SSE-Streaming, Bilder, `--variant`, Live-Modelle, Cache- & Reasoning-Telemetrie |
| **Claude Code** | `claude` | OpenAI ↔ Anthropic `stream-json`, `--tools ""` / `safe-web`, `--system-prompt`, `--effort`, Bilder |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools= --workspace-trust=untrusted`, `--effort`, Live-Modelle & Presets |
| **Codex CLI** | `codex` | `exec --json --sandbox read-only --ephemeral --no-subagents`, `--ignore-user-config`, `--effort`, Bilder |
| **Antigravity CLI** | `agy` | SSE-Streaming, `--sandbox --mode plan`, Bilder, Live-Modelle (`agy models`) |
| **Mistral Vibe** | `vibe` | SSE-Streaming, `--max-turns 1 --approval-policy ask --disabled-tools *`, `--thinking`, Live-Modelle |
| **Kilo Code** | `kilo` | SSE-Streaming, `--pure` + Deny-Konfiguration, Bilder, `--variant`, `kilo/kilo-auto/free` |
| **Cursor** | `agent` | SSE-Streaming, `--sandbox enabled --mode ask`, Live-Modelle (`agent --list-models`) |

![CLI LLM Gateway Dashboard — Anbieter](./assets/screenshots/providers.webp)

## Schnellstart

```bash
# Direkt starten (kein Build, 0 Abhängigkeiten)
node src/server.mjs

# Als Hintergrunddienst installieren (macOS launchd / Linux systemd --user / Windows Startup)
node src/server.mjs install
```

> **Via npm:** `npx cli-llm-gateway` für Einzelstarts oder `npm i -g cli-llm-gateway && cli-llm-gateway install` für den Autostart.

- **Dashboard UI:** `http://127.0.0.1:11435/ui` (9 Sprachen)
- **OpenAI Base URL:** `http://127.0.0.1:11435/v1` (API Key: leer lassen oder `local`)

## Beispiele

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "response_format": { "type": "json_object" },
    "messages": [{ "role": "user", "content": "Gib {\"status\":\"ok\"} als JSON zurück" }]
  }'
```

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="local")
resp = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "Erkläre Local-First-Architektur in 2 Sätzen."}],
)
print(resp.choices[0].message.content)
```

## Sicherheit & Isolation

- **Standardmäßig nur `127.0.0.1`:** `Host`-Whitelist (DNS-Rebinding-Schutz), CORS standardmäßig blockiert (manuelle Freigabe unter `/ui → Einstellungen → Sicherheit`), `Content-Type: application/json`-Prüfung.
- **`pure`-Modus:** Jedes CLI läuft in einem leeren temporären Verzeichnis ohne Datei- oder Shell-Tools. **Antigravity CLI** (`agy`) unterstützt seine eingebaute Nur-Lese-Websuche auch im Modus `--sandbox --mode plan` (Dateischreibzugriffe und Shell bleiben blockiert).
- **WLAN-/LAN-Zugriff:** erfordert einen API-Key (24+ Zeichen). `/v1/config` und `/v1/admin/*` bleiben immer auf `localhost` beschränkt.
- **Umgebungsvariablen:** `GATEWAY_HOST`, `PORT`, `GATEWAY_API_KEY`, `GATEWAY_ALLOWED_ORIGINS`, `GATEWAY_MAX_CONCURRENT`, `DEBUG_MODE` (`off`/`errors`/`all`), `WARM_POOL_ENABLED`, `WARM_POOL_TTL_MS`, `TIMEOUT_MS`.

## Private Nutzung & Fair Use

Persönlicher lokaler Adapter auf `127.0.0.1` für Ihre eigenen authentifizierten CLI-Tools. Nicht öffentlich ins Internet stellen, keine Abonnements weiterverkaufen oder teilen und stets die Nutzungsbedingungen der CLI-Anbieter beachten.

## Lizenz

[MIT](./LICENSE)
