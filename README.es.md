# CLI LLM Gateway

[English](./README.md) | [中文](./README.zh.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | **Español** | [Deutsch](./README.de.md) | [Français](./README.fr.md) | [Português](./README.pt.md) | [Русский](./README.ru.md)

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-111827?style=flat-square)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-4b5563?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

Pasarela HTTP local **CLI → API compatible con OpenAI** sin dependencias y con panel web minimalista (Node.js 18+).

Enruta solicitudes estándar `/v1/chat/completions` (streaming SSE, `response_format: { type: "json_object" }`, esfuerzo de razonamiento e imágenes base64) hacia tus herramientas CLI de IA ya autenticadas localmente (**Claude Code, Codex CLI, OpenCode, Kilo Code, Cursor CLI, Kiro CLI, Mistral Vibe y Antigravity CLI**) — **sin almacenar ni enviar claves API de proveedores**.

Pensado para **proyectos personales, widgets locales, bots, plugins de Obsidian, Open WebUI y clientes de rol como SillyTavern**.

> **Velocidad similar a un IDE con Warm Mode (activado por defecto):** mantiene 7 de los 8 CLI precalentados en segundo plano (con enfriamiento automático por inactividad), reduciendo la latencia del primer token 3–5×.

![CLI LLM Gateway overview](./assets/overview.svg)

## CLI soportados

| Proveedor | Binario | Características |
|---|---|---|
| **OpenCode** | `opencode` | Streaming SSE, imágenes, `--variant`, modelos en vivo, telemetría de caché y razonamiento |
| **Claude Code** | `claude` | Traducción automática OpenAI ↔ Anthropic `stream-json`, `--tools ""` / `safe-web`, `--system-prompt`, `--effort`, imágenes |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools= --workspace-trust=untrusted`, `--effort`, modelos en vivo y presets |
| **Codex CLI** | `codex` | `exec --json --sandbox read-only --ephemeral --no-subagents`, `--ignore-user-config`, `--effort`, imágenes |
| **Antigravity CLI** | `agy` | Streaming SSE, `--sandbox --mode plan`, imágenes, modelos en vivo (`agy models`) |
| **Mistral Vibe** | `vibe` | Streaming SSE, `--max-turns 1 --approval-policy ask --disabled-tools *`, `--thinking`, modelos en vivo |
| **Kilo Code** | `kilo` | Streaming SSE, `--pure` + denegación de herramientas, imágenes, `--variant`, `kilo/kilo-auto/free` |
| **Cursor** | `agent` | Streaming SSE, `--sandbox enabled --mode ask`, modelos en vivo (`agent --list-models`) |

![Panel CLI LLM Gateway — Proveedores](./assets/screenshots/providers.webp)

## Inicio rápido

```bash
# Ejecución directa (sin compilación, cero dependencias)
node src/server.mjs

# O instalar como servicio en segundo plano (macOS launchd / Linux systemd --user / Windows Startup)
node src/server.mjs install
```

> **Con npm:** usa `npx cli-llm-gateway` para pruebas rápidas, o `npm i -g cli-llm-gateway && cli-llm-gateway install` para inicio automático.

- **Panel web:** `http://127.0.0.1:11435/ui` (9 idiomas)
- **OpenAI Base URL:** `http://127.0.0.1:11435/v1` (API Key: dejar vacío o usar `local`)

## Ejemplos de uso

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "response_format": { "type": "json_object" },
    "messages": [{ "role": "user", "content": "Devuelve {\"status\":\"ok\"} en JSON" }]
  }'
```

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="local")
resp = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "Resume la arquitectura local-first en 2 frases."}],
)
print(resp.choices[0].message.content)
```

## Seguridad y aislamiento

- **Solo `127.0.0.1` por defecto:** lista blanca de `Host` (anti DNS rebinding), CORS bloqueado por defecto (aprobación manual en `/ui → Ajustes → Seguridad`) y validación `Content-Type: application/json`.
- **Modo `pure`:** cada CLI se ejecuta en un directorio temporal vacío con herramientas de archivos y shell desactivadas. **Antigravity CLI** (`agy`) mantiene siempre activa su búsqueda web integrada de solo lectura incluso en `--sandbox --mode plan` (escritura y shell bloqueados).
- **Acceso Wi-Fi (LAN):** exige clave API (24+ caracteres). `/v1/config` y `/v1/admin/*` son siempre exclusivos de `localhost`.
- **Variables de entorno:** `GATEWAY_HOST`, `PORT`, `GATEWAY_API_KEY`, `GATEWAY_ALLOWED_ORIGINS`, `GATEWAY_MAX_CONCURRENT`, `DEBUG_MODE` (`off`/`errors`/`all`), `WARM_POOL_ENABLED`, `WARM_POOL_TTL_MS`, `TIMEOUT_MS`.

## Uso personal y Fair Use

Adaptador local personal en `127.0.0.1` para tus propias herramientas CLI autenticadas. No expongas el puerto a Internet, no revendas ni compartas suscripciones y respeta los términos de servicio de cada proveedor.

## Licencia

[MIT](./LICENSE)
