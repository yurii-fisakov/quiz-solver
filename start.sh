#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "node is required to start the host." >&2
  exit 1
fi

echo "Starting Quiz Helper at http://127.0.0.1:${QUIZ_HELPER_PORT:-17321}"
echo "Prompt file: $(pwd)/prompts/agent-prompt.txt"
exec node host/server.mjs
