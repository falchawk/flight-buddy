#!/usr/bin/env python3
"""LIVE 中継ポラー（scripts/wx_live_poller.py）が動いていなければ起動する。

15分ごとの auto_update.py から毎回呼ばれる（ALT TREND の alt_trend.ensure_running() と同じ形）。
ボックスが再起動してポラーが止まっても、次の自動更新で再開する。
- 動いているかは pid ファイル（既定 /workspace/fb-work/wx-live.pid）と、wx_live_poller.py のプロセスの両方で確かめる。
  どちらかで動いていれば何もしない（二重に起動しない）。
- 起動は scripts/wx_live_start.sh で行う（Cloudflare の設定を読み、同じログ /workspace/fb-work/wx-live.log に追記し、pid ファイルを書く）。
- このスクリプト自身は SWIM にも Cloudflare にも問い合わせない。
"""
from __future__ import annotations

import fcntl
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PIDFILE = os.environ.get("FB_WX_LIVE_PID", "/workspace/fb-work/wx-live.pid")
START = os.path.join(ROOT, "scripts", "wx_live_start.sh")
LOCK = os.environ.get("FB_WX_LIVE_ENSURE_LOCK", "/tmp/flight-buddy-wx-live-ensure.lock")
POLLER = "wx_live_poller.py"


def _cmdline(pid):
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            return f.read().replace(b"\0", b" ").decode("utf-8", "replace")
    except OSError:
        return ""


def _alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    try:
        with open(f"/proc/{pid}/stat") as f:
            state = f.read().rsplit(")", 1)[1].split()[0]
        if state == "Z":
            return False
    except (OSError, IndexError):
        pass
    return True


def pidfile_pid():
    try:
        with open(PIDFILE) as f:
            pid = int(f.read().strip())
    except (OSError, ValueError):
        return None
    if _alive(pid) and POLLER in _cmdline(pid):
        return pid
    return None


def poller_pids():
    """動いている wx_live_poller.py のプロセス（pid ファイルが古い・無い場合の二重起動防止）。"""
    out = []
    me = os.getpid()
    for name in os.listdir("/proc"):
        if not name.isdigit():
            continue
        pid = int(name)
        if pid == me:
            continue
        cmd = _cmdline(pid)
        if POLLER in cmd and "python" in cmd and _alive(pid):
            out.append(pid)
    return sorted(out)


def ensure_running():
    lf = open(LOCK, "a")
    try:
        try:
            fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return "skip(ensure-busy)"
        pid = pidfile_pid()
        if pid:
            return f"running pid={pid}"
        others = poller_pids()
        if others:
            return "running pid=" + ",".join(map(str, others)) + " (pidfile stale)"
        r = subprocess.run(["bash", START], capture_output=True, text=True, timeout=60)
        msg = (r.stdout or r.stderr or "").strip().splitlines()
        return f"start rc={r.returncode} " + (msg[-1] if msg else "")
    finally:
        lf.close()


if __name__ == "__main__":
    try:
        print(ensure_running())
    except Exception as e:  # noqa: BLE001
        print("ensure failed:", type(e).__name__)
        sys.exit(0)
