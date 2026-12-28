# CLI LLM Gateway

[English](./README.md) | [中文](./README.zh.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Deutsch](./README.de.md) | **Français** | [Português](./README.pt.md) | [Русский](./README.ru.md)

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-111827?style=flat-square)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-4b5563?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

Passerelle HTTP locale **CLI → API compatible OpenAI** sans aucune dépendance, avec tableau de bord web minimaliste (Node.js 18+).

Route les requêtes standard `/v1/chat/completions` (streaming SSE, `response_format: { type: "json_object" }`, effort de raisonnement et images base64) vers vos outils CLI d'IA déjà authentifiés localement (**Claude Code, Codex CLI, OpenCode, Kilo Code, Cursor CLI, Kiro CLI, Mistral Vibe et Antigravity CLI**) — **sans stocker ni transmettre vos clés API**.

Conçu pour les **projets personnels, widgets locaux, bots, plugins Obsidian, Open WebUI et clients de jeu de rôle comme SillyTavern**.

> **Vitesse proche d'un IDE grâce au Warm Mode (activé par défaut) :** garde 7 CLI sur 8 préchauffés en arrière-plan (avec mise en veille automatique), réduisant la latence du premier jeton de 3 à 5×.

![CLI LLM Gateway overview](./assets/overview.svg)

## CLI pris en charge

| Fournisseur | Binaire | Fonctionnalités |
|---|---|---|
| **OpenCode** | `opencode` | Streaming SSE, images, `--variant`, modèles en direct, télémétrie cache & raisonnement |
| **Claude Code** | `claude` | Traduction auto OpenAI ↔ Anthropic `stream-json`, `--tools ""` / `safe-web`, `--system-prompt`, `--effort`, images |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools= --workspace-trust=untrusted`, `--effort`, modèles en direct et préréglages |
| **Codex CLI** | `codex` | `exec --json --sandbox read-only --ephemeral --no-subagents`, `--ignore-user-config`, `--effort`, images |
| **Antigravity CLI** | `agy` | Streaming SSE, `--sandbox --mode plan`, images, modèles en direct (`agy models`) |
| **Mistral Vibe** | `vibe` | Streaming SSE, `--max-turns 1 --approval-policy ask --disabled-tools *`, `--thinking`, modèles en direct |
| **Kilo Code** | `kilo` | Streaming SSE, `--pure` + refus d'outils, images, `--variant`, `kilo/kilo-auto/free` |
| **Cursor** | `agent` | Streaming SSE, `--sandbox enabled --mode ask`, modèles en direct (`agent --list-models`) |

![Tableau de bord CLI LLM Gateway — Fournisseurs](./assets/screenshots/providers.webp)

## Démarrage rapide

```bash
# Lancement direct (sans build, 0 dépendance)
node src/server.mjs

# Ou installation en service d'arrière-plan (macOS launchd / Linux systemd --user / Windows Startup)
node src/server.mjs install
```

> **Via npm :** `npx cli-llm-gateway` pour un essai rapide, ou `npm i -g cli-llm-gateway && cli-llm-gateway install` pour le démarrage automatique.

- **Tableau de bord :** `http://127.0.0.1:11435/ui` (9 langues)
- **OpenAI Base URL :** `http://127.0.0.1:11435/v1` (API Key : laisser vide ou `local`)

## Exemples d'utilisation

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "response_format": { "type": "json_object" },
    "messages": [{ "role": "user", "content": "Renvoie {\"status\":\"ok\"} en JSON" }]
  }'
```

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="local")
resp = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "Résume l'architecture local-first en 2 phrases."}],
)
print(resp.choices[0].message.content)
```

## Sécurité et isolation

- **`127.0.0.1` uniquement par défaut :** liste blanche `Host` (anti DNS rebinding), CORS bloqué par défaut (approbation manuelle dans `/ui → Paramètres → Sécurité`), vérification `Content-Type: application/json`.
- **Mode `pure` :** chaque CLI s'exécute dans un dossier temporaire vide sans accès fichiers ni shell. **Antigravity CLI** (`agy`) conserve sa recherche web intégrée en lecture seule même en `--sandbox --mode plan` (écriture et shell bloqués).
- **Accès Wi-Fi (LAN) :** exige une clé API (24+ caractères). `/v1/config` et `/v1/admin/*` restent strictement limités à `localhost`.
- **Variables d'environnement :** `GATEWAY_HOST`, `PORT`, `GATEWAY_API_KEY`, `GATEWAY_ALLOWED_ORIGINS`, `GATEWAY_MAX_CONCURRENT`, `DEBUG_MODE` (`off`/`errors`/`all`), `WARM_POOL_ENABLED`, `WARM_POOL_TTL_MS`, `TIMEOUT_MS`.

## Usage personnel et Fair Use

Adaptateur local personnel sur `127.0.0.1` pour vos propres outils CLI authentifiés. N'exposez pas le port sur Internet, ne revendez ni ne partagez vos abonnements, et respectez les conditions d'utilisation de chaque fournisseur.

## Licence

[MIT](./LICENSE)
