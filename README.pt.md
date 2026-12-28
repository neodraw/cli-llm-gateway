# CLI LLM Gateway

[English](./README.md) | [中文](./README.zh.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Deutsch](./README.de.md) | [Français](./README.fr.md) | **Português** | [Русский](./README.ru.md)

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-111827?style=flat-square)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-4b5563?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

Gateway HTTP local **CLI → API compatível com OpenAI** sem dependências externas e com painel web minimalista (Node.js 18+).

Roteia requisições padrão `/v1/chat/completions` (streaming SSE, `response_format: { type: "json_object" }`, nível de raciocínio e imagens base64) para suas ferramentas CLI de IA já autenticadas localmente (**Claude Code, Codex CLI, OpenCode, Kilo Code, Cursor CLI, Kiro CLI, Mistral Vibe e Antigravity CLI**) — **sem armazenar ou enviar chaves API de provedores**.

Feito para **projetos pessoais, widgets locais, bots, plugins do Obsidian, Open WebUI e clientes de roleplay como SillyTavern**.

> **Velocidade próxima à de uma IDE com Warm Mode (ativo por padrão):** mantém 7 de 8 CLIs aquecidos em segundo plano (com resfriamento automático por inatividade), reduzindo a latência do primeiro token em 3–5×.

![CLI LLM Gateway overview](./assets/overview.svg)

## CLIs suportados

| Provedor | Binário | Recursos |
|---|---|---|
| **OpenCode** | `opencode` | Streaming SSE, imagens, `--variant`, modelos ao vivo, telemetria de cache e raciocínio |
| **Claude Code** | `claude` | Tradução automática OpenAI ↔ Anthropic `stream-json`, `--tools ""` / `safe-web`, `--system-prompt`, `--effort`, imagens |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools= --workspace-trust=untrusted`, `--effort`, modelos ao vivo e presets |
| **Codex CLI** | `codex` | `exec --json --sandbox read-only --ephemeral --no-subagents`, `--ignore-user-config`, `--effort`, imagens |
| **Antigravity CLI** | `agy` | Streaming SSE, `--sandbox --mode plan`, imagens, modelos ao vivo (`agy models`) |
| **Mistral Vibe** | `vibe` | Streaming SSE, `--max-turns 1 --approval-policy ask --disabled-tools *`, `--thinking`, modelos ao vivo |
| **Kilo Code** | `kilo` | Streaming SSE, `--pure` + negação de ferramentas, imagens, `--variant`, `kilo/kilo-auto/free` |
| **Cursor** | `agent` | Streaming SSE, `--sandbox enabled --mode ask`, modelos ao vivo (`agent --list-models`) |

![Painel CLI LLM Gateway — Provedores](./assets/screenshots/providers.webp)

## Início rápido

```bash
# Execução direta (sem build, zero dependências)
node src/server.mjs

# Ou instalar como serviço em segundo plano (macOS launchd / Linux systemd --user / Windows Startup)
node src/server.mjs install
```

> **Via npm:** use `npx cli-llm-gateway` para execução avulsa, ou `npm i -g cli-llm-gateway && cli-llm-gateway install` para autostart.

- **Painel Web:** `http://127.0.0.1:11435/ui` (9 idiomas)
- **OpenAI Base URL:** `http://127.0.0.1:11435/v1` (API Key: deixe vazio ou use `local`)

## Exemplos de uso

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "response_format": { "type": "json_object" },
    "messages": [{ "role": "user", "content": "Retorne {\"status\":\"ok\"} em JSON" }]
  }'
```

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="local")
resp = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "Resuma arquitetura local-first em 2 frases."}],
)
print(resp.choices[0].message.content)
```

## Segurança e isolamento

- **Apenas `127.0.0.1` por padrão:** lista branca de `Host` (proteção contra DNS rebinding), CORS bloqueado por padrão (aprovação manual em `/ui → Configurações → Segurança`), validação de `Content-Type: application/json`.
- **Modo `pure`:** cada CLI roda em diretório temporário vazio com ferramentas de arquivos e shell desativadas. **Antigravity CLI** (`agy`) mantém sua busca web integrada somente leitura ativa mesmo em `--sandbox --mode plan` (escrita e shell bloqueados).
- **Acesso Wi-Fi (LAN):** exige chave API (24+ caracteres). `/v1/config` e `/v1/admin/*` permanecem sempre restritos a `localhost`.
- **Variáveis de ambiente:** `GATEWAY_HOST`, `PORT`, `GATEWAY_API_KEY`, `GATEWAY_ALLOWED_ORIGINS`, `GATEWAY_MAX_CONCURRENT`, `DEBUG_MODE` (`off`/`errors`/`all`), `WARM_POOL_ENABLED`, `WARM_POOL_TTL_MS`, `TIMEOUT_MS`.

## Uso pessoal e Fair Use

Adaptador local pessoal em `127.0.0.1` para suas próprias ferramentas CLI autenticadas. Não exponha a porta à internet pública, não revenda nem compartilhe assinaturas e respeite os Termos de Serviço de cada provedor.

## Licença

[MIT](./LICENSE)
