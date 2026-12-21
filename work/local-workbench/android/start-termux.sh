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

TREND_AI_MODE=local
TREND_AI_MODELS="$(node --input-type=module -e '
const base = "http:" + "/" + "/" + "127.0.0.1:";
const rows = [
  {id:"qwen-local",role:"trend",endpoint:base+"8088/v1/chat/completions",model:"/data/data/com.termux/files/home/models/qwen2.5-1.5b-instruct-q4_k_m.gguf",estimatedCostUsdPerCall:0,weight:1,timeoutMs:45000},
  {id:"smollm-local",role:"challenger",endpoint:base+"8089/v1/chat/completions",model:"/data/data/com.termux/files/home/models/SmolLM2-360M-Instruct-Q4_K_M.gguf",estimatedCostUsdPerCall:0,weight:0.2,timeoutMs:45000},
  {id:"qwen05-local",role:"risk",endpoint:base+"8090/v1/chat/completions",model:"/data/data/com.termux/files/home/models/qwen2.5-0.5b-instruct-q4_k_m.gguf",estimatedCostUsdPerCall:0,weight:0.5,timeoutMs:45000}
];
process.stdout.write(JSON.stringify(rows));
')"
export TREND_AI_MODE TREND_AI_MODELS

LOG="$ROOT/outputs/shared/server.log"
PIDFILE="$ROOT/outputs/shared/server.pid"

if [ -f "$PIDFILE" ]; then
  OLD_PID="$(cat "$PIDFILE")"

  if [[ "$OLD_PID" =~ ^[0-9]+$ ]] && kill -0 "$OLD_PID" 2>/dev/null; then
    OLD_CMD="$(tr '\0' ' ' < "/proc/$OLD_PID/cmdline" 2>/dev/null || true)"

    case "$OLD_CMD" in
      *"$SERVER"*'--port 43127'*)
        HEALTH="$(curl --max-time 3 -fsS http://127.0.0.1:43127/health 2>/dev/null || true)"

        if node -e '
          try {
            const h = JSON.parse(process.argv[1]);
            process.exit(h.app === "trend-workbench" &&
              String(h.pid) === process.argv[2] ? 0 : 1);
          } catch {
            process.exit(1);
          }
        ' "$HEALTH" "$OLD_PID"; then
          echo "Trend Workbench 已正常运行，PID=$OLD_PID"
          exit 0
        fi

        echo "检测到工作台进程，但健康检查未通过。为避免重复启动，停止本次启动。" >&2
        exit 1
        ;;
      *)
        echo "PID=$OLD_PID 已被其他进程占用，拒绝误判或覆盖。" >&2
        exit 1
        ;;
    esac
  fi
fi

nohup node "$SERVER" --port 43127 >> "$LOG" 2>&1 < /dev/null &
SERVER_PID=$!
echo "$SERVER_PID" > "$PIDFILE"
sleep 2

if kill -0 "$SERVER_PID" 2>/dev/null; then
  echo "Trend Workbench 后台启动成功，PID=$SERVER_PID"
  echo "日志：$LOG"
else
  echo "启动失败，最近日志："
  tail -n 50 "$LOG"
  exit 1
fi
