# CLI LLM Gateway

[English](./README.md) | [中文](./README.zh.md) | [日本語](./README.ja.md) | **한국어** | [Español](./README.es.md) | [Deutsch](./README.de.md) | [Français](./README.fr.md) | [Português](./README.pt.md) | [Русский](./README.ru.md)

![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/dependencies-0-111827?style=flat-square)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-4b5563?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)

외부 의존성이 없는 로컬 **CLI → OpenAI 호환 HTTP 게이트웨이** 및 미니멀 웹 대시보드(Node.js 18+).

로컬에 설치 및 로그인된 AI CLI 도구(**Claude Code, Codex CLI, OpenCode, Kilo Code, Cursor CLI, Kiro CLI, Mistral Vibe, Antigravity CLI**)를 단일 OpenAI `/v1/chat/completions` 엔드포인트(SSE 스트리밍, `response_format: { type: "json_object" }`, 추론 강도, base64 이미지 지원)로 라우팅합니다 — **공급자 API 키를 저장하거나 전달하지 않습니다**.

**사이드 프로젝트, 로컬 위젯, 개인 봇, Obsidian 플러그인, Open WebUI, SillyTavern 같은 롤플레이 프론트엔드**에 최적화되어 있습니다.

> **Warm Mode로 IDE 수준의 응답 속도(기본 활성화):** 8개 중 7개 CLI를 백그라운드에서 워밍업 상태로 유지(유휴 자동 쿨다운)하여 첫 토큰 지연 시간(TTFT)을 3~5배 단축합니다.

![CLI LLM Gateway overview](./assets/overview.svg)

## 지원 CLI

| 공급자 | 명령어 | 주요 기능 |
|---|---|---|
| **OpenCode** | `opencode` | SSE 스트리밍, 이미지, `--variant`, 실시간 모델 목록, 캐시/추론 통계 |
| **Claude Code** | `claude` | OpenAI ↔ Anthropic `stream-json` 자동 변환, `--tools ""` / `safe-web`, `--system-prompt`, `--effort`, 이미지 |
| **Kiro CLI** | `kiro-cli` | `--no-interactive --trust-tools= --workspace-trust=untrusted`, `--effort`, 실시간 모델 및 프리셋 |
| **Codex CLI** | `codex` | `exec --json --sandbox read-only --ephemeral --no-subagents`, `--ignore-user-config`, `--effort`, 이미지 |
| **Antigravity CLI** | `agy` | SSE 스트리밍, `--sandbox --mode plan`, 이미지, 실시간 모델(`agy models`) |
| **Mistral Vibe** | `vibe` | SSE 스트리밍, `--max-turns 1 --approval-policy ask --disabled-tools *`, `--thinking`, 실시간 모델 |
| **Kilo Code** | `kilo` | SSE 스트리밍, `--pure` + 거부 설정, 이미지, `--variant`, `kilo/kilo-auto/free` |
| **Cursor** | `agent` | SSE 스트리밍, `--sandbox enabled --mode ask`, 실시간 모델(`agent --list-models`) |

![CLI LLM Gateway 대시보드 — 공급자](./assets/screenshots/providers.webp)

## 빠른 시작

```bash
# 바로 실행 (빌드 불필요, 의존성 0개)
node src/server.mjs

# 백그라운드 자동 시작 설치 (macOS launchd / Linux systemd --user / Windows Startup)
node src/server.mjs install
```

> **npm 사용 시:** 일회성 실행은 `npx cli-llm-gateway`, 자동 시작은 전역 설치(`npm i -g cli-llm-gateway && cli-llm-gateway install`)를 권장합니다.

- **대시보드 UI:** `http://127.0.0.1:11435/ui` (9개 언어 지원)
- **OpenAI Base URL:** `http://127.0.0.1:11435/v1` (API Key는 비워 두거나 `local` 입력)

## 사용 예시

```bash
curl http://127.0.0.1:11435/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "auto",
    "response_format": { "type": "json_object" },
    "messages": [{ "role": "user", "content": "{\"status\":\"ok\"}를 JSON으로 반환하세요" }]
  }'
```

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:11435/v1", api_key="local")
resp = client.chat.completions.create(
    model="claude/haiku",
    messages=[{"role": "user", "content": "로컬 퍼스트 아키텍처를 두 문장으로 설명해 주세요."}],
)
print(resp.choices[0].message.content)
```

## 보안 및 격리

- **기본 `127.0.0.1` 바인딩:** `Host` 화이트리스트(DNS Rebinding 차단), 기본 CORS 차단(`/ui → 설정 → 보안`에서 수동 승인), `Content-Type: application/json` 검증.
- **`pure` 격리 모드:** 모든 CLI는 빈 임시 디렉터리에서 파일/셸 도구가 비활성화된 상태로 실행됩니다. **Antigravity CLI**(`agy`)는 `--sandbox --mode plan`에서도 내장 읽기 전용 웹 검색이 항상 활성화됩니다(파일 쓰기 및 셸 실행은 차단).
- **Wi-Fi (LAN) 접근:** 24자 이상의 API 키 설정이 필수이며, 관리/설정 API(`/v1/config`, `/v1/admin/*`)는 항상 `localhost`에서만 접근 가능합니다.
- **환경 변수:** `GATEWAY_HOST`, `PORT`, `GATEWAY_API_KEY`, `GATEWAY_ALLOWED_ORIGINS`, `GATEWAY_MAX_CONCURRENT`, `DEBUG_MODE` (`off`/`errors`/`all`), `WARM_POOL_ENABLED`, `WARM_POOL_TTL_MS`, `TIMEOUT_MS`.

## 개인 사용 및 Fair Use 안내

본 프로젝트는 본인이 인증한 로컬 CLI를 위한 **개인용 로컬 어댑터**입니다. 공용 인터넷 노출, 구독 재판매·공유, 무료 티어 남용을 금하며 각 CLI 공급자의 이용약관(ToS)을 준수하세요.

## 라이선스

[MIT](./LICENSE)
