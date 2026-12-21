#!/bin/bash
# 15分ごとの自動更新スケジューラー（scripts/auto_update_scheduler.py）をバックグラウンドで起動する。
# LIVE 中継ポラーの scripts/wx_live_start.sh と同じ形。通常の Python プロセスで、モデルや LLM は呼ばない。
# auto_update.py が使う認証（SWIM_USER / SWIM_PASS など）は、起動したシェルの環境変数を引き継ぐ。値は表示しない。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG="${FB_SCHED_LOG:-/workspace/fb-work/auto-update-scheduler.log}"
PIDFILE="${FB_SCHED_PID:-/workspace/fb-work/auto-update-scheduler.pid}"
mkdir -p "$(dirname "$LOG")" "$(dirname "$PIDFILE")"

if [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  echo "already running pid=$(cat "$PIDFILE")"
  exit 0
fi
if pgrep -f "python3 .*scripts/auto_update_scheduler.py --loop" >/dev/null 2>&1; then
  echo "already running (pidfile stale)"
  exit 0
fi
PYTHONUNBUFFERED=1 nohup python3 "$ROOT/scripts/auto_update_scheduler.py" --loop >>"$LOG" 2>&1 &
echo $! >"$PIDFILE"
echo "started pid=$! log=$LOG"
