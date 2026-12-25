#!/usr/bin/env python3
"""近リアルタイム気象ポラー（ATIS / METAR / METAR AUTO / SPECI / TAF）。

2026-12-22 01:12 JST 承認のスケジュール:
  ATIS ＝ SWIM（f2atrq の1リクエストで全対応空港）。毎時 02・32 分（JST）の2回、1枠につき多くても1回（120秒ルール維持）。
  METAR/METAR AUTO/SPECI・TAF ＝ 毎時 05・35 分（JST）の2回に SWIM 空港プロファイル → MetAir → AWC の優先順で取得し、
                                  その間は AWC のみ約2分ごとにポーリングする。
  SWIM への問い合わせはすべて swim ロックの中（待たずに見送る）で行い、fetchers/swim/lib/swimGuard.js の安全装置
  （profileBreaker・空港ごとの6時間停止・ログイン遮断・サービス遮断・メンテ停止・26空港優先順）をすべて適用する。
箱上の通常の Python + Node プロセス。モデルや LLM は呼ばない（Grok Bot の使用量も使わない）。
対象は国内の全空港（pack の japan_all の RJ**/RO**。路線や既定空港では絞らない）。
認証情報（SWIM / MetAir / Cloudflare）は環境変数または 600 の env ファイルのみ。ログ・リポジトリ・JSON 本文に出さない。
"""
from __future__ import annotations

import argparse
import datetime as dt
import fcntl
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import build_pack  # noqa: E402
import flightcat  # noqa: E402
import metair_wx  # noqa: E402
import swim_lock  # noqa: E402
import swim_staging  # noqa: E402

UTC = dt.timezone.utc
JST = dt.timezone(dt.timedelta(hours=9))
DEFAULT_ATIS_SLOT_MINUTES = (2, 32)
DEFAULT_WX_SLOT_MINUTES = (5, 35)
SOURCE_RANK = {"SWIM": 3, "MetAir": 2, "AWC": 1, "OGIMET": 0}
CFG_PATH = os.path.join(ROOT, "config", "wx_relay.json")
SWIM_RUNNER = os.path.join(ROOT, "fetchers", "swim", "run.js")
OUT_DEFAULT = os.environ.get("FB_WX_LIVE_FILE", "/workspace/fb-staging/wx-live.json")
STAGING = os.environ.get("FB_WX_LIVE_SWIM_DIR", "/workspace/fb-staging/wx-live-swim")
CURSOR_PATH = os.environ.get("FB_WX_LIVE_CURSOR", "/workspace/fb-staging/wx-live-cursor.json")
KV_STATE_PATH = os.environ.get("FB_WX_LIVE_KV_STATE", "/workspace/fb-staging/wx-live-kv-state.json")
TIMING_LOG_PATH = os.environ.get("FB_WX_LIVE_TIMING_LOG", "/workspace/fb-staging/wx-live-slot-timing.jsonl")
LOCK = os.environ.get("FB_WX_LIVE_LOCK", "/tmp/flight-buddy-wx-live.lock")
SCHEMA = "flight-buddy-wx-live/1"
UA = "FlightBuddyWxLive/1.0 (+https://falchawk.github.io/flight-buddy/)"


def log(*a):
    print("[wx_live]", *a, file=sys.stderr, flush=True)


def now_utc():
    return dt.datetime.now(UTC)


def iso(t):
    if t is None:
        return None
    if isinstance(t, str):
        return t
    return t.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_cfg(path=CFG_PATH):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _uniq(seq):
    seen, out = set(), []
    for x in seq:
        if x and x not in seen:
            seen.add(x)
            out.append(x)
    return out


def atis_supported_icaos():
    """SWIM が ATIS を返す空港。出典は fetchers/swim/swim.js の ATIS_SUPPORTED_ICAO のみ。"""
    path = os.path.join(ROOT, "fetchers", "swim", "swim.js")
    with open(path, encoding="utf-8") as f:
        text = f.read()
    m = re.search(r"ATIS_SUPPORTED_ICAO\s*=\s*new Set\(\s*\[([^\]]+)\]", text)
    if not m:
        raise RuntimeError("ATIS_SUPPORTED_ICAO を swim.js から読めない")
    return _uniq(re.findall(r"['\"]([A-Z]{4})['\"]", m.group(1)))


def profile_airports():
    """SWIM 国内プロファイル対象＝japan_all の RJ**/RO** すべて。路線では絞らない。"""
    pack_cfg = build_pack.read_json(os.path.join(ROOT, "config", "pack_config.json"), {}) or {}
    return _uniq(x.upper() for x in build_pack.swim_targets(pack_cfg))


def poll_seconds(cfg):
    return int((cfg or {}).get("pollSeconds") or 120)


def atis_min_seconds(cfg):
    """SWIM ATIS（1リクエストで全対応空港）の最短間隔。2026-11-24 のご指示で 120 秒より短くしない。"""
    v = (cfg or {}).get("atisMinSeconds")
    return max(120, int(v if v is not None else 120))



def atis_slot_minutes(cfg):
    """SWIM ATIS を問い合わせてよい毎時の分（JST）。既定は 02・32 分（2026-12-22 01:12 JST のご指示）。"""
    v = (cfg or {}).get("atisSlotMinutesJst")
    if v is None:
        return DEFAULT_ATIS_SLOT_MINUTES
    return tuple(sorted({int(x) for x in v if 0 <= int(x) <= 59}))


def wx_slot_minutes(cfg):
    """SWIM 空港プロファイル＋MetAir を問い合わせてよい毎時の分（JST）。既定は 05・35 分（2026-12-22 01:12 JST のご指示）。"""
    v = (cfg or {}).get("wxSlotMinutesJst")
    if v is None:
        return DEFAULT_WX_SLOT_MINUTES
    return tuple(sorted({int(x) for x in v if 0 <= int(x) <= 59}))


ATIS_WINDOW_MINUTES = 2      # 枠の始まりから2分間（:02:00〜:03:59 / :32:00〜:33:59）
ATIS_SHORT_WAKE_SECONDS = 5   # :02〜:03 付近で実際の時計を確かめる短い起き方


def atis_slot(now, cfg=None):
    """now が ATIS を取りに行ける時間（JST、枠の始まりから :03/:33 の終わりまで）の中なら、
    その枠の名前（例 '2026-12-22T01:02'）。外なら None。
    2026-12-25 14:37 JST 承認「案3：取れる時間を:03まで広げ、すぐ書いてアプリも早く読む（おすすめ）」で、
    枠の分（:02/:32）だけから、その次の分の終わり（:03:59/:33:59）まで広げた。"""
    j = now.astimezone(JST)
    base = j.replace(second=0, microsecond=0)
    for m in atis_slot_minutes(cfg):
        start = base.replace(minute=m)
        if start <= j < start + dt.timedelta(minutes=ATIS_WINDOW_MINUTES):
            return start.strftime("%Y-%m-%dT%H:%M")
    return None


def atis_window_end(slot):
    """枠の名前（JST 'YYYY-MM-DDTHH:MM'）の、取りに行ける時間の終わり（UTC）。"""
    c = dt.datetime.strptime(slot, "%Y-%m-%dT%H:%M").replace(tzinfo=JST)
    return (c + dt.timedelta(minutes=ATIS_WINDOW_MINUTES)).astimezone(UTC)


def half_hour_end(now):
    """now が入っている30分（毎時 00〜29 分／30〜59 分）の終わり（UTC）。"""
    j = now.astimezone(JST)
    half = j.replace(minute=0 if j.minute < 30 else 30, second=0, microsecond=0)
    return (half + dt.timedelta(minutes=30)).astimezone(UTC)


def atis_catchup_slot(now, state, cfg=None):
    """起きたとき、now と同じ30分の中で始まりが過ぎた ATIS の枠のうち、まだ行っていないもの（lastAtisSlot）を返す。
    眠っている間に枠を過ぎた場合も取り返す（2026-12-25 14:37 JST 承認の案3）。前の30分の枠はさかのぼらない。
    起動直後も同じ（同じ30分の中だけ）。"""
    j = now.astimezone(JST)
    half = j.replace(minute=0 if j.minute < 30 else 30, second=0, microsecond=0)
    best = None
    for m in atis_slot_minutes(cfg):
        start = j.replace(minute=m, second=0, microsecond=0)
        if half <= start <= j:
            name = start.strftime("%Y-%m-%dT%H:%M")
            if (state or {}).get("lastAtisSlot") != name and (best is None or start > best[0]):
                best = (start, name)
    return best[1] if best else None


def atis_short_wake_zone(now, cfg=None):
    """now（JST）が、ATIS の枠の1分前から取りに行ける時間の終わりまで（:01:00〜:03:59 / :31:00〜:33:59）か。"""
    j = now.astimezone(JST)
    base = j.replace(second=0, microsecond=0)
    for m in atis_slot_minutes(cfg):
        start = base.replace(minute=m)
        if start - dt.timedelta(minutes=1) <= j < start + dt.timedelta(minutes=ATIS_WINDOW_MINUTES):
            return True
    return False


def wx_slot(now, cfg=None):
    """now が SWIM/MetAir METAR・TAF の枠の分（JST）の中なら、その枠の名前（例 '2026-12-22T01:05'）。枠の外なら None。"""
    j = now.astimezone(JST)
    if j.minute in wx_slot_minutes(cfg):
        return j.strftime("%Y-%m-%dT%H:%M")
    return None


def slot_end(now):
    """now が入っている分（JST）の終わり。"""
    j = now.astimezone(JST)
    return (j.replace(second=0, microsecond=0) + dt.timedelta(minutes=1)).astimezone(UTC)


def next_slot_start(now, cfg=None):
    """now より後で最初に来る ATIS の枠の始まり（UTC）。"""
    j = now.astimezone(JST).replace(second=0, microsecond=0)
    mins = atis_slot_minutes(cfg) or DEFAULT_ATIS_SLOT_MINUTES
    for i in range(1, 24 * 60 + 2):
        c = j + dt.timedelta(minutes=i)
        if c.minute in mins:
            return c.astimezone(UTC)
    raise RuntimeError("ATIS の枠が見つからない")


def next_any_slot_start(now, cfg=None):
    """now より後で最初に来る ATIS または SWIM/MetAir 枠の始まり（UTC）。"""
    j = now.astimezone(JST).replace(second=0, microsecond=0)
    mins = sorted(set(atis_slot_minutes(cfg) or ()) | set(wx_slot_minutes(cfg) or ()))
    if not mins:
        mins = list(DEFAULT_ATIS_SLOT_MINUTES) + list(DEFAULT_WX_SLOT_MINUTES)
    for i in range(1, 24 * 60 + 2):
        c = j + dt.timedelta(minutes=i)
        if c.minute in mins:
            return c.astimezone(UTC)
    raise RuntimeError("枠が見つからない")


def slots_crossed(start, end, minutes):
    """前の周期が start に始まり end に終わったとき、その間に始まった枠（JST の分 minutes）のうち、
    end と同じ30分（毎時 00〜29 分／30〜59 分）に入る枠の名前を古い順に返す。
    前の30分より古い枠は返さない（さかのぼって取り返さない）。"""
    if start is None or end is None or end <= start:
        return []
    je = end.astimezone(JST)
    half = je.replace(minute=0 if je.minute < 30 else 30, second=0, microsecond=0)
    out = []
    # 前の周期はふつう数分だが、長く止まっていた場合にも足りるよう 2 時間ぶんの枠を見る
    base = start.astimezone(JST).replace(minute=0, second=0, microsecond=0) - dt.timedelta(hours=1)
    for h in range(4):
        hh = base + dt.timedelta(hours=h)
        for m in sorted(minutes):
            c = hh.replace(minute=m)
            if start < c.astimezone(UTC) <= end and half <= c < half + dt.timedelta(minutes=30):
                out.append(c.strftime("%Y-%m-%dT%H:%M"))
    return sorted(set(out))


def slot_in_half_hour_of(slot, now):
    """枠の名前（JST 'YYYY-MM-DDTHH:MM'）が now と同じ30分（毎時 00〜29 分／30〜59 分）に入るか。"""
    try:
        c = dt.datetime.strptime(slot, "%Y-%m-%dT%H:%M").replace(tzinfo=JST)
    except (TypeError, ValueError):
        return False
    je = now.astimezone(JST)
    half = je.replace(minute=0 if je.minute < 30 else 30, second=0, microsecond=0)
    return half <= c < half + dt.timedelta(minutes=30)


def swim_lock_busy():
    """swim ロックを他の処理（15分ごとの auto_update など）が持っているか。待たずに調べ、すぐ離す。"""
    try:
        f = open(swim_lock.LOCK, "a")
    except OSError:
        return False
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    else:
        fcntl.flock(f, fcntl.LOCK_UN)
        return False
    finally:
        f.close()


def kv_min_write_seconds(cfg):
    v = (cfg or {}).get("kvMinWriteSeconds")
    return 180 if v is None else max(0, int(v))


def kv_daily_write_budget(cfg):
    v = (cfg or {}).get("kvDailyWriteBudget")
    return 600 if v is None else max(0, int(v))


def watched(cfg):
    """本番は全国内 SWIM 対象。テスト用に cfg へ明示リストを置ける（部分集合運用ではない）。"""
    if (cfg or {}).get("atisAirports") or (cfg or {}).get("profileAirports"):
        atis = _uniq(x.upper() for x in (cfg.get("atisAirports") or []))
        prof = _uniq(x.upper() for x in (cfg.get("profileAirports") or []))
    else:
        atis = atis_supported_icaos()
        prof = profile_airports()
    # プロファイル対象は ATIS 対象も必ず含める（漏れ防止）
    return atis, _uniq(prof + atis)


def atis_meta(text, ref):
    """ATIS 本文から情報識別と発表時刻（ISO）を取る。"""
    if not text:
        return None, None
    ident = None
    m = re.search(r"^ATIS\s+\S+\s+([A-Z])\b", text, re.M)
    if m:
        ident = m.group(1)
    obs = swim_staging._metar_obs_iso(text, ref)
    if not obs:
        hm = re.search(r"\bM(\d{4})\b", text)
        if hm:
            # M0230 → その日（ref 基準）の HHMMZ
            fake = f"XX {ref.day:02d}{hm.group(1)}Z"
            obs = swim_staging._metar_obs_iso(fake.replace("XX ", ""), ref)
            if not obs:
                day, hh, mm = ref.day, int(hm.group(1)[:2]), int(hm.group(1)[2:])
                try:
                    t = dt.datetime(ref.year, ref.month, day, hh, mm, tzinfo=UTC)
                    if t > ref + dt.timedelta(hours=1):
                        t -= dt.timedelta(days=1)
                    obs = iso(t)
                except ValueError:
                    obs = None
    return ident, obs


def metar_type(raw):
    if not raw:
        return None
    head = raw.lstrip().split("\n", 1)[0]
    if re.search(r"\bSPECI\b", raw[:80]) or head.startswith("SPECI"):
        return "SPECI"
    if re.search(r"\bMETAR\b", raw[:80]) or head.startswith("METAR"):
        return "METAR"
    return None


def metar_entry(raw, ref, source):
    raw = (raw or "").strip()
    if not raw or not build_pack.is_real_report(raw):
        return None
    obs = swim_staging._metar_obs_iso(raw, ref)
    typ = metar_type(raw)
    icao = None
    m = re.search(r"\b([A-Z]{4})\b", raw)
    if m:
        icao = m.group(1)
    return {
        "raw": raw,
        "obsTime": obs,
        "source": source,
        "fltCat": flightcat.classify_metar(raw, icao) if icao else None,
        "type": typ,
    }


def taf_issue(raw, ref):
    if not raw:
        return None
    m = re.search(r"\b(\d{6})Z\b", raw)
    if not m:
        return swim_staging._metar_obs_iso(raw, ref)
    dd, hh, mm = int(m.group(1)[:2]), int(m.group(1)[2:4]), int(m.group(1)[4:6])
    for back in (0, 1):
        y, mo = ref.year, ref.month - back
        if mo == 0:
            y, mo = y - 1, 12
        try:
            t = dt.datetime(y, mo, dd, hh, mm, tzinfo=UTC)
        except ValueError:
            continue
        if t <= ref + dt.timedelta(hours=1):
            return iso(t)
    return None


def fetch_awc(icaos, hours=12):
    """METAR/SPECI・TAF（AWC）。covered＝METAR と TAF の両方の問い合わせが成功したチャンクの空港。失敗しても例外は外に出さない。"""
    out, fetched, covered = {}, iso(now_utc()), []
    icaos = [i for i in icaos if i]
    if not icaos:
        return {"fetchedAt": fetched, "airports": {}, "ok": True, "error": None, "covered": []}
    metars, tafs, err = [], [], None
    for chunk in build_pack.chunks(icaos, 40):
        ids = ",".join(chunk)
        good = True
        try:
            metars += build_pack.http_get_json(f"{build_pack.AWC}/metar?ids={ids}&format=json&hours={hours}") or []
        except Exception as e:  # noqa: BLE001
            err, good = type(e).__name__, False
            log("AWC METAR 失敗:", err)
        try:
            tafs += build_pack.http_get_json(f"{build_pack.AWC}/taf?ids={ids}&format=json") or []
        except Exception as e:  # noqa: BLE001
            err, good = err or type(e).__name__, False
            log("AWC TAF 失敗:", err)
        if good:
            covered += list(chunk)
    cov = set(covered)
    for icao in icaos:
        if icao not in cov:
            continue
        ms = sorted(
            [m for m in metars if m.get("icaoId") == icao and build_pack.is_real_report(m.get("rawOb"))],
            key=lambda m: m.get("obsTime") or 0,
            reverse=True,
        )
        ts = [t for t in tafs if t.get("icaoId") == icao and build_pack.is_real_report(t.get("rawTAF"))]
        ts.sort(key=lambda t: t.get("issueTime") or "", reverse=True)
        metar = []
        for m in build_pack.metar_last_3h(ms):
            obs = iso(dt.datetime.fromtimestamp(m["obsTime"], UTC)) if m.get("obsTime") else None
            typ = m.get("metarType") or metar_type(m.get("rawOb"))
            metar.append({
                "raw": m.get("rawOb"),
                "obsTime": obs,
                "source": "AWC",
                "fltCat": flightcat.classify_metar(m.get("rawOb"), icao) or m.get("fltCat"),
                "type": typ,
            })
        taf = None
        if ts:
            t0 = ts[0]
            issue = t0.get("issueTime")
            if isinstance(issue, (int, float)):
                issue = iso(dt.datetime.fromtimestamp(issue, UTC))
            taf = {
                "raw": t0.get("rawTAF"),
                "issueTime": issue,
                "validFrom": iso(dt.datetime.fromtimestamp(t0["validTimeFrom"], UTC)) if t0.get("validTimeFrom") else None,
                "validTo": iso(dt.datetime.fromtimestamp(t0["validTimeTo"], UTC)) if t0.get("validTimeTo") else None,
                "source": "AWC",
            }
        out[icao] = {"metar": metar, "taf": taf}
    return {"fetchedAt": fetched, "airports": out, "ok": err is None, "error": err, "covered": covered}


def _read_swim_json(staging):
    path = os.path.join(staging, "swim.json")
    if not os.path.isfile(path):
        return {}
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return {}


def run_swim(icaos, staging=STAGING, timeout=None, parts="atis", take_lock=True):
    """SWIM ランナーを atis または profile の単一部品だけで呼ぶ（NOTAM・AIP 等は呼ばない）。
    profile には環境変数 FB_SWIM_PROFILE_CALLER=wx_live を付け、swimGuard.js の安全装置をすべて通す。
    take_lock=False のときは呼び出し側が swim ロックを持つ。"""
    import subprocess
    if parts not in ("atis", "profile"):
        raise ValueError("wx_live_poller は SWIM の atis / profile 以外を呼ばない")
    if timeout is None:
        timeout = 240 if parts == "profile" else 180
    icaos = [i for i in (icaos or []) if i]
    if not icaos:
        return {"ok": True, "reason": None, "atis": None, "profile": None, "line": "SWIM skip empty"}
    os.makedirs(staging, exist_ok=True)
    if not os.path.exists(SWIM_RUNNER):
        return {"ok": False, "reason": "no-runner", "atis": None, "profile": None}
    if not (os.environ.get("SWIM_USER") and os.environ.get("SWIM_PASS")):
        return {"ok": False, "reason": "no-creds", "atis": None, "profile": None}

    def _run():
        env = dict(os.environ)
        if parts == "profile":
            env["FB_SWIM_PROFILE_CALLER"] = "wx_live"
        else:
            env.pop("FB_SWIM_PROFILE_CALLER", None)
        r = subprocess.run(
            ["node", SWIM_RUNNER, "--out", staging, "--airports", ",".join(icaos), "--parts", parts],
            capture_output=True, text=True, timeout=timeout, env=env,
        )
        line = next((ln for ln in reversed((r.stdout or "").strip().splitlines()) if ln.startswith("SWIM ")), "")
        # 本文や認証情報は出さない
        log(line or f"exit={r.returncode}")
        data = _read_swim_json(staging)
        ok_tokens = []
        for tok in line.split():
            if tok.startswith("ok="):
                ok_tokens = [p for p in tok[3:].split("+") if p and p != "none"]
        ok = r.returncode == 0 and line.startswith("SWIM OK") and parts in ok_tokens
        return {
            "ok": ok,
            "reason": None if ok else (line or f"exit{r.returncode}"),
            "atis": data.get("atis"),
            "profile": data.get("profile"),
            "line": line,
        }

    try:
        if take_lock:
            with swim_lock.hold(timeout_s=180):
                return _run()
        return _run()
    except TimeoutError:
        log("SWIM ロック待ちタイムアウト")
        return {"ok": False, "reason": "lock-timeout", "atis": None, "profile": None}
    except subprocess.TimeoutExpired:
        log("SWIM タイムアウト")
        return {"ok": False, "reason": "timeout", "atis": None, "profile": None}


def fetch_metair(icaos):
    """MetAir から国内空港の METAR/METAR AUTO/SPECI・TAF を取得する（失敗しても例外は外に出さない）。"""
    icaos = [i for i in (icaos or []) if i]
    if not icaos or os.environ.get("FB_NO_METAIR"):
        return {"ok": False, "metarByIcao": {}, "tafByIcao": {}, "fetchedAt": iso(now_utc()), "reason": "disabled"}
    try:
        r = metair_wx.fetch(icaos)
        r.setdefault("fetchedAt", iso(now_utc()))
        return r
    except Exception as e:  # noqa: BLE001
        log("MetAir 取得失敗:", type(e).__name__)
        return {"ok": False, "metarByIcao": {}, "tafByIcao": {}, "fetchedAt": iso(now_utc()), "reason": type(e).__name__}


def atis_due(state, cfg, now=None):
    """前回 SWIM ATIS を問い合わせた時刻から atisMinSeconds（>=120秒）経っていれば True。再起動をまたいで守る。"""
    now = now or now_utc()
    last = parse_iso_utc((state or {}).get("lastAtisRequestAt"))
    return last is None or (now - last).total_seconds() >= atis_min_seconds(cfg)


def _source_rank(src):
    return SOURCE_RANK.get(src or "", 0)


def _merge_metar_lists(primary, secondary):
    """primary[0] を先頭にし、secondary のより古い報を3時間以内に揃えて履歴へ残す。"""
    if not primary:
        return list(secondary or [])
    p0 = primary[0]
    p_obs = p0.get("obsTime") or ""
    seen = {(p_obs, p0.get("raw"))}
    out = [p0]
    for m in list(primary[1:]) + list(secondary or []):
        k = (m.get("obsTime") or "", m.get("raw"))
        if k in seen:
            continue
        if p_obs and m.get("obsTime") and m["obsTime"] > p_obs:
            continue
        seen.add(k)
        out.append(m)
    return swim_staging._trim_3h(out)


def build_payload(cfg, atis_part, awc, ref=None, atis_list=None, prof_list=None, profile_part=None, metair=None):
    """METAR/METAR AUTO/SPECI・TAF は発出時刻が新しい報、同じ時刻なら SWIM → MetAir → AWC（パックと同じ選び方）。
    ATIS は SWIM（atis_part＝run.js が書いた swim.json の atis）。"""
    ref = ref or now_utc()
    if atis_list is None or prof_list is None:
        atis_list, prof_list = watched(cfg)
    awc_ap = (awc or {}).get("airports") or {}
    atis_part = atis_part or {}
    atis_by = atis_part.get("byIcao") or {}
    profile_part = profile_part or {}
    prof_by = profile_part.get("byIcao") or {}
    ma_m = (metair or {}).get("metarByIcao") or {}
    ma_t = (metair or {}).get("tafByIcao") or {}
    airports = {}
    stats = {"metarSwim": 0, "metarMetair": 0, "metarAwc": 0, "tafSwim": 0, "tafMetair": 0, "tafAwc": 0, "atis": 0, "speci": 0}
    for icao in prof_list:
        aw = awc_ap.get(icao) or {}
        metars = list(aw.get("metar") or [])
        metar_src = "AWC" if metars else None
        taf = aw.get("taf") or None
        taf_src = "AWC" if taf else None

        # METAR：発出（観測）時刻が新しい報。同じ時刻なら SWIM > MetAir > AWC（龍斗さん 2026-12-25 14:01 JST「直していい」）
        p = prof_by.get(icao) or {}
        awc_list = list(metars)
        awc_m0 = awc_list[0] if awc_list else None
        cands = []   # (source, rank, time, entry)
        sm = (p.get("metarText") or "").strip() or None
        if sm and build_pack.is_real_report(sm):
            sm_entry = metar_entry(sm, ref, "SWIM")
            if sm_entry:
                cands.append(("SWIM", 3, sm_entry.get("obsTime"), sm_entry))
        mm = (ma_m.get(icao) or "").strip() or None
        if mm and build_pack.is_real_report(mm):
            mm_entry = metar_entry(mm, ref, "MetAir")
            if mm_entry:
                cands.append(("MetAir", 2, mm_entry.get("obsTime"), mm_entry))
        if awc_m0:
            cands.append(("AWC", 1, awc_m0.get("obsTime"), awc_m0))
        best = swim_staging._best_candidate(cands, swim_staging._time_newer)
        if best and best[0] != "AWC":
            obs = best[2]
            metars = _merge_metar_lists([best[3]], [m for m in awc_list if not obs or (m.get("obsTime") or "") < obs])
            metar_src = best[0]

        # TAF：発表時刻が新しい報。同じ時刻なら SWIM > MetAir > AWC
        tcands = []   # (source, rank, ddhhmm, raw)
        st = (p.get("tafText") or "").strip() or None
        if st and build_pack.is_real_report(st):
            tcands.append(("SWIM", 3, swim_staging._taf_ddhhmm(st), st))
        mt = (ma_t.get(icao) or "").strip() or None
        if mt and build_pack.is_real_report(mt):
            tcands.append(("MetAir", 2, swim_staging._taf_ddhhmm(mt), mt))
        if taf:
            tcands.append(("AWC", 1, swim_staging._taf_ddhhmm(taf.get("raw")), taf.get("raw")))
        tbest = swim_staging._best_candidate(tcands, swim_staging._ddhhmm_newer)
        if tbest and tbest[0] != "AWC":
            taf = {"raw": tbest[3], "issueTime": taf_issue(tbest[3], ref), "validFrom": None, "validTo": None, "source": tbest[0]}
            taf_src = tbest[0]

        if metars:
            if metar_src == "SWIM":
                stats["metarSwim"] += 1
            elif metar_src == "MetAir":
                stats["metarMetair"] += 1
            else:
                stats["metarAwc"] += 1
            if metars[0].get("type") == "SPECI":
                stats["speci"] += 1
        if taf:
            if taf_src == "SWIM":
                stats["tafSwim"] += 1
            elif taf_src == "MetAir":
                stats["tafMetair"] += 1
            else:
                stats["tafAwc"] += 1

        at = atis_by.get(icao) or {}
        atis = atis_src = atis_reason = atis_at = None
        if at.get("ok") and at.get("text"):
            ident, tm = atis_meta(at["text"], ref)
            atis = {"text": at["text"], "time": tm, "ident": ident}
            atis_src = "SWIM"
            atis_at = at.get("fetchedAt") or atis_part.get("fetchedAt")
            stats["atis"] += 1
        elif icao in atis_list:
            atis_reason = at.get("reason") or "SWIM ATIS 未取得"
        airports[icao] = {
            "metar": metars,
            "taf": taf,
            "atis": atis,
            "metarSource": metar_src,
            "tafSource": taf_src,
            "atisSource": atis_src,
            "atisReason": atis_reason,
            "atisFetchedAt": atis_at,
        }
    return {
        "schema": SCHEMA,
        "generatedAt": iso(ref),
        "source": "METAR/METAR AUTO/SPECI・TAF：SWIM（国交省）→ MetAir → AWC（aviationweather.gov）／ATIS：SWIM（国交省）",
        "fetchedAt": {
            "atis": atis_part.get("fetchedAt"),
            "profile": profile_part.get("fetchedAt"),
            "metair": (metair or {}).get("fetchedAt"),
            "awc": (awc or {}).get("fetchedAt"),
        },
        "swimOk": bool(atis_part.get("ok") or profile_part.get("ok")),
        "swimReason": None,
        "airports": airports,
        "stats": stats,
    }, stats


def put_kv(body: str):
    token = os.environ.get("CLOUDFLARE_API_TOKEN") or ""
    acct = os.environ.get("CLOUDFLARE_ACCOUNT_ID") or ""
    ns = os.environ.get("CLOUDFLARE_KV_NAMESPACE_ID") or ""
    key = os.environ.get("CLOUDFLARE_KV_KEY") or "live"
    if not (token and acct and ns):
        return "skip(no-cf)"
    url = f"https://api.cloudflare.com/client/v4/accounts/{acct}/storage/kv/namespaces/{ns}/values/{key}"
    req = urllib.request.Request(url, data=body.encode("utf-8"), method="PUT",
                                  headers={"Authorization": f"Bearer {token}",
                                           "Content-Type": "application/json",
                                           "User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read().decode("utf-8", "replace")
        try:
            d = json.loads(raw)
            ok = bool(d.get("success"))
        except Exception:  # noqa: BLE001
            ok = r.status == 200
        return "ok" if ok else "fail(cf-api)"
    except urllib.error.HTTPError as e:
        log("KV アップロード失敗:", e.code)  # 本文にはトークンや詳細を出さない
        return f"fail(http-{e.code})"
    except Exception as e:  # noqa: BLE001
        log("KV アップロード失敗:", type(e).__name__)
        return "fail(net)"


def write_json(path, data):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        f.write("\n")
    os.replace(tmp, path)


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return {}


# 内容比較から外す（毎回変わる時刻や、周期ごとの統計。空港の報そのものではない）
_KV_VOLATILE_KEYS = frozenset({
    "generatedAt", "fetchedAt", "atisFetchedAt", "stats", "swimOk", "swimReason",
})


def content_for_hash(payload):
    """KV に上げる中身のうち、揮発的な時刻・統計を除いた木。"""
    if isinstance(payload, dict):
        return {k: content_for_hash(v) for k, v in payload.items() if k not in _KV_VOLATILE_KEYS}
    if isinstance(payload, list):
        return [content_for_hash(x) for x in payload]
    return payload


def payload_content_hash(payload):
    canonical = json.dumps(content_for_hash(payload), ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def utc_day(t=None):
    t = t or now_utc()
    if t.tzinfo is None:
        t = t.replace(tzinfo=UTC)
    return t.astimezone(UTC).strftime("%Y-%m-%d")


def kv_state_for_day(state, now=None):
    """UTC 日が変わっていたら当日カウンタだけリセット。ハッシュと保留は引き継ぐ。"""
    now = now or now_utc()
    day = utc_day(now)
    st = dict(state or {})
    if st.get("utcDay") != day:
        st["utcDay"] = day
        st["writesToday"] = 0
        st["budgetLogged"] = False
    return st


def load_kv_write_state(path, now=None):
    raw = read_json(path) if path and os.path.isfile(path) else {}
    return kv_state_for_day(raw, now=now)


def parse_iso_utc(s):
    if not s:
        return None
    if isinstance(s, dt.datetime):
        t = s
        return t if t.tzinfo else t.replace(tzinfo=UTC)
    t = dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def atis_content_hash(payload):
    """KV に上げる中身のうち ATIS（本文・時刻・識別符号）だけのハッシュ。取得時刻は含めない。"""
    aps = (payload or {}).get("airports") or {}
    items = {}
    if isinstance(aps, dict):
        for icao, a in aps.items():
            a = a or {}
            at = a.get("atis")
            if isinstance(at, dict):
                items[icao] = [at.get("text"), at.get("time"), at.get("ident"), a.get("atisReason")]
            else:
                items[icao] = [at, None, None, a.get("atisReason")]
    return hashlib.sha256(json.dumps(items, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")).hexdigest()


def decide_kv_write(cfg, payload, state, now=None):
    """内容が変わり、最短間隔を過ぎ、日次上限未満なら書く。更新は捨てず、間隔後の周期に回す。

    戻り値: (should_write, reason, new_state)
    reason は put / skip(unchanged) / skip(wait) / skip(budget)
    """
    now = now or now_utc()
    st = kv_state_for_day(state, now=now)
    digest = payload_content_hash(payload)
    if digest != st.get("lastWrittenHash"):
        st["pending"] = True
    else:
        st["pending"] = False

    if not st.get("pending"):
        return False, "skip(unchanged)", st

    budget = kv_daily_write_budget(cfg)
    writes = int(st.get("writesToday") or 0)
    if writes >= budget:
        if not st.get("budgetLogged"):
            log("KV 日次書き込み上限に達したので UTC 0時まで書き込みを停止",
                f"writesToday={writes} budget={budget}")
            st["budgetLogged"] = True
        return False, "skip(budget)", st

    last = parse_iso_utc(st.get("lastWriteAt"))
    min_s = kv_min_write_seconds(cfg)
    if last is not None and (now - last).total_seconds() < min_s:
        # ATIS の中身が前回 KV に書いたものと変わっていれば、180 秒を待たずに書く
        # （2026-12-25 14:37 JST 承認の案3。METAR/TAF だけの変化は今までどおり待つ。日次上限は上で確認済み）
        prev_atis = st.get("lastWrittenAtisHash")
        if prev_atis is not None and prev_atis != atis_content_hash(payload):
            return True, "put", st
        return False, "skip(wait)", st
    return True, "put", st


def mark_kv_written(state, payload, now=None):
    now = now or now_utc()
    st = kv_state_for_day(state, now=now)
    st["writesToday"] = int(st.get("writesToday") or 0) + 1
    st["lastWriteAt"] = iso(now)
    st["lastWrittenHash"] = payload_content_hash(payload)
    st["lastWrittenAtisHash"] = atis_content_hash(payload)
    st["pending"] = False
    st["budgetLogged"] = False
    return st


def _pick_metar(old_ap, fresh_ap, now, awc_only=False):
    """前回と今回の METAR を比較し、新しい観測を採用。同時刻なら SWIM > MetAir > AWC の優先順（2分ごとの AWC で SWIM/MetAir を潰さない）。"""
    old_m = [m for m in (old_ap.get("metar") or [])
             if not now or not m.get("obsTime") or (now - (parse_iso_utc(m.get("obsTime")) or now)).total_seconds() <= build_pack.CARRY_METAR_MAX_H * 3600]
    o_src = old_ap.get("metarSource") or (old_m[0].get("source") if old_m else None)
    new_m = list(fresh_ap.get("metar") or [])
    if not new_m:
        if awc_only and o_src in ("SWIM", "MetAir") and old_m:
            return old_m, o_src
        return [], None
    if not old_m:
        return new_m, fresh_ap.get("metarSource")
    o0, n0 = old_m[0], new_m[0]
    o_t, n_t = o0.get("obsTime") or "", n0.get("obsTime") or ""
    n_src = fresh_ap.get("metarSource") or n0.get("source")
    if n_t and o_t:
        if n_t > o_t:
            return _merge_metar_lists(new_m, old_m), n_src
        if n_t < o_t:
            return old_m, o_src
        if _source_rank(n_src) >= _source_rank(o_src):
            return _merge_metar_lists(new_m, old_m), n_src
        return old_m, o_src
    if n_t or (not o_t and _source_rank(n_src) >= _source_rank(o_src)):
        return new_m, n_src
    return old_m, o_src


def _pick_taf(old_ap, fresh_ap, ref, awc_only=False):
    """前回と今回の TAF を比較し、新しい発表を採用。同時刻なら SWIM > MetAir > AWC の優先順。"""
    old_t = old_ap.get("taf")
    o_src = old_ap.get("tafSource") or (old_t.get("source") if old_t else None)
    new_t = fresh_ap.get("taf")
    if not new_t:
        if awc_only and o_src in ("SWIM", "MetAir") and old_t:
            return old_t, o_src
        return None, None
    if not old_t:
        return new_t, fresh_ap.get("tafSource")
    n_src = fresh_ap.get("tafSource") or new_t.get("source")
    o_iss = old_t.get("issueTime") or taf_issue(old_t.get("raw"), ref) or ""
    n_iss = new_t.get("issueTime") or taf_issue(new_t.get("raw"), ref) or ""
    if n_iss and o_iss:
        if n_iss > o_iss:
            return new_t, n_src
        if n_iss < o_iss:
            return old_t, o_src
        if _source_rank(n_src) >= _source_rank(o_src):
            return new_t, n_src
        return old_t, o_src
    if n_iss or (not o_iss and _source_rank(n_src) >= _source_rank(o_src)):
        return new_t, n_src
    return old_t, o_src


def merge_airports(prev, payload, awc_covered, atis_fresh, profile_fresh=False, metair_fresh=False, now=None):
    """前回と今回の空港データを統合。2分ごとの AWC で :05/:35 の SWIM/MetAir を上書きせず、より新しい報・上位ソースを残す。"""
    now = now or parse_iso_utc((payload or {}).get("generatedAt")) or now_utc()
    prev_ap = (prev or {}).get("airports") or {}
    new_ap = (payload or {}).get("airports") or {}
    awc_covered = set(awc_covered or [])
    wx_updated = bool(profile_fresh or metair_fresh)
    out = {}
    for icao, fresh in new_ap.items():
        old = prev_ap.get(icao)
        if not old:
            out[icao] = fresh
            continue
        merged = dict(old)
        if icao in awc_covered or wx_updated:
            m_list, m_src = _pick_metar(old, fresh, now, awc_only=not wx_updated)
            t_obj, t_src = _pick_taf(old, fresh, now, awc_only=not wx_updated)
            merged["metar"] = m_list
            merged["metarSource"] = m_src
            merged["taf"] = t_obj
            merged["tafSource"] = t_src
        if atis_fresh:
            for k in ("atis", "atisSource", "atisReason", "atisFetchedAt"):
                merged[k] = fresh.get(k)
        out[icao] = merged
    payload = dict(payload)
    payload["airports"] = out
    fetched = dict(payload.get("fetchedAt") or {})
    pf = (prev or {}).get("fetchedAt") or {}
    if not atis_fresh and pf.get("atis"):
        fetched["atis"] = pf.get("atis")
    if not profile_fresh and pf.get("profile"):
        fetched["profile"] = pf.get("profile")
    if not metair_fresh and pf.get("metair"):
        fetched["metair"] = pf.get("metair")
    if not awc_covered and pf.get("awc"):
        fetched["awc"] = pf.get("awc")
    payload["fetchedAt"] = fetched
    return payload


def record_wx_slot_timing(slot, ref, profile_part, metair, awc, path=TIMING_LOG_PATH):
    """:05/:35 枠で SWIM・MetAir・AWC に :00/:30 観測が間に合っていたかを計測用に記録する（認証情報は書かない）。"""
    if not path or not slot:
        return
    try:
        j = ref.astimezone(JST)
        target_min = 0 if j.minute < 30 else 30
        target_obs = iso(j.replace(minute=target_min, second=0, microsecond=0).astimezone(UTC))
        swim_obs = {}
        for icao, p in ((profile_part or {}).get("byIcao") or {}).items():
            sm = (p or {}).get("metarText")
            if sm and build_pack.is_real_report(sm):
                swim_obs[icao] = swim_staging._metar_obs_iso(sm, ref)
        metair_obs = {}
        for icao, mm in ((metair or {}).get("metarByIcao") or {}).items():
            if mm and build_pack.is_real_report(mm):
                metair_obs[icao] = swim_staging._metar_obs_iso(mm, ref)
        awc_obs = {}
        for icao, aw in ((awc or {}).get("airports") or {}).items():
            ms = (aw or {}).get("metar") or []
            if ms:
                awc_obs[icao] = ms[0].get("obsTime")
        entry = {
            "slot": slot,
            "recordedAt": iso(ref),
            "targetObs": target_obs,
            "swimOk": bool((profile_part or {}).get("ok")),
            "swimFetchedAt": (profile_part or {}).get("fetchedAt"),
            "metairOk": bool((metair or {}).get("ok")),
            "metairFetchedAt": (metair or {}).get("fetchedAt"),
            "awcOk": bool((awc or {}).get("ok")),
            "awcFetchedAt": (awc or {}).get("fetchedAt"),
            "swimObs": swim_obs,
            "metairObs": metair_obs,
            "awcObs": awc_obs,
        }
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
    except Exception as e:  # noqa: BLE001
        log("計測ログ書き込み失敗:", type(e).__name__)


def cycle(cfg, out_path, local_only=False, skip_awc=False, skip_swim=False, skip_metair=False,
          atis_override=None, awc_override=None, profile_override=None, metair_override=None,
          cursor_path=CURSOR_PATH, kv_state_path=KV_STATE_PATH, timing_log_path=TIMING_LOG_PATH, now=None,
          late_atis_slot=None, late_wx_slot=None):
    t0 = time.time()
    now = now or now_utc()
    atis_list, prof_list = watched(cfg)
    prev = read_json(out_path) if os.path.isfile(out_path) else {}
    state = read_json(cursor_path) if cursor_path and os.path.isfile(cursor_path) else {}

    # ① ATIS（SWIM）：毎時 02・32 分（JST）の枠の中で、1つの枠につき多くても1回（120秒ルール・swim_lock 非待機）
    atis_state = "skip(wait)"
    atis_part = None
    slot = atis_slot(now, cfg)
    if slot is None and late_atis_slot:
        # 前の周期が :02/:32 の枠の始まりをまたいだとき、その枠を周期の終わりに行う
        slot = late_atis_slot

    def mark_atis_slot_done():
        state["lastAtisSlot"] = slot
        if cursor_path:
            write_json(cursor_path, state)

    if atis_override is not None:
        atis_part, atis_state = atis_override, "override"
    elif skip_swim:
        atis_state = "skip(flag)"
    elif slot is None:
        atis_state = "skip(slot)"
    elif state.get("lastAtisSlot") == slot:
        atis_state = "skip(slot-done)"
    elif not atis_due(state, cfg, now):
        last = parse_iso_utc(state.get("lastAtisRequestAt"))
        ready = last + dt.timedelta(seconds=atis_min_seconds(cfg)) if last else now
        # 120 秒待ちが、取りに行ける時間の終わり（:03:59/:33:59）まで、取り返しのときは同じ30分の終わりまでに
        # 明ければ、その枠はまだ行っていない扱いにして後でもう一度見る。明けなければこの枠は行わない。
        limit = atis_window_end(slot) if now < atis_window_end(slot) else half_hour_end(now)
        if ready >= limit:
            mark_atis_slot_done()
        atis_state = "skip(wait)"
    elif swim_lock_busy():
        mark_atis_slot_done()
        atis_state = "skip(lock)"
    else:
        mark_atis_slot_done()
        state["lastAtisRequestAt"] = iso(now)
        if cursor_path:
            write_json(cursor_path, state)
        try:
            with swim_lock.hold(timeout_s=0):
                res = run_swim(atis_list, parts="atis", take_lock=False)
        except TimeoutError:
            res = None
            atis_state = "skip(lock)"
        if res is not None:
            atis_part = res.get("atis")
            atis_state = "ok" if res.get("ok") else "fail"
            if not res.get("ok") and "SWIM SKIP maintenance" in str(res.get("reason") or res.get("line") or ""):
                # メンテナンス時間帯の見送りを失敗と書かない（動作記録だけ）
                atis_state = "skip(maintenance-file-invalid)" if "maintenance-file-invalid" in str(res.get("reason") or res.get("line") or "") else "skip(maintenance)"
            if res.get("reason") == "lock-timeout":
                atis_state = "skip(lock)"
    if atis_part is None:
        atis_part = _read_swim_json(STAGING).get("atis") if atis_override is None and not skip_swim else None
    atis_fresh = atis_state in ("ok", "override")

    # ② METAR/METAR AUTO/SPECI・TAF の :05/:35 枠（SWIM 空港プロファイル → MetAir → AWC）
    prof_state = "skip(slot)"
    profile_part = None
    metair_state = "skip(slot)"
    metair = None
    w_slot = wx_slot(now, cfg)
    if w_slot is None and late_wx_slot:
        # 前の周期が :05/:35 の枠の始まりをまたいだとき、その枠を周期の終わりに行う
        w_slot = late_wx_slot
    wx_slot_ran = False

    if profile_override is not None:
        profile_part, prof_state = profile_override, "override"
    if metair_override is not None:
        metair, metair_state = metair_override, "override"

    if w_slot is not None and state.get("lastWxSlot") != w_slot:
        state["lastWxSlot"] = w_slot
        if cursor_path:
            write_json(cursor_path, state)
        wx_slot_ran = True
        if profile_override is None:
            if skip_swim:
                prof_state = "skip(flag)"
            elif swim_lock_busy():
                prof_state = "skip(lock)"
            else:
                try:
                    with swim_lock.hold(timeout_s=0):
                        pres = run_swim(prof_list, parts="profile", take_lock=False)
                except TimeoutError:
                    pres = None
                    prof_state = "skip(lock)"
                if pres is not None:
                    profile_part = pres.get("profile")
                    prof_state = "ok" if pres.get("ok") else "fail"
                    if not pres.get("ok") and "SWIM SKIP maintenance" in str(pres.get("reason") or pres.get("line") or ""):
                        prof_state = "skip(maintenance-file-invalid)" if "maintenance-file-invalid" in str(pres.get("reason") or pres.get("line") or "") else "skip(maintenance)"
                    if pres.get("reason") == "lock-timeout":
                        prof_state = "skip(lock)"
        if metair_override is None:
            if skip_metair or os.environ.get("FB_NO_METAIR"):
                metair_state = "skip(flag)"
            else:
                metair = fetch_metair(prof_list)
                metair_state = "ok" if metair.get("ok") else f"fail({metair.get('reason') or 'err'})"
    elif w_slot is not None and state.get("lastWxSlot") == w_slot:
        if profile_override is None:
            prof_state = "skip(slot-done)"
        if metair_override is None:
            metair_state = "skip(slot-done)"

    profile_fresh = prof_state in ("ok", "override")
    metair_fresh = metair_state in ("ok", "override")

    # ③ AWC（約2分ごと、および :05/:35 の枠）
    if awc_override is not None:
        awc = awc_override
    elif skip_awc:
        awc = {"fetchedAt": None, "airports": {}, "ok": True, "error": None, "covered": []}
    else:
        awc = fetch_awc(prof_list)
    covered = awc.get("covered")
    if covered is None:
        covered = list((awc.get("airports") or {}).keys())

    if wx_slot_ran and timing_log_path:
        record_wx_slot_timing(w_slot, now, profile_part, metair, awc, path=timing_log_path)

    payload, stats = build_payload(
        cfg, atis_part, awc, ref=now, atis_list=atis_list, prof_list=prof_list,
        profile_part=profile_part if profile_fresh else None,
        metair=metair if metair_fresh else None,
    )
    if prev.get("airports"):
        payload = merge_airports(
            prev, payload, covered,
            atis_fresh=atis_fresh, profile_fresh=profile_fresh, metair_fresh=metair_fresh, now=now,
        )
    write_json(out_path, payload)
    kv = "skip(local)"
    kv_state = load_kv_write_state(kv_state_path) if kv_state_path else kv_state_for_day({})
    writes_today = int(kv_state.get("writesToday") or 0)
    if not local_only:
        should, kv, kv_state = decide_kv_write(cfg, payload, kv_state)
        if should:
            result = put_kv(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
            if result == "ok":
                kv_state = mark_kv_written(kv_state, payload)
                kv = "put"
            else:
                kv = result
        if kv_state_path:
            write_json(kv_state_path, kv_state)
        writes_today = int(kv_state.get("writesToday") or 0)
    dt_s = time.time() - t0
    metar_n = stats["metarSwim"] + stats["metarMetair"] + stats["metarAwc"]
    taf_n = stats["tafSwim"] + stats["tafMetair"] + stats["tafAwc"]
    # 値に空白を入れない1行サマリー（途中で切れても読める）
    print(f"WX-LIVE {'OK' if metar_n or stats['atis'] else 'FAIL'} "
          f"airports={len(payload['airports'])} awc={'ok' if awc.get('ok') else awc.get('error') or 'fail'} "
          f"awcAirports={len(covered)} metar={metar_n}(swim:{stats['metarSwim']},metair:{stats['metarMetair']},awc:{stats['metarAwc']}) "
          f"taf={taf_n}(swim:{stats['tafSwim']},metair:{stats['tafMetair']},awc:{stats['tafAwc']}) speci={stats['speci']} "
          f"swimAtis={atis_state} atis={stats['atis'] if atis_fresh else 0} lastAtisReq={state.get('lastAtisRequestAt')} "
          f"swimProfile={prof_state} metair={metair_state} "
          f"kv={kv} writesToday={writes_today} t={dt_s:.0f}s", flush=True)
    return 0 if (metar_n or stats["atis"] or payload.get("airports")) else 1


def acquire_self_lock():
    f = open(LOCK, "w")
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return None
    return f


def sleep_wall(seconds, cfg=None):
    """seconds 秒まで眠る。ただし実際の時計（time.time）で見て、次の ATIS 枠の始まり・取りに行ける時間の終わり・
    同じ30分の終わりを過ぎたら早く起きる。:01〜:03/:31〜:33 のあたりでは 5 秒ごとに起きて時計を確かめる
    （2026-12-25 14:37 JST 承認の案3）。time.sleep はパソコンが止まっていた時間を数えないので、
    止まったあとに起き遅れるのを、ここで実際の時計と比べて防ぐ。"""
    start = now_utc()
    deadline = start + dt.timedelta(seconds=seconds)
    bounds = []
    j = start.astimezone(JST).replace(second=0, microsecond=0)
    for i in range(0, 62):
        c = j + dt.timedelta(minutes=i)
        for m in atis_slot_minutes(cfg):
            st_ = c.replace(minute=m)
            for b in (st_, st_ + dt.timedelta(minutes=ATIS_WINDOW_MINUTES)):
                if start < b.astimezone(UTC) < deadline:
                    bounds.append(b.astimezone(UTC))
        if c.minute in (0, 30) and start < c.astimezone(UTC) < deadline:
            bounds.append(c.astimezone(UTC))
    if bounds:
        deadline = min(bounds)
    while True:
        now = now_utc()
        left = (deadline - now).total_seconds()
        if left <= 0:
            return
        step = min(left, ATIS_SHORT_WAKE_SECONDS) if atis_short_wake_zone(now, cfg) else left
        time.sleep(max(0.05, step))


def main(argv=None):
    ap = argparse.ArgumentParser(description="Flight Buddy 近リアルタイム気象ポラー")
    ap.add_argument("--once", action="store_true", help="1回だけ取得して終了")
    ap.add_argument("--loop", action="store_true", help="pollSeconds 間隔で繰り返す")
    ap.add_argument("--local", action="store_true", help="KV に上げずローカルファイルだけ書く")
    ap.add_argument("--out", default=OUT_DEFAULT)
    ap.add_argument("--interval", type=int, default=0, help="秒（省略時は config の pollSeconds）")
    ap.add_argument("--skip-awc", action="store_true")
    ap.add_argument("--skip-swim", action="store_true")
    args = ap.parse_args(argv)
    cfg = load_cfg()
    interval = args.interval or poll_seconds(cfg)
    if not args.once and not args.loop:
        args.once = True
    lockf = acquire_self_lock()
    if lockf is None:
        print("WX-LIVE SKIP: 別のポラーが実行中")
        return 0
    try:
        if args.once:
            return cycle(cfg, args.out, local_only=args.local, skip_awc=args.skip_awc, skip_swim=args.skip_swim)
        next_awc = None   # すぐ1回目
        prev_start = prev_end = None   # 直前に行った周期の始まりと終わり
        atis_hold_until = None   # 120 秒待ちで見送った ATIS 枠を、次に見直す時刻
        while True:
            t = now_utc()
            do_awc = next_awc is None or t >= next_awc
            slot = atis_slot(t, cfg)
            w_slot = wx_slot(t, cfg)
            st = read_json(CURSOR_PATH) if os.path.isfile(CURSOR_PATH) else {}
            slot_pending = slot is not None and st.get("lastAtisSlot") != slot
            wx_pending = w_slot is not None and st.get("lastWxSlot") != w_slot
            late_atis = late_wx = None
            # 起きたとき、同じ30分の中で始まりが過ぎた ATIS の枠がまだなら、その場で行う
            # （2026-12-25 14:37 JST 承認の案3。眠っている間に枠を過ぎた場合も含む。1枠につき1回）
            catch_atis = atis_catchup_slot(t, st, cfg)
            if catch_atis and atis_hold_until is not None and t < atis_hold_until and not atis_due(st, cfg, t):
                catch_atis = None   # 120 秒待ちの間は見直さない（同じ枠を何度も見に行かない）
            if prev_start is not None:
                # 直前の周期が枠の始まりをまたいで終わったとき、またいだ枠がまだなら、その周期が終わり次第すぐ行う
                # （2026-12-22 02:09 JST 承認）。枠ごとに lastAtisSlot / lastWxSlot で1回だけ。
                st = read_json(CURSOR_PATH) if os.path.isfile(CURSOR_PATH) else {}
                lw = [x for x in slots_crossed(prev_start, prev_end, wx_slot_minutes(cfg) or DEFAULT_WX_SLOT_MINUTES)
                      if st.get("lastWxSlot") != x and slot_in_half_hour_of(x, t)]
                late_wx = lw[-1] if lw else None
            late_atis = catch_atis
            if do_awc or slot_pending or wx_pending or late_atis or late_wx or catch_atis:
                cyc_start = t
                try:
                    cycle(cfg, args.out, local_only=args.local,
                          skip_awc=args.skip_awc or (not do_awc and not wx_pending and not late_wx),
                          skip_swim=args.skip_swim,
                          late_atis_slot=late_atis, late_wx_slot=late_wx)
                except Exception as e:  # noqa: BLE001
                    log("周期失敗:", type(e).__name__)
                    print(f"WX-LIVE FAIL {type(e).__name__}", flush=True)
                prev_start, prev_end = cyc_start, now_utc()
                if late_atis:
                    st2 = read_json(CURSOR_PATH) if os.path.isfile(CURSOR_PATH) else {}
                    if st2.get("lastAtisSlot") != late_atis:
                        last = parse_iso_utc(st2.get("lastAtisRequestAt"))
                        atis_hold_until = (last + dt.timedelta(seconds=atis_min_seconds(cfg))) if last else None
                    else:
                        atis_hold_until = None
                if do_awc or wx_pending or late_wx:
                    # AWC の間隔は今までどおり（周期の終わりから pollSeconds）
                    next_awc = now_utc() + dt.timedelta(seconds=max(60, interval))
            t = now_utc()
            wake = [next_any_slot_start(t, cfg)]
            if next_awc is not None:
                wake.append(next_awc)
            slot = atis_slot(t, cfg)
            if slot is not None:
                st = read_json(CURSOR_PATH) if os.path.isfile(CURSOR_PATH) else {}
                if st.get("lastAtisSlot") != slot:
                    # 枠の中で 120 秒待ちのときだけ、120 秒たった時に同じ枠の中でもう一度見る
                    last = parse_iso_utc(st.get("lastAtisRequestAt"))
                    if last is not None:
                        ready = last + dt.timedelta(seconds=atis_min_seconds(cfg))
                        limit = atis_window_end(slot) if t < atis_window_end(slot) else half_hour_end(t)
                        if t < ready < limit:
                            wake.append(ready)
            if atis_hold_until is not None and atis_hold_until > t:
                wake.append(atis_hold_until)
            sleep_s = max(1.0, min((w - t).total_seconds() for w in wake))
            if prev_end is not None and not (late_atis or late_wx):
                # 周期が :05/:35 の枠の始まりをまたいで終わった直後なら、眠らずにもう一度見て、またいだ枠をすぐ行う
                st = read_json(CURSOR_PATH) if os.path.isfile(CURSOR_PATH) else {}
                crossed = [x for x in slots_crossed(prev_start, prev_end, wx_slot_minutes(cfg) or DEFAULT_WX_SLOT_MINUTES)
                           if st.get("lastWxSlot") != x and slot_in_half_hour_of(x, t)]
                if crossed:
                    sleep_s = 0.0
            st3 = read_json(CURSOR_PATH) if os.path.isfile(CURSOR_PATH) else {}
            pending_after = atis_catchup_slot(t, st3, cfg)
            if pending_after and not (atis_hold_until is not None and t < atis_hold_until and not atis_due(st3, cfg, t)):
                sleep_s = 0.0   # 周期が終わった時点で、同じ30分のまだ取っていない ATIS 枠があれば眠らずに行う
            if sleep_s > 0:
                sleep_wall(sleep_s, cfg)
    finally:
        try:
            fcntl.flock(lockf, fcntl.LOCK_UN)
        finally:
            lockf.close()


if __name__ == "__main__":
    sys.exit(main())
