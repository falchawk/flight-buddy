#!/bin/bash
# ALT TREND コレクター（scripts/alt_trend.py）を、動いていなければ起動する。
# ボックスが入れ替わっても、リポジトリを pull して auto_update.py（15分ごと）が走れば自動で再開する。
# 状態は FB_ALT_STATE（既定 /workspace/fb-alt-state）。モデルや LLM は呼ばない。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec python3 "$ROOT/scripts/alt_trend.py" --ensure
