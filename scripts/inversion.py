#!/usr/bin/env python3
"""WX タブ「気温の鉛直分布（逆転層）」用の予報モデル気温を取得する（Open-Meteo・無料公開 API・認証なし）。

  ・パックの全空港を、緯度・経度のカンマ区切りの一括リクエスト（3分割）で取る。
  ・変数は 43 個：2m / 80m / 180m の気温、1000・975・950・925・900・850・800・700・600・500・400・300・250・200hPa の気温とジオポテンシャル高度、
    2m と 1000・975・950・925・900・850・800・700・600・500・400hPa の露点温度
    （80m/180m の露点は Open-Meteo に無い。300・250・200hPa の露点は非常に乾燥していて、かつ MSM 上層に相対湿度が無い。200hPa は約39,500ft）。
    （Open-Meteo の消費は「変数が10個以下なら1地点1.0、それ以上は変数数÷10」。43変数＝1地点4.3、286空港で約1,230。上限は 1分600・1時間5,000・1日10,000）
  ・1分の上限に余裕を持たせるため、空港を3つに分けて 62 秒あけて取る（1分あたり約413）。
  ・取得は JST の 00・04・08・12・16・20 時ちょうど以降、最初のパック作成で行う（4時間等間隔。時刻がずれない）。
    1日 6回 × 約1,230 ≒ 7,380/日。失敗したら前回の値を引き継ぎ（carriedOver）、同じ枠の中で 30 分あけて1回だけ再試行する。
    再試行を含めても JST 1日あたり最大おおよそ 8 回分（約9,840）までとし、1日10,000 を超えないようにする。
  ・保存先は空港別ファイル ap/<ICAO>.json の "inv"。系列は文字列（カンマ区切り）で持ってファイルを小さくする。
  ・逆転層の判定・描画は端末側（js/inversion.js）。ここは生の気温と高さだけを渡す。
"""
from __future__ import annotations

import datetime as dt
import gzip
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.open-meteo.com/v1/forecast"
LEVELS = (1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200)
HOURS = 30                    # 現在の時刻から30時間分（4時間おき更新でも先24時間を必ず見せられる）
RETRY_MIN = 30                # 失敗後、同じ枠の中で再試行するまでの待ち（分）
JST = dt.timezone(dt.timedelta(hours=9))
SLOT_HOURS = (0, 4, 8, 12, 16, 20)   # JST。この時刻以降の最初のパック作成で取る（4時間等間隔）
MAX_TRIES_PER_SLOT = 2        # 予定の1回 ＋ 30分後の再試行1回
MAX_CYCLES_PER_DAY = 8        # 予定6回 ＋ 再試行の余裕2回。286×8×4.3 ≒ 9,838 < 10,000
UA = "FlightBuddyPackBuilder/1.0 (personal briefing tool)"
DEW_LEVELS = (1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400)
CHUNK_MAX = 100               # 1回のリクエストの最大地点数（286空港 → 96+96+94。43変数×100地点≒430 < 600）
CHUNK_PAUSE_S = 62            # 分割したリクエストの間隔（1分の上限は 600）
VARS = ["temperature_2m", "temperature_80m", "temperature_180m"] \
    + [f"temperature_{p}hPa" for p in LEVELS] + [f"geopotential_height_{p}hPa" for p in LEVELS] \
    + ["dew_point_2m"] + [f"dew_point_{p}hPa" for p in DEW_LEVELS]
KEYS = ["t2", "t80", "t180"] + [f"p{p}" for p in LEVELS] + [f"z{p}" for p in LEVELS] \
    + ["d2"] + [f"d{p}" for p in DEW_LEVELS]   # VARS と同じ順


def log(*a):
    print("[inversion]", *a, file=sys.stderr)


def _utcnow():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def _iso(t):
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse(s):
    try:
        return dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except Exception:  # noqa: BLE001
        return None


def slot_start(now=None):
    """いま含まれる4時間枠の開始時刻（aware、UTC）。JST の 00/04/08/12/16/20 時。"""
    now = now or _utcnow()
    j = now.astimezone(JST)
    h = max(hh for hh in SLOT_HOURS if hh <= j.hour)
    return j.replace(hour=h, minute=0, second=0, microsecond=0).astimezone(dt.timezone.utc)


def _jst_day(now):
    return now.astimezone(JST).date().isoformat()


def day_fetch_count(prev_inv, icaos, now=None):
    """JST 本日、すでに Open-Meteo へ取りに行った空港回数（成功・失敗どちらも）。"""
    now = now or _utcnow()
    day = _jst_day(now)
    n = 0
    for i in icaos:
        e = (prev_inv or {}).get(i) or {}
        if e.get("fetchDay") == day:
            n += int(e.get("dayFetches") or 0)
    return n


def stale_ids(prev_inv, icaos, now=None):
    """今回取り直す空港。JST の 4 時間枠（00/04/08/12/16/20 時）にまだ成功していない空港と、
    前回パックに無い・系列が足りない空港。同じ枠での失敗は RETRY_MIN 分あけて1回だけ再試行する。
    再試行は JST 1日の取得回数が MAX_CYCLES_PER_DAY 回分を超えない範囲に限る（予定の取得は除く）。"""
    now = now or _utcnow()
    prev_inv = prev_inv or {}
    slot = slot_start(now)
    cap = max(1, len(icaos)) * MAX_CYCLES_PER_DAY
    used = day_fetch_count(prev_inv, icaos, now)
    must, retry = [], []
    for i in icaos:
        e = prev_inv.get(i)
        if not e or not e.get("s") or any(k not in e["s"] for k in KEYS):   # 露点や下層・上層が無い旧形式のパックも取り直す
            must.append(i)
            continue
        f = _parse(e.get("fetchedAt"))
        if f is not None and f >= slot:
            continue
        tr = _parse(e.get("triedAt"))
        if tr is not None and tr >= slot:
            tries = int(e.get("tries") or 1)
            if tries >= MAX_TRIES_PER_SLOT:
                continue
            if (now - tr).total_seconds() < RETRY_MIN * 60:
                continue
            retry.append(i)
        else:
            must.append(i)
    room = cap - used - len(must)
    if room <= 0:
        return must
    return must + retry[:room]


def _attempt_stamp(old, now, slot, new=None):
    """取得の試行を記録する。new があれば成功分、無ければ前回分の引き継ぎ（失敗）。"""
    day = _jst_day(now)
    src = old or {}
    prev_n = int(src.get("dayFetches") or 0) if src.get("fetchDay") == day else 0
    if new is not None:
        out = dict(new)
        out.pop("carriedOver", None)
        out.pop("triedAt", None)
        out.pop("tries", None)
    else:
        tr = _parse(src.get("triedAt"))
        out = dict(src)
        out["carriedOver"] = True
        out["triedAt"] = _iso(now)
        out["tries"] = (int(src.get("tries") or 1) + 1) if (tr is not None and tr >= slot) else 1
    out["fetchDay"] = day
    out["dayFetches"] = prev_n + 1
    return out


CACHE_KEEP_S = 2 * 86400     # 取れた分の控え（cache_path）を残す期間
_cache_lock = threading.Lock()


def load_cache(path):
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def save_cache(path, entries):
    """取れた地点をすぐ控えに書く。この回が時間上限などで途中で終わっても、次の回はこの控えを使い、Open-Meteo に取り直さない。"""
    if not path or not entries:
        return
    with _cache_lock:
        cur = load_cache(path)
        cur.update(entries)
        cutoff = _utcnow() - dt.timedelta(seconds=CACHE_KEEP_S)
        cur = {i: e for i, e in cur.items() if isinstance(e, dict) and (_parse(e.get("fetchedAt")) or cutoff) > cutoff}
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        tmp = f"{path}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cur, f)
        os.replace(tmp, path)


def apply_cache(prev_inv, coords, path):
    """控えにある、前回パックより新しい取得結果を前回分として使う（取得回数の記録も付ける）。戻り値: (新しい prev_inv, 使った地点数)。"""
    out = dict(prev_inv or {})
    n = 0
    for i, e in load_cache(path).items():
        if i not in coords or not isinstance(e, dict) or not e.get("s"):
            continue
        f = _parse(e.get("fetchedAt"))
        old = out.get(i) or None
        of = _parse((old or {}).get("fetchedAt"))
        if f is not None and (of is None or f > of):
            out[i] = _attempt_stamp(old, f, slot_start(f), e)
            n += 1
    return out, n


def is_due(prev_inv, icaos, now=None):
    return bool(stale_ids(prev_inv, icaos, now))


def _get(url, timeout=90):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        b = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            b = gzip.decompress(b)
        return json.loads(b), {k.lower(): v for k, v in r.headers.items() if "ratelimit" in k.lower()}


def _fmt(v, nd):
    if v is None:
        return ""
    return f"{v:.{nd}f}" if nd else str(int(round(v)))


def _fetch_chunk(coords, ids, elevations):
    q = urllib.parse.urlencode({
        "latitude": ",".join(f"{coords[i][0]:.4f}" for i in ids),
        "longitude": ",".join(f"{coords[i][1]:.4f}" for i in ids),
        "hourly": ",".join(VARS), "forecast_hours": HOURS, "timezone": "UTC",
    }, safe=",")
    url = f"{API}?{q}"
    last = None
    for k in range(3):
        try:
            data, hdr = _get(url)
            break
        except urllib.error.HTTPError as e:
            last = e
            log(f"HTTP {e.code} ({k+1}/3)")
            time.sleep(65 if e.code == 429 else 5 * (k + 1))
        except Exception as e:  # noqa: BLE001
            last = e
            log(f"取得失敗 ({k+1}/3): {type(e).__name__} {e}")
            time.sleep(5 * (k + 1))
    else:
        raise RuntimeError(f"Open-Meteo 取得失敗: {last}")
    if isinstance(data, dict):
        data = [data]
    if len(data) != len(ids):
        raise RuntimeError(f"Open-Meteo の応答の地点数が合いません: {len(data)} != {len(ids)}")
    log(f"取得 {len(ids)}地点 cost={hdr.get('x-ratelimit-cost')} remaining={hdr.get('x-ratelimit-remaining')}")
    now = _iso(_utcnow())
    out = {}
    for icao, loc in zip(ids, data):
        h = loc.get("hourly") or {}
        times = h.get("time") or []
        if not times:
            continue
        s = {}
        for key, var in zip(KEYS, VARS):
            arr = h.get(var) or []
            s[key] = ",".join(_fmt(v, 0 if key.startswith("z") else 1) for v in arr)
        elev = (elevations or {}).get(icao)
        if elev is None:
            elev = loc.get("elevation")
        out[icao] = {"t0": times[0] + "Z", "n": len(times), "elev": None if elev is None else round(float(elev)),
                     "modelElev": None if loc.get("elevation") is None else round(float(loc["elevation"])),
                     "s": s, "fetchedAt": now}
    return out


def fetch(coords, elevations=None, only=None, cache_path=None):
    """coords: {ICAO: (lat, lon)}。only があればその空港だけ。空港を CHUNK_MAX 以下に分けて CHUNK_PAUSE_S 秒あけて取る。
    戻り値: ({ICAO: entry}, [取れなかった空港])。"""
    ids = [i for i in (only if only is not None else coords) if coords.get(i) and coords[i][0] is not None and coords[i][1] is not None]
    if not ids:
        return {}, []
    n_chunks = -(-len(ids) // CHUNK_MAX)
    size = -(-len(ids) // n_chunks)
    out, failed = {}, []
    for k in range(n_chunks):
        part = ids[k * size:(k + 1) * size]
        if k:
            time.sleep(CHUNK_PAUSE_S)
        try:
            got = _fetch_chunk(coords, part, elevations)
            out.update(got)
            try:
                save_cache(cache_path, got)
            except Exception as e:  # noqa: BLE001
                log(f"控えの書き込み失敗: {type(e).__name__}")
        except Exception as e:  # noqa: BLE001
            log(f"チャンク {k+1}/{n_chunks} 失敗: {type(e).__name__} {e}")
            failed += part
    return out, failed


def build(coords, prev_inv, elevations=None, cache_path=None):
    """パック作成から呼ぶ。必ず {ICAO: entry} を返す（失敗しても前回分を引き継ぐ。例外は出さない）。
    cache_path があれば、取れた分をすぐそこに控え、前の回が控えた（パックに入らなかった）分は取り直さずに使う。"""
    prev_inv = prev_inv or {}
    if cache_path:
        try:
            prev_inv, n_c = apply_cache(prev_inv, coords, cache_path)
            if n_c:
                log(f"前の回で取れていた {n_c}地点を使用（取り直さない）")
        except Exception as e:  # noqa: BLE001
            log(f"控えの読み込み失敗: {type(e).__name__}")
    now = _utcnow()
    slot = slot_start(now)
    res = {i: e for i, e in prev_inv.items() if i in coords}
    todo = stale_ids(prev_inv, list(coords), now)
    if not todo:
        return res
    try:
        new, failed = fetch(coords, elevations, only=todo, cache_path=cache_path)
        for i in todo:
            if i in new:
                res[i] = _attempt_stamp(prev_inv.get(i), now, slot, new[i])
            elif prev_inv.get(i):   # 取れなかった空港は前回分（無ければ無し）。同じ枠で30分あけて1回再試行
                res[i] = _attempt_stamp(prev_inv[i], now, slot, None)
        return res
    except Exception as e:  # noqa: BLE001
        log("取得失敗 → 前回分を引き継ぎ:", type(e).__name__, e)
        for i in todo:
            if prev_inv.get(i):
                res[i] = _attempt_stamp(prev_inv[i], now, slot, None)
        return res
