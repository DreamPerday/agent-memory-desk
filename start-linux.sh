#!/usr/bin/env sh
set -eu
TASK_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Please install Node.js 24 LTS, then run: sh start-linux.sh'
  exit 1
fi
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 24 ]; then
  printf '%s\n' 'Node.js 24 or newer is required.'
  exit 1
fi
exec node "$TASK_ROOT/server.mjs" --data-dir "${MEMORY_DESK_DATA_DIR:-$TASK_ROOT/data}" --port "${MEMORY_DESK_PORT:-8436}"
