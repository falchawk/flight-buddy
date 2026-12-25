#!/usr/bin/env python3
"""BRIEF 本文の「自動(初便の3時間前)」と「手動(チャットでの依頼)」の判定・記録・公開。

  verify [FILE]            リクエスト本文（stdin か FILE。JSON か「pin: 1234」形式の文章）から暗証番号を取り出し、
                           環境変数 FB_BRIEF_PIN と定数時間で比較する。暗証番号は表示・ログ・保存しない。
                           5回続けて間違えると 30 分ロック。成功したリクエストも約10分に1回まで。
  should-run-auto [--explain]
                           自動作成を「今」やるか（15分ごとの更新が毎回呼ぶ）。狙い時刻＝今日の最初の運航便（FLT）の STD−3時間（JST）。
                           便が無い日・狙い時刻が 08:30 より遅い日（午後便）・今日の duty_default.json が無い日は 08:30。
                           現在が「狙い時刻−13分」以降で、今日まだ自動を作っていなければ RUN（終了コード 0）。
                           今日 03:00 JST 以降に手動があるか、今日すでに自動を作っていれば SKIP（10）。
                           --explain は狙い時刻と理由を表示（時刻・便名・理由だけ。個人情報なし）。
  wait-start [--max-wait 分] [--poll 秒] [--no-wait]
                           自動BRIEFを書き始めてよいか判定する（15分ごとのルーティンが毎回呼ぶ。AW-113 で should-run-auto の代わり）。
                           A: 今日の運航便があれば、見たい時刻＝初便STD−2時間30分、待つ更新＝（見たい時刻−45分）以前で最も近い :00/:15/:30/:45 の枠。
                              その枠の時刻以降で、その枠のパック更新が終わっていれば成立。
                           B: 優先26空港から RJDC・RJBE を除いた24空港すべてに今日の 23Z（08:00 JST）発表のTAFがあれば成立（パックと LIVE の新しい方で判定）。
                              そろわなくても 08:30 JST になれば届いた分で成立。
                           A・B の早く成立した方で書き始める。成立してもパック更新が動いていれば終わるまで待つ。
                           書き始めが遠いときはすぐ NOT-YET。近いとき（A の枠の15分前以降、または 07:47 以降）は30秒ごとに確かめ、最大22分待つ。
                           GO（終了コード 0）を出したら brief_state.json に autoGoAt（作成中の印）を書き、40分の間ほかの回は SKIP claimed。
                           書いている途中で失敗したら release で印を外すと、次のルーティン回（約15分後）が GO を出し直す。印を外せないまま終わったときは40分で自動的に外れる。
                           今日 03:00 JST 以降に手動があるか、今日すでに自動を作っていれば SKIP（10）。
  release                今日の作成中の印（autoGoAt）を外す。今日すでに公開済み（自動、または 03:00 JST 以降の手動）なら何もしない。印が無くても何もしない（何度呼んでも同じ）。終了コード 0。
  wx-merged [--icao ...] [--text]
                           空港ごとに、最新パックと /workspace/fb-staging/wx-live.json のうち発出時刻が新しい METAR/SPECI・TAF・ATIS を出す
                           （同時刻は SWIM > MetAir > AWC。js/wx-live.js の mergeAirport と同じ比べ方）。
  record manual|auto       作成時刻を記録（brief_state.json）。
  publish --kind K         /workspace/fb-staging/brief.md を kind(auto/manual)・作成時刻つきでパックに入れて公開
                           （auto_update.py をロック待ちで実行）。成功したら record も行う。
                           本文の表（Markdown 表）と画像に対応。画像は /workspace/fb-staging/brief-img/NAME.png|jpg に置き、
                           本文に `![説明](brief-img/NAME.png)` と書く（NAME は英数字・. _ - だけ、PNG/JPG）。
                           本文が参照する画像だけがパックに入る（内容アドレス blob。オフライン可）。参照されない古い画像は publish のたびに削除。
                           参照先が無ければ公開せず終了コード 7。画像の合計が 1.5MB を超える／1枚 300KB 超は警告（公開は続ける）。
                           公開に成功したら、brief_spec「BRIEF の保存」のとおり本文を /workspace/fb-staging/brief-archive/brief-YYYYMMDD.md
                           （YYYYMMDD は公開時刻の JST 日付）にも保存する。同じ日のファイルが既にあり中身が違うときは上書きせず
                           brief-YYYYMMDD-HHMM.md に保存する。保存に失敗しても公開の結果（終了コード）は変えない。

終了コード: 0=OK  2=暗証番号が違う  3=ロック中  4=リクエストが多すぎる  5=暗証番号が未設定  6=リクエストの形が不正/古い  7=本文が参照する画像が無い  10=SKIP
状態: /workspace/fb-staging/brief_state.json（時刻は JST）。暗証番号そのものは一切書かない。
テスト用: FB_NOW=2026-11-18T23:30:00Z / FB_BRIEF_STATE=/tmp/x.json
"""
import argparse
import datetime as dt
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import time

JST = dt.timezone(dt.timedelta(hours=9))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE = os.environ.get("FB_BRIEF_STATE", "/workspace/fb-staging/brief_state.json")
BRIEF = "/workspace/fb-staging/brief.md"
MAX_FAIL, LOCK_MIN, RATE_MIN, DAY_START_H, STALE_MIN = 5, 30, 10, 3, 30


def now():
    v = os.environ.get("FB_NOW")
    return dt.datetime.strptime(v, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc) if v else dt.datetime.now(dt.timezone.utc)


def jst(t):
    return t.astimezone(JST).strftime("%Y-%m-%dT%H:%M:%S+09:00")


def parse(s):
    return dt.datetime.fromisoformat(s) if s else None


def load():
    try:
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return {}


def save(st):
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    tmp = STATE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=1)
    os.replace(tmp, STATE)


def day_start(t):
    """「その日」の始まり＝03:00 JST。t が 03:00 前なら前日の 03:00。"""
    j = t.astimezone(JST)
    d = j.replace(hour=DAY_START_H, minute=0, second=0, microsecond=0)
    return d if j >= d else d - dt.timedelta(days=1)


def extract(text):
    """リクエスト本文から (pin, requestedAt)。pin は数字だけ受け付ける。"""
    pin = req = None
    try:
        d = json.loads(text)
    except Exception:  # noqa: BLE001
        d = None
        m = re.search(r"\{.*\}", text, re.S)   # 文章の中に JSON があるとき
        if m:
            try:
                d = json.loads(m.group(0))
            except Exception:  # noqa: BLE001
                d = None

    def walk(o):
        nonlocal pin, req
        if isinstance(o, dict):
            for k, v in o.items():
                if str(k).lower() == "pin" and isinstance(v, (str, int)) and pin is None:
                    pin = str(v)
                elif str(k).lower() == "requestedat" and isinstance(v, str) and req is None:
                    req = v
                else:
                    walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
        elif isinstance(o, str) and o.lstrip().startswith("{"):
            try:
                walk(json.loads(o))
            except Exception:  # noqa: BLE001
                pass
    walk(d)
    if pin is None:
        m = re.search(r"(?i)\bpin\b\W{0,4}(\d{4,12})\b", text)
        pin = m.group(1) if m else None
    if req is None:
        m = re.search(r"(?i)requestedAt\W{0,4}(\d{4}-\d\d-\d\dT[\d:.+Zz-]+)", text)
        req = m.group(1) if m else None
    return pin, req


def cmd_verify(a):
    t = now()
    st = load()
    pin_set = os.environ.get("FB_BRIEF_PIN", "")
    if not pin_set:
        print("VERIFY nopin: 暗証番号（環境変数 FB_BRIEF_PIN）がまだ設定されていません")
        return 5
    lu = parse(st.get("lockedUntil"))
    if lu and t < lu:
        print(f"VERIFY locked until={jst(lu)}")
        return 3
    text = open(a.file, encoding="utf-8").read() if a.file else sys.stdin.read()
    pin, req = extract(text)
    del text
    if not pin or not re.fullmatch(r"\d{1,12}", pin):
        print("VERIFY badpayload: 暗証番号（数字）が見つかりません")   # 形の不備は失敗回数に数えない
        return 6
    if req:
        try:
            r = dt.datetime.fromisoformat(req.replace("Z", "+00:00"))
            if r.tzinfo is None:
                r = r.replace(tzinfo=dt.timezone.utc)
            if abs((t - r).total_seconds()) > STALE_MIN * 60:
                print("VERIFY stale: requestedAt が古い/先の時刻です（再送信してください）")
                return 6
        except Exception:  # noqa: BLE001
            print("VERIFY badpayload: requestedAt の形式が不正です")
            return 6
    ok = hmac.compare_digest(hashlib.sha256(pin.encode()).digest(), hashlib.sha256(pin_set.encode()).digest())
    del pin
    if not ok:
        n = int(st.get("failCount") or 0) + 1
        st["failCount"] = n
        st["lastFailAt"] = jst(t)
        if n >= MAX_FAIL:
            st["lockedUntil"] = jst(t + dt.timedelta(minutes=LOCK_MIN))
            st["failCount"] = 0
            save(st)
            print(f"VERIFY wrong locked until={st['lockedUntil']}（{MAX_FAIL}回違い）")
            return 3
        save(st)
        print(f"VERIFY wrong fail={n}/{MAX_FAIL}")
        return 2
    last = parse(st.get("lastVerifiedAt"))
    if last and (t - last).total_seconds() < RATE_MIN * 60:
        print(f"VERIFY ratelimited next={jst(last + dt.timedelta(minutes=RATE_MIN))}")
        return 4
    st["failCount"] = 0
    st.pop("lockedUntil", None)
    st["lastVerifiedAt"] = jst(t)
    save(st)
    print("VERIFY ok")
    return 0


DUTY_DEFAULT = os.environ.get("FB_DUTY_DEFAULT", "/workspace/fb-staging/duty_default.json")
DEFAULT_TARGET = (8, 30)     # 便が無い日・午後便の日・duty_default.json が無い日
LEAD_H, EARLY_MIN = 3, 13    # 初便 STD の 3 時間前が狙い。15分スロットの前倒し 13 分


def target_time(t):
    """狙い時刻（JST の datetime）と理由・便名（任意）を返す。duty_default.json は duty_fetch.py（00:02 の更新）が書く今日の運航便（FLT）だけ。"""
    j = t.astimezone(JST)
    today = j.strftime("%Y-%m-%d")
    default = j.replace(hour=DEFAULT_TARGET[0], minute=DEFAULT_TARGET[1], second=0, microsecond=0)
    try:
        with open(DUTY_DEFAULT, encoding="utf-8") as f:
            dd = json.load(f)
    except Exception:  # noqa: BLE001
        return default, "duty_default.json が読めない → 08:30", None
    if dd.get("date") != today:
        return default, f"duty_default.json が今日の分ではない（{dd.get('date')}）→ 08:30", None
    firsts = []
    for f in dd.get("flights") or []:
        m = re.fullmatch(r"(\d{2}):(\d{2})", f.get("std") or "")
        if m:
            firsts.append((int(m.group(1)) * 60 + int(m.group(2)), f"{f.get('airline') or 'SFJ'}{f.get('flightNumber')}"))
    if not firsts:
        return default, "今日は運航便（FLT）なし → 08:30", None
    mins, name = min(firsts)
    tgt = j.replace(hour=0, minute=0, second=0, microsecond=0) + dt.timedelta(minutes=mins - LEAD_H * 60)
    if tgt > default:
        return default, f"初便 {name} STD {mins // 60:02d}:{mins % 60:02d} −3h は 08:30 より遅い（午後便）→ 08:30", name
    if tgt < j.replace(hour=0, minute=0, second=0, microsecond=0):
        tgt = j.replace(hour=0, minute=0, second=0, microsecond=0)
    return tgt, f"初便 {name} STD {mins // 60:02d}:{mins % 60:02d} −3h", name


def cmd_should_run_auto(a):
    t = now()
    j = t.astimezone(JST)
    st = load()
    midnight = j.replace(hour=0, minute=0, second=0, microsecond=0)
    three = midnight.replace(hour=DAY_START_H)
    lm, la = parse(st.get("lastManualAt")), parse(st.get("lastAutoAt"))
    tgt, why, _ = target_time(t)
    start = tgt - dt.timedelta(minutes=EARLY_MIN)
    head = f"target={tgt.strftime('%H:%M')} start={start.strftime('%H:%M')} ({why})"
    if lm and lm >= three and lm <= j:
        print(f"SKIP manual-done lastManual={jst(lm)}（今日 03:00 JST 以降に手動作成済み） {head}" if a.explain else f"SKIP manual-done lastManual={jst(lm)}（今日 03:00 JST 以降に手動作成済み）")
        return 10
    if la and la >= midnight and la <= j:
        print(f"SKIP auto-done lastAuto={jst(la)} {head}" if a.explain else f"SKIP auto-done lastAuto={jst(la)}")
        return 10
    if j < start:
        print(f"WAIT before-start now={j.strftime('%H:%M')} {head}" if a.explain else f"SKIP not-yet start={start.strftime('%H:%M')}")
        return 10
    print(f"RUN now={j.strftime('%H:%M')} {head}" if a.explain else "RUN")
    return 0


def cmd_record(a):
    t = now()
    st = load()
    st["lastManualAt" if a.kind == "manual" else "lastAutoAt"] = jst(t)
    save(st)
    print(f"RECORDED {a.kind} {jst(t)}")
    return 0


IMG_DIR = os.environ.get("FB_BRIEF_IMG", "/workspace/fb-staging/brief-img")
IMG_REF = re.compile(r"!\[[^\]]*\]\(\s*brief-img/([^)\s]*)\s*\)")
IMG_OK = re.compile(r"[A-Za-z0-9._-]+\.(png|jpe?g)$", re.I)
IMG_TOTAL_WARN, IMG_EACH_WARN = 1_500_000, 300_000


def prepare_images():
    """本文が参照する画像の確認・不要な画像の削除・サイズの警告。問題があれば終了コード（7）を返す。"""
    text = open(BRIEF, encoding="utf-8").read()
    refs = list(dict.fromkeys(IMG_REF.findall(text)))
    bad = [r for r in refs if not IMG_OK.match(r)]
    if bad:
        print("PUBLISH FAILED: 画像の参照が不正です（英数字・. _ - だけの PNG/JPG 名に）: " + ", ".join(bad))
        return 7
    missing = [r for r in refs if not os.path.isfile(os.path.join(IMG_DIR, r))]
    if missing:
        print(f"PUBLISH FAILED: 本文が参照する画像が {IMG_DIR}/ にありません: " + ", ".join(missing))
        return 7
    removed = 0
    if os.path.isdir(IMG_DIR):
        for n in os.listdir(IMG_DIR):
            p = os.path.join(IMG_DIR, n)
            if n not in refs and os.path.isfile(p):
                os.remove(p)
                removed += 1
    sizes = {r: os.path.getsize(os.path.join(IMG_DIR, r)) for r in refs}
    total = sum(sizes.values())
    print(f"IMAGES {len(refs)} 枚 合計 {total / 1e6:.2f}MB（参照されない古い画像 {removed} 枚を削除）")
    for r, n in sizes.items():
        if n > IMG_EACH_WARN:
            print(f"WARN {r} は {n / 1e3:.0f}KB（1枚 300KB 以下が目安）")
    if total > IMG_TOTAL_WARN:
        print(f"WARN 画像の合計が {total / 1e6:.2f}MB（1.5MB 以下にしてください。公開は続けます）")
    return 0


ARCHIVE_DIR = os.environ.get("FB_BRIEF_ARCHIVE", "/workspace/fb-staging/brief-archive")


def archive_brief(t):
    """公開した本文を brief-archive/brief-YYYYMMDD.md に保存する（brief_spec「BRIEF の保存」）。既存の違う内容は上書きしない。"""
    try:
        j = t.astimezone(JST)
        os.makedirs(ARCHIVE_DIR, exist_ok=True)
        with open(BRIEF, "rb") as f:
            data = f.read()
        base = os.path.join(ARCHIVE_DIR, "brief-" + j.strftime("%Y%m%d"))
        path = base + ".md"
        if os.path.exists(path):
            with open(path, "rb") as f:
                if f.read() == data:
                    print(f"ARCHIVE OK {path}（同じ内容が保存済み）")
                    return
            path = base + "-" + j.strftime("%H%M") + ".md"
            n = 2
            while os.path.exists(path):
                with open(path, "rb") as f:
                    if f.read() == data:
                        print(f"ARCHIVE OK {path}（同じ内容が保存済み）")
                        return
                path = base + "-" + j.strftime("%H%M") + f"-{n}.md"
                n += 1
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
        print(f"ARCHIVE OK {path}")
    except Exception as e:  # 保存の失敗で公開を失敗扱いにしない
        print(f"ARCHIVE FAILED {type(e).__name__}: {e}")


def cmd_publish(a):
    if not os.path.exists(BRIEF) or not open(BRIEF, encoding="utf-8").read().strip():
        print("PUBLISH FAILED: /workspace/fb-staging/brief.md がありません（先に本文を書いてください）")
        return 1
    rc = prepare_images()
    if rc:
        return rc
    t = now()
    meta = {"kind": a.kind, "writtenAt": t.strftime("%Y-%m-%dT%H:%M:%SZ"), "slot": None}
    with open(BRIEF + ".meta.json", "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False)
    last = ""
    for i in range(12):   # 15分ごとの自動更新がロックを持っている間は SKIP で返るので待って再試行（最大 約6分）
        r = subprocess.run([sys.executable, os.path.join(ROOT, "scripts", "auto_update.py")], capture_output=True, text=True, timeout=700)
        last = (r.stdout.strip().splitlines() or [""])[-1] if r.stdout.strip() else r.stderr.strip()[-200:]
        line = next((x for x in r.stdout.splitlines() if x.startswith("FLIGHT-BUDDY")), last)
        if "SKIP" in line:
            time.sleep(30)
            continue
        if "FLIGHT-BUDDY OK" in line and "changed=yes" in line and "pushed=yes" in line:
            args = argparse.Namespace(kind=a.kind)
            cmd_record(args)
            archive_brief(t)
            print("PUBLISH OK " + line[:300])
            return 0
        print("PUBLISH FAILED " + line[:300])
        return 1
    print("PUBLISH FAILED lock-busy " + last[:200])
    return 1



# ----------------------------------------------------------------------------- AW-113: 自動BRIEFの書き始め（wait-start）とパック＋LIVE の統合表示（wx-merged）
# 龍斗さん 2026-12-22 JST:
#   01:55「その日に乗務する最初の便の２時間半前にはアプリで見れるようにしたい。」
#   01:58「見たい時刻（初便STDの2時間半前）の45分前の更新が終わってから書き始める」
#   02:01 便なし・午後便の日「朝８時のTAFが取得でき次第。」／STDが15分刻みでない日「45分前の時刻より前で一番近い更新（07:10発なら03:45）を待つ」
#   02:02「更新中なら更新が終わった後に書き始めてね。」／LIVE の方が新しければ使う
#   02:04「08:30まで待って、届いた分で書く」
#   02:05「TAFが出ない山口宇部・神戸を除いた24空港の8時のTAFがそろったら書き始める」
#   02:06「合ってます」（2つの条件のうち早く満たされた方で書き始める）
import fcntl

PACK_DATA = os.environ.get("FB_PACK_DATA", "/workspace/flight-buddy/data")
WX_LIVE_FILE = os.environ.get("FB_WX_LIVE_FILE", "/workspace/fb-staging/wx-live.json")
SCHED_DIR = os.environ.get("FB_SCHED_DIR", "/workspace/fb-staging/auto-update-sched")
UPDATE_LOCK = os.environ.get("FB_UPDATE_LOCK", "/tmp/flight-buddy-auto-update.lock")
WAIT_LOCK = os.environ.get("FB_BRIEF_WAIT_LOCK", "/workspace/fb-staging/brief_wait_start.lock")

VIEW_LEAD_MIN = 150        # 見たい時刻 ＝ 初便 STD − 2時間30分
BEFORE_VIEW_MIN = 45       # 見たい時刻の 45 分前
PACK_SLOT_MIN = 15         # パック更新の枠 :00/:15/:30/:45
TAF_AIRPORTS = ["RJCC", "RJSS", "RJSN", "RJTT", "RJAA", "RJGG", "RJAH", "RJOM", "RJBB", "RJOO", "RJOA", "RJFF",
                "RJFR", "ROAH", "RJCH", "RJOT", "RJOK", "RJFS", "RJFU", "RJFT", "RJFO", "RJFM", "RJFK", "ROIG"]
TAF_FALLBACK = (8, 30)     # そろわない日は 08:30 に届いた分で書く
TAF_WINDOW_FROM = (7, 47)  # B の待ち受けは 08:00 の前のルーティン回（07:47）から
NEAR_MIN = 15              # A の枠の 15 分前からの回は待ち受ける
MAX_WAIT_MIN = 22          # 1回のルーティンが待つ上限
POLL_S = 30
CLAIM_MIN = 40             # GO を出したあと、ほかの回を止める時間（分）。書くのに16〜26分かかるので、書いている間は印が残る長さ。失敗したら release で外し、外せなければ40分で自動的に外れる
SLOT_GIVEUP_MIN = 15       # 枠の更新の記録が無いまま次の枠の時刻になっても更新が動いていなければ、その枠は終わったものとして扱う
SOURCE_RANK = {"SWIM": 3, "MetAir": 2, "AWC": 1, "OGIMET": 0}


def _read_json(path, default=None):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return default


def _iso(s):
    if not s or not isinstance(s, str):
        return None
    try:
        t = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def _from_raw_z(raw, ref):
    """js/wx-live.js fromRawZ と同じ：本文の DDHHMMZ を ref に近い日時にする。"""
    if not raw:
        return None
    m = re.search(r"\b(\d{2})(\d{2})(\d{2})Z\b", raw)
    if not m:
        return None
    day, hh, mm = int(m.group(1)), int(m.group(2)), int(m.group(3))
    ref = ref.astimezone(dt.timezone.utc)
    for back in (0, 1):
        y, mo = ref.year, ref.month - back
        if mo == 0:
            y, mo = y - 1, 12
        try:
            t = dt.datetime(y, mo, day, hh, mm, tzinfo=dt.timezone.utc)
        except ValueError:
            continue
        if t.day == day and t <= ref + dt.timedelta(hours=1):
            return t
    return None


def metar_time(m, ref):
    if not m:
        return None
    return _iso(m.get("obsTime")) or _from_raw_z(m.get("raw"), ref)


def taf_time(t, ref):
    if not t:
        return None
    return _iso(t.get("issueTime")) or _from_raw_z(t.get("raw"), ref)


def atis_time(a, ref):
    if not a:
        return None
    return _iso(a.get("time")) or _from_raw_z(a.get("text"), ref) or _iso(a.get("fetchedAt"))


def _rank(src):
    return SOURCE_RANK.get(src, 0)


def should_use_live(live_t, pack_t, live_src, pack_src):
    """js/wx-live.js shouldUseLive と同じ：LIVE の発出時刻が新しければ LIVE、同じなら取得元の優先（SWIM > MetAir > AWC）が高い方。"""
    if live_t is None:
        return False
    if pack_t is None:
        return True
    if live_t > pack_t:
        return True
    if live_t == pack_t:
        return _rank(live_src) > _rank(pack_src)
    return False


def latest_pack_dir():
    idx = _read_json(os.path.join(PACK_DATA, "index.json"), {}) or {}
    pid = idx.get("latest")
    if not pid:
        man = _read_json(os.path.join(PACK_DATA, "latest", "manifest.json"), {}) or {}
        pid = man.get("packId")
    if not pid:
        return None, None
    return pid, os.path.join(PACK_DATA, "packs", pid)


def merged_airports(ref=None, only=None):
    """空港ごとに、パックと LIVE のうち発出時刻が新しい METAR/SPECI・TAF・ATIS を選ぶ（アプリの wx-live.js mergeAirport と同じ比べ方）。"""
    ref = ref or now()
    pid, pdir = latest_pack_dir()
    live = _read_json(WX_LIVE_FILE, {}) or {}
    live_aps = live.get("airports") or {}
    pack_atis_fetched = None
    icaos = set()
    if pdir and os.path.isdir(os.path.join(pdir, "ap")):
        icaos |= {n[:-5] for n in os.listdir(os.path.join(pdir, "ap")) if n.endswith(".json")}
        pack_atis_fetched = (_read_json(os.path.join(pdir, "atis.json"), {}) or {}).get("fetchedAt")
    icaos |= set(live_aps)
    if only:
        icaos = {i for i in icaos if i in set(only)}
    out = {}
    for icao in sorted(icaos):
        ap = (_read_json(os.path.join(pdir, "ap", icao + ".json"), {}) or {}) if pdir else {}
        pack_wx = ap.get("wx") or {}
        live_ap = live_aps.get(icao) or {}
        pack_m = pack_wx.get("metar") or []
        live_m = live_ap.get("metar") or []
        pack_m_src = pack_wx.get("metarSource") or (pack_m[0].get("source") if pack_m else None)
        live_m_src = live_ap.get("metarSource") or (live_m[0].get("source") if live_m else None)
        use_live_m = bool(live_ap) and should_use_live(metar_time(live_m[0] if live_m else None, ref),
                                                       metar_time(pack_m[0] if pack_m else None, ref), live_m_src, pack_m_src)
        pack_t = pack_wx.get("taf") or None
        live_t = live_ap.get("taf") or None
        pack_t_src = pack_wx.get("tafSource") or (pack_t or {}).get("source")
        live_t_src = live_ap.get("tafSource") or (live_t or {}).get("source")
        use_live_t = bool(live_ap) and should_use_live(taf_time(live_t, ref), taf_time(pack_t, ref), live_t_src, pack_t_src)
        pack_a0 = ap.get("atis") if (ap.get("atis") or {}).get("text") else None
        pack_a = dict(pack_a0, fetchedAt=pack_atis_fetched) if pack_a0 else None
        live_a0 = live_ap.get("atis") if (live_ap.get("atis") or {}).get("text") else None
        live_a = dict(live_a0, fetchedAt=live_ap.get("atisFetchedAt") or live_a0.get("fetchedAt")) if live_a0 else None
        pf, lf = _iso((pack_a or {}).get("fetchedAt")), _iso((live_a or {}).get("fetchedAt"))
        pack_snap_newer = pf is not None and lf is not None and pf > lf
        la_t, pa_t = atis_time(live_a, ref), atis_time(pack_a, ref)
        live_atis_newer = la_t is not None and (pa_t is None or la_t > pa_t)
        use_live_a = bool(live_a) and not pack_snap_newer and live_atis_newer
        metar = live_m if use_live_m else pack_m
        taf = live_t if use_live_t else pack_t
        atis = live_a if use_live_a else pack_a
        mt = metar_time(metar[0] if metar else None, ref)
        tt = taf_time(taf, ref)
        at = atis_time(atis, ref)
        out[icao] = {
            "metar": metar,
            "metarFrom": ("LIVE" if use_live_m else "pack") if metar else None,
            "metarSource": (live_m_src if use_live_m else pack_m_src) if metar else None,
            "metarTime": mt.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if mt else None,
            "taf": taf,
            "tafFrom": ("LIVE" if use_live_t else "pack") if taf else None,
            "tafSource": (live_t_src if use_live_t else pack_t_src) if taf else None,
            "tafIssueTime": tt.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if tt else None,
            "atis": atis,
            "atisFrom": ("LIVE" if use_live_a else "pack") if atis else None,
            "atisTime": at.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if at else None,
        }
    return pid, live.get("generatedAt"), out


def cmd_wx_merged(a):
    pid, live_gen, data = merged_airports(only=a.icao or None)
    if a.text:
        print(f"# pack={pid} live={live_gen}")
        for icao, e in data.items():
            print(f"== {icao}")
            for m in e["metar"] or []:
                print(f"  [{e['metarFrom']}/{m.get('source') or e['metarSource']}] {m.get('raw')}")
            if e["taf"]:
                print(f"  [{e['tafFrom']}/{e['tafSource']} issue={e['tafIssueTime']}] {e['taf'].get('raw')}")
            if e["atis"]:
                print(f"  [ATIS {e['atisFrom']} time={e['atisTime']}] " + (e["atis"].get("text") or "").replace("\n", "\n    "))
        return 0
    print(json.dumps({"packId": pid, "liveGeneratedAt": live_gen, "airports": data}, ensure_ascii=False, indent=1))
    return 0


# ---- 条件 A（初便）
def flight_condition(t):
    """(slot, 説明) 。今日の duty_default.json に運航便が無ければ (None, 理由)。"""
    j = t.astimezone(JST)
    today = j.strftime("%Y-%m-%d")
    dd = _read_json(DUTY_DEFAULT)
    if not isinstance(dd, dict):
        return None, "duty_default.json が読めない → 8時TAFの条件だけ"
    if dd.get("date") != today:
        return None, f"duty_default.json が今日の分ではない（{dd.get('date')}）→ 8時TAFの条件だけ"
    firsts = []
    for f in dd.get("flights") or []:
        m = re.fullmatch(r"(\d{2}):(\d{2})", f.get("std") or "")
        if m:
            firsts.append((int(m.group(1)) * 60 + int(m.group(2)), f"{f.get('airline') or 'SFJ'}{f.get('flightNumber')}"))
    if not firsts:
        return None, "今日は運航便（FLT）なし → 8時TAFの条件だけ"
    mins, name = min(firsts)
    midnight = j.replace(hour=0, minute=0, second=0, microsecond=0)
    std = midnight + dt.timedelta(minutes=mins)
    view = std - dt.timedelta(minutes=VIEW_LEAD_MIN)
    limit = view - dt.timedelta(minutes=BEFORE_VIEW_MIN)
    slot = limit.replace(minute=limit.minute - limit.minute % PACK_SLOT_MIN, second=0, microsecond=0)
    why = (f"初便 {name} STD {std.strftime('%H:%M')} → 見たい時刻 {view.strftime('%d日 %H:%M') if view.date() != j.date() else view.strftime('%H:%M')}"
           f" → 待つ更新 {slot.strftime('%d日 %H:%M') if slot.date() != j.date() else slot.strftime('%H:%M')}")
    return slot, why


# ---- パック更新の状態
def _lock_held(path):
    try:
        f = open(path, "a")
    except OSError:
        return False
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fcntl.flock(f, fcntl.LOCK_UN)
        return False
    except BlockingIOError:
        return True
    finally:
        f.close()


def pack_runs():
    out = []
    d = os.path.join(SCHED_DIR, "runs")
    try:
        names = sorted(os.listdir(d))
    except OSError:
        return out
    for n in names[-40:]:
        if n.endswith(".json"):
            r = _read_json(os.path.join(d, n))
            if isinstance(r, dict):
                out.append(r)
    return out


def pack_running():
    """パック更新（auto_update.py）が動いているか。ロックが使われていれば動作中。スケジューラーの記録が running でも、ハートビートが3分以上古ければ止まっているとみなす。"""
    if _lock_held(UPDATE_LOCK):
        return True
    latest = _read_json(os.path.join(SCHED_DIR, "latest.json"), {}) or {}
    if latest.get("result") == "running" and not latest.get("endedAt"):
        hb = _read_json(os.path.join(SCHED_DIR, "heartbeat.json"), {}) or {}
        at = _iso(hb.get("at"))
        if at is not None and (dt.datetime.now(dt.timezone.utc) - at).total_seconds() < 180 and hb.get("state") != "stopped":
            return True
    return False


def slot_finished(slot, t):
    """枠 slot のパック更新が終わったか（と理由）。"""
    runs = pack_runs()
    ok_after = []
    for r in runs:
        sch, st, en = _iso(r.get("scheduledAt")), _iso(r.get("startedAt")), _iso(r.get("endedAt"))
        if sch == slot and en and r.get("result") != "SKIP":
            return True, f"{slot.astimezone(JST).strftime('%H:%M')}の更新は終了（{r.get('result')} {en.astimezone(JST).strftime('%H:%M:%S')}）"
        if st and en and st >= slot and r.get("result") == "OK":
            ok_after.append(en)
    if ok_after:
        return True, f"{slot.astimezone(JST).strftime('%H:%M')}以降に始まった更新が終了"
    if t >= slot + dt.timedelta(minutes=SLOT_GIVEUP_MIN) and not pack_running():
        return True, f"{slot.astimezone(JST).strftime('%H:%M')}の更新の記録が無いまま{SLOT_GIVEUP_MIN}分たった（更新は動いていない）"
    return False, f"{slot.astimezone(JST).strftime('%H:%M')}の更新の終了待ち"


# ---- 条件 B（8時のTAF）
def taf_cycle_start(t):
    """今日の 08:00 JST（＝23Z）の TAF とみなす発表時刻の下限＝07:45 JST（龍斗さん 2026-12-22 02:20 JST「7:45以降」）。"""
    j = t.astimezone(JST)
    return j.replace(hour=7, minute=45, second=0, microsecond=0)


def taf_status(t):
    start = taf_cycle_start(t)
    _, _, data = merged_airports(ref=t)
    have, missing = [], []
    for icao in TAF_AIRPORTS:
        e = data.get(icao) or {}
        tt = _iso(e.get("tafIssueTime"))
        (have if tt is not None and tt >= start else missing).append(icao)
    return have, missing


def skip_reason(t):
    j = t.astimezone(JST)
    st = load()
    midnight = j.replace(hour=0, minute=0, second=0, microsecond=0)
    three = midnight.replace(hour=DAY_START_H)
    lm, la = parse(st.get("lastManualAt")), parse(st.get("lastAutoAt"))
    if lm and lm >= three and lm <= j:
        return f"SKIP manual-done lastManual={jst(lm)}（今日 03:00 JST 以降に手動作成済み）"
    if la and la >= midnight and la <= j:
        return f"SKIP auto-done lastAuto={jst(la)}"
    claim = parse(st.get("autoGoAt"))
    if claim and claim >= midnight and claim <= j and (j - claim).total_seconds() < CLAIM_MIN * 60 \
            and not (la and la >= claim) and not (lm and lm >= claim):
        return f"SKIP claimed autoGoAt={jst(claim)}（先の回が GO を出して作成中。release で外れるか、{CLAIM_MIN}分たてば自動的に外れる）"
    return None


def evaluate(t):
    """今の状態。dict(go, reason, next_check, detail)。"""
    j = t.astimezone(JST)
    slot, a_why = flight_condition(t)
    fallback = j.replace(hour=TAF_FALLBACK[0], minute=TAF_FALLBACK[1], second=0, microsecond=0)
    a_met, a_state = False, a_why
    if slot is not None:
        if j < slot:
            a_state += "（まだ枠の時刻前）"
        else:
            fin, why = slot_finished(slot, j)
            a_met = fin
            a_state += f"（{why}）"
    have, missing = taf_status(t)
    if not missing:
        b_met, b_state = True, f"8時TAF 24空港そろった"
    elif j >= fallback:
        b_met, b_state = True, f"08:30 になったので届いた分で書く（8時TAF {len(have)}/24、未着 {' '.join(missing)}）"
    else:
        b_met, b_state = False, f"8時TAF {len(have)}/24（未着 {' '.join(missing)}）"
    detail = f"A: {a_state} / B: {b_state}"
    if a_met or b_met:
        if pack_running():
            return {"go": False, "near": True, "detail": detail + " / パック更新中 → 終了待ち"}
        reason = ("A " + a_why) if a_met else ("B " + b_state)
        if a_met and b_met:
            reason += " ＋ B " + b_state
        return {"go": True, "near": True, "reason": reason, "detail": detail}
    near = False
    if slot is not None and j >= slot - dt.timedelta(minutes=NEAR_MIN):
        near = True
    if j >= j.replace(hour=TAF_WINDOW_FROM[0], minute=TAF_WINDOW_FROM[1], second=0, microsecond=0):
        near = True
    return {"go": False, "near": near, "detail": detail}


def _claim(t):
    st = load()
    st["autoGoAt"] = jst(t)
    save(st)


def cmd_release(a):
    """今日の作成中の印（autoGoAt）を外す。失敗したときに呼び、次のルーティン回（約15分後）がやり直せるようにする。
    今日すでに公開済みなら何もしない。印が無くても何もしない。龍斗さん 2026-12-25 14:06 JST「それでいいよ！」。"""
    lockf = open(WAIT_LOCK, "a")
    fcntl.flock(lockf, fcntl.LOCK_EX)   # wait-start が印を書いている途中と重ならないように待つ
    try:
        j = now().astimezone(JST)
        st = load()
        midnight = j.replace(hour=0, minute=0, second=0, microsecond=0)
        three = midnight.replace(hour=DAY_START_H)
        lm, la = parse(st.get("lastManualAt")), parse(st.get("lastAutoAt"))
        if la and la >= midnight and la <= j:
            print(f"RELEASE kept auto-done lastAuto={jst(la)}（今日すでに自動を公開済み。印はそのまま）")
            return 0
        if lm and lm >= three and lm <= j:
            print(f"RELEASE kept manual-done lastManual={jst(lm)}（今日 03:00 JST 以降に手動を公開済み。印はそのまま）")
            return 0
        claim = parse(st.get("autoGoAt"))
        if claim and claim >= midnight and claim <= j:
            st.pop("autoGoAt", None)
            save(st)
            print(f"RELEASED autoGoAt={jst(claim)}（作成中の印を外した。次のルーティン回がやり直せる）")
            return 0
        print("RELEASE nothing（今日の作成中の印なし）")
        return 0
    finally:
        fcntl.flock(lockf, fcntl.LOCK_UN)
        lockf.close()


def cmd_wait_start(a):
    t0 = now()
    deadline = time.monotonic() + (a.max_wait if a.max_wait is not None else MAX_WAIT_MIN) * 60
    poll = a.poll if a.poll is not None else POLL_S

    def cur():
        # テスト用に FB_NOW を固定したときは、待った分だけ時計を進める
        return now() + (dt.timedelta(seconds=time.monotonic() - started) if os.environ.get("FB_NOW") else dt.timedelta(0))
    started = time.monotonic()
    lockf = open(WAIT_LOCK, "a")
    got = False
    waited_lock = False
    while True:
        try:
            fcntl.flock(lockf, fcntl.LOCK_EX | fcntl.LOCK_NB)
            got = True
            break
        except BlockingIOError:
            waited_lock = True
            if time.monotonic() >= deadline:
                print("NOT-YET busy（別の回が wait-start で待ち受け中）")
                return 10
            time.sleep(min(poll, 5))
    try:
        while True:
            t = cur()
            sk = skip_reason(t)
            if sk:
                print(sk)
                return 10
            ev = evaluate(t)
            j = t.astimezone(JST)
            if ev["go"]:
                _claim(t)
                w = int((t - t0).total_seconds())
                print(f"GO now={j.strftime('%H:%M:%S')} reason={ev['reason']} waited={w}s | {ev['detail']}")
                return 0
            if not ev["near"] and not waited_lock:
                print(f"NOT-YET now={j.strftime('%H:%M')} | {ev['detail']}")
                return 10
            if a.no_wait or time.monotonic() + poll > deadline:
                w = int((t - t0).total_seconds())
                print(f"NOT-YET now={j.strftime('%H:%M:%S')} waited={w}s | {ev['detail']}")
                return 10
            time.sleep(poll)
    finally:
        if got:
            fcntl.flock(lockf, fcntl.LOCK_UN)
        lockf.close()

def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    v = sub.add_parser("verify"); v.add_argument("file", nargs="?")
    sr = sub.add_parser("should-run-auto"); sr.add_argument("--explain", action="store_true")
    r = sub.add_parser("record"); r.add_argument("kind", choices=["manual", "auto"])
    p = sub.add_parser("publish"); p.add_argument("--kind", required=True, choices=["manual", "auto"])
    w = sub.add_parser("wait-start", help="自動BRIEFを書き始めてよいか（必要なら待って）判定する。GO=0 / SKIP・NOT-YET=10")
    w.add_argument("--max-wait", type=float, default=None, help="待つ上限（分）。既定 22")
    w.add_argument("--poll", type=float, default=None, help="確認の間隔（秒）。既定 30")
    w.add_argument("--no-wait", action="store_true", help="待たずに今の判定だけ返す")
    wm = sub.add_parser("wx-merged", help="空港ごとにパックと LIVE の新しい方の METAR/TAF/ATIS を出す")
    wm.add_argument("--icao", nargs="*", help="空港を絞る（例 RJTT RJFF）")
    wm.add_argument("--text", action="store_true", help="JSON ではなく読みやすい文章で出す")
    sub.add_parser("release", help="今日の作成中の印（autoGoAt）を外す。公開済み・印なしなら何もしない。終了コード 0")
    a = ap.parse_args()
    return {"verify": cmd_verify, "should-run-auto": cmd_should_run_auto, "record": cmd_record, "publish": cmd_publish, "wait-start": cmd_wait_start, "wx-merged": cmd_wx_merged, "release": cmd_release}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
