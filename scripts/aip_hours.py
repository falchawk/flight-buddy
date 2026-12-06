"""国内空港の運用時間を AIP AD 2.3「AD Administration」から読む（UTC → JST）。
AD 2.3 が AD 2.20 を参照する空港（例 RJFF「H24 (See AIP RJFF AD2.20)」）は、AD 2.20 の
「No take off or landing shall be permitted during the hours from 1300 UTC to 2200 UTC」から実際に離着陸できる時間を出す（RJFF → 0700-2200 JST）。
本文は SWIM の AIP キャッシュ（aip-text/<ICAO>.txt.gz）を優先し、無い空港だけ手元の控え（fb-work/aip/<ICAO>.txt）。AIP が無い空港は None（画面は未取得）。"""
import gzip
import os
import re

AIP_DIRS = [os.environ.get("AIP_CACHE_DIR") or "/workspace/fb-staging/aip-text", "/workspace/fb-work/aip"]
RANGE = re.compile(r"(?<![\d/])(\d{4})\s*-\s*(\d{4})(?![\d/]|\s*(?:st|nd|rd|th)\b)")


def aip_text(icao, dirs=None):
    for d in dirs or AIP_DIRS:
        for name, op in ((f"{icao}.txt.gz", lambda p: gzip.open(p, "rt", encoding="utf-8", errors="replace")),
                         (f"{icao}.txt", lambda p: open(p, encoding="utf-8", errors="replace"))):
            p = os.path.join(d, name)
            if os.path.exists(p):
                with op(p) as f:
                    return f.read()
    return None


def ad_administration(text):
    """AD 2.3 の 1 AD Administration の値（空白を1つにまとめた原文）。無ければ None。"""
    m = re.search(r"AD 2\.3 OPERATIONAL HOURS(.*?)AD 2\.4\b", text or "", re.S)
    if not m:
        return None
    m2 = re.search(r"\n\s*(?:1\s+)?AD Administration\s+(.*?)\n\s*2\s+\S", m[1], re.S)
    if not m2:
        return None
    v = re.sub(r"(?m)^\s*1\s*$", "", m2[1])   # 項番「1」が値の途中の行に来る組版（例 RJTC）
    return re.sub(r"\s+", " ", v).strip() or None


def _jst(hhmm):
    h, m = int(hhmm[:2]), int(hhmm[2:])
    t = (h * 60 + m + 9 * 60) % 1440
    return f"{t // 60:02d}{t % 60:02d}"


def _jst_range(a, b):
    ja, jb = _jst(a), _jst(b)
    return f"{ja}-{'2400' if jb == '0000' else jb}"


def curfew_from_ad220(text):
    """AD 2.20 の「No take off or landing ... from HHMM UTC to HHMM UTC」→ 離着陸できる時間（JST）。無ければ None。"""
    m = re.search(r"AD 2\.20 LOCAL TRAFFIC REGULATIONS(.*)", text or "", re.S)
    if not m:
        return None
    m2 = re.search(r"No take[- ]?off or landing shall be permitted during the hours from (\d{4}) ?UTC to (\d{4}) ?UTC", m[1])
    if not m2:
        return None
    return _jst_range(m2[2], m2[1]) + " JST"   # 禁止の終わり〜禁止の始まり＝離着陸できる時間


def display_hours(raw, text=None):
    """戻り値 (表示, 読み方があいまいか)。"""
    if not raw:
        return None, False
    if re.search(r"\bSee\b.*AD ?2\.?20", raw, re.I):
        c = curfew_from_ad220(text)
        if c:
            return c, False
        return None, True
    if re.fullmatch(r"H24\.?", raw):
        return "24H", False
    if re.fullmatch(r"(Nil|None)\.?", raw, re.I):
        return "Nil（AIP）", False
    m = re.fullmatch(r"(\d{4})\s*-\s*(\d{4})(\s+Daily)?", raw)
    if m:
        return _jst_range(m[1], m[2]) + " JST", False
    # それ以外（曜日・季節・PN などの条件つき）：[ ] の外の時間帯だけ JST に直し、条件の文言はそのまま。[ ] 内は UTC のまま
    parts = re.split(r"(\[[^\]]*\])", raw)
    out = []
    for p in parts:
        if p.startswith("["):
            out.append(p[:-1] + " UTC]")
        else:
            out.append(RANGE.sub(lambda m: _jst_range(m[1], m[2]) + " JST", p))
    return "".join(out), True


def source_of(entry):
    """出典表記（AIP の項番）。AD 2.3 が AD 2.20 を参照して離着陸可能時間を出した時は両方"""
    if not entry:
        return None
    return "AIP AD 2.3 / AD 2.20" if re.search(r"AD\s?2\.20", entry[2] or "") else "AIP AD 2.3"


def load_all(airports, dirs=None):
    """{ICAO: (表示, あいまいか, 原文)}（国内 RJ/RO で AIP 本文がある空港だけ）"""
    res = {}
    for icao in airports:
        if not re.match(r"R[JO]", icao):
            continue
        t = aip_text(icao, dirs)
        if not t:
            continue
        raw = ad_administration(t)
        disp, amb = display_hours(raw, t)
        if disp:
            res[icao] = (disp, amb, raw)
    return res
