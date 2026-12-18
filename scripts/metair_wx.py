"""
MetAir（気象庁 航空気象情報提供システム www3.metair.go.jp）から国内空港の METAR/SPECI/TAF を取る（15分ごとのパック専用）。
龍斗さん 2026-12-17 01:39 JST「METAIRからもMETAR,TAF,SPECIをとる。」「SWIM→METAIR→AWCの順にする。」
2026-12-17 01:42 JST「15分ごとのパックだけにして、LIVEはAWCのまま」（LIVE ポラーからは呼ばない）
2026-12-17 01:19 JST「強制ログインして問題ないよ。」（他所でログイン中なら強制ログインする）

認証情報は環境変数 METAIR_USER / METAIR_PASS だけから読む（値はログ・ファイル・例外文に出さない）。
未設定なら何も問い合わせず {"ok": False, "reason": "ID/PASSWORD未設定"} を返す（AWC→Ogimet の今までどおりになる）。
取得の流れは旧 wx-brief の fetchers/metair.js・lib/metairSession.js と同じ（ユーザーの Safari で確認済みの URL だけ使う）:
  ログイン  : /metair/view/login/index.html（JSF。javax.faces.ViewState を都度読む）
  METAR 一覧: /metair/view/infoShow/menuList.html?type=HS001
  TAF 一覧  : /metair/view/infoShow/menuList.html?type=HS002A
  本文      : 一覧に埋め込まれた CSA019.html?editPlace=<ICAO>&dataKindCode=... のリンクをそのまま開く
"""
import concurrent.futures
import datetime as dt
import html as htmllib
import json
import http.cookiejar
import os
import re
import time
import urllib.parse
import urllib.request

BASE = "https://www3.metair.go.jp"
LOGIN_URL = BASE + "/metair/view/login/index.html"
METAR_LIST_URL = BASE + "/metair/view/infoShow/menuList.html?type=HS001"
TAF_LIST_URL = BASE + "/metair/view/infoShow/menuList.html?type=HS002A"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
TIMEOUT_S = 15
AJAX_URL = BASE + "/metair/ajax/CSA019/ajaxUpdate"   # 本文ページ CSA019 が電文を読むところ（js/CSA019.js）
OTHER_KEY = ("RJTD", "SAJP82")    # METAR 一覧「空港区分別 › その他飛行場」（まとめて1つ）
AUTO_KEY = ("RJTD", "SAXX95")     # METAR 一覧「従来型 METAR AUTO › 全国」（まとめて1つ）
# 「従来型 METAR AUTO 全国」の報を使うのは、MetAir の一覧が SCAN 形式だけの次の7空港だけ
# （龍斗さん 2026-12-18 12:20 JST「ok」。ほかの空港はこの一覧の AUTO の報を使わない）
AUTO_AIRPORTS = {"RJER", "RJEO", "RJTQ", "RJTH", "RJNO", "RJFC", "ROKJ"}
WORKERS = 4          # 同時に開く本文ページの数（MetAir に負荷をかけない）
BUDGET_S = 120       # 全体の上限。超えたら残りは取らない（パック全体を止めない）
NIL_RE = re.compile(r"\bNIL\s*=?\s*$")
JP_RE = re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]")
LINK_RE = re.compile(r"CSA019\.html\?[^\"'\s>]*?editPlace=([A-Z0-9]{4})[^\"'\s>]*")
OPEN_RE = re.compile(r"openContentsCommon\(\s*'([A-Z0-9]{4})'\s*,\s*'([A-Z0-9]+)'")


class MetairError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


REASON = {"LOGIN_PAGE": "ログインページ取得失敗", "LOGIN_FAILED": "ログイン失敗", "FORCE_LOGIN_FAILED": "強制ログイン失敗",
          "FETCH": "通信エラー", "TIMEOUT": "タイムアウト"}


def _opener():
    jar = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    op.addheaders = [("User-Agent", UA), ("Accept-Language", "ja,en;q=0.8")]
    return op


def _get(op, url, data=None, referer=None):
    req = urllib.request.Request(url, data=urllib.parse.urlencode(data).encode() if data is not None else None)
    if referer:
        req.add_header("Referer", referer)
    if data is not None:
        req.add_header("Content-Type", "application/x-www-form-urlencoded")
    try:
        with op.open(req, timeout=TIMEOUT_S) as r:
            return r.geturl(), r.read().decode("utf-8", "replace")
    except TimeoutError as ex:
        raise MetairError("TIMEOUT") from ex
    except Exception as ex:  # noqa: BLE001  （URL・認証情報を含めない短い理由だけを返す）
        raise MetairError("FETCH") from ex


def _forms(page):
    """ページ内の <form> ごとに action と input（hidden/submit）を読む。"""
    out = []
    for fm in re.finditer(r"<form\b([^>]*)>([\s\S]*?)</form>", page, re.I):
        attrs, body = fm.group(1), fm.group(2)
        act = re.search(r'action="([^"]*)"', attrs)
        inputs = []
        for im in re.finditer(r"<input\b([^>]*)>", body, re.I):
            a = im.group(1)
            g = lambda k: (re.search(k + r'="([^"]*)"', a) or [None, None])[1]  # noqa: E731
            inputs.append({"type": (g("type") or "text").lower(), "name": g("name"), "value": htmllib.unescape(g("value") or "")})
        out.append({"action": htmllib.unescape(act.group(1)) if act else "", "inputs": inputs})
    return out


def _logged_in(page, url=""):
    # ログインできるとフレームの画面 /metair/view/start/XS001.html に移る（「ログアウト」はその中のヘッダーにある）
    if "/view/start/" in (url or "") or "<frameset" in (page or ""):
        return True
    return "ログアウト" in page and 'name="loginForm:password"' not in page


def _force_prompt(page):
    # 他所でログイン中のとき、ログイン画面は confirmDialog を "true" にして返す（js/index.js が「強制ログインしますか？」を出す）
    return bool(re.search(r'id="confirmDialog">\s*true\s*<', page or ""))


def login(op):
    """ログインする。他所でログイン中なら、そのページにある強制ログインのボタンを押す（2026-12-17 01:19 の許可）。"""
    user, pw = os.environ.get("METAIR_USER"), os.environ.get("METAIR_PASS")
    try:
        url, page = _get(op, LOGIN_URL)
    except MetairError as ex:
        raise MetairError("LOGIN_PAGE") from ex
    form = next((f for f in _forms(page) if any(i["name"] == "loginForm:username" for i in f["inputs"])), None)
    if not form:
        raise MetairError("LOGIN_PAGE")
    data = {i["name"]: i["value"] for i in form["inputs"] if i["name"] and i["type"] == "hidden"}
    data.update({"loginForm:username": user, "loginForm:password": pw, "loginForm:doLogin": "ログイン"})
    url, page = _get(op, urllib.parse.urljoin(url, form["action"] or LOGIN_URL), data, referer=url)
    if _logged_in(page, url):
        return
    # 強制ログイン：他所でログイン中の確認が出たときだけ、そのページにある「force／強制」のボタンを押す（ボタン名は作らない）
    # 強制ログインのボタンは普通のログイン画面にも隠れているので、確認が出ていないとき（ID/パスワード違いなど）は押さない
    for f in (_forms(page) if _force_prompt(page) else []):
        btn = next((i for i in f["inputs"] if i["type"] == "submit" and i["name"]
                    and re.search(r"force|強制", (i["name"] or "") + i["value"], re.I)), None)
        if not btn:
            continue
        d = {i["name"]: i["value"] for i in f["inputs"] if i["name"] and i["type"] == "hidden"}
        if any(i["name"] == "loginForm:username" for i in f["inputs"]):
            d.update({"loginForm:username": user, "loginForm:password": pw})
        d["loginForm:forceflg"] = "true"   # 画面では type="text" の隠し欄。ブラウザの確認で "true" にして送る
        d[btn["name"]] = btn["value"]
        url2, page2 = _get(op, urllib.parse.urljoin(url, f["action"] or LOGIN_URL), d, referer=url)
        if _logged_in(page2, url2):
            return
        raise MetairError("FORCE_LOGIN_FAILED")
    raise MetairError("LOGIN_FAILED")


def extract_links(page, base_url, want):
    """一覧ページの各空港 → (editPlace, dataKindCode)。
    2026-12-18 の実際の一覧は、リンクではなく openContentsCommon('RJCC', 'SAJP', ...) の形で、本文は CSA019 が Ajax で読む。
    dataKindCode が SCAN の空港（SCAN 形式）は入れない（龍斗さん 2026-12-17 01:51 JST「SCAN形式は使わない」）。
    以前の形（CSA019.html?editPlace=... のリンク）も読めるようにしておく。"""
    out = {}
    for m in OPEN_RE.finditer(page or ""):
        icao, kind = m.group(1), m.group(2)
        if icao in want and icao not in out and kind != "SCAN":
            out[icao] = (icao, kind)
    for m in LINK_RE.finditer(page or ""):
        icao = m.group(1)
        k = re.search(r"dataKindCode=([A-Z0-9]+)", m.group(0))
        kind = k.group(1) if k else ""
        if icao in want and icao not in out and kind != "SCAN":
            out[icao] = (icao, kind)
    return out


def extract_report(page):
    """CSA019 本文から、"METAR"／"SPECI"／"TAF" で始まる電文を1通取り出す（旧 fetchers/metair.js と同じ判定）。
    'METAR xxxx NIL'（観測なし）は報ではないので None。
    「METAR」で始まらない SCAN 形式の観測は取り出さない（使わない）。龍斗さん 2026-12-17 01:51 JST「SCAN形式は使わない」"""
    if not page:
        return None
    t = re.sub(r"<script[\s\S]*?<\/script>|<style[\s\S]*?</style>", " ", page, flags=re.I)
    t = re.sub(r"<br\s*/?>", "\n", t, flags=re.I)
    t = htmllib.unescape(re.sub(r"<[^>]+>", "\n", t)).replace("\xa0", " ")
    lines = [x.strip() for x in t.split("\n") if x.strip()]
    i0 = next((i for i, x in enumerate(lines) if re.match(r"^(METAR|SPECI|TAF)\b", x)), None)
    if i0 is None:
        return None
    got = []
    for i in range(i0, min(len(lines), i0 + 15)):
        if i > i0 and JP_RE.search(lines[i]):
            break
        got.append(lines[i])
        if "=" in lines[i]:
            break
    raw = re.sub(r"\s+", " ", " ".join(got)).strip().rstrip("=").strip()
    if not raw or NIL_RE.search(raw + "=") or re.search(r"\bNIL$", raw):
        return None
    if not raw.startswith("TAF") and entirely_missing(raw):
        return None   # 全部欠測の報は使わない（次の取得先 AWC → Ogimet へ）。龍斗さん 2026-12-17 01:51 JST「全部欠測の報は表示しない」
    return raw


WIND_RE = re.compile(r"^(?:\d{3}|VRB|/+)(?:\d{2,3}|/+)(?:G(?:\d{2,3}|/+))?(?:KT|MPS)$")
VIS_RE = re.compile(r"^(?:\d{4}|/+|\d+(?:/\d+)?SM|M?\d+(?:/\d+)?SM|P\d+SM)$")


def entirely_missing(raw):
    """METAR/SPECI の「全部欠測」＝風と視程がどちらも欠測（// だけ）。龍斗さん 2026-12-17 01:51 JST「全部欠測の報は表示しない」
    （例：RJKN の /////KT）。風か視程のどちらかが読めていれば全部欠測ではない。CAVOK・風のあとの dddVddd は飛ばして視程を見る。"""
    toks = (raw or "").split()
    i = next((k for k, t in enumerate(toks) if re.fullmatch(r"\d{6}Z", t)), None)
    if i is None:
        return False
    wind = vis = None
    for t in toks[i + 1:]:
        if wind is None:
            if t in ("AUTO", "COR"):
                continue
            if WIND_RE.match(t):
                wind = t
            continue
        if re.fullmatch(r"\d{3}V\d{3}", t):
            continue
        if t == "CAVOK":
            vis = t
        elif VIS_RE.match(t) or t.startswith("R") and "/" in t:
            vis = t
        break
    if wind is None or vis is None:
        return False
    wind_missing = wind.replace("KT", "").replace("MPS", "").strip("/") == ""
    vis_missing = vis.strip("/") == ""
    return wind_missing and vis_missing


REPORT_RE = re.compile(r"^[ \t]*(METAR|SPECI|TAF)\b.*?(?:=|(?=^[ \t]*(?:METAR|SPECI|TAF)\b)|\Z)", re.M | re.S)


def reports_in(html_text):
    """Ajax の html（<PRE> の中に見出し行と電文）から、METAR/SPECI/TAF の電文を全部取り出す。
    SCAN 形式（「SCAN RJER …」の次の行が「RJER 180300Z …」で METAR で始まらない）は取り出さない。"""
    if not html_text:
        return []
    t = re.sub(r"<br\s*/?>", "\n", html_text, flags=re.I)
    t = htmllib.unescape(re.sub(r"<[^>]+>", "\n", t)).replace("\xa0", " ")
    out = []
    for m in REPORT_RE.finditer(t):
        raw = re.sub(r"\s+", " ", m.group(0)).strip().rstrip("=").strip()
        if raw:
            out.append(raw)
    return out


def _usable(raw, kind):
    if not raw:
        return False
    if NIL_RE.search(raw + "=") or re.search(r"\bNIL$", raw):
        return False
    if kind == "taf":
        return raw.startswith("TAF")
    return not raw.startswith("TAF") and not entirely_missing(raw)


def _obs_key(raw):
    m = re.search(r"\b(\d{2})(\d{2})(\d{2})Z\b", raw or "")
    return m.group(0) if m else ""


def _ajax(op, key):
    q = urllib.parse.urlencode({"contentsType": 1, "dbKey": f"{key[0]},{key[1]}", "lastDate": "null"})
    _, body = _get(op, AJAX_URL + "?" + q)
    try:
        return json.loads(body).get("dataSet") or []
    except Exception as ex:  # noqa: BLE001
        raise MetairError("FETCH") from ex


def _newest(datasets_reports, kind):
    """datasets_reports: [(dataset date, raw)] 新しい順に見て、使える最新の報を返す。
    最新の METAR/SPECI が全部欠測なら使わない（それより古い MetAir の報にも戻らない。次の取得先 AWC → Ogimet へ）。"""
    if not datasets_reports:
        return None, "本文なし"
    def key(dr):
        d = re.sub(r"\D", "", dr[0])[:14]
        return (d, _obs_key(dr[1]))
    top = max(key(dr) for dr in datasets_reports)
    latest = [r for dr in datasets_reports if key(dr)[:1] == top[:1] for r in [dr[1]]]
    ok = [r for r in latest if _usable(r, kind)]
    if ok:
        return ok[-1], None
    if kind == "metar" and any(entirely_missing(r) for r in latest):
        return None, "全部欠測"
    return None, "本文なし"


def fetch(icaos):
    """icaos（国内空港）の MetAir 最新報。戻り値:
    {"ok", "fetchedAt", "reason", "metarByIcao": {icao: raw}, "tafByIcao": {icao: raw}, "metarFail": {icao: 理由}, "tafFail": {...}}"""
    now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    res = {"ok": False, "fetchedAt": now, "reason": None, "metarByIcao": {}, "tafByIcao": {}, "metarFail": {}, "tafFail": {}}
    if not os.environ.get("METAIR_USER") or not os.environ.get("METAIR_PASS"):
        res["reason"] = "ID/PASSWORD未設定"
        return res
    want = {i.upper() for i in icaos}
    t0 = time.time()
    op = _opener()
    try:
        login(op)
        _, ml = _get(op, METAR_LIST_URL)
        mlinks = extract_links(ml, METAR_LIST_URL, want)
        try:
            _, tl = _get(op, TAF_LIST_URL)
            tlinks = extract_links(tl, TAF_LIST_URL, want)
        except MetairError as ex:
            tlinks, res["tafListReason"] = {}, REASON.get(ex.code, "取得失敗")
    except MetairError as ex:
        res["reason"] = REASON.get(ex.code, "取得失敗")
        return res
    jobs = [("metar", i, k) for i, k in mlinks.items()] + [("taf", i, k) for i, k in tlinks.items()]
    jobs += [("other", None, OTHER_KEY), ("auto", None, AUTO_KEY)]
    cand = {i: [] for i in want}      # icao -> [(dataset date, raw)]
    tcand = {i: [] for i in want}
    fails = {}

    def one(job):
        kind, icao, key = job
        if time.time() - t0 > BUDGET_S:
            return kind, icao, None, "時間切れ"
        try:
            return kind, icao, _ajax(op, key), None
        except MetairError as ex:
            return kind, icao, None, REASON.get(ex.code, "取得失敗")

    with concurrent.futures.ThreadPoolExecutor(WORKERS) as ex:
        for kind, icao, ds, why in ex.map(one, jobs):
            if ds is None:
                if icao:
                    (res["metarFail"] if kind == "metar" else res["tafFail"])[icao] = why
                continue
            for x in ds:
                d = str(x.get("date") or "")
                for raw in reports_in(x.get("html")):
                    m = re.match(r"(?:METAR|SPECI|TAF)\s+(?:COR\s+|AMD\s+)?([A-Z]{4})\b", raw)
                    st = m.group(1) if m else icao
                    if kind == "taf":
                        if raw.startswith("TAF") and icao in tcand:
                            tcand[icao].append((d, raw))
                    elif not raw.startswith("TAF") and st in cand:
                        if kind == "auto" and st not in AUTO_AIRPORTS:
                            continue   # AUTO 全国の一覧は7空港以外には使わない（その空港の通常の METAR を使う）
                        cand[st].append((d, raw))
    for icao in want:
        raw, why = _newest(cand[icao], "metar")
        if raw:
            res["metarByIcao"][icao] = raw
        else:
            res["metarFail"].setdefault(icao, why)
        if icao in tlinks:
            raw, why = _newest(tcand[icao], "taf")
            if raw:
                res["tafByIcao"][icao] = raw
            else:
                res["tafFail"].setdefault(icao, why)
        else:
            res["tafFail"].setdefault(icao, res.get("tafListReason") or "一覧に見つかりません")
    res["ok"] = bool(res["metarByIcao"] or res["tafByIcao"])
    if not res["ok"]:
        res["reason"] = "MetAir から METAR/TAF を取得できませんでした"
    return res
