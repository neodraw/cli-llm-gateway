# CLI LLM Gateway

[English](./README.md) | [中文](./README.zh.md) | **日本語** | [한국어](./README.ko.md) | [Español](./README.es.md) | [Deutsch](./README.de.md) | [Français](./README.fr.md) | [Português](./README.pt.md) | [Русский](./README.ru.md)

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-111827?style=flat-square)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-4b5563?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

依存パッケージゼロのローカル **CLI → OpenAI 互換 HTTP ゲートウェイ** ＆ ミニマル Web ダッシュボード（Node.js 18+）。

ローカルにインストール・認証済みの AI CLI（**Claude Code、Codex CLI、OpenCode、Kilo Code、Cursor CLI、Kiro CLI、Mistral Vibe、Antigravity CLI**）を、標準の OpenAI `/v1/chat/completions` エンドポイント（SSE ストリーミング、`response_format: { type: "json_object" }`、推論レベル、base64 画像）経由で利用できます — **プロバイダーの API キーを保存・送信する必要はありません**。

**個人開発、ローカルウィジェット、個人用ボット、Obsidian プラグイン、Open WebUI、SillyTavern などのロールプレイ UI** 向けに設計されており、自律エージェントではなく高速で安全な LLM 応答に特化しています。

> **Warm Mode による IDE 級の応答速度（デフォルト有効）：** 8 つ中 7 つの CLI をバックグラウンドでウォーム待機させ（アイドル時自動クールダウン）、初回トークン遅延（TTFT）を 3〜5 倍短縮します。

![CLI LLM Gateway overview](./assets/overview.svg)

## 対応 CLI

| プロバイダー | コマンド | 主な機能 |
|---|---|---|
| **OpenCode** | `opencode` | SSE ストリーミング、画像、`--variant`、ライブモデル一覧、キャッシュ・推論統計 |
| **Claude Code** | `claude` | OpenAI ↔ Anthropic `stream-json` 自動変換、`--tools ""` / `safe-web`、`--system-prompt`、`--effort`、画像 |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools= --workspace-trust=untrusted`、`--effort`、ライブモデル＆プリセット |
| **Codex CLI** | `codex` | `exec --json --sandbox read-only --ephemeral --no-subagents`、`--ignore-user-config`、`--effort`、画像 |
| **Antigravity CLI** | `agy` | SSE ストリーミング、`--sandbox --mode plan`、画像、ライブモデル（`agy models`） |
| **Mistral Vibe** | `vibe` | SSE ストリーミング、`--max-turns 1 --approval-policy ask --disabled-tools *`、`--thinking`、ライブモデル |
| **Kilo Code** | `kilo` | SSE ストリーミング、`--pure` + 拒否設定、画像、`--variant`、`kilo/kilo-auto/free` |
| **Cursor** | `agent` | SSE ストリーミング、`--sandbox enabled --mode ask`、ライブモデル（`agent --list-models`） |

![CLI LLM Gateway ダッシュボード — プロバイダー](./assets/screenshots/providers.webp)

## クイックスタート

```bash
# 直接起動（ビルド不要・依存ゼロ）
node src/server.mjs

# バックグラウンド自動起動をインストール（macOS launchd / Linux systemd --user / Windows Startup）
node src/server.mjs install
```

> **npm 経由の場合：** 単発実行は `npx cli-llm-gateway`。自動起動にはグローバルインストール（`npm i -g cli-llm-gateway && cli-llm-gateway install`）を推奨します。

- **ダッシュボード UI:** `http://127.0.0.1:11435/ui`（9 言語対応）
- **OpenAI Base URL:** `http://127.0.0.1:11435/v1`（API Key は空欄または `local`）

## 使用例

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "response_format": { "type": "json_object" },
    "messages": [{ "role": "user", "content": "{\"status\":\"ok\"} を JSON で返してください" }]
  }'
```

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="local")
resp = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "ローカルファースト設計を 2 文で説明してください。"}],
)
print(resp.choices[0].message.content)
```

## セキュリティと分離

- **デフォルトで `127.0.0.1` のみバインド：** `Host` ホワイトリスト（DNS Rebinding 対策）、デフォルト CORS 拒否（`/ui → 設定 → セキュリティ` で手動承認）、`Content-Type: application/json` 検証。
- **`pure` モードによるサンドボックス実行：** 各 CLI は空の一時ディレクトリで実行され、ファイル・シェルツールを無効化。**Antigravity CLI**（`agy`）は `--sandbox --mode plan` でも組み込みの読み取り専用 Web 検索が常に利用可能です（ファイル書き込み・シェル実行は遮断）。
- **Wi-Fi (LAN) アクセス：** 24 文字以上の API キー設定が必須。管理 API（`/v1/config`、`/v1/admin/*`）は常に `localhost` 限定。
- **環境変数：** `GATEWAY_HOST`, `PORT`, `GATEWAY_API_KEY`, `GATEWAY_ALLOWED_ORIGINS`, `GATEWAY_MAX_CONCURRENT`, `DEBUG_MODE` (`off`/`errors`/`all`), `WARM_POOL_ENABLED`, `WARM_POOL_TTL_MS`, `TIMEOUT_MS`。

## 個人利用と Fair Use

本プロジェクトは自身の認証済み CLI 向けの**個人用ローカルアダプター**です。パブリック公開、サブスクリプションの転売・共有、無料枠の悪用は行わず、各プロバイダーの利用規約（ToS）を遵守してください。

## ライセンス

[MIT](./LICENSE)
