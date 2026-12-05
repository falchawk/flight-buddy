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


if __name__ == "__main__":
    unittest.main()
