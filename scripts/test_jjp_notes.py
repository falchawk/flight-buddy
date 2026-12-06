"""Jetstar 公式時刻表 PDF の注釈 → 運航日（scripts/jjp_notes.py）と時刻表パックの行のテスト（通信なし）。
注釈の例は 2026年10月25日～2027年3月27日 の公式 PDF（gk_timetable_26nwdom）のもの。"""
import datetime as dt
import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import jjp_notes as J  # noqa: E402
from flights_pack import build_flights  # noqa: E402

S, E = dt.date(2026, 10, 25), dt.date(2027, 3, 27)
D = lambda m, d: dt.date(2026 if m >= 10 else 2027, m, d)  # noqa: E731
NOTES = [
    "12/25-1/04 運航", "11/21 運航", "11/22,23 運航", "10/27,31、11/07,10,14,17,21,24,28 運休",
    "日曜、11/02,21,23、12/05,26,28-29,31、1/02,04、1月の火木、1/11、2/20以降の月土運航",
    "12/25,30、1/01、1月の水曜、2/12以降の金曜運航",
    "12/08-10,15-17,22-24,30、1/06-2/25 の火水木、3月の水曜運航", "12/08-10,15-17,22-24,30、1/06-2/25 の火水木、3月の水曜運休",
    "10/25-12/05の毎日と12/07-3/27の月火木土運航 10/25は12:30発14:30着",
    "10/25-30、11月の火水木日、12/06、1月の火水木、1/17,24,31、2/01-05,07-10,14-18,23-25、3/02-04,09-11 運休 ※11/22は運航",
    "10/29、11月の水木、1/06,13-14,19-21,26-28、2月の月火水木金運休 ※2/11,23は運航", "10月-11月の火土運航",
    "12/25,27,30、1/03 運航、12/30は5分遅発遅着", "日曜は15分早発早着", "10/25 は5分遅発遅着", "",
    "10/25,28,30-31、11/01-04,08,11,15,18,20,22-23,25,27,29、12/01-1/05、1/06-3/26の水金日、2/11,23 運航",
    "12/08-24の火水木、12/30、1/06-2/25の火水木、3月の水曜運休", "10/27-12/30の火水木、 1月の火水木、2/02-18の月火水木、2/23-3/24の火水運休",
]


class Notes(unittest.TestCase):
    def ops(self, n):
        s, _ = J.operating_dates(n, S, E)
        self.assertIsNotNone(s, n)
        return s

    def test_simple(self):
        self.assertEqual(self.ops("12/25-1/04 運航"), {D(12, 25) + dt.timedelta(days=i) for i in range(11)})
        self.assertEqual(self.ops("11/21 運航"), {D(11, 21)})
        self.assertEqual(self.ops("11/22,23 運航"), {D(11, 22), D(11, 23)})
        off = self.ops("10/27,31、11/07,10,14,17,21,24,28 運休")
        self.assertNotIn(D(11, 21), off)
        self.assertIn(D(11, 22), off)
        self.assertEqual(len(off), 154 - 9)

    def test_weekday_scopes(self):
        s = self.ops("日曜、11/02,21,23、12/05,26,28-29,31、1/02,04、1月の火木、1/11、2/20以降の月土運航")
        self.assertIn(D(12, 6), s)        # 日曜
        self.assertNotIn(D(12, 7), s)     # 月曜（2/20 より前）
        self.assertIn(D(1, 5), s)         # 1月の火曜
        self.assertIn(D(2, 22), s)        # 2/20 以降の月曜
        self.assertNotIn(D(2, 23), s)     # 火曜
        s = self.ops("12/08-10,15-17,22-24,30、1/06-2/25 の火水木、3月の水曜運休")
        self.assertNotIn(D(12, 8), s)
        self.assertIn(D(12, 11), s)
        self.assertNotIn(D(3, 3), s)      # 3月の水曜
        self.assertIn(D(3, 4), s)
        self.assertEqual(len(self.ops("10月-11月の火土運航")), 10)

    def test_exceptions_and_time_remarks(self):
        s = self.ops("10/25-30、11月の火水木日、12/06、1月の火水木、1/17,24,31、2/01-05,07-10,14-18,23-25、3/02-04,09-11 運休 ※11/22は運航")
        self.assertIn(D(11, 22), s)       # 11月の日曜だが ※ で運航
        self.assertNotIn(D(11, 29), s)
        self.assertEqual(J.operating_dates("日曜は15分早発早着", S, E)[1], True)   # 時刻の補足だけ＝毎日
        self.assertEqual(J.operating_dates("", S, E)[1], True)

    def test_unknown_is_none(self):
        self.assertIsNone(J.operating_dates("隔週運航", S, E)[0])
        self.assertIsNone(J.operating_dates("11/21 運航 12/01は運休", S, E)[0])

    def test_segments_are_exact_for_all_notes(self):
        for n in NOTES:
            s = self.ops(n)
            back = set()
            for a, b, mask in J.segments(s):
                d = a
                while d <= b:
                    if mask & (1 << d.weekday()):
                        back.add(d)
                    d += dt.timedelta(days=1)
            self.assertEqual(back, s, n)


class Pack(unittest.TestCase):
    def test_jetstar_rows_keep_periods_no_daily_duplicates(self):
        here = os.path.dirname(os.path.abspath(__file__))
        js = ("global.window=undefined;const fs=require('fs');"
              "const F=require(process.argv[1]);"
              "console.log(JSON.stringify(F.parseJjpText(fs.readFileSync(process.argv[2],'utf8'))));")
        try:
            flights = json.loads(subprocess.check_output(
                ["node", "-e", js, os.path.join(here, "..", "fetchers", "flights", "fetchers", "flights.js"),
                 os.path.join(here, "fixtures", "jjp_timetable_excerpt.txt")], stderr=subprocess.DEVNULL))
        except (subprocess.CalledProcessError, FileNotFoundError):
            self.skipTest("fetchers/flights/data/airports.json が無い環境")
        self.assertTrue(any(f["number"] == "303" and f["note"] == "12/25-1/04 運航" for f in flights))
        st = {"fetchedAt": "x", "byAirline": {"JJP": {"ok": True, "source": "official-pdf", "flights": flights,
                                                       "season": {"start": "2026-10-25", "end": "2027-03-27"}}}}
        rows = build_flights(st, {"airports": {}}, "/nonexistent.json")["rows"]
        gk = [r for r in rows if r[0] in ("GK303", "GK304", "GK404", "GK409", "GK445", "GK448")]
        self.assertFalse([r for r in gk if r[6] == 127 and not r[7]])   # 期間なし・毎日の行は無い

        def on(date):
            out = []
            for r in gk:
                if r[7] <= date.isoformat() <= r[8] and r[6] & (1 << date.weekday()):
                    out.append((r[0], r[3]))
            return sorted(out)
        self.assertEqual([x for x in on(dt.date(2026, 12, 6)) if x[0] == "GK303"], [])                    # 12/06 は GK303 なし
        self.assertEqual([x for x in on(dt.date(2026, 12, 26)) if x[0] == "GK303"], [("GK303", "06:10")])
        self.assertEqual([x for x in on(dt.date(2026, 11, 21)) if x[0] == "GK303"], [("GK303", "10:45")])
        for d in (dt.date(2026, 12, 6), dt.date(2026, 12, 8), dt.date(2027, 1, 13), dt.date(2027, 3, 3)):
            nums = [x[0] for x in on(d)]
            self.assertEqual(len(nums), len(set(nums)), d)   # 同じ便名が同じ日に2本以上ない


if __name__ == "__main__":
    unittest.main()
