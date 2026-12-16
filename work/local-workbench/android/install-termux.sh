#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$ROOT"

node -e '
const [major, minor, patch] = process.versions.node.split(".").map(Number);
if (major < 24 || (major === 24 && (minor < 14 || (minor === 14 && patch < 1)))) {
  console.error("Trend Workbench requires Node.js 24.14.1 or newer.");
  process.exit(1);
}
'
npm ci --prefix work/chan-market
npm run build --prefix work/chan-market

printf '\n安装完成。运行：bash work/local-workbench/android/start-termux.sh\n'
printf '然后在手机浏览器打开：http://127.0.0.1:43127\n'
