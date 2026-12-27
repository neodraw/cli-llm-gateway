#!/usr/bin/env bash
# Install or update the local.cli-llm-gateway background service (macOS launchd).
# Runs the standalone local CLI-to-OpenAI gateway on 127.0.0.1:11435.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE="$SCRIPT_DIR/launchd/local.cli-llm-gateway.plist.template"
SERVER_PATH="$SCRIPT_DIR/src/server.mjs"
PORT="${PORT:-11435}"

NODE_BIN="$(which node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "ERROR: node not found in PATH" >&2
  exit 1
fi

PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/local.cli-llm-gateway.plist"
LOG_DIR="$HOME/Library/Logs/cli-llm-gateway"
mkdir -p "$PLIST_DIR" "$LOG_DIR"
chmod 700 "$LOG_DIR"

# Build extended PATH so launchd can find installed CLI binaries
EXTRA_PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.bun/bin:$HOME/.npm-global/bin:/usr/bin:/bin"

sed \
  -e "s|__NODE_BIN__|$NODE_BIN|g" \
  -e "s|__SERVER_PATH__|$SERVER_PATH|g" \
  -e "s|__PATH_ENV__|$EXTRA_PATH|g" \
  -e "s|__PORT__|$PORT|g" \
  -e "s|__LOG_DIR__|$LOG_DIR|g" \
  "$TEMPLATE" > "$PLIST_PATH"
chmod 600 "$PLIST_PATH"

UID_NUM="$(id -u)"

# Unload previous version if already running
launchctl bootout "gui/$UID_NUM" "$PLIST_PATH" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NUM" "$PLIST_PATH"
launchctl kickstart -k "gui/$UID_NUM/local.cli-llm-gateway"

echo "==> Installed: $PLIST_PATH"
echo "==> Waiting for http://127.0.0.1:$PORT/health ..."
sleep 1
curl -fsS "http://127.0.0.1:$PORT/health" && echo ""
echo "==> Done."
echo "  Dashboard:       http://127.0.0.1:$PORT/ui"
echo "  OpenAI Base URL: http://127.0.0.1:$PORT/v1"
echo "  Logs:            $LOG_DIR/out.log $LOG_DIR/err.log"
