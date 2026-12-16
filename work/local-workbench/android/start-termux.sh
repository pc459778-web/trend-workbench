#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SERVER="$ROOT/outputs/shared/server.mjs"

if [ ! -f "$SERVER" ]; then
  echo "尚未构建工作台。请先运行：bash work/local-workbench/android/install-termux.sh" >&2
  exit 1
fi

node -e '
const [major, minor, patch] = process.versions.node.split(".").map(Number);
if (major < 24 || (major === 24 && (minor < 14 || (minor === 14 && patch < 1)))) {
  console.error("Trend Workbench requires Node.js 24.14.1 or newer.");
  process.exit(1);
}
'
exec node "$SERVER" --port 43127
