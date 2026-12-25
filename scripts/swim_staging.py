"""
SWIM（国交省 System-Wide Information Management）の取得結果をパックに入れる。
取得は fetchers/swim/run.js（wx-brief main の lib/swimSession.js・fetchers/swim.js・fetchers/swimAip.js）が
box 上で行い、<staging>/swim/swim.json（正規化済み）に書く。ここはそのファイルを読むだけ（認証情報は扱わない）。

優先順位（wx-brief main の routes/api.js・lib/metarPriority.js と同じ）
  METAR : ① SWIM（空港プロファイルの METAR 枠） ② MetAir ③ AWC（JSON→raw） ④ Ogimet
  TAF   : ① SWIM（空港プロファイルの TAF 枠）   ② MetAir ③ AWC
  （① か ② で選んだ報より AWC の観測（TAF は発表）が新しければ AWC。MetAir は15分ごとのパックだけで、LIVE は AWC のまま。
    龍斗さん 2026-12-17 01:39 JST「SWIM→METAIR→AWCの順にする。」「ogimet一応残す。」「AWCのが新しければそっちにする。」
    2026-12-17 01:42 JST「15分ごとのパックだけにして、LIVEはAWCのまま」）
  ATIS / NOTAM / 空港プロファイル / AIP Lost Communication : SWIM のみ
"""
import datetime as dt
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from flightcat import classify_metar  # noqa: E402

UTC = dt.timezone.utc
MAX_AGE_H = {"atis": 1.0, "profile": 3.0, "aip": 24 * 35}  # これより古い部品は使わない（NOTAM は上限なし。龍斗さん 2026-12-15 23:11）


# 飛行状態の判定は scripts/flightcat.py（日本の航空法優先＋MVFR/LIFR だけ FAA）


# ---------------------------------------------------------------- 読み込み
def _age_h(iso):
    try:
        return (dt.datetime.now(UTC) - dt.datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)).total_seconds() / 3600
    except Exception:  # noqa: BLE001
        return 1e9


def load_swim(staging):
    """swim.json を読み、古すぎる部品は除いた dict を返す（無ければ None）。"""
    path = os.path.join(staging, "swim", "swim.json") if staging else None
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
    except Exception:  # noqa: BLE001
        return None
    for part, mx in MAX_AGE_H.items():
        p = d.get(part)
        if p and p.get("fetchedAt") and _age_h(p["fetchedAt"]) > mx:
            d[part] = {"ok": False, "stale": True, "fetchedAt": p["fetchedAt"],
                       "error": f"SWIM の{ {'atis': 'ATIS', 'profile': '空港プロファイル', 'notam': 'NOTAM', 'aip': 'AIP'}[part] }が古いため不使用（{p['fetchedAt']}取得）"}
    _drop_stale_airports(d)
    return d


_STALE_NOTE = {"atis": "SWIM の ATIS はこの空港への問い合わせを一時的に止めていて、前回の取得が古いため表示していません。",
               "profile": "SWIM の空港詳細はこの空港への問い合わせを一時的に止めていて、前回の取得が古いため表示していません。"}


def _drop_stale_airports(d):
    """空港ごとの取得時刻（fetchers/swim/run.js が、問い合わせを止めた空港の前回分に付ける）が MAX_AGE_H を超えたら使わない。
    2026-11-24：エラーを返した空港は6時間、データを返せない空港はずっと問い合わせないため、空港ごとに古さが違う。"""
    for part in ("atis", "profile"):
        p = d.get(part) or {}
        by = p.get("byIcao") or {}
        for icao, e in list(by.items()):
            if e and e.get("ok") and e.get("fetchedAt") and _age_h(e["fetchedAt"]) > MAX_AGE_H[part]:
                by[icao] = {"ok": False, "reason": _STALE_NOTE[part], "skipped": e.get("skipped")}
                for k in ("metarByIcao", "tafByIcao"):
                    (p.get(k) or {}).pop(icao, None)
    # NOTAM は古さの上限なし（龍斗さん 2026-12-15 23:11「NOTAMは上限なしでいいよ。…」）。
    # 取れなかった空港は最後に取れた分をそのまま残し、取得に成功したら置き換わる。


def env_note(swim):
    if swim is None:
        return "SWIM 未取得（fetchers/swim/run.js の結果がありません）"
    if not swim.get("envSet"):
        return "SWIM未設定：環境変数 SWIM_USER / SWIM_PASS が未設定です。"
    return None


def _ms_to_iso(ms):
    return dt.datetime.fromtimestamp(ms / 1000, UTC).strftime("%Y-%m-%dT%H:%M:%SZ") if isinstance(ms, (int, float)) else None


def notam_json(swim, airports):
    """NOTAM（SWIM f2dnrq USV001）。airports はパックの NOTAM 対象（SWIM で取った空港）。"""
    note = env_note(swim)
    n = (swim or {}).get("notam") or {}
    out = {"ok": bool(n.get("ok")), "source": "SWIM（国交省）デジタルNOTAM", "fetchedAt": n.get("fetchedAt"),
           "note": note or n.get("note") or n.get("error") or n.get("lastError"), "attempted": bool(n.get("fetchedAt")),
           "airports": {}}
    # 最新の取得が失敗して前回分を表示しているとき、その前回分の取得時刻（龍斗さん 2026-12-15 22:53「1つ目はそれでいいよ」）
    if not out["ok"]:
        carried = n.get("fetchedAtByIcao") or {}
        notes0 = n.get("notesByIcao") or {}
        prev_times = [t for i, t in carried.items() if t and not notes0.get(i) and (not n.get("fetchedAt") or t < n.get("fetchedAt"))]
        if not prev_times and n.get("lastError") and n.get("fetchedAt"):
            prev_times = [n.get("fetchedAt")]   # 取得処理そのものが失敗し、前回の成功分をそのまま残した場合（fetchedAt は前回のまま）
        out["prevFetchedAt"] = max(prev_times) if prev_times else None
    notes = n.get("notesByIcao") or {}
    for icao in airports:
        items = [{"id": it.get("id"), "issued": _ms_to_iso(it.get("issuedEpoch")),
                  "effectiveFrom": _ms_to_iso(it.get("validFromEpoch")), "effectiveTo": _ms_to_iso(it.get("validToEpoch")),
                  "text": it.get("text") or "", "scopes": it.get("scopes")}
                 for it in n.get("items") or [] if it.get("icao") == icao]
        e = {"items": items}
        if (n.get("fetchedAtByIcao") or {}).get(icao):
            e["fetchedAt"] = n["fetchedAtByIcao"][icao]
        if not items:
            e["status"] = notes.get(icao) or (note or ("現在、有効なNOTAMはありません。" if n.get("ok") else (n.get("error") or "未取得")))
        out["airports"][icao] = e
    return out


def atis_json(swim):
    note = env_note(swim)
    a = (swim or {}).get("atis") or {}
    by = a.get("byIcao") or {}
    return {"ok": bool(a.get("ok")), "source": "SWIM（国交省）ATIS", "fetchedAt": a.get("fetchedAt"),
            "note": note or a.get("note") or a.get("error"),
            "airports": {i: {"text": v.get("text"), "fetchedAt": v.get("fetchedAt") or a.get("fetchedAt")} for i, v in by.items() if v and v.get("ok") and v.get("text")},
            "reasons": {i: v.get("reason") for i, v in by.items() if v and not v.get("ok")}}


def profiles(swim):
    """空港ごとの SWIM 空港プロファイル＋AIP Lost Communication。"""
    note = env_note(swim)
    p = (swim or {}).get("profile") or {}
    aip = (swim or {}).get("aip") or {}
    out = {}
    for icao in set((p.get("byIcao") or {}).keys()) | set((aip.get("byIcao") or {}).keys()):
        pr = dict((p.get("byIcao") or {}).get(icao) or {"ok": False, "reason": note or p.get("error") or "SWIM 空港プロファイルを取得できませんでした"})
        pr["fetchedAt"] = pr.get("fetchedAt") or p.get("fetchedAt")   # 問い合わせを止めた空港は前回分の取得時刻
        if pr.get("ok"):  # 旧版の項目名に合わせる
            pr["sunriseJst"], pr["sunsetJst"] = pr.get("sunrise"), pr.get("sunset")
        lc = (aip.get("byIcao") or {}).get(icao)
        if lc:
            pr["lostComm"] = {"ok": bool(lc.get("ok")), "text": lc.get("text"), "url": lc.get("url"), "reason": lc.get("reason"),
                              "fetchedAt": lc.get("fetchedAt") or aip.get("fetchedAt"), "checkedAt": aip.get("fetchedAt")}
        ad2 = (lc or {}).get("ad2")
        if ad2 and (ad2.get("runways") or ad2.get("elevationFt") is not None or ad2.get("freqs")):
            # AIRPORT タブの標高・磁気偏差・滑走路・周波数は AIP（AD 2.2 / 2.12 / 2.18）から（NOAA より正確）
            pr["aip"] = {"url": lc.get("url"), "fetchedAt": lc.get("fetchedAt") or aip.get("fetchedAt"), "checkedAt": aip.get("fetchedAt"),
                         "elevationFt": ad2.get("elevationFt"), "magvar": {k: v for k, v in (ad2.get("magvar") or {}).items() if k != "raw"} or None, "runways": ad2.get("runways") or [],
                         "freqs": ad2.get("freqs") or [], "unparsed": ad2.get("unparsed") or []}
        out[icao] = pr
    return out


# ---------------------------------------------------------------- METAR/TAF の優先順位（lib/metarPriority.js）
def _trim_3h(ms):
    """ms は新しい順で ms[0] が最新。最新の obsTime から 3 時間より古い報は落とす（obsTime 不明は残さない）。最大 12 件。"""
    import datetime as _dt
    def p(x):
        try:
            return _dt.datetime.fromisoformat(str(x).replace("Z", "+00:00"))
        except Exception:  # noqa: BLE001
            return None
    t0 = p((ms[0] or {}).get("obsTime")) if ms else None
    if not t0:
        return ms[:1]
    out = [m for m in ms if (p(m.get("obsTime")) or _dt.datetime.min.replace(tzinfo=_dt.timezone.utc)) >= t0 - _dt.timedelta(hours=3)]
    return out[:12] or ms[:1]


def _metar_obs_iso(text, ref):
    m = re.search(r"\b(\d{2})(\d{2})(\d{2})Z\b", text or "")
    if not m:
        return None
    day, hh, mm = int(m[1]), int(m[2]), int(m[3])
    for back in (0, 1):
        y, mo = ref.year, ref.month - back
        if mo == 0:
            y, mo = y - 1, 12
        try:
            t = dt.datetime(y, mo, day, hh, mm, tzinfo=UTC)
        except ValueError:
            continue
        if t <= ref + dt.timedelta(hours=1):
            return t.strftime("%Y-%m-%dT%H:%M:%SZ")
    return None


def _clean(text):
    return (text or "").strip() or None


def _awc_taf_newer(awc_t, raw):
    """AWC の TAF の発表（ddhhmmZ）が raw より新しいか（SWIM と同じ比べ方）。"""
    m = re.search(r"\b(\d{2})(\d{2})(\d{2})Z\b", raw or "")
    other = f"{m[1]}{m[2]}{m[3]}" if m else ""
    awc_issue = re.search(r"\b(\d{6})Z\b", (awc_t or {}).get("raw") or "")
    return bool(awc_issue and other and awc_issue[1] > other and abs(int(awc_issue[1][:2]) - int(other[:2])) < 2)


def _fresh(wx, e):
    e["ok"] = True
    if e.get("carriedOver"):   # 今回新しい報が取れたので「前回の値」ではない
        e.pop("carriedOver", None)
        e["error"] = None
        e["fetchedAt"] = wx.get("fetchedAt")


def _taf_ddhhmm(raw):
    m = re.search(r"\b(\d{6})Z\b", raw or "")
    return m.group(1) if m else ""


def _time_newer(a, b):
    """ISO 時刻 a が b より新しいか（どちらか不明なら False）。"""
    return bool(a and b and a > b)


def _ddhhmm_newer(a, b):
    """TAF の発表 ddhhmmZ の a が b より新しいか（SWIM と同じ比べ方。どちらか不明なら False）。"""
    return bool(a and b and a > b and abs(int(a[:2]) - int(b[:2])) < 2)


def _best_candidate(cands, newer):
    """cands＝(source, rank, time, raw)。時刻が新しいものを採り、同じ時刻（新旧を決められない時を含む）なら rank の高い出典。"""
    best = None
    for c in cands:
        if best is None:
            best = c
            continue
        if newer(c[2], best[2]):
            best = c
        elif not newer(best[2], c[2]) and c[1] > best[1]:
            best = c
    return best


def apply_priority(wx, swim, targets, ogimet_fn=None, fetched=None, metair=None):
    """wx-brief main と同じ優先順位で、targets（SWIM 対象空港）の METAR/TAF の出典を決める。
    SWIM の空港プロファイルは SWIM への負荷を抑えるため30分ごとの取得なので、AWC の観測（発表）の方が
    新しい時だけ AWC を採る（同時刻以前なら必ず SWIM）。全空港に metarSource/tafSource/category を付ける。"""
    now = dt.datetime.now(UTC)
    note = env_note(swim)
    pr = (swim or {}).get("profile") or {}
    by = pr.get("byIcao") or {}
    for icao, e in wx["airports"].items():
        if fetched is not None and icao not in fetched:
            continue   # 今回は問い合わせなかった海外空港（前回の値をそのまま。出典ラベルも前回のまま）
        if e.get("carriedOver"):
            continue   # 前回パックから引き継いだ値（出典ラベルは取得した時のまま。AWC と上書きしない）
        e["metarSource"] = "AWC" if e.get("metar") else None
        e["tafSource"] = "AWC" if e.get("taf") else None
        if e.get("metar"):
            for m in e["metar"]:
                m["source"] = "AWC"
    for icao in targets:
        e = wx["airports"].setdefault(icao, {"icao": icao, "ok": False, "metar": [], "taf": None, "fetchedAt": wx.get("fetchedAt")})
        p = by.get(icao) or {}
        if note:
            why = "ID/PASSWORD未設定" if swim and not swim.get("envSet") else note
        elif not pr.get("ok") and pr.get("error"):
            why = pr["error"]
        elif p and p.get("ok") is False:
            why = p.get("reason") or "SWIM 空港プロファイルを取得できませんでした"
        elif p.get("ok"):
            why = "SWIM 空港プロファイルの応答にMETAR/TAF本文が含まれていませんでした"
        else:
            why = "SWIM 空港プロファイルを取得できませんでした"
        sm, st = _clean(p.get("metarText")), _clean(p.get("tafText"))
        mm = _clean(((metair or {}).get("metarByIcao") or {}).get(icao))
        mt = _clean(((metair or {}).get("tafByIcao") or {}).get(icao))
        # METAR：発出（観測）時刻が新しい報。同じ時刻なら SWIM > MetAir > AWC（龍斗さん 2026-12-25 14:01 JST「直していい」）
        awc_list = list(e.get("metar") or [])
        awc_m = awc_list[0] if awc_list else None
        cands = []   # (source, rank, time, raw)
        if sm:
            cands.append(("SWIM", 3, _metar_obs_iso(sm, now), sm))
        else:
            e["swimFailReason"] = why
        if mm:
            cands.append(("MetAir", 2, _metar_obs_iso(mm, now), mm))
        if awc_m:
            cands.append(("AWC", 1, awc_m.get("obsTime"), awc_m.get("raw")))
        best = _best_candidate(cands, _time_newer)
        if best and best[0] != "AWC":
            src, _, obs, raw = best
            e["metar"] = _trim_3h([{"raw": raw, "obsTime": obs, "source": src, "fltCat": classify_metar(raw, icao)}] + [
                m for m in awc_list if not obs or (m.get("obsTime") or "") < obs])
            e["metarSource"] = src
            _fresh(wx, e)
        sm_obs = _metar_obs_iso(sm, now) if sm else None
        mm_obs = _metar_obs_iso(mm, now) if mm else None
        if sm and best and best[0] != "SWIM" and awc_m and awc_m.get("obsTime") and sm_obs and awc_m["obsTime"] > sm_obs:
            e["swimFailReason"] = f"SWIM の METAR（{sm_obs[8:10]}日{sm_obs[11:16]}Z）より AWC の観測が新しいため AWC を表示"
        if mm and best and best[0] == "AWC" and awc_m and awc_m.get("obsTime") and mm_obs and awc_m["obsTime"] > mm_obs:
            e["metairFailReason"] = f"MetAir の METAR（{mm_obs[8:10]}日{mm_obs[11:16]}Z）より AWC の観測が新しいため AWC を表示"
        if not e.get("metar") and ogimet_fn:
            og = ogimet_fn(icao) or {"ok": False, "reason": "未確認"}
            if og.get("ok"):
                e["metar"] = [{"raw": og["rawText"], "obsTime": _metar_obs_iso(og["rawText"], now), "source": "OGIMET",
                               "fltCat": classify_metar(og["rawText"], icao)}]
                e["metarSource"] = "OGIMET"
                e["ok"] = True
            else:
                e["ogimetFailReason"] = og.get("reason")
        # TAF：発表時刻が新しい報。同じ時刻なら SWIM > MetAir > AWC
        awc_t = e.get("taf") if e.get("tafSource") == "AWC" else None
        tcands = []   # (source, rank, ddhhmm, raw)
        if st:
            tcands.append(("SWIM", 3, _taf_ddhhmm(st), st))
        else:
            e["swimTafFailReason"] = why
        if mt:
            tcands.append(("MetAir", 2, _taf_ddhhmm(mt), mt))
        if awc_t:
            tcands.append(("AWC", 1, _taf_ddhhmm(awc_t.get("raw")), awc_t.get("raw")))
        tbest = _best_candidate(tcands, _ddhhmm_newer)
        if tbest and tbest[0] != "AWC":
            e["taf"] = {"raw": tbest[3], "issueTime": None, "validFrom": None, "validTo": None, "source": tbest[0]}
            e["tafSource"] = tbest[0]
            _fresh(wx, e)
        if st and tbest and tbest[0] != "SWIM" and _awc_taf_newer(awc_t, st):
            e["swimTafFailReason"] = "SWIM の TAF より AWC の発表が新しいため AWC を表示"
        if mt and tbest and tbest[0] == "AWC" and _awc_taf_newer(awc_t, mt):
            e["metairTafFailReason"] = "MetAir の TAF より AWC の発表が新しいため AWC を表示"
    # SWIM 対象外（海外など）で、今回 AWC に問い合わせて METAR が無かった空港は Ogimet の結果を採る
    for icao, e in wx["airports"].items():
        if icao in targets or (fetched is not None and icao not in fetched) or e.get("metar") or not ogimet_fn:
            continue
        og = ogimet_fn(icao)
        if og and og.get("ok"):
            e["metar"] = [{"raw": og["rawText"], "obsTime": _metar_obs_iso(og["rawText"], now), "source": "OGIMET",
                           "fltCat": classify_metar(og["rawText"], icao)}]
            e["metarSource"] = "OGIMET"
            e["ok"] = True
        elif og:
            e["ogimetFailReason"] = og.get("reason")
    for icao_, e in wx["airports"].items():  # 飛行状態の判定は旧版と同じ（lib/flightCategory.js）。告示空港は 8km/1500ft 基準
        for m in e.get("metar") or []:
            m["fltCat"] = classify_metar(m.get("raw"), icao_)   # 判定できない METAR は None（VFR にしない。画面は「判定不可」・MAP はグレー）
    wx["source"] = "SWIM（空港プロファイル）→ MetAir → AWC（aviationweather.gov）→ Ogimet"
    return wx
