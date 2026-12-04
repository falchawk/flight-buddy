#!/usr/bin/env python3
"""WX タブ「気温の鉛直分布（逆転層）」用の予報モデル気温を取得する（Open-Meteo・無料公開 API・認証なし）。

  ・パックの全空港を、緯度・経度のカンマ区切りの一括リクエスト（3分割）で取る。
  ・変数は 34 個：2m / 80m / 180m の気温、1000・950・925・850・700・600・500・400・300・250・200hPa の気温とジオポテンシャル高度、
    2m と 1000・950・925・850・700・600・500・400hPa の露点温度
    （80m/180m の露点は Open-Meteo に無い。300・250・200hPa の露点は非常に乾燥していて、1日の消費を約8,000以下に抑えるため外した。200hPa は約39,500ft）。
    （Open-Meteo の消費は「変数が10個以下なら1地点1.0、それ以上は変数数÷10」。34変数＝1地点3.4、286空港で約972。上限は 1分600・1時間5,000・1日10,000）
  ・1分の上限に余裕を持たせるため、空港を3つに分けて 62 秒あけて取る（1分あたり約324）。
  ・取得は3時間おき（パックは15分ごとに作られるが、前回パックの inv が175分未満の空港はそれを引き継ぐ）。
    1日 8回 × 約972 ≒ 7,780/日（上限の約8割）。失敗したら前回の値を引き継ぎ（carriedOver）、30分あけて再試行する。
  ・保存先は空港別ファイル ap/<ICAO>.json の "inv"。系列は文字列（カンマ区切り）で持ってファイルを小さくする。
  ・逆転層の判定・描画は端末側（js/inversion.js）。ここは生の気温と高さだけを渡す。
"""
from __future__ import annotations

import datetime as dt
import gzip
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.open-meteo.com/v1/forecast"
LEVELS = (1000, 950, 925, 850, 700, 600, 500, 400, 300, 250, 200)
HOURS = 30                    # 現在の時刻から30時間分（3時間おき更新でも先24時間を必ず見せられる）
DUE_MIN = 175                 # 前回取得からこの分数たったら取り直す（3時間おき。パック作成の15分刻みの揺れを吸収）
RETRY_MIN = 30                # 失敗後の再試行間隔
UA = "FlightBuddyPackBuilder/1.0 (personal briefing tool)"
DEW_LEVELS = (1000, 950, 925, 850, 700, 600, 500, 400)
CHUNK_MAX = 100               # 1回のリクエストの最大地点数（286空港 → 96+96+94。34変数×100地点≒340 < 600）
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


def stale_ids(prev_inv, icaos, now=None):
    """今回取り直す空港。前回の取得から DUE_MIN 分以上たった空港と、前回パックに無い空港。
    直近 RETRY_MIN 分以内に取得を試みて失敗した空港（triedAt）は待つ。"""
    now = now or _utcnow()
    prev_inv = prev_inv or {}
    out = []
    for i in icaos:
        e = prev_inv.get(i)
        if not e or not e.get("s") or any(k not in e["s"] for k in KEYS):   # 露点や上層が無い旧形式のパックも取り直す
            out.append(i)
            continue
        tr = _parse(e.get("triedAt"))
        if tr and (now - tr).total_seconds() < RETRY_MIN * 60:
            continue
        f = _parse(e.get("fetchedAt"))
        if f is None or (now - f).total_seconds() >= DUE_MIN * 60:
            out.append(i)
    return out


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


def fetch(coords, elevations=None, only=None):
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
            out.update(_fetch_chunk(coords, part, elevations))
        except Exception as e:  # noqa: BLE001
            log(f"チャンク {k+1}/{n_chunks} 失敗: {type(e).__name__} {e}")
            failed += part
    return out, failed


def build(coords, prev_inv, elevations=None):
    """パック作成から呼ぶ。必ず {ICAO: entry} を返す（失敗しても前回分を引き継ぐ。例外は出さない）。"""
    prev_inv = prev_inv or {}
    now = _utcnow()
    res = {i: e for i, e in prev_inv.items() if i in coords}
    todo = stale_ids(prev_inv, list(coords), now)
    if not todo:
        return res
    try:
        new, failed = fetch(coords, elevations, only=todo)
        res.update(new)
        for i in set(todo) - set(new):   # 取れなかった空港は前回分（無ければ無し）。30分あけて再試行
            if prev_inv.get(i):
                res[i] = dict(prev_inv[i], carriedOver=True, triedAt=_iso(now))
        return res
    except Exception as e:  # noqa: BLE001
        log("取得失敗 → 前回分を引き継ぎ:", type(e).__name__, e)
        for i in todo:
            if prev_inv.get(i):
                res[i] = dict(prev_inv[i], carriedOver=True, triedAt=_iso(now))
        return res
