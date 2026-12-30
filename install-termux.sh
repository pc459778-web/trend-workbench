#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$ROOT/work/chan-market"
OUT="$ROOT/outputs/shared"

for tool in node npm; do
  command -v "$tool" >/dev/null 2>&1 || { echo "缺少 $tool，请先在 Termux 安装 Node.js。" >&2; exit 1; }
done

node -e 'const [a,b,c]=process.versions.node.split(".").map(Number);if(a<24||(a===24&&(b<14||(b===14&&c<1)))){console.error("需要 Node.js >=24.14.1，当前版本 "+process.versions.node);process.exit(1)}'

echo "===== 1/4 安装依赖 ====="
cd "$APP"
npm ci

echo "===== 2/4 运行完整测试 ====="
npm test

echo "===== 3/4 类型检查 ====="
npm run typecheck

echo "===== 4/4 构建独立安装目录 ====="
npm run build

test -s "$OUT/server.mjs"
test -s "$OUT/short-term-signal-ledger.mjs"
test -s "$OUT/short-term-runtime.mjs"
test -s "$OUT/public/signals.html"

echo
echo "构建成功。原有 Trend Workbench 目录和运行进程没有被修改。"
echo "启动新版本（使用独立端口 43138）："
printf 'node "%s" --port 43138\n' "$OUT/server.mjs"
echo "然后在浏览器打开：http://127.0.0.1:43138/"
echo "短线信号账本：http://127.0.0.1:43138/signals.html"
