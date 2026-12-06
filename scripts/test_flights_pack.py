"""ODPT の同一便・別期間の行が潰れないこと（7G070 が土曜に「運航なし」になった不具合の再発防止）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from flights_pack import build_flights  # noqa: E402


def odpt_row(days, f, t):
    return {"op": "ANA", "airline": "SFJ", "nums": ["7G070"], "dep": "KKJ", "arr": "HND", "std": "06:10", "sta": "07:40",
            "type": "32F", "days": days, "from": f, "to": t, "note": ""}


class OdptPeriods(unittest.TestCase):
    def test_same_flight_different_periods_all_kept(self):
        rows = [odpt_row(16, "2026-12-20", "2026-12-31"), odpt_row(97, "2026-11-01", "2026-12-31"),
                odpt_row(14, "2026-12-27", "2026-12-31"), odpt_row(97, "2026-11-01", "2026-12-31")]  # 最後は完全重複
        out = build_flights({"fetchedAt": "x", "odptFull": {"ok": True, "rows": rows, "airports": {}}}, {"airports": {}},
                            "/nonexistent.json")
        got = sorted((r[6], r[7], r[8]) for r in out["rows"] if r[0] == "7G70")
        self.assertEqual(got, sorted([(16, "2026-12-20", "2026-12-31"), (97, "2026-11-01", "2026-12-31"),
                                      (14, "2026-12-27", "2026-12-31")]))

    def test_byairline_odpt_does_not_duplicate_full_rows(self):
        """byAirline の JAL（出典名 "odpt"・期間なし）が ODPT 全期間データの便を「毎日・期間なし」で二重にしないこと（v1.9.71 の回帰）。"""
        full = [{"op": "JAL", "airline": "JAL", "nums": ["JL107"], "dep": "HND", "arr": "ITM", "std": "08:30", "sta": "09:40",
                 "type": "", "days": 127, "from": "2026-10-25", "to": "2027-01-04", "note": ""},
                {"op": "JAL", "airline": "JAL", "nums": ["JL107"], "dep": "HND", "arr": "ITM", "std": "08:20", "sta": "09:30",
                 "type": "788", "days": 127, "from": "2027-01-05", "to": "2027-03-27", "note": ""},
                {"op": "JAL", "airline": "JAL", "nums": ["JL123"], "dep": "HND", "arr": "ITM", "std": "12:00", "sta": "13:10",
                 "type": "", "days": 16, "from": "2026-11-01", "to": "2026-12-31", "note": ""}]
        by = {"JAL": {"ok": True, "source": "odpt", "flights": [
            {"number": "107", "depIcao": "HND", "arrIcao": "ITM", "depTime": "08:20", "arrTime": "09:30", "aircraftType": "788"},
            {"number": "123", "depIcao": "HND", "arrIcao": "ITM", "depTime": "12:05", "arrTime": "13:15", "aircraftType": ""},
            {"number": "999", "depIcao": "HND", "arrIcao": "ITM", "depTime": "20:00", "arrTime": "21:10", "aircraftType": ""}]}}
        out = build_flights({"fetchedAt": "x", "odptFull": {"ok": True, "rows": full, "airports": {}}, "byAirline": by},
                            {"airports": {}}, "/nonexistent.json")
        got = sorted((r[0], r[3], r[7]) for r in out["rows"])
        self.assertEqual(got, [("JL107", "08:20", "2027-01-05"), ("JL107", "08:30", "2026-10-25"),
                               ("JL123", "12:00", "2026-11-01"), ("JL999", "20:00", "")])  # ODPT 全期間に無い便だけ補完


class NoDak(unittest.TestCase):
    def test_dak_removed_everywhere(self):
        """第一航空（DAK）はどの出典から来ても行にも会社一覧にも入れない。CUK は残す。"""
        ra = {"ok": True, "fetchedAt": "x", "schedule": {"from": "2026-12-01", "until": "2027-03-27"},
              "flights": [{"c2": "DAK", "number": 101, "dep": "RJTT", "arr": "RJTO", "depTime": "09:00", "arrTime": "09:40"},
                          {"c2": "CUK", "number": 101, "dep": "RJTF", "arr": "RJTO", "depTime": "09:00", "arrTime": "09:40"}]}
        out = build_flights({"fetchedAt": "x", "rara": ra}, {"airports": {}}, "/nonexistent.json")
        nums = [r[0] for r in out["rows"]]
        self.assertFalse([n for n in nums if n.startswith("DAK")])
        self.assertIn("CUK101", nums)
        self.assertFalse([c for c in out["carriers"] if c["code"] == "DAK" or "第一航空" in (c["name"] or "")])


if __name__ == "__main__":
    unittest.main()
