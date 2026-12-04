#!/usr/bin/env python3
"""WX タブ「気温の鉛直分布（逆転層）」用の予報モデル気温を取得する（Open-Meteo・無料公開 API・認証なし）。

  ・パックの全空港を1回の一括リクエスト（緯度・経度のカンマ区切り）で取る。
  ・変数は 13 個：2m / 80m / 180m の気温、1000・950・925・850・700hPa の気温とジオポテンシャル高度。
    （Open-Meteo の消費は「変数が10個以下なら1地点1.0、それ以上は変数数÷10」。13変数＝1地点1.3、286空港で約372。上限は 1分600・1時間5,000・1日10,000）
  ・取得は3時間おき（パックは15分ごとに作られるが、前回パックの inv が175分未満ならそれを引き継ぐ）。
    1日 8回 × 約372 ≒ 3,000/日。失敗したら前回の値を引き継ぎ（carriedOver）、30分あけて再試行する。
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
LEVELS = (1000, 950, 925, 850, 700)
HOURS = 30                    # 現在の時刻から30時間分（3時間おき更新でも先24時間を必ず見せられる）
DUE_MIN = 175                 # 前回取得からこの分数たったら取り直す（3時間おき。パック作成の15分刻みの揺れを吸収）
RETRY_MIN = 30                # 失敗後の再試行間隔
UA = "FlightBuddyPackBuilder/1.0 (personal briefing tool)"
VARS = ["temperature_2m", "temperature_80m", "temperature_180m"] \
    + [f"temperature_{p}hPa" for p in LEVELS] + [f"geopotential_height_{p}hPa" for p in LEVELS]
KEYS = ["t2", "t80", "t180"] + [f"p{p}" for p in LEVELS] + [f"z{p}" for p in LEVELS]   # VARS と同じ順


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


def is_due(prev_inv, icaos, now=None):
    """前回パックの inv（{ICAO: entry}）から、いま取り直すべきかを返す。"""
    now = now or _utcnow()
    prev_inv = prev_inv or {}
    newest, tried = None, None
    for i in icaos:
        e = prev_inv.get(i)
        if not e or not e.get("s"):
            return True if not _recent(prev_inv, now) else False   # 空港が欠けている。ただし直近に失敗していれば待つ
        f = _parse(e.get("fetchedAt"))
        if f and (newest is None or f < newest):
            newest = f          # 一番古い取得時刻で判断する
    if newest is None:
        return True
    if (now - newest).total_seconds() < DUE_MIN * 60:
        return False
    return not _recent(prev_inv, now)


def _recent(prev_inv, now):
    """直近 RETRY_MIN 分以内に取得を試みて失敗していれば True（再試行を待つ）。"""
    for e in prev_inv.values():
        t = _parse((e or {}).get("triedAt"))
        if t and (now - t).total_seconds() < RETRY_MIN * 60:
            return True
    return False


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


def fetch(coords, elevations=None, attempts=3):
    """coords: {ICAO: (lat, lon)}。戻り値: {ICAO: entry}。一括1リクエスト。失敗は例外。"""
    ids = [i for i, c in coords.items() if c and c[0] is not None and c[1] is not None]
    if not ids:
        return {}
    q = urllib.parse.urlencode({
        "latitude": ",".join(f"{coords[i][0]:.4f}" for i in ids),
        "longitude": ",".join(f"{coords[i][1]:.4f}" for i in ids),
        "hourly": ",".join(VARS), "forecast_hours": HOURS, "timezone": "UTC",
    }, safe=",")
    url = f"{API}?{q}"
    last = None
    for k in range(attempts):
        try:
            data, hdr = _get(url)
            break
        except urllib.error.HTTPError as e:
            last = e
            log(f"HTTP {e.code} ({k+1}/{attempts})")
            time.sleep(65 if e.code == 429 else 5 * (k + 1))
        except Exception as e:  # noqa: BLE001
            last = e
            log(f"取得失敗 ({k+1}/{attempts}): {type(e).__name__} {e}")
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


def build(coords, prev_inv, elevations=None):
    """パック作成から呼ぶ。必ず {ICAO: entry} を返す（失敗しても前回分を引き継ぐ。例外は出さない）。"""
    prev_inv = prev_inv or {}
    now = _utcnow()
    if not is_due(prev_inv, list(coords), now):
        return {i: e for i, e in prev_inv.items() if i in coords}
    try:
        new = fetch(coords, elevations)
        miss = [i for i in coords if i not in new and coords[i][0] is not None]
        for i in miss:      # この回で値が来なかった空港だけ前回分
            if prev_inv.get(i):
                new[i] = dict(prev_inv[i], carriedOver=True)
        return new
    except Exception as e:  # noqa: BLE001
        log("取得失敗 → 前回分を引き継ぎ:", type(e).__name__, e)
        return {i: dict(e0, carriedOver=True, triedAt=_iso(now)) for i, e0 in prev_inv.items() if i in coords}
