"""Jetstar Japan 公式時刻表 PDF の「注釈」（例:「12/25-1/04 運航」「日曜、11/02,21、1月の火木、2/20以降の月土運航」
「10/25-30、11月の火水木日 運休 ※11/22は運航」）を、ダイヤ期間内の運航日の集合に直す。読めない注釈は None（推測しない）。
運航日の集合は「期間＋曜日」の行に分ける（segments）。時刻表パックの1行＝1区間（days/from/to）で正確に表せる形。"""
import datetime as dt
import re

WD = {"月": 0, "火": 1, "水": 2, "木": 3, "金": 4, "土": 5, "日": 6}
WDS = r"[月火水木金土日]+曜?"


def _days(a, b):
    d = a
    while d <= b:
        yield d
        d += dt.timedelta(days=1)


def _date(m, d, start, end):
    for y in (start.year, end.year):
        try:
            x = dt.date(y, m, d)
        except ValueError:
            continue
        if start - dt.timedelta(days=40) <= x <= end + dt.timedelta(days=40):
            return x
    return None


def _wdset(s):
    s = s.replace("曜", "")
    if s == "毎日":
        return set(range(7))
    if not s or any(c not in WD for c in s):
        return None
    return {WD[c] for c in s}


def _month_range(m1, m2, start, end):
    a = _date(m1, 1, start, end)
    b0 = _date(m2, 1, start, end)
    if not a or not b0:
        return None
    b = (b0.replace(day=28) + dt.timedelta(days=4))
    b = b - dt.timedelta(days=b.day)   # 月末
    return a, b


def _item(it, start, end):
    """注釈の1項目 → 日付の集合。読めなければ None。"""
    it = it.strip()
    if not it:
        return set()
    m = re.fullmatch(r"(.+?)\s*の\s*(毎日|" + WDS + ")", it)
    if m:
        scope, wds = m[1].strip(), _wdset(m[2])
        if wds is None:
            return None
        rng = _scope(scope, start, end)
        if rng is None:
            return None
        a, b = rng
        return {d for d in _days(max(a, start), min(b, end)) if d.weekday() in wds}
    if re.fullmatch(WDS, it):   # 「日曜」＝期間中のその曜日
        wds = _wdset(it)
        return {d for d in _days(start, end) if d.weekday() in wds}
    m = re.fullmatch(r"(\d{1,2})/(\d{1,2})以降", it)
    if m:
        a = _date(int(m[1]), int(m[2]), start, end)
        return set(_days(a, end)) if a else None
    # 日付の並び：M/D[,D|,D-D|-D|-M/D]...
    out, month = set(), None
    for part in it.split(","):
        part = part.strip()
        m = re.fullmatch(r"(?:(\d{1,2})/)?(\d{1,2})(?:-(?:(\d{1,2})/)?(\d{1,2}))?", part)
        if not m:
            return None
        if m[1]:
            month = int(m[1])
        if month is None:
            return None
        a = _date(month, int(m[2]), start, end)
        if not a:
            return None
        if m[4]:
            if m[3]:
                month = int(m[3])
            b = _date(month, int(m[4]), start, end)
            if not b or b < a:
                return None
            out |= set(_days(a, b))
        else:
            out.add(a)
    return out


def _scope(scope, start, end):
    m = re.fullmatch(r"(\d{1,2})月(?:-(\d{1,2})月)?", scope)
    if m:
        return _month_range(int(m[1]), int(m[2] or m[1]), start, end)
    m = re.fullmatch(r"(\d{1,2})/(\d{1,2})以降", scope)
    if m:
        a = _date(int(m[1]), int(m[2]), start, end)
        return (a, end) if a else None
    m = re.fullmatch(r"(\d{1,2})/(\d{1,2})-(?:(\d{1,2})/)?(\d{1,2})", scope)
    if m:
        a = _date(int(m[1]), int(m[2]), start, end)
        b = _date(int(m[3] or m[1]), int(m[4]), start, end)
        return (a, b) if a and b and a <= b else None
    return None


def _items(text, start, end):
    out = set()
    for it in re.split(r"[、と]", text):
        s = _item(it, start, end)
        if s is None:
            return None
        out |= s
    return out


def operating_dates(note, start, end):
    """戻り値 (運航日の集合 or None＝読めない, 毎日運航か)。注釈が無い・時刻の補足だけの時は (全日, True)。"""
    allset = set(_days(start, end))
    note = (note or "").strip()
    m = re.match(r"^(.*?)\s*(運航|運休)(.*)$", note)
    if not m or re.search(r"は\s*\S*(運航|運休)", m[1] + m[2]) and not m[1]:
        return (allset, True) if not re.search(r"運航|運休", note) else (None, False)
    body, kind, rest = m[1].strip(" 、"), m[2], m[3]
    if re.search(r"は$", body):   # 「11/22は運航」だけ等の形は想定外
        return None, False
    s = _items(body, start, end)
    if s is None:
        return None, False
    res = (s if kind == "運航" else allset - s) & allset
    for ex in re.finditer(r"※\s*([\d/,\-、]+)\s*は\s*(運航|運休)", rest):   # 例外「※11/22は運航」
        e = _items(ex[1], start, end)
        if e is None:
            return None, False
        res = (res | e) & allset if ex[2] == "運航" else res - e
    if re.search(r"運航|運休", re.sub(r"※\s*[\d/,\-、]+\s*は\s*(運航|運休)", "", rest)):
        return None, False   # ほかにも運航・運休の条件がある（読めない）
    return res, res == allset


def segments(dates):
    """運航日の集合 → [(from, to, 曜日ビット)]。各区間は「from〜to のうち、その曜日の日はすべて運航・それ以外は運航なし」を満たす。"""
    out = []
    ds = sorted(dates)
    i = 0
    while i < len(ds):
        a, mask, b = ds[i], {ds[i].weekday()}, ds[i]
        j = i + 1
        while j < len(ds):
            nm = mask | {ds[j].weekday()}
            if all((d in dates) for d in _days(a, ds[j]) if d.weekday() in nm):
                mask, b, j = nm, ds[j], j + 1
            else:
                break
        out.append((a, b, sum(1 << w for w in mask)))
        i = j
    return out
