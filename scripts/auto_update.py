#!/usr/bin/env python3
"""
Flight Buddy 自動更新（ルーティン用の入口）
==========================================
  python3 /workspace/flight-buddy/scripts/auto_update.py

1. 多重起動防止ロック
2. 端末内の data/ が無ければ公開中のパック（Release asset）から復元
3. SWIM と時刻表を並行して取得し、build_pack で新しいパックを作成（パックの全空港＝国内の観測空港＋海外リスト。毎回全部）
   - 図: 旧 Flight Buddy の8分類（地上天気図・衛星・レーダー・三十分大気解析・高層・下層悪天・Windy・AIRPORT）を
         気象庁 / MetAir / n-kishou から plain HTTP で並列取得（ログイン不要。ブラウザ不要）
   - 取得元ごとの頻度（scripts/schedule.py。予定時刻を過ぎて未取得なら次の回で追いつく。失敗は60分あけて再試行）:
       毎時 :00/:30（15分ごとのうち2回）  図（MetAir の図も含む）・AWC/Ogimet 等（SWIM・MetAir METAR/TAF は呼ばない。前回 SWIM/MetAir を引き継ぎ）
       毎時 :15/:45（15分ごとのうち2回）  SWIM（ATIS・空港プロファイル・予定時刻の NOTAM/AIP）＋ MetAir METAR/TAF ＋ 図・AWC/Ogimet
                   2026-11-24〜 SWIM は fetchers/swim/lib/swimGuard.js：エラーを返した空港は6時間、データを返せない空港はずっと問い合わせない。
                   2026-12-22 01:21 JST のご指示により、:15/:45 のパックでも LIVE の ATIS を使いまわさず自分で SWIM に取りにいく
       6時間ごと   SWIM NOTAM（00/06/12/18 JST）
       1日1回      空港情報＝SWIM AIP AD 2＋Lost Comm・NOAA 空港情報（04:00 JST）／時刻表＝全ソース（04:30 JST）
   - SWIM: fetchers/swim/run.js（wx-brief main のログイン・取得コード）。国内の全空港、同時4リクエストまで → /workspace/fb-staging/swim/swim.json。
           認証は環境変数 SWIM_USER / SWIM_PASS、Cookie は /workspace/fb-secrets（600）
   - 時刻表: fetchers/flights/run.js（中身が変わった時だけ差し替え。取らない回は前回の時刻表のまま）
   - パックは共有ファイル（図など）＋空港別ファイル（ap/<ICAO>.json）。端末は選んだ空港の分だけダウンロード
   - ブリーフ: /workspace/fb-staging/brief.md が前回より新しければ採用、でなければ前回本文を引き継ぎ
   - 中身が前回と同じなら何もしない（公開しない）
4. data/ を tar.gz にして GitHub Release "pack-data" の asset を差し替え → Pages デプロイ workflow を起動
   （データは git の履歴に入らないので、リポジトリが肥大化しない）
最後に1行サマリーを出力。失敗時は非0で終了。
"""
import argparse
import calendar
import fcntl
import json
import os
import select
import signal
import subprocess
import sys
import concurrent.futures
import tarfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import build_pack  # noqa: E402
import schedule  # noqa: E402
import swim_lock  # noqa: E402

REPO = "falchawk/flight-buddy"
RELEASE_TAG = "pack-data"
ASSET = "pack-data.tar.gz"
WORKFLOW = "pages.yml"
DATA = os.path.join(ROOT, "data")
LOCK = "/tmp/flight-buddy-auto-update.lock"
INV_WAIT_UNTIL_S = 330  # 気温の鉛直分布（別スレッド）の取得の終わりを待つのは、この回の開始から（パソコンが動いていた時間で）この秒数まで。残りはパックの仕上げと公開に使う
HARD_TIMEOUT_S = 540  # 15分間隔に十分収まる（通常は1分前後。ロックで多重起動も防止）
WATCHDOG_GRACE_S = 10  # 見張り役: SIGTERM（後始末をして終了）のあと、まだ終わらなければ SIGKILL するまでの待ち（秒）
DATA_SNAPSHOT = "/tmp/flight-buddy-auto-update-data-before"  # 見張り役が SIGKILL した回のあと、次の回の最初に data/ をここから戻す
DATA_SNAPSHOT_MARK = DATA_SNAPSHOT + ".ready"


def log(*a):
    print("[auto_update]", *a, file=sys.stderr, flush=True)



class HardTimeout(BaseException):
    """時間上限の中断。Exception ではないので、図の処理などの `except Exception` に握りつぶされない。"""


def wall_clock():
    """パソコンが止まっていた（一時停止していた）時間も含めて進む時計（秒）。"""
    try:
        return time.clock_gettime(time.CLOCK_BOOTTIME)
    except (AttributeError, OSError):
        return time.time()


def _proc_table():
    """pid -> (ppid, state)。"""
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


def descendants(pid, table=None):
    table = _proc_table() if table is None else table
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


def _alive(pid, table=None):
    table = _proc_table() if table is None else table
    st = table.get(pid)
    return st is not None and st[1] != "Z"


def _signal_pids(pids, sig):
    for p in pids:
        try:
            os.kill(p, sig)
        except OSError:
            pass


def kill_descendants(pid, grace_s=5.0):
    """pid の子孫（gh・node・pdftoppm など）を止める。子孫が自分で新しいセッションを作っていても親子関係でたどる。"""
    ds = descendants(pid)
    _signal_pids(ds, signal.SIGTERM)
    end = wall_clock() + grace_s
    while ds and wall_clock() < end and any(_alive(d) for d in ds):
        time.sleep(0.1)
        ds = sorted(set(ds) | set(descendants(pid)))
    _signal_pids([d for d in ds if _alive(d)], signal.SIGKILL)
    return ds


def _close_other_fds(keep):
    try:
        fds = [int(n) for n in os.listdir("/proc/self/fd")]
    except OSError:
        fds = list(range(3, 1024))
    for fd in fds:
        if fd > 2 and fd not in keep:
            try:
                os.close(fd)
            except OSError:
                pass


def _snapshot_data():
    """この回の始めの data/ を控える（見張り役が SIGKILL したとき、次の回の最初に戻すため）。"""
    import shutil
    try:
        shutil.rmtree(DATA_SNAPSHOT, ignore_errors=True)
        try:
            os.remove(DATA_SNAPSHOT_MARK)
        except OSError:
            pass
        if os.path.isdir(DATA):
            shutil.copytree(DATA, DATA_SNAPSHOT, symlinks=True)
        else:
            os.makedirs(DATA_SNAPSHOT)
        return True
    except Exception as e:  # noqa: BLE001
        log("data/ の控えを作れませんでした:", type(e).__name__)
        shutil.rmtree(DATA_SNAPSHOT, ignore_errors=True)
        return False


def _discard_snapshot():
    import shutil
    try:
        os.remove(DATA_SNAPSHOT_MARK)
    except OSError:
        pass
    shutil.rmtree(DATA_SNAPSHOT, ignore_errors=True)


def _mark_snapshot_for_restore():
    """強制終了する回の data/ を、次の回の最初に控えから戻す印を付ける。"""
    if not os.path.isdir(DATA_SNAPSHOT):
        return
    try:
        with open(DATA_SNAPSHOT_MARK + ".kill", "w") as f:
            f.write("killed\n")
        os.replace(DATA_SNAPSHOT_MARK + ".kill", DATA_SNAPSHOT_MARK)
    except OSError:
        pass


def restore_snapshot_after_kill():
    """前の回が見張り役に SIGKILL された（data/ が途中のままかもしれない）なら、その回の始めの data/ に戻す。"""
    import shutil
    if not os.path.exists(DATA_SNAPSHOT_MARK):
        return False
    try:
        old = DATA + ".killed-run"
        shutil.rmtree(old, ignore_errors=True)
        if os.path.isdir(DATA):
            os.replace(DATA, old)
        shutil.copytree(DATA_SNAPSHOT, DATA, symlinks=True)
        shutil.rmtree(old, ignore_errors=True)
        log("前の回が時間上限で強制終了されていたので、data/ をその回の始めの状態に戻しました")
    except Exception as e:  # noqa: BLE001
        log("data/ を戻せませんでした:", type(e).__name__)
    _discard_snapshot()
    return True


def _watchdog_main(parent, rfd, timeout_s, grace_s):
    """別プロセスの見張り役。timeout_s たっても親が終わっていなければ、親と子孫を止める。"""
    _close_other_fds({rfd})
    try:
        os.setpgid(0, 0)   # 親のプロセスグループごと止められても、見張り役は残って子孫を止められるように
    except OSError:
        pass
    deadline = wall_clock() + timeout_s
    while True:
        left = deadline - wall_clock()
        if left <= 0:
            break
        try:
            ready, _, _ = select.select([rfd], [], [], min(left, 5.0))
        except InterruptedError:
            continue
        if ready:
            os._exit(0)   # 親が終わった（パイプが閉じた）
    if not _alive(parent):
        os._exit(0)
    try:
        os.write(2, f"[auto_update] {timeout_s:.0f}秒を超えたため見張り役が中断します\n".encode())
    except OSError:
        pass
    kids = descendants(parent)
    kids = [k for k in kids if k != os.getpid()]
    # まず親に SIGTERM → 親は HardTimeout を上げて後始末（作りかけのパックの削除など）をして終わる
    _signal_pids([parent], signal.SIGTERM)
    end = wall_clock() + grace_s
    while wall_clock() < end and _alive(parent):
        time.sleep(0.1)
    killed = False
    if _alive(parent):
        # 後始末の途中などで終われない場合。先に子孫を止め、data/ を次の回で戻せるよう印を残してから親を SIGKILL
        killed = True
        _signal_pids([parent], signal.SIGSTOP)
        kids = sorted(set(kids) | set(descendants(parent)))
        kids = [k for k in kids if k != os.getpid()]
        _signal_pids(kids, signal.SIGKILL)
        _mark_snapshot_for_restore()
        _signal_pids([parent], signal.SIGKILL)
    # 親が終わったあと残っている子孫（gh のアップロードなど）を止める
    left = sorted((set(kids) | set(descendants(parent))) - {os.getpid()})
    left = [k for k in left if _alive(k)]
    # 親が死ぬと子孫は init に引き取られるので、止める前に控えた一覧を使う
    _signal_pids(left, signal.SIGTERM)
    end = wall_clock() + 5.0
    while left and wall_clock() < end and any(_alive(k) for k in left):
        time.sleep(0.1)
    _signal_pids([k for k in left if _alive(k)], signal.SIGKILL)
    os._exit(0)


def start_watchdog(timeout_s=None, grace_s=None):
    """見張り役のプロセスを起動する。戻り値は、この回が終わったら閉じる fd（閉じると見張り役も終わる）。"""
    timeout_s = HARD_TIMEOUT_S if timeout_s is None else timeout_s
    grace_s = WATCHDOG_GRACE_S if grace_s is None else grace_s
    parent = os.getpid()
    rfd, wfd = os.pipe()
    os.set_inheritable(rfd, False)
    os.set_inheritable(wfd, False)
    pid = os.fork()
    if pid == 0:
        try:
            os.close(wfd)
            _watchdog_main(parent, rfd, timeout_s, grace_s)
        finally:
            os._exit(1)
    os.close(rfd)
    return wfd, pid


def stop_watchdog(wfd):
    if wfd is None:
        return
    try:
        os.close(wfd)
    except OSError:
        pass

def run(cmd, timeout=60, check=True):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    if check and r.returncode != 0:
        raise RuntimeError(f"{' '.join(cmd[:4])} 失敗: {r.stderr.strip()[:400]}")
    return r


def restore_from_release():
    if os.path.exists(os.path.join(DATA, "latest", "manifest.json")):
        return
    log("端末内に data/ が無いので公開中のパックから復元")
    tmp = "/tmp/fb-restore"
    os.makedirs(tmp, exist_ok=True)
    r = run(["gh", "release", "download", RELEASE_TAG, "-R", REPO, "-p", ASSET, "-D", tmp, "--clobber"], 120, check=False)
    if r.returncode != 0:
        log("復元できる公開パックがありません（初回扱い）")
        return
    with tarfile.open(os.path.join(tmp, ASSET)) as t:
        t.extractall(ROOT, filter="data")


def make_tarball(path):
    with tarfile.open(path, "w:gz", compresslevel=1) as t:
        def flt(ti):
            return None if "/.cache" in ti.name else ti
        for name in ("latest", "previous", "packs", "blobs", "index.json"):
            p = os.path.join(DATA, name)
            if os.path.exists(p):
                t.add(p, arcname=f"data/{name}", filter=flt)
    return os.path.getsize(path)


def publish():
    tar = "/tmp/" + ASSET
    size = make_tarball(tar)
    log(f"アップロード {size // 1024}KB")
    r = run(["gh", "release", "view", RELEASE_TAG, "-R", REPO], 30, check=False)
    if r.returncode != 0:
        run(["gh", "release", "create", RELEASE_TAG, "-R", REPO, "--title", "Pack data (auto)", "--latest=false",
             "--notes", "Flight Buddy のデータパック置き場（自動更新）。手で消さないでください。", tar], 120)
    else:
        for i in range(3):
            try:
                run(["gh", "release", "upload", RELEASE_TAG, tar, "-R", REPO, "--clobber"], 120)
                break
            except Exception as e:  # noqa: BLE001
                if i == 2:
                    raise
                log("upload 再試行:", e)
                time.sleep(5)
    run(["gh", "workflow", "run", WORKFLOW, "-R", REPO, "--ref", "main"], 60)
    return size


FLIGHTS_RUNNER = os.path.join(ROOT, "fetchers", "flights", "run.js")  # 時刻表取得（鍵は環境変数 ODPT_CONSUMER_KEY だけ）
SWIM_RUNNER = os.path.join(ROOT, "fetchers", "swim", "run.js")  # SWIM 取得（ID/パスワードは環境変数 SWIM_USER / SWIM_PASS だけ）


SWIM_METAIR_SLOTS = (15, 45)


def is_swim_metair_slot(now=None):
    """この回で SWIM と MetAir METAR/TAF を取るか（毎時 :15/:45 JST のみ True、:00/:30 は False）。
    2026-12-22 01:23 JST「やはり更新は15分ごとの４回のままにして、00と30はSWIMもmetairも使わず、15と45だけ使うようにしたい。」"""
    v = os.environ.get("FB_SCHED_SLOT_MIN")
    if v is not None and v.strip() != "":
        try:
            return int(v) in SWIM_METAIR_SLOTS
        except ValueError:
            pass
    t = (now or schedule.now_utc()).astimezone(schedule.JST)
    return (t.minute // 15) % 2 == 1


def swim_parts_due(state, now=None):
    return [p for p in ("atis", "profile", "notam", "aip") if schedule.is_due(p, state, now)]


def refresh_swim(staging, parts):
    """SWIM（国内の全空港）。parts＝今回取る部品（atis・profile は毎回、notam は6時間ごと、aip は1日1回）。
    失敗しても本体は続ける。戻り値 (要約, 取れた部品のリスト, 試した部品のリスト)。"""
    if not os.path.exists(SWIM_RUNNER):
        return "skip(no-runner)", [], []
    t0 = time.time()
    cfg = build_pack.read_json(os.path.join(ROOT, "config", "pack_config.json"), {}) or {}
    targets = build_pack.swim_targets(cfg)
    reused_atis = None
    try:
        with swim_lock.hold(timeout_s=180):
            # 2026-12-22 01:21 JST: パックの :15/:45 の回は LIVE の ATIS を使いまわさず、自分で SWIM に取りにいく
            run_parts = list(parts)
            if run_parts:
                env = dict(os.environ, FB_SWIM_PROFILE_CALLER="auto_update")
                r = subprocess.run(["node", SWIM_RUNNER, "--out", os.path.join(staging, "swim"), "--airports", ",".join(targets),
                                    "--parts", ",".join(run_parts)], capture_output=True, text=True, timeout=240, env=env)
            else:
                r = subprocess.CompletedProcess([], 0, "SWIM OK fetched=none ok=none", "")
    except TimeoutError:
        log("SWIM ロック待ちタイムアウト")
        return "fail(lock)", [], list(parts)
    except subprocess.TimeoutExpired:
        log("SWIM タイムアウト（240秒）")
        return "fail(timeout)", [], list(parts)
    line = next((ln for ln in reversed(r.stdout.strip().splitlines()) if ln.startswith("SWIM ")), "")
    log(line or r.stderr.strip()[-300:])
    kv = dict(t.split("=", 1) for t in line.split()[2:] if "=" in t)
    if reused_atis:
        log(f"ATIS は LIVE ポラーの取得分（{reused_atis.get('fetchedAt')}）を使用（SWIM へは問い合わせない）")
        for k in ("fetched", "ok"):
            kv[k] = "+".join([p for p in kv.get(k, "").split("+") if p and p != "none"] + ["atis"])
    if line.startswith("SWIM SKIP"):
        # メンテナンス時間帯の見送りを「認証情報なし」と書かない（動作記録だけ。龍斗さん 2026-12-25 14:01 JST「直していい」）
        if "maintenance-file-invalid" in line:
            return "skip(maintenance-file-invalid)", [], []
        if "maintenance" in line:
            return "skip(maintenance)", [], []
        return "skip(no-creds)", [], []
    if r.returncode == 0 and line.startswith("SWIM OK"):
        ok = [p for p in kv.get("ok", "").split("+") if p and p != "none"]
        tried = [p for p in kv.get("fetched", "").split("+") if p and p != "none"]
        # 例: swim=ok(atis:23/134,notam:1045,profile:129/134,aip:75/134,ad2:..,fetched:atis+profile,t:25s)  ※空白なし
        return (f"ok(atis:{kv.get('atis', '?')},notam:{kv.get('notam', '?')},profile:{kv.get('profile', '?')},"
                f"aip:{kv.get('aip', '?')},ad2:{kv.get('ad2', '?')},fetched:{kv.get('fetched', '?')},t:{time.time() - t0:.0f}s)"), ok, tried
    return f"fail({kv.get('reason', 'exit' + str(r.returncode))})", [], list(parts)


LIVE_SWIM_JSON = os.environ.get("FB_WX_LIVE_SWIM_DIR", "/workspace/fb-staging/wx-live-swim") + "/swim.json"
LIVE_ATIS_REUSE_S = 300


def live_atis_if_fresh(path=LIVE_SWIM_JSON, max_age_s=LIVE_ATIS_REUSE_S):
    """LIVE ポラー（scripts/wx_live_poller.py）が SWIM から取った ATIS が新しければ返す。"""
    a = (build_pack.read_json(path, {}) or {}).get("atis") or {}
    t = a.get("fetchedAt")
    if not (a.get("ok") and t):
        return None
    try:
        age = time.time() - calendar.timegm(time.strptime(t, "%Y-%m-%dT%H:%M:%SZ"))
    except ValueError:
        return None
    return a if 0 <= age <= max_age_s else None


def inject_atis(swim_json, atis, targets):
    d = build_pack.read_json(swim_json, {}) or {}
    a = dict(atis)
    by = dict(((d.get("atis") or {}).get("byIcao")) or {})   # ATIS 対象外の空港の理由などは前回分を残す
    by.update(atis.get("byIcao") or {})
    a["byIcao"] = by
    a["airports"] = list(targets)
    a["reusedFrom"] = "wx-live"
    d["atis"] = a
    tmp = swim_json + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False)
    os.replace(tmp, swim_json)


def refresh_duty_default(path):
    """今日（JST）の乗務便を iFlight（主アカウントだけ）から取って path に書く。失敗しても本体は続ける（前回の中身のまま）。値に空白は入れない。"""
    try:
        import duty_fetch
        d = duty_fetch.fetch_today()
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False)
        os.replace(tmp, path)
        return f"ok({d['date']},{len(d['flights'])}flights)"
    except Exception as e:  # noqa: BLE001
        log("DUTY 自動入力用の取得失敗:", type(e).__name__)   # 例外の本文には出さない（認証情報を含み得る）
        return f"fail({type(e).__name__})"


def _flights_body(path):
    d = build_pack.read_json(path, {}) or {}
    d.pop("fetchedAt", None)
    d.pop("generatedAt", None)
    return json.dumps(d, sort_keys=True, ensure_ascii=False)


def refresh_flights(path):
    """時刻表（全ソース。ODPT 全件・ANA 公式PDF・空港の発着案内・各社PDF・rararakt）は1日1回（毎日 04:30 JST）。
    呼ぶのは予定時刻を過ぎて未取得の時だけ。中身が変わった時だけ差し替え、失敗したら前回分のまま。"""
    if not os.path.exists(FLIGHTS_RUNNER):
        return "skip(no-runner)"
    t0 = time.time()
    tmp = path + ".new"
    try:
        r = subprocess.run(["node", FLIGHTS_RUNNER, tmp, path], capture_output=True, text=True, timeout=240)
    except subprocess.TimeoutExpired:
        log("時刻表 タイムアウト（240秒）")
        return "fail(timeout)"
    line = (r.stdout.strip().splitlines() or [""])[-1]
    log(line or r.stderr.strip()[-300:])
    t = f"t:{time.time() - t0:.0f}s"
    if r.returncode != 0 or not os.path.exists(tmp):
        return f"fail(kept-prev,{t})"
    same = os.path.exists(path) and _flights_body(tmp) == _flights_body(path)
    os.replace(tmp, path)   # 中身が同じでも取得時刻（fetchedAt）は更新する＝アプリの「取得 ○時間前」が実際の確認時刻になる（1日1回なのでパックの更新は1日1回増えるだけ）
    return f"{'same' if same else 'updated'}({t})"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--charts-dir", help="任意: 追加の図フォルダ（通常は不要）")
    ap.add_argument("--swim-dir", default="/workspace/fb-staging")
    ap.add_argument("--brief", default="/workspace/fb-staging/brief.md")
    ap.add_argument("--notam-file", default="/workspace/fb-staging/notam.json")
    ap.add_argument("--duty-file", default="/workspace/fb-staging/duty.json")
    ap.add_argument("--duty-default-file", default="/workspace/fb-staging/duty_default.json")
    ap.add_argument("--flights-file", default="/workspace/fb-staging/flights.json")
    ap.add_argument("--no-publish", action="store_true")
    ap.add_argument("--force", action="store_true", help="変化が無くても新しいパックを作って公開")
    a = ap.parse_args()

    def on_timeout(*_):
        raise HardTimeout(f"{HARD_TIMEOUT_S}秒を超えたため中断")

    def on_term(*_):
        raise HardTimeout(f"{HARD_TIMEOUT_S}秒を超えたため見張り役が中断")
    signal.signal(signal.SIGALRM, on_timeout)
    signal.alarm(HARD_TIMEOUT_S)
    signal.signal(signal.SIGTERM, on_term)
    wd_snap = False
    t0 = time.time()
    t0m = time.monotonic()   # パソコンが動いていた時間（ボックスが一時停止していた間は進まない。540秒の上限もこの時間で数える）
    # 540秒の上限を別プロセスの見張り役でも持つ（図の処理などの except Exception に SIGALRM を握りつぶされても確実に止める）
    try:
        wd_fd, _wd_pid = start_watchdog()
    except Exception as e:  # noqa: BLE001
        wd_fd = None
        log("見張り役を起動できませんでした:", type(e).__name__)
    # ALT TREND（人気巡航高度）のコレクターが動いていなければ起動（5分ごとの常駐。失敗してもパック作成は続ける）
    try:
        import alt_trend  # noqa: E402
        print("[alt-trend]", alt_trend.ensure_running(), flush=True)
    except Exception as e:  # noqa: BLE001
        print("[alt-trend] 起動確認に失敗:", e, flush=True)
    # LIVE 中継ポラー（ATIS・METAR/TAF）が動いていなければ起動（ボックス再起動後の自動再開。失敗してもパック作成は続ける）
    try:
        import wx_live_ensure  # noqa: E402
        print("[wx-live]", wx_live_ensure.ensure_running(), flush=True)
    except Exception as e:  # noqa: BLE001
        print("[wx-live] 起動確認に失敗:", type(e).__name__, flush=True)
    lockf = open(LOCK, "w")
    try:
        fcntl.flock(lockf, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("FLIGHT-BUDDY SKIP: 別の自動更新が実行中")
        stop_watchdog(wd_fd)   # 動いている別の回の控えには触らない
        return 0
    try:
        restore_snapshot_after_kill()
        wd_snap = _snapshot_data()
        restore_from_release()
        build_pack.RUN_DEADLINE_MONO = t0m + INV_WAIT_UNTIL_S
        build_pack.INV_CACHE = os.path.join(a.swim_dir, "inversion-fetched.json")
        argv = ["--keep", "3", "--brief-if-newer"]
        if not a.force:
            argv.append("--skip-if-unchanged")
        if os.path.isdir(a.swim_dir):
            argv += ["--swim-dir", a.swim_dir]
        if a.charts_dir and os.path.isdir(a.charts_dir):
            argv += ["--charts-dir", a.charts_dir]
        if os.path.exists(a.brief):
            argv += ["--brief", a.brief]
        if os.path.exists(a.notam_file):
            argv += ["--notam-file", a.notam_file]
        os.makedirs(a.swim_dir, exist_ok=True)
        # SWIM と時刻表は相手先が別なので並行して取る
        # 取得元ごとの予定（scripts/schedule.py）。記録が無い取得元は、今ある取得結果の時刻を成功時刻として引き継ぐ
        state = schedule.load()
        sj = build_pack.read_json(os.path.join(a.swim_dir, "swim", "swim.json"), {}) or {}
        for part in ("notam", "aip"):
            schedule.seed(state, part, (sj.get(part) or {}).get("fetchedAt"))
        schedule.seed(state, "flights", (build_pack.read_json(a.flights_file, {}) or {}).get("fetchedAt"))
        schedule.save(state)
        now = schedule.now_utc()
        use_swim_metair = is_swim_metair_slot(now)
        parts = swim_parts_due(state, now) if use_swim_metair else []
        if not use_swim_metair:
            argv.append("--no-metair")
        fl_due = schedule.is_due("flights", state, now)
        with concurrent.futures.ThreadPoolExecutor(2) as ex:
            f_sw = ex.submit(refresh_swim, a.swim_dir, parts) if use_swim_metair else None
            f_fl = ex.submit(refresh_flights, a.flights_file) if fl_due else None
            (sw, sw_ok, sw_tried) = f_sw.result() if f_sw else ("skip(slot)", [], [])
            fl = f_fl.result() if f_fl else f"skip(not-due,next={schedule.describe(state, now)['flights']}JST)"
        st2 = schedule.load()
        for p in sw_tried:
            schedule.mark(st2, p, p in sw_ok, now)
        if fl_due:
            schedule.mark(st2, "flights", not fl.startswith(("fail", "skip(no-runner")), now)
        schedule.save(st2)
        # DUTY の自動入力用（今日の便。iFlight 主アカウント）。00:00 JST 以降の最初の回と 05:00 JST 以降の最初の回。失敗は60分後に再試行
        duty_state = "skip(not-due)"
        if schedule.is_due("duty_default", None, now):
            duty_state = refresh_duty_default(a.duty_default_file)
            schedule.record("duty_default", duty_state.startswith("ok"), now)
        t_build = time.time()
        if os.path.exists(a.duty_default_file):
            argv += ["--duty-default-file", a.duty_default_file]
        if os.path.exists(a.flights_file):
            argv += ["--flights-file", a.flights_file]
        if os.path.exists(a.duty_file):
            argv += ["--duty-file", a.duty_file]
        r = build_pack.build(build_pack.make_parser().parse_args(argv))
        pushed, size = False, 0
        if r["changed"] and not a.no_publish:
            size = publish()
            pushed = True
        errs = r.get("chartErrors") or []
        # 要点を先頭に（途中で切れても swim/flights が読めるように）。値に空白は入れない
        print(f"FLIGHT-BUDDY OK pack={r['packId']} swim={sw} flights={fl} duty={duty_state} next={'/'.join(f'{k}@{v}' for k, v in schedule.describe(schedule.load(), now).items())} changed={'yes' if r['changed'] else 'no'} "
              f"pushed={'yes' if pushed else 'no'} chartErrors={len(errs)} airports={r['airports']} "
              f"frames={r['charts']} sharedMB={(r.get('sharedBytes') or 0) / 1e6:.1f} build={time.time() - t_build:.0f}s time={time.time() - t0:.0f}s active={time.monotonic() - t0m:.0f}s")
        for e in errs[:20]:
            print("  chart-error:", e)
        return 0
    except BaseException as e:  # noqa: BLE001
        print(f"FLIGHT-BUDDY FAILED: {type(e).__name__}: {e} (time={time.time() - t0:.0f}s active={time.monotonic() - t0m:.0f}s)")
        return 1
    finally:
        signal.alarm(0)
        stop_watchdog(wd_fd)
        if wd_snap:
            _discard_snapshot()


if __name__ == "__main__":
    sys.exit(main())
