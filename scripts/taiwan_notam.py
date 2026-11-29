#!/usr/bin/env python3
"""台北FIR（RC**）の空港NOTAMを、登録不要の FAA NOTAM Search から取得する。

SWIM / 国交省とは完全に別系統。失敗しても例外は外に出さず、前回の成功分を使う。
出所は国際配布分（主に Series A）。台湾国内向け Series C は含まれない。
"""
from __future__ import annotations

import datetime as dt
import http.cookiejar
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

CACHE = os.environ.get("FB_TAIWAN_NOTAM_CACHE", "/workspace/fb-staging/taiwan_notam.json")
TTL_S = 6 * 3600
LAST_GOOD_MAX_S = 7 * 24 * 3600
FAA_BASE = "https://notams.aim.faa.gov/notamSearch"
PAGE = 30
MAX_PAGES = 20
PAUSE_S = 0.45
SOURCE = "FAA NOTAM Search（国際Series A。台湾国内Series Cは含まれません）"
SOURCE_URL = "https://notams.aim.faa.gov/notamSearch/"
# Akamai が簡易クライアントを弾くため、公開Webの閲覧と同じブラウザUAを使う
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)
ICAO_RE = re.compile(r"^RC[A-Z]{2}$")
USNS_JUNK = re.compile(
    r"\n(?:CNS\d+\w?|CNN\d+\w?)\b[\s\S]*\Z|\nTRANSACTION ROLLED BACK[\s\S]*\Z",
    re.I,
)


def log(*a):
    print("[taiwan_notam]", *a, file=__import__("sys").stderr, flush=True)


def utcnow():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def iso(t):
    if t is None:
        return None
    if isinstance(t, str):
        return t
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_faa_date(s):
    """FAA の 'MM/DD/YYYY HHMM' または PERM / 空 → ISO UTC または None。"""
    if not s or not str(s).strip():
        return None
    s = str(s).strip()
    if s.upper() in ("PERM", "PERMANENT", "UFN"):
        return None
    m = re.match(r"^(\d{1,2})/(\d{1,2})/(\d{4})(?:\s+(\d{4}))?$", s)
    if not m:
        return None
    mo, d, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
    hm = m.group(4) or "0000"
    hh, mm = int(hm[:2]), int(hm[2:])
    try:
        t = dt.datetime(y, mo, d, hh, mm, tzinfo=dt.timezone.utc)
    except ValueError:
        return None
    return iso(t)


def strip_usns_junk(text):
    t = (text or "").replace("\r\n", "\n").replace("\r", "\n")
    t = USNS_JUNK.sub("", t)
    return t.strip()


def _browser_headers(referer=None, json_accept=False):
    h = {
        "User-Agent": UA,
        "Accept-Language": "en-US,en;q=0.9",
        "Sec-Ch-Ua": '"Chromium";v="131", "Not_A Brand";v="24"',
        "Sec-Ch-Ua-Mobile": "?0",
        "Sec-Ch-Ua-Platform": '"Windows"',
    }
    if json_accept:
        h["Accept"] = "application/json, text/plain, */*"
        h["Content-Type"] = "application/x-www-form-urlencoded; charset=utf-8"
        h["Origin"] = "https://notams.aim.faa.gov"
        h["Sec-Fetch-Dest"] = "empty"
        h["Sec-Fetch-Mode"] = "cors"
        h["Sec-Fetch-Site"] = "same-origin"
    else:
        h["Accept"] = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
        h["Upgrade-Insecure-Requests"] = "1"
        h["Sec-Fetch-Dest"] = "document"
        h["Sec-Fetch-Mode"] = "navigate"
        h["Sec-Fetch-Site"] = "none"
    if referer:
        h["Referer"] = referer
    return h


def _opener():
    jar = http.cookiejar.CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar)), jar


def _request(opener, url, data=None, headers=None, timeout=30):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method="POST" if data is not None else "GET")
    with opener.open(req, timeout=timeout) as r:
        return r.getcode(), r.read(), r.headers.get("Content-Type", "")


def _open_session(opener):
    _request(opener, FAA_BASE + "/", headers=_browser_headers())
    body = urllib.parse.urlencode({"loc": "Unknown"}).encode()
    _request(
        opener,
        FAA_BASE + "/session",
        data=body,
        headers=_browser_headers(referer=FAA_BASE + "/", json_accept=True),
    )


def _search_page(opener, icaos, offset):
    body = urllib.parse.urlencode({
        "searchType": "0",
        "designatorsForLocation": ",".join(icaos),
        "offset": str(int(offset)),
        "notamsOnly": "false",
    }).encode()
    code, raw, ctype = _request(
        opener,
        FAA_BASE + "/search",
        data=body,
        headers=_browser_headers(referer=FAA_BASE + "/nsapp.html", json_accept=True),
        timeout=40,
    )
    if code != 200:
        raise RuntimeError(f"FAA search HTTP {code}")
    text = raw.decode("utf-8", "replace")
    if "Access Denied" in text[:500] or "application/json" not in (ctype or "") and not text.lstrip().startswith("{"):
        raise RuntimeError("FAA search が JSON ではありません")
    return json.loads(text)


def fetch_faa(icaos):
    """FAA から指定 ICAO の有効 NOTAM を取る。失敗時は例外。"""
    icaos = [i for i in icaos if ICAO_RE.match(i)]
    if not icaos:
        return {"ok": True, "airports": {}, "fetchedAt": iso(utcnow()), "source": SOURCE, "count": 0}
    opener, _ = _opener()
    _open_session(opener)
    collected = []
    seen = set()
    total = None
    offset = 0
    for _ in range(MAX_PAGES):
        data = _search_page(opener, icaos, offset)
        if data.get("error"):
            raise RuntimeError(f"FAA search error: {data.get('error')}")
        lst = data.get("notamList") or []
        total = data.get("totalNotamCount") if data.get("totalNotamCount") is not None else total
        for n in lst:
            key = (n.get("icaoId") or n.get("facilityDesignator"), n.get("notamNumber"))
            if key in seen:
                continue
            seen.add(key)
            collected.append(n)
        if not lst:
            break
        if total is not None and len(collected) >= int(total):
            break
        offset += PAGE
        if len(lst) < PAGE:
            break
        time.sleep(PAUSE_S)
    return _to_payload(collected, icaos, iso(utcnow()))


def item_from_faa(n):
    icao = (n.get("icaoId") or n.get("facilityDesignator") or "").upper()
    nid = n.get("notamNumber") or ""
    text = strip_usns_junk(n.get("icaoMessage") or n.get("traditionalMessage") or "")
    return {
        "id": nid,
        "issued": _parse_faa_date(n.get("issueDate")),
        "effectiveFrom": _parse_faa_date(n.get("startDate")),
        "effectiveTo": _parse_faa_date(n.get("endDate")),
        "text": text,
        "scopes": None,
    }, icao


def _airport_entry(items, fetched_at, ok=True, status=None, carried=False, error=None):
    e = {"items": items, "fetchedAt": fetched_at, "source": SOURCE, "ok": bool(ok)}
    if status:
        e["status"] = status
    if carried:
        e["carriedOver"] = True
    if error:
        e["error"] = error
    if ok and not items and not status:
        e["status"] = "現在、有効なNOTAMはありません。"
    return e


def _to_payload(rows, icaos, fetched_at):
    by = {i: [] for i in icaos}
    for n in rows:
        item, icao = item_from_faa(n)
        if icao not in by:
            continue
        if not item.get("id") and not item.get("text"):
            continue
        by[icao].append(item)
    airports = {i: _airport_entry(by[i], fetched_at, ok=True) for i in icaos}
    return {
        "ok": True,
        "source": SOURCE,
        "sourceUrl": SOURCE_URL,
        "fetchedAt": fetched_at,
        "note": "国際配布分のみ。台湾AIS（登録が必要な Cronos ポータル）の国内Series Cは含みません。",
        "count": sum(len(v["items"]) for v in airports.values()),
        "airports": airports,
    }


def _read_cache(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def _write_cache(path, obj):
    d = os.path.dirname(path)
    if d:
        os.makedirs(d, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, path)


def _age_s(fetched_at):
    if not fetched_at:
        return None
    s = fetched_at.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        t = dt.datetime.fromisoformat(s)
    except ValueError:
        return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return max(0, (utcnow() - t.astimezone(dt.timezone.utc)).total_seconds())


def _fresh_enough(cache, icaos, ttl=TTL_S):
    if not cache or not cache.get("ok"):
        return False
    age = _age_s(cache.get("fetchedAt"))
    if age is None or age > ttl:
        return False
    have = set((cache.get("airports") or {}))
    return set(icaos) <= have


def load_or_fetch(icaos, cache_path=CACHE, ttl=TTL_S, force=False, fetch_fn=None):
    """6時間キャッシュ。失敗時は前回成功分（最大7日）。例外は出さない。"""
    icaos = sorted({i.upper() for i in icaos if ICAO_RE.match(i.upper())})
    empty = {
        "ok": False,
        "source": SOURCE,
        "sourceUrl": SOURCE_URL,
        "fetchedAt": None,
        "note": "未取得",
        "count": 0,
        "airports": {i: _airport_entry([], None, ok=False, status="未取得") for i in icaos},
    }
    if not icaos:
        return {"ok": True, "source": SOURCE, "fetchedAt": iso(utcnow()), "airports": {}, "count": 0}
    cache = _read_cache(cache_path)
    if not force and _fresh_enough(cache, icaos, ttl):
        log(f"キャッシュを使用（{cache.get('fetchedAt')}取得、{cache.get('count')}件）")
        return cache
    fn = fetch_fn or fetch_faa
    try:
        payload = fn(icaos)
        if not payload or not payload.get("ok"):
            raise RuntimeError((payload or {}).get("note") or "取得失敗")
        _write_cache(cache_path, payload)
        log(f"取得成功 {payload.get('count')}件（{', '.join(icaos)}）")
        return payload
    except Exception as e:  # noqa: BLE001
        log("取得失敗:", type(e).__name__, e)
        if cache and cache.get("ok") and (_age_s(cache.get("fetchedAt")) or LAST_GOOD_MAX_S + 1) <= LAST_GOOD_MAX_S:
            out = dict(cache)
            out["carriedOver"] = True
            out["lastError"] = f"{type(e).__name__}"
            for i, ap in list((out.get("airports") or {}).items()):
                if isinstance(ap, dict):
                    out["airports"][i] = dict(ap, carriedOver=True)
            # 今回対象でキャッシュに無い空港だけ未取得にする
            for i in icaos:
                out.setdefault("airports", {}).setdefault(
                    i, _airport_entry([], cache.get("fetchedAt"), ok=False, status="取得失敗のため前回分なし", carried=True)
                )
            log(f"前回の取得を引き継ぎ（{cache.get('fetchedAt')}、{cache.get('count')}件）")
            return out
        empty["note"] = "FAA NOTAM Search を取得できませんでした。次の更新で再試行します。"
        empty["airports"] = {
            i: _airport_entry([], None, ok=False, status=empty["note"]) for i in icaos
        }
        return empty


def merge_into(notam_doc, icaos, cache_path=CACHE, force=False, fetch_fn=None):
    """パックの notam.json（dict）に台北FIR空港をマージ。他空港・SWIM欄は触らない。例外は出さない。"""
    out = dict(notam_doc or {})
    out.setdefault("airports", {})
    icaos = sorted({i.upper() for i in icaos if ICAO_RE.match(i.upper())})
    if not icaos:
        return out
    payload = load_or_fetch(icaos, cache_path=cache_path, force=force, fetch_fn=fetch_fn)
    for icao, ap in (payload.get("airports") or {}).items():
        if icao in icaos and isinstance(ap, dict):
            out["airports"][icao] = ap
    return out


def taiwan_icaos(airports):
    return sorted({a.upper() for a in (airports or []) if ICAO_RE.match(a.upper())})
