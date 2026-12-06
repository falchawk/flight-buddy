#!/usr/bin/env python3
"""人気巡航高度（ALT TREND）コレクター。

箱上の通常の Python プロセス。モデルや LLM は呼ばない。認証情報は使わない（無料・公開の ADS-B だけ）。
  ・約5分ごとに adsb.fi opendata（v3, 半径250NM）を数地点で取得（失敗した地点だけ adsb.lol にフォールバック。adsb.lol は無鍵だと1日500回なので上限を設ける）
  ・巡航中の機体（気圧高度 > 20,000ft、|VS| <= 500fpm、MCP 高度が分かれば現在高度と一致）だけを記録
  ・便名 → 経路は adsb.lol の公開データ（vrs-standing-data.adsb.lol の routes.csv / airports.csv）をローカルに保存して引く。
    位置・針路は、経路表の誤りを弾くための裏取り（目的地方位との差、位置の範囲、半円方向）にだけ使う
  ・回廊：KANTO-KYUSHU / KANTO-KINKI / JAPAN SEA。1便は同じ高度で1回だけ数える
  ・直近 1/2/3 時間の集計 JSON を書く（build_pack がパックに入れる）。観測は6時間保持
状態は FB_ALT_STATE（既定 /workspace/fb-alt-state）。dist/build/out/.cache などの名前は使わない。
使い方:
  python3 scripts/alt_trend.py --loop        # 常駐（5分ごと）
  python3 scripts/alt_trend.py --once        # 1回取得して集計
  python3 scripts/alt_trend.py --aggregate   # 集計だけ書き直す
  python3 scripts/alt_trend.py --status      # 動作中か・最終取得の時刻
  python3 scripts/alt_trend.py --ensure      # 動いていなければ起動（auto_update.py が15分ごとに呼ぶ）
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import fcntl
import gzip
import io
import json
import math
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE = os.environ.get("FB_ALT_STATE", "/workspace/fb-alt-state")
OBS_PATH = os.path.join(STATE, "obs.json")
OUT_PATH = os.environ.get("FB_ALT_TREND_FILE", os.path.join(STATE, "alt_trend.json"))
HB_PATH = os.path.join(STATE, "heartbeat.json")
PID_PATH = os.path.join(STATE, "collector.pid")
LOG_PATH = os.path.join(STATE, "collector.log")
LOCK_PATH = os.path.join(STATE, "collector.lock")
ROUTES_PATH = os.path.join(STATE, "routes_jp.json")
SCHEMA = "flight-buddy-alt-trend/1"

JST = dt.timezone(dt.timedelta(hours=9))
UTC = dt.timezone.utc
UA = "FlightBuddyAltTrend/1.0 (personal non-commercial cruise-altitude statistics; data from adsb.fi and adsb.lol)"

CYCLE_SECONDS = 300
KEEP_HOURS = 6
WINDOWS = (1, 2, 3)
POINT_GAP_SECONDS = 1.5          # adsb.fi は 1 リクエスト/秒まで
LOL_DAILY_BUDGET = 150           # adsb.lol（無鍵）は 500/日。フォールバック専用
ROUTES_REFRESH_HOURS = 24

# 取得地点（半径はどちらの API も上限 250NM）。東海道・瀬戸〜九州・日本海〜北陸・北海道西岸
POINTS = [
    ("tokaido", 35.0, 136.8, 250),
    ("seto", 34.2, 132.6, 250),
    ("japansea", 38.2, 138.2, 250),
    ("hokkaido", 42.5, 140.5, 250),
]

KANTO = {"RJTT", "RJAA", "RJAH"}
KINKI = {"RJOO", "RJBB", "RJBE", "RJBD"}


def is_kyushu(c): return c.startswith(("RJF", "RJD"))   # 九州側＝RJF*・RJD*（山口宇部・壱岐・対馬などを含む）。ROAH は含めない


def is_domestic(c): return c[:2] in ("RJ", "RO")


# 日本海の海域（北緯・東経。海岸線を結んだ多角形で、海上と海岸沿いだけを含む）
JAPAN_SEA_POLY = [(34.0, 129.0), (34.4, 131.4), (35.0, 132.0), (35.5, 132.7), (35.55, 134.2), (35.7, 135.2), (35.65, 136.0),
                  (36.3, 136.2), (37.3, 136.7), (37.5, 137.3), (37.2, 138.2), (37.9, 139.1), (38.9, 139.8), (39.9, 139.7),
                  (40.65, 139.9), (41.25, 140.3), (41.9, 140.1), (43.2, 140.4), (44.0, 141.5), (46.0, 141.5), (46.0, 129.0)]
# 経路表の裏取り用の位置の範囲（lat_min, lat_max, lon_min, lon_max）
BOX = {"kanto-kyushu": (30.0, 38.0, 128.5, 141.5), "kanto-kinki": (33.0, 37.8, 133.5, 141.5)}

CORRIDORS = ("kanto-kyushu", "kanto-kinki", "japan-sea")


def log(*a):
    line = f"{dt.datetime.now(JST).strftime('%Y-%m-%d %H:%M:%S')} " + " ".join(str(x) for x in a)
    try:
        os.makedirs(STATE, exist_ok=True)
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(line + "\n")
        if os.path.getsize(LOG_PATH) > 2_000_000:  # 古い半分を捨てる
            with open(LOG_PATH, encoding="utf-8") as f:
                rows = f.readlines()
            with open(LOG_PATH, "w", encoding="utf-8") as f:
                f.writelines(rows[len(rows) // 2:])
    except OSError:
        pass
    print(line, flush=True)


def iso(t): return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def jst_str(t): return t.astimezone(JST).strftime("%Y-%m-%d %H:%M JST")


def read_json(p, default=None):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json_atomic(p, obj):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, p)


# ---------------------------------------------------------------------------------------- 幾何
def in_poly(lat, lon, poly):
    inside = False
    n = len(poly)
    for i in range(n):
        y1, x1 = poly[i]
        y2, x2 = poly[(i + 1) % n]
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def bearing(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def angdiff(a, b):
    d = abs(a - b) % 360
    return 360 - d if d > 180 else d


def semicircle(trk):
    return "EB" if 0 <= trk < 180 else "WB"


# ---------------------------------------------------------------------------------------- 経路表（公開データをローカルに保存）
def http_get(url, timeout=40, retries=2):
    last = None
    for i in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, dict(r.headers), r.read()
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (429, 503):
                time.sleep(min(60, int(e.headers.get("Retry-After") or 10)))
                continue
            return e.code, dict(e.headers or {}), b""
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError(f"GET failed {url}: {type(last).__name__}")


def refresh_routes(force=False):
    """routes.csv.gz / airports.csv.gz（vrs-standing-data.adsb.lol）から日本関係だけ抜き出して保存。1日1回。失敗しても古い表を使う。"""
    cur = read_json(ROUTES_PATH)
    if cur and not force:
        age = time.time() - cur.get("fetchedEpoch", 0)
        if age < ROUTES_REFRESH_HOURS * 3600:
            return cur
    try:
        st, _, body = http_get("https://vrs-standing-data.adsb.lol/airports.csv.gz", 90)
        if st != 200:
            raise RuntimeError(f"airports http {st}")
        apt = {}
        for row in csv.DictReader(io.StringIO(gzip.decompress(body).decode("utf-8-sig"))):
            code = row.get("ICAO") or row.get("Code")
            if code and code[:2] in ("RJ", "RO"):
                try:
                    apt[code] = [round(float(row["Latitude"]), 4), round(float(row["Longitude"]), 4)]
                except (TypeError, ValueError):
                    pass
        st, _, body = http_get("https://vrs-standing-data.adsb.lol/routes.csv.gz", 120)
        if st != 200:
            raise RuntimeError(f"routes http {st}")
        routes = {}
        for row in csv.DictReader(io.StringIO(gzip.decompress(body).decode("utf-8-sig"))):
            codes = (row.get("AirportCodes") or "").split("-")
            if any(c[:2] in ("RJ", "RO") for c in codes):
                routes[row["Callsign"]] = row["AirportCodes"]
        if len(routes) < 2000 or len(apt) < 50:
            raise RuntimeError(f"routes table too small routes={len(routes)} airports={len(apt)}")
        out = {"fetchedAt": iso(dt.datetime.now(UTC)), "fetchedEpoch": time.time(),
               "source": "vrs-standing-data.adsb.lol (routes.csv, airports.csv)", "routes": routes, "airports": apt}
        write_json_atomic(ROUTES_PATH, out)
        log(f"routes refreshed routes={len(routes)} airports={len(apt)}")
        return out
    except Exception as e:  # noqa: BLE001
        log("routes refresh failed (using old table if any):", e)
        if cur:
            return cur
        raise


# ---------------------------------------------------------------------------------------- 分類
def classify(cs, lat, lon, trk, routes):
    """(corridor, direction, origin, dest) か、(None, reason, ...)。"""
    codes_s = routes["routes"].get(cs)
    if not codes_s:
        return None, "noroute", None, None
    codes = codes_s.split("-")
    if len(codes) != 2:
        return None, "multileg", None, None
    o, d = codes
    if not (is_domestic(o) and is_domestic(d)):
        return None, "international", o, d
    corr = None
    direction = None
    if (o in KANTO and is_kyushu(d)) or (d in KANTO and is_kyushu(o)):
        corr, direction = "kanto-kyushu", ("WB" if o in KANTO else "EB")
    elif (o in KANTO and d in KINKI) or (d in KANTO and o in KINKI):
        corr, direction = "kanto-kinki", ("WB" if o in KANTO else "EB")
    if corr:
        la0, la1, lo0, lo1 = BOX[corr]
        if not (la0 <= lat <= la1 and lo0 <= lon <= lo1):
            return None, "outside-box", o, d
        # 位置・針路の裏取り：機首方位が目的地方位と大きくずれる便は、この区間の巡航とは見なさない
        ap = routes["airports"]
        if d in ap and angdiff(trk, bearing(lat, lon, ap[d][0], ap[d][1])) > 100:
            return None, "track-vs-dest", o, d
        if semicircle(trk) != direction:
            return None, "dir-mismatch", o, d
        return corr, direction, o, d
    # JAPAN SEA：国内線で、巡航位置が日本海の海域（沿岸を含む）にあるもの。方向は針路の半円（000-179=EB, 180-359=WB）
    if in_poly(lat, lon, JAPAN_SEA_POLY):
        return "japan-sea", semicircle(trk), o, d
    return None, "other-route", o, d


# ---------------------------------------------------------------------------------------- 取得
def fetch_point(name, lat, lon, rad, state):
    """adsb.fi v3 → ダメなら adsb.lol（1日の上限内）。ac のリストを返す。"""
    urls = [("adsb.fi", f"https://opendata.adsb.fi/api/v3/lat/{lat}/lon/{lon}/dist/{rad}")]
    today = dt.datetime.now(UTC).strftime("%Y-%m-%d")
    lol = state.setdefault("lol", {})
    if lol.get("day") != today:
        lol["day"], lol["n"] = today, 0
    if lol["n"] < LOL_DAILY_BUDGET:
        urls.append(("adsb.lol", f"https://api.adsb.lol/v2/lat/{lat}/lon/{lon}/dist/{rad}"))
    last = None
    for src, url in urls:
        if src == "adsb.lol":
            lol["n"] += 1
        try:
            st, hdr, body = http_get(url, 25, retries=0)
            if st == 200:
                d = json.loads(body.decode("utf-8"))
                ac = d.get("ac") or d.get("aircraft") or []
                return src, ac
            last = f"{src} http {st}"
            if st == 429:
                time.sleep(min(30, int(hdr.get("Retry-After") or 5)))
        except Exception as e:  # noqa: BLE001
            last = f"{src} {type(e).__name__}"
    raise RuntimeError(last or "fetch failed")


def num(x):
    if x is None or isinstance(x, str):
        return None
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


CS_RE = re.compile(r"^[A-Z]{3}\d{1,4}[A-Z]{0,2}$")


def is_cruise(a):
    alt = num(a.get("alt_baro"))
    if alt is None or alt <= 20000:
        return None
    vr = num(a.get("baro_rate"))
    if vr is None:
        vr = num(a.get("geom_rate"))
    if vr is None or abs(vr) > 500:
        return None
    gs = num(a.get("gs"))
    if gs is None or gs < 200:
        return None
    sp = num(a.get("seen_pos"))
    if sp is not None and sp > 30:
        return None
    mcp = num(a.get("nav_altitude_mcp"))
    if mcp is not None and abs(mcp - alt) > 700:   # 上昇・降下の途中でたまたま水平に近い瞬間は除く
        return None
    if num(a.get("lat")) is None or num(a.get("lon")) is None or num(a.get("track")) is None:
        return None
    return alt, vr


def run_cycle(obs, state, routes):
    now = dt.datetime.now(UTC)
    t_epoch = int(now.timestamp())
    merged = {}
    srcs = set()
    fails = 0
    for i, (name, lat, lon, rad) in enumerate(POINTS):
        if i:
            time.sleep(POINT_GAP_SECONDS)
        try:
            src, ac = fetch_point(name, lat, lon, rad, state)
            srcs.add(src)
            for a in ac:
                h = (a.get("hex") or "").lower()
                if not h:
                    continue
                prev = merged.get(h)
                if prev is None or (num(a.get("seen_pos")) or 99) < (num(prev.get("seen_pos")) or 99):
                    merged[h] = a
        except Exception as e:  # noqa: BLE001
            fails += 1
            log(f"point {name} failed: {e}")
    if fails == len(POINTS):
        return False
    flights, other, assigned = obs.setdefault("flights", {}), obs.setdefault("other", {}), 0
    for h, a in merged.items():
        cs = (a.get("flight") or "").strip().upper()
        if not CS_RE.match(cs):
            continue
        c = is_cruise(a)
        if not c:
            continue
        alt, _ = c
        fl = int(round(alt / 1000.0)) * 10
        lat, lon, trk = num(a["lat"]), num(a["lon"]), num(a["track"])
        corr, direction, o, d = classify(cs, lat, lon, trk, routes)
        if not corr:
            k = f"{h}|{cs}"
            e = other.get(k)
            if e:
                e["t1"] = t_epoch
            else:
                other[k] = {"t0": t_epoch, "t1": t_epoch, "why": direction}
            continue
        k = f"{h}|{cs}|{o}-{d}|{fl}"
        e = flights.get(k)
        if e:
            e["t1"], e["n"] = t_epoch, e["n"] + 1
        else:
            flights[k] = {"t0": t_epoch, "t1": t_epoch, "n": 1, "c": corr, "d": direction, "cs": cs, "o": o, "dst": d, "fl": fl,
                          "ty": a.get("t")}
        assigned += 1
    cycles = obs.setdefault("cycles", [])
    cycles.append(t_epoch)
    cut = t_epoch - KEEP_HOURS * 3600
    obs["cycles"] = [x for x in cycles if x >= cut]
    obs["flights"] = {k: v for k, v in flights.items() if v["t1"] >= cut}
    obs["other"] = {k: v for k, v in other.items() if v["t1"] >= cut}
    obs.setdefault("firstCycle", t_epoch)
    obs["lastSources"] = sorted(srcs)
    log(f"cycle ok aircraft={len(merged)} assigned_obs={assigned} sources={','.join(sorted(srcs))} point_fails={fails}")
    return True


# ---------------------------------------------------------------------------------------- 集計
def aggregate(obs, routes, now=None):
    now = now or dt.datetime.now(UTC)
    ne = int(now.timestamp())
    cycles = obs.get("cycles", [])
    out = {"schema": SCHEMA, "generatedAt": iso(now), "generatedJst": jst_str(now),
           "source": "adsb.fi opendata (adsb.lol as fallback)",
           "routeSource": "adsb.lol public route table (vrs-standing-data)", "routesFetchedAt": (routes or {}).get("fetchedAt"),
           "cycleSeconds": CYCLE_SECONDS, "collectingSince": iso(dt.datetime.fromtimestamp(obs["firstCycle"], UTC)) if obs.get("firstCycle") else None,
           "lastSnapshotAt": iso(dt.datetime.fromtimestamp(cycles[-1], UTC)) if cycles else None,
           "rule": "cruise = pressure altitude above FL200, |VS| <= 500 fpm, GS >= 200 kt, selected altitude within 700 ft when reported; FL = nearest 1000 ft; level at the same FL for 4+ min (2+ snapshots); one flight counted once per FL",
           "directionRule": "KANTO corridors: from route (Kanto to west = WB). JAPAN SEA: track 000-179 = EB, 180-359 = WB",
           "windows": {}}
    for h in WINDOWS:
        start = ne - h * 3600
        cyc = [c for c in cycles if c >= start]
        covered = 0
        if cyc:
            covered = min(h * 60, round((ne - cyc[0]) / 60 + CYCLE_SECONDS / 60 / 2))
        w = {"hours": h, "start": iso(dt.datetime.fromtimestamp(start, UTC)), "end": iso(now),
             "startJst": jst_str(dt.datetime.fromtimestamp(start, UTC)), "endJst": jst_str(now),
             "snapshots": len(cyc), "expectedSnapshots": h * 3600 // CYCLE_SECONDS, "coveredMinutes": covered, "corridors": {}}
        for c in CORRIDORS:
            w["corridors"][c] = {"WB": {"flights": 0, "fl": {}, "ac": {}}, "EB": {"flights": 0, "fl": {}, "ac": {}}}
        seen_flights = {}
        for k, e in obs.get("flights", {}).items():
            if e["t1"] < start or e["t1"] - e["t0"] < 240:   # 同じ高度で4分以上続けて見えた（約5分間隔の2回以上）見えたものだけ巡航と数える（離陸直後の一時的な高度制限などを除く）
                continue
            slot = w["corridors"][e["c"]][e["d"]]
            fl = str(e["fl"])
            slot["fl"][fl] = slot["fl"].get(fl, 0) + 1
            # タップで便名を出すための明細: [便名, 出発, 到着, 同じ高度で見えた最初の時刻, 最後の時刻（epoch秒）]。fl の件数と同じ数だけ入る
            slot["ac"].setdefault(fl, []).append([e.get("cs") or k.split("|")[1], e.get("o"), e.get("dst"), e["t0"], e["t1"]])
            seen_flights.setdefault((e["c"], e["d"]), set()).add(k.rsplit("|", 1)[0])
        for (c, d), s in seen_flights.items():
            w["corridors"][c][d]["flights"] = len(s)
        for cw in w["corridors"].values():
            for slot in cw.values():
                for lst in slot["ac"].values():
                    lst.sort(key=lambda x: (-x[4], x[0]))
        w["otherCruiseFlights"] = sum(1 for e in obs.get("other", {}).values() if e["t1"] >= start)
        out["windows"][f"{h}h"] = w
    return out


# ---------------------------------------------------------------------------------------- 実行・常駐
def load_obs():
    return read_json(OBS_PATH, {}) or {}


def once():
    routes = refresh_routes()
    obs = load_obs()
    state = obs.setdefault("state", {})
    ok = run_cycle(obs, state, routes)
    write_json_atomic(OBS_PATH, obs)
    write_json_atomic(OUT_PATH, aggregate(obs, routes))
    write_json_atomic(HB_PATH, {"at": iso(dt.datetime.now(UTC)), "epoch": time.time(), "ok": ok, "pid": os.getpid()})
    return ok


def loop():
    os.makedirs(STATE, exist_ok=True)
    lock = open(LOCK_PATH, "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("collector already running")
        return
    with open(PID_PATH, "w") as f:
        f.write(str(os.getpid()))
    log(f"collector start pid={os.getpid()} state={STATE}")
    fails = 0
    while True:
        t0 = time.time()
        try:
            ok = once()
        except Exception as e:  # noqa: BLE001
            ok = False
            log("cycle error:", type(e).__name__, e)
        fails = 0 if ok else fails + 1
        wait = CYCLE_SECONDS if ok else min(CYCLE_SECONDS * (2 ** fails), 1800)   # 失敗時は指数バックオフ（最大30分）
        time.sleep(max(15, wait - (time.time() - t0)))


def status():
    hb = read_json(HB_PATH, {}) or {}
    alive = False
    try:
        pid = int(open(PID_PATH).read().strip())
        os.kill(pid, 0)
        alive = True
    except (OSError, ValueError):
        pid = None
    age = time.time() - hb.get("epoch", 0) if hb else None
    return {"alive": alive, "pid": pid, "heartbeatAgeSec": None if age is None else round(age), "lastOk": hb.get("ok")}


def ensure_running():
    """動いていない（またはハートビートが20分以上止まっている）なら起動する。auto_update.py から呼ぶ。"""
    s = status()
    if s["alive"] and s["heartbeatAgeSec"] is not None and s["heartbeatAgeSec"] < 1200:
        return "running"
    if s["alive"] and s["pid"]:
        try:
            os.kill(s["pid"], 15)
            time.sleep(1)
        except OSError:
            pass
    os.makedirs(STATE, exist_ok=True)
    subprocess.Popen([sys.executable, os.path.abspath(__file__), "--loop"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     stdin=subprocess.DEVNULL, start_new_session=True, cwd=ROOT)
    return "started"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--loop", action="store_true")
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--aggregate", action="store_true")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--ensure", action="store_true")
    a = ap.parse_args()
    if a.loop:
        loop()
    elif a.once:
        print("ok" if once() else "failed")
    elif a.aggregate:
        routes = read_json(ROUTES_PATH, {}) or {}
        write_json_atomic(OUT_PATH, aggregate(load_obs(), routes))
        print(OUT_PATH)
    elif a.status:
        print(json.dumps(status()))
    elif a.ensure:
        print(ensure_running())
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
