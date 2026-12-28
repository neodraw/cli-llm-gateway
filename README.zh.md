# CLI LLM Gateway

[English](./README.md) | **中文** | [日本語](./README.ja.md) | [한국어](./README.ko.md) | [Español](./README.es.md) | [Deutsch](./README.de.md) | [Français](./README.fr.md) | [Português](./README.pt.md) | [Русский](./README.ru.md)

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-111827?style=flat-square)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-4b5563?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

零依赖本地 **CLI → OpenAI** HTTP 网关与极简 Web 控制台（Node.js 18+）。

将标准 OpenAI `/v1/chat/completions` 请求（支持 SSE 流式输出、`response_format: { type: "json_object" }` 及 base64 图片）路由到本地已安装并登录的 AI CLI 工具 — **无需存储或传递提供商 API Key**。

专为**个人项目、本地小工具、个人机器人、Obsidian 插件及角色扮演前端（如 SillyTavern）**打造 — 专注于快速、隔离的纯 LLM 对话，而非自主代码代理会话。

> **Warm Mode 带来接近 IDE 的响应速度（默认开启）：** 内置热工作进程池在后台保持 8 个 CLI 中的 7 个处于热启动状态（支持空闲自动冷却），将首字延迟（TTFT）降低 3–5 倍。

![CLI LLM Gateway overview](./assets/overview.svg)

## 支持的 CLI

| 提供商 | 命令 | 核心特性 |
|---|---|---|
| **OpenCode** | `opencode` | SSE 流式输出、图片、`--variant`、实时模型列表、缓存与推理统计 |
| **Claude Code** | `claude` | 自动转换 OpenAI ↔ Anthropic `stream-json`、`--tools ""` / `safe-web`、`--system-prompt`、`--effort`、图片 |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools= --workspace-trust=untrusted`、`--effort`、实时模型列表与预设 |
| **Codex CLI** | `codex` | `exec --json --sandbox read-only --ephemeral --no-subagents`、`--ignore-user-config`、`--effort`、图片 |
| **Antigravity CLI** | `agy` | SSE 流式输出、`--sandbox --mode plan`、图片、实时模型列表（`agy models`） |
| **Mistral Vibe** | `vibe` | SSE 流式输出、`--max-turns 1 --approval-policy ask --disabled-tools *`、`--thinking`、实时模型列表 |
| **Kilo Code** | `kilo` | SSE 流式输出、`--pure` + 拒绝工具配置、图片、`--variant`、`kilo/kilo-auto/free` |
| **Cursor** | `agent` | SSE 流式输出、`--sandbox enabled --mode ask`、实时模型列表（`agent --list-models`） |

![CLI LLM Gateway 控制台 — 提供商](./assets/screenshots/providers.webp)

## 快速开始

```bash
# 直接运行（无需构建，零 npm 依赖）
node src/server.mjs

# 或安装为系统后台自启动服务（macOS launchd / Linux systemd --user / Windows Startup）
node src/server.mjs install
```

> **通过 npm 使用：** 临时运行使用 `npx cli-llm-gateway`；如需后台自启动，建议先全局安装（`npm i -g cli-llm-gateway && cli-llm-gateway install`）。

在浏览器打开控制台：

- **Web 控制台：** `http://127.0.0.1:11435/ui`（内置 9 种语言：EN, ZH, JA, KO, ES, DE, FR, PT, RU）
- **OpenAI Base URL：** `http://127.0.0.1:11435/v1`（API Key 留空或填 `local`）

## 使用示例

### `curl`（含严格 JSON 输出）

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "response_format": { "type": "json_object" },
    "messages": [{ "role": "user", "content": "请返回 JSON 格式的 {\"status\":\"ok\"}" }]
  }'
```

### Python (`openai` SDK)

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="local")
resp = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "用两句话介绍 local-first 架构。"}],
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

## 隔离与安全设计

- **默认仅绑定 `127.0.0.1`：** 白名单校验 `Host`（防止 DNS Rebinding），默认关闭 CORS（跨站请求返回 `403`，可在 `/ui → 设置 → 安全` 手动批准），强制校验 `Content-Type: application/json`。
- **默认纯 LLM 隔离（`pure` 模式）：** 每个 CLI 子进程在空临时目录运行，禁用本地文件系统和 Shell 工具；支持为 `claude` / `kiro` / `codex` / `opencode` 切换 `safe-web` 只读网页检索模式。**Antigravity CLI**（`agy`）在 `--sandbox --mode plan` 下始终内置只读网页搜索（文件写入与 Shell 执行仍被阻止）。
- **局域网（Wi-Fi）访问：** 必须先设置 24 位以上 API Key 才能开启；管理与配置接口（`/v1/config`、`/v1/admin/*`）始终仅限本机 `localhost` 访问。
- **本机密钥管理（无 HTTP 重置接口）：** `node src/server.mjs show-key`、`reset-key`、`reset-key --disable`。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `GATEWAY_HOST` | `127.0.0.1` | 监听地址（未设置 API Key 时拒绝绑定非本机地址） |
| `PORT` | `11435` | HTTP 端口 |
| `GATEWAY_API_KEY` | *(空)* | 可选网关 API Key（`/v1/*` 需 `Authorization: Bearer` 或 `x-api-key`） |
| `GATEWAY_ALLOWED_ORIGINS` | *(空)* | 允许跨域访问的浏览器 Origin 列表（逗号分隔） |
| `GATEWAY_MAX_CONCURRENT` | `4` | 最大并发 CLI 请求数（超出返回 `429`） |
| `DEBUG_MODE` | `off` | 诊断日志级别：`off`、`errors` 或 `all`（输出到 stderr，不记录密钥与 base64） |
| `WARM_POOL_ENABLED` | `1` | 启用/禁用热工作进程池（`0` / `false` 为冷启动模式） |
| `WARM_POOL_TTL_MS` | `300000` | 热进程空闲回收时间（毫秒） |
| `TIMEOUT_MS` | `180000` | 单次 CLI 请求超时时间（毫秒） |

## 个人使用与合规声明（Fair Use）

本项目是仅面向个人使用的本地适配器（默认绑定 `127.0.0.1`），用于连接您自己已登录的本地 CLI 工具，不会绕过任何身份验证、配额或计费机制。

- **合理使用：** 仅限个人本地场景（个人项目、机器人、小工具、角色扮演前端）。请勿将其暴露到公网、转售或多人共享订阅，也不要滥用免费额度。
- 请务必遵守各 CLI 提供商的服务条款（ToS）。

## 许可证

[MIT](./LICENSE)
