#!/usr/bin/env python3
"""Flight Buddy 15分ごとの自動更新を、JST の毎時 00・15・30・45 分ちょうどに起動する常駐スケジューラー（:00/:30 は SWIM・MetAir METAR/TAF なし、:15/:45 はあり）。

  python3 scripts/auto_update_scheduler.py --loop        （scripts/auto_update_scheduler_start.sh から起動する）

- 起動するコマンドは、これまでルーティンが実行していたものと同じ:
    python3 /workspace/flight-buddy/scripts/auto_update.py
  多重起動の防止は auto_update.py 自身のロック（/tmp/flight-buddy-auto-update.lock）のまま。
  すでに別の自動更新が動いていれば auto_update.py は「FLIGHT-BUDDY SKIP: 別の自動更新が実行中」を出して終わる。
- 前の回が長引いて次の予定時刻を過ぎた場合: 前の回が終わったらすぐ、過ぎた枠のうちいちばん新しい枠を1回だけ起動する
  （過ぎた枠が複数あっても、さかのぼって何度も起動しない）。記録には遅れ（startDelayS）と late=true を残す。
  龍斗さん 2026-12-22 00:45 JST「前の回が終わったらすぐ始める」。
- スケジューラー自身が止まっていたあと（ボックスの再起動など）の起動時: 直近の枠が15分以内で、その枠の成功（OK）または
  スキップ（SKIP）の記録がなければ、すぐその枠を起動する。
- 回ごとに状態ファイルを書く（ルーティンが結果の確認に使う）:
    /workspace/fb-staging/auto-update-sched/latest.json        直近の回
    /workspace/fb-staging/auto-update-sched/runs/<予定時刻>.json  回ごと
    /workspace/fb-staging/auto-update-sched/heartbeat.json    スケジューラーの生存確認（30秒ごと）
  中身: scheduledAt, startedAt, endedAt, startDelayS, exitCode, result(OK/SKIP/FAILED/missed/...), summary（auto_update の最後の1行）,
        buildS, timeS（サマリーの build= time=）, durationS, output（出力の末尾）
- このスクリプト自身は SWIM にも GitHub にも問い合わせない。モデルや LLM も呼ばない。
- テスト用: FB_SCHED_CMD（起動するコマンドを差し替え）, FB_SCHED_DIR（状態ファイルの置き場）, FB_SCHED_SLOTS（例 "2,17,32,47"）,
  FB_SCHED_NOW（テスト用の現在時刻、ISO 形式）。
"""
from __future__ import annotations

import datetime as dt
import fcntl
import json
import os
import shlex
import signal
import subprocess
import sys
import time

JST = dt.timezone(dt.timedelta(hours=9))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_CMD = [sys.executable or "python3", os.path.join(ROOT, "scripts", "auto_update.py")]
STATE_DIR = os.environ.get("FB_SCHED_DIR", "/workspace/fb-staging/auto-update-sched")
LOCK = os.environ.get("FB_SCHED_LOCK", "/tmp/flight-buddy-auto-update-scheduler.lock")
SLOTS = sorted(int(x) for x in os.environ.get("FB_SCHED_SLOTS", "0,15,30,45").split(","))
JITTER_S = 2.0       # sleep から起きる時刻のわずかなずれ（秒）。これ以内の遅れは予定どおりの起動とみなす
KEEP_RUNS = 400          # 回ごとの状態ファイルの保持数（約4日分）
RUN_TIMEOUT_S = 1200     # auto_update.py 自身の上限は540秒。それを超えても終わらない場合の保険
TERM_GRACE_S = 15        # 1200秒で打ち切るとき、まず SIGTERM（auto_update.py が後始末して終わる）。それでも終わらなければ SIGKILL
KILL_GRACE_S = 5


def log(*a):
    print(dt.datetime.now(JST).strftime("%Y-%m-%d %H:%M:%S JST"), "[auto-update-sched]", *a, flush=True)


def now_jst():
    return dt.datetime.now(JST)


def iso(t):
    return t.astimezone(JST).isoformat(timespec="seconds")


def next_slot(t):
    """t より後の最初の枠（JST）。"""
    t = t.astimezone(JST)
    base = t.replace(second=0, microsecond=0)
    for k in range(0, 24 * 60 + 1):
        c = base + dt.timedelta(minutes=k)
        if c.minute in SLOTS and c > t:
            return c
    raise RuntimeError("no slot")


def prev_slot(t):
    """t 以前の直近の枠（JST）。"""
    c = t.astimezone(JST).replace(second=0, microsecond=0)
    while c.minute not in SLOTS:
        c -= dt.timedelta(minutes=1)
    return c


def write_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def heartbeat(state="idle", **extra):
    d = {"pid": os.getpid(), "at": iso(dt.datetime.now(JST)), "state": state, "slots": SLOTS}
    d.update(extra)
    try:
        write_json(os.path.join(STATE_DIR, "heartbeat.json"), d)
    except OSError as e:
        log("heartbeat 書き込み失敗:", type(e).__name__)


def prune_runs():
    d = os.path.join(STATE_DIR, "runs")
    try:
        names = sorted(os.listdir(d))
    except OSError:
        return
    for n in names[:-KEEP_RUNS] if len(names) > KEEP_RUNS else []:
        try:
            os.remove(os.path.join(d, n))
        except OSError:
            pass


def record(entry):
    name = entry["scheduledAt"].replace(":", "").replace("-", "")
    write_json(os.path.join(STATE_DIR, "runs", name + ".json"), entry)
    write_json(os.path.join(STATE_DIR, "latest.json"), entry)
    prune_runs()


def classify(rc, out):
    lines = [ln for ln in out.splitlines() if ln.strip()]
    summary = next((ln for ln in reversed(lines) if ln.startswith(("FLIGHT-BUDDY",))), lines[-1] if lines else "")
    if "FLIGHT-BUDDY SKIP" in out:
        res = "SKIP"
    elif rc == 0 and "FLIGHT-BUDDY OK" in summary:
        res = "OK"
    else:
        res = "FAILED"
    kv = {}
    for tok in summary.split():
        if "=" in tok:
            k, v = tok.split("=", 1)
            kv[k] = v
    def secs(v):
        try:
            return int(str(v).rstrip("s"))
        except (TypeError, ValueError):
            return None
    return res, summary, secs(kv.get("build")), secs(kv.get("time"))


def wall_clock():
    """パソコンが止まっていた（一時停止していた）時間も含めて進む時計（秒）。"""
    try:
        return time.clock_gettime(time.CLOCK_BOOTTIME)
    except (AttributeError, OSError):
        return time.time()


def _proc_table():
    out = {}
    for n in os.listdir("/proc"):
        if not n.isdigit():
            continue
        try:
            with open(f"/proc/{n}/stat") as f:
                rest = f.read().rsplit(")", 1)[1].split()
            out[int(n)] = (int(rest[1]), rest[0])
        except (OSError, IndexError, ValueError):
            pass
    return out


# 常駐プロセス（この回が起動したとしても止めない）
RESIDENT_MARKERS = ("wx_live_poller.py", "alt_trend.py", "auto_update_scheduler.py")


def _is_resident(pid):
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            cmd = f.read().replace(b"\0", b" ").decode("utf-8", "replace")
    except OSError:
        return False
    return any(m in cmd for m in RESIDENT_MARKERS)


def _descendants(pid):
    table = _proc_table()
    kids = {}
    for c, (pp, _st) in table.items():
        kids.setdefault(pp, []).append(c)
    out, stack = [], [pid]
    while stack:
        for c in kids.get(stack.pop(), []):
            if _is_resident(c):
                continue   # 常駐プロセスとその子孫は止めない
            out.append(c)
            stack.append(c)
    return out


def _alive(pid):
    st = _proc_table().get(pid)
    return st is not None and st[1] != "Z"


def _signal(pids, sig):
    for p in pids:
        try:
            os.kill(p, sig)
        except OSError:
            pass


def _wait_exit(exited, seconds):
    end = wall_clock() + seconds
    while wall_clock() < end:
        if exited():
            return True
        time.sleep(0.1)
    return exited()


def stop_run(p, exited):
    """上限を超えた auto_update を止める。まず SIGTERM で後始末（作りかけのパックの削除など）をして終わらせ、
    終わらなければ子孫（gh・node など）ごと SIGKILL。戻り値は SIGKILL したか。
    exited() は本体が終わっていれば True（出力は読み出し用スレッドが集めているので poll は使わない）。"""
    kids = _descendants(p.pid)
    _signal([p.pid], signal.SIGTERM)
    if _wait_exit(exited, TERM_GRACE_S):
        killed = False
    else:
        killed = True
        _signal([p.pid], signal.SIGSTOP)
        kids = sorted(set(kids) | set(_descendants(p.pid)))
        try:
            import auto_update  # noqa: E402  強制終了した回の data/ を次の回の最初に控えから戻す印
            auto_update._mark_snapshot_for_restore()
        except Exception:  # noqa: BLE001
            pass
        _signal(kids, signal.SIGKILL)
        _signal([p.pid], signal.SIGKILL)
        _wait_exit(exited, KILL_GRACE_S)
    # 残った子孫（gh のアップロードなど）を止める
    left = [k for k in sorted(set(kids) | set(_descendants(p.pid))) if _alive(k)]
    _signal(left, signal.SIGTERM)
    end = wall_clock() + KILL_GRACE_S
    while left and wall_clock() < end and any(_alive(k) for k in left):
        time.sleep(0.1)
    _signal([k for k in left if _alive(k)], signal.SIGKILL)
    return killed


def run_with_wall_timeout(cmd, timeout_s, env):
    """cmd を実行し、(returncode, 出力, 打ち切ったか) を返す。上限は一時停止を含む実時間で数える
    （subprocess.run の timeout は time.monotonic で、パソコンが止まっていた時間を数えない）。"""
    import threading
    p = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    chunks = {"out": [], "err": []}

    def drain(f, key):
        try:
            chunks[key].append(f.read())
        except (OSError, ValueError):
            pass

    readers = [threading.Thread(target=drain, args=(p.stdout, "out"), daemon=True),
               threading.Thread(target=drain, args=(p.stderr, "err"), daemon=True)]
    for t in readers:
        t.start()

    def exited():
        return p.returncode is not None

    def output():
        for t in readers:
            t.join(timeout=10)
        for f in (p.stdout, p.stderr):
            try:
                f.close()
            except OSError:
                pass
        return b"".join(chunks["out"]) + b"".join(chunks["err"])

    deadline = wall_clock() + timeout_s
    while True:
        try:
            p.wait(timeout=0.5)
            return p.returncode, output(), False
        except subprocess.TimeoutExpired:
            pass
        if wall_clock() >= deadline:
            break
    killed = stop_run(p, exited)
    try:
        p.wait(timeout=10)
    except subprocess.TimeoutExpired:
        pass
    note = f"\n[auto-update-sched] {timeout_s}秒（パソコンの停止時間を含む）で終わらなかったため打ち切り"
    if killed:
        note += "（SIGTERM で終わらなかったため SIGKILL）"
    return None, output() + note.encode(), True


def run_once(scheduled, late=False):
    cmd = shlex.split(os.environ["FB_SCHED_CMD"]) if os.environ.get("FB_SCHED_CMD") else DEFAULT_CMD
    start = dt.datetime.now(JST)
    entry = {"scheduledAt": iso(scheduled), "startedAt": iso(start),
             "startDelayS": round((start - scheduled).total_seconds(), 1), "endedAt": None, "exitCode": None,
             "result": "running", "summary": "", "buildS": None, "timeS": None, "durationS": None,
             "late": bool(late)}
    record(entry)
    heartbeat("running", scheduledAt=entry["scheduledAt"])
    log(f"起動 予定 {scheduled:%H:%M:%S} 遅れ {entry['startDelayS']}s")
    t0 = time.time()
    try:
        env = dict(os.environ, FB_SCHED_SLOT_MIN=str(scheduled.minute))
        rc, raw, timed_out = run_with_wall_timeout(cmd, RUN_TIMEOUT_S, env)
        out = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else (raw or "")
        if timed_out:
            rc = None
    except Exception as e:  # noqa: BLE001
        rc, out = None, f"[auto-update-sched] 起動に失敗: {type(e).__name__}: {e}"
    end = dt.datetime.now(JST)
    res, summary, build_s, time_s = classify(rc, out)
    if rc is None and res != "SKIP":
        res = "FAILED"
    entry.update({"endedAt": iso(end), "exitCode": rc, "result": res, "summary": summary[:1000],
                  "buildS": build_s, "timeS": time_s, "durationS": round(time.time() - t0, 1),
                  "output": out[-6000:]})
    record(entry)
    heartbeat("idle")
    log(f"終了 rc={rc} result={res} {entry['durationS']}s {summary[:300]}")
    return entry


def run_name(slot):
    return iso(slot).replace(":", "").replace("-", "") + ".json"


def slot_done(slot):
    """その枠の記録が成功（OK）かスキップ（SKIP）なら True。"""
    try:
        with open(os.path.join(STATE_DIR, "runs", run_name(slot)), encoding="utf-8") as f:
            return json.load(f).get("result") in ("OK", "SKIP")
    except (OSError, ValueError):
        return False


def catch_up_after(last_done):
    """回が終わった時点で、その回より後の枠を過ぎていれば、いちばん新しい枠をすぐ1回だけ起動する。
    戻り値: 起動した枠（起動しなければ None）。"""
    now = now_jst()
    ps = prev_slot(now)
    if last_done is not None and ps <= last_done:
        return None
    if slot_done(ps):
        return None
    log(f"予定 {ps:%H:%M} を過ぎているので、前の回の終了後すぐ起動する")
    run_once(ps, late=(now - ps).total_seconds() > JITTER_S)
    return ps


def sleep_until(target):
    """target まで待つ。待つ間 30 秒ごとに heartbeat を書く。"""
    while True:
        now = dt.datetime.now(JST)
        left = (target - now).total_seconds()
        if left <= 0:
            return
        heartbeat("idle", nextSlot=iso(target))
        time.sleep(min(left, 30.0))


def loop():
    last_done = None
    now = now_jst()
    ps = prev_slot(now)
    age = (now - ps).total_seconds()
    if age <= JITTER_S:
        run_once(ps)
        last_done = ps
    elif age <= 15 * 60 and not slot_done(ps):
        # 止まっていた間に過ぎた直近の枠（15分以内）で、成功・スキップの記録がないもの → すぐ起動
        log(f"起動時: 直近の枠 {ps:%H:%M} に成功・スキップの記録がないので、すぐ起動する")
        run_once(ps, late=True)
        last_done = ps
    if last_done is not None:
        cu = catch_up_after(last_done)
        if cu is not None:
            last_done = cu
    while True:
        nxt = next_slot(now_jst())
        if last_done is not None and nxt <= last_done:
            nxt = next_slot(last_done)
        sleep_until(nxt)
        run_once(nxt)
        last_done = nxt
        while True:
            cu = catch_up_after(last_done)
            if cu is None:
                break
            last_done = cu


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if "--next" in argv:
        now = dt.datetime.now(JST)
        print(iso(next_slot(now)))
        return 0
    if "--loop" not in argv:
        print(__doc__)
        return 2
    os.makedirs(STATE_DIR, exist_ok=True)
    lf = open(LOCK, "w")
    try:
        fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("AUTO-UPDATE-SCHED SKIP: 別のスケジューラーが実行中")
        return 0
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    log("開始 slots=", SLOTS)
    try:
        loop()
    finally:
        heartbeat("stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
