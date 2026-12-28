# CLI LLM Gateway

[English](./README.md) | [中文](./README.zh.md) | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Deutsch](./README.de.md) | [Français](./README.fr.md) | [Português](./README.pt.md) | **Русский**

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-111827?style=flat-square)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-4b5563?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

Локальный **CLI → OpenAI** HTTP-шлюз без внешних зависимостей с минималистичным веб-дашбордом (Node.js 18+).

Перенаправляет стандартные OpenAI-запросы `/v1/chat/completions` (включая SSE-стриминг, `response_format: { type: "json_object" }` и base64-изображения) в уже установленные и авторизованные AI CLI — **без хранения и передачи API-ключей провайдеров**.

Создан для **пет-проектов, локальных виджетов, личных ботов, плагинов Obsidian и ролевых интерфейсов (например, SillyTavern)** — сфокусирован на быстрых, изолированных LLM-ответах, а не на автономных агентных сессиях.

> **Скорость уровня IDE за счёт Warm Mode (включён по умолчанию):** встроенный пул тёплых воркеров держит 7 из 8 CLI прогретыми в фоне (с автоостыванием по простою), сокращая задержку первого токена в 3–5 раз.

![CLI LLM Gateway overview](./assets/overview.svg)

## Поддерживаемые CLI

| Провайдер | Бинарник | Возможности |
|---|---|---|
| **OpenCode** | `opencode` | Live SSE-стриминг, изображения, `--variant`, живой список моделей, телеметрия кэша и рассуждений |
| **Claude Code** | `claude` | Трансляция OpenAI ↔ Anthropic `stream-json`, `--tools ""` / `safe-web`, `--system-prompt`, `--effort`, изображения |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools= --workspace-trust=untrusted`, `--effort`, живые модели и пресеты |
| **Codex CLI** | `codex` | `exec --json --sandbox read-only --ephemeral --no-subagents`, `--ignore-user-config`, `--effort`, изображения, живые модели |
| **Antigravity CLI** | `agy` | Live SSE-стриминг, `--sandbox --mode plan`, изображения, живые модели (`agy models`) |
| **Mistral Vibe** | `vibe` | Live SSE-стриминг, `--max-turns 1 --approval-policy ask --disabled-tools *`, `--thinking`, живые модели |
| **Kilo Code** | `kilo` | Live SSE-стриминг, `--pure` + deny-конфиг, изображения, `--variant`, живые модели, `kilo/kilo-auto/free` |
| **Cursor** | `agent` | Live SSE-стриминг, `--sandbox enabled --mode ask`, живые модели (`agent --list-models`) |

![Дашборд CLI LLM Gateway — Провайдеры](./assets/screenshots/providers.webp)

## Быстрый старт

```bash
# Прямой запуск (без сборки и зависимостей)
node src/server.mjs

# Или установка в автозапуск (macOS launchd / Linux systemd --user / Windows Startup)
node src/server.mjs install
```

> **Через npm:** для разового запуска используйте `npx cli-llm-gateway`. Для автозапуска (`install`) сначала установите глобально (`npm i -g cli-llm-gateway && cli-llm-gateway install`), чтобы служба указывала на постоянный путь.

Откройте встроенный дашборд:

- **Дашборд UI:** `http://127.0.0.1:11435/ui` (9 языков: EN, ZH, JA, KO, ES, DE, FR, PT, RU)
- **OpenAI Base URL:** `http://127.0.0.1:11435/v1` (API Key: оставьте пустым или передайте `local`)

## Примеры использования

### `curl` (включая строгий JSON-вывод)

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "response_format": { "type": "json_object" },
    "messages": [{ "role": "user", "content": "Верни {\"status\":\"ok\"} в формате JSON" }]
  }'
```

### Python (`openai` SDK)

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="local")
resp = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "Объясни local-first архитектуру в двух предложениях."}],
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
    messages: [{ role: 'user', content: 'Привет из Node.js!' }],
  }),
});
const data = await res.json();
console.log(data.choices[0].message.content);
```

## Маршрутизация и Reasoning Effort

- Указывайте модель через `<provider>/<model>` (например, `claude/haiku`, `opencode/deepseek-v4.1-flash-free`, `kilo/kilo-auto/free`), пресет (`free:opencode`, `cheap:haiku`, `flagship:opus`) или `auto`.
- Уровень рассуждений передаётся суффиксом `(low)` / `#high` в ID модели, полем `reasoning_effort` в теле запроса или настройкой по умолчанию в `/ui → Провайдеры`.

## Изоляция и безопасность

- **Localhost по умолчанию:** бинд на `127.0.0.1`, проверка `Host` (защита от DNS rebinding), строгий `Origin` / CORS (всё чужое режется `403`, одобрение сайтов вручную в `/ui → Настройки → Безопасность`), проверка `Content-Type: application/json`.
- **Чистый режим `pure` по умолчанию:** каждый CLI запускается в пустой временной директории с отключёнными файловыми и shell-инструментами; для `claude`, `kiro`, `codex`, `opencode` доступен режим `safe-web` (только веб-поиск/чтение). У **Antigravity CLI** (`agy`) встроенный read-only веб-поиск доступен всегда, даже в `--sandbox --mode plan` (запись файлов и shell заблокированы).
- **Wi-Fi (LAN) доступ:** включается в `/ui → Настройки → Безопасность` только при заданном API-ключе (24+ символа). Админка `/v1/config` и `/v1/admin/*` всегда доступны только с `localhost`.
- **Сброс ключа (только локальный терминал):** `node src/server.mjs show-key`, `node src/server.mjs reset-key`, `node src/server.mjs reset-key --disable`.

## Переменные окружения

| Переменная | По умолчанию | Описание |
|---|---|---|
| `GATEWAY_HOST` | `127.0.0.1` | Адрес биндинга (без API-ключа не-loopback запрещён) |
| `PORT` | `11435` | HTTP-порт |
| `GATEWAY_API_KEY` | *(пусто)* | Опциональный API-ключ для `/v1/*` (`Authorization: Bearer` или `x-api-key`) |
| `GATEWAY_ALLOWED_ORIGINS` | *(пусто)* | Разрешённые CORS-источники через запятую |
| `GATEWAY_MAX_CONCURRENT` | `4` | Лимит одновременных запросов к CLI (сверх → `429`) |
| `DEBUG_MODE` | `off` | Диагностика в stderr: `off`, `errors` или `all` (без API-ключей и base64) |
| `WARM_POOL_ENABLED` | `1` | Тёплый пул воркеров (`0` / `false` — классический cold-режим) |
| `WARM_POOL_TTL_MS` | `300000` | Время простоя тёплого воркера в мс |
| `TIMEOUT_MS` | `180000` | Таймаут одного запроса в мс |

## Личное использование и Fair Use

Проект — это **личный локальный адаптер** на `127.0.0.1` для ваших собственных авторизованных CLI. Он не обходит авторизацию, лимиты и биллинг.

- **Fair Use:** предназначен только для личных локальных задач (пет-проекты, боты, виджеты, ролевые чаты). Не открывайте порт в публичный интернет, не перепродавайте и не делитесь подписками между пользователями и не злоупотребляйте бесплатными тарифами провайдеров.
- Всегда соблюдайте условия использования (ToS) ваших CLI-провайдеров.

## Лицензия

[MIT](./LICENSE)
