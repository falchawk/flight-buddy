"""build_pack の小さな関数のテスト（2026-12-06 監査）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import json
import build_pack  # noqa: E402
from build_pack import inv_elevations  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class InvElevations(unittest.TestCase):
    def test_aip_preferred_noaa_fallback_zero_kept(self):
        pa = {"RJTT": {"elevationFt": 16}, "KMSY": {"elevationFt": 0}, "RJFC": {"elevationFt": None}, "RJAI": {}}
        coords = {k: (0, 0) for k in pa}
        sp = {"RJTT": {"aip": {"elevationFt": 21}}, "RJFC": {"aip": {"elevationFt": 122}}, "RJAI": {"ok": False},
              "RJXX": {"aip": {"elevationFt": 50}}}   # パックに無い空港は入れない
        got = inv_elevations(pa, coords, sp)
        self.assertEqual(got, {"RJTT": 6, "KMSY": 0, "RJFC": 37})

    def test_no_swim(self):
        self.assertEqual(inv_elevations({"RJTT": {"elevationFt": 16}}, {"RJTT": (0, 0)}, None), {"RJTT": 5})


class RemovedAirports(unittest.TestCase):
    """2026-12-06：METAR が取れない国内15空港＋海外4空港はパックに入れない。"""
    GONE = ["RJAM", "RJBH", "RJCR", "RJCS", "RJCY", "RJDK", "RJDO", "RJFW", "RJNN", "RJTD", "RJTX", "RODE", "ROHF", "RORA", "RORH",
            "LFBF", "OIII", "OLBA", "VYNT"]
    KEPT = ["RJTH", "RJTA", "RJTQ", "RJFC", "ROKJ", "RJSD", "RJAO", "RJTT"]   # SWIM だけが METAR を配る国内空港は残す

    def cfg(self):
        return json.load(open(os.path.join(ROOT, "config", "pack_config.json"), encoding="utf-8"))

    def test_config_lists_exactly_the_removed_airports(self):
        self.assertEqual(sorted(self.cfg()["exclude_airports"]), sorted(self.GONE))

    def test_resolve_airports_drops_them_everywhere(self):
        cfg = dict(self.cfg(), extra_airports=["RJTD", "RORA"])   # extra でも、局一覧にあっても、海外リストにあっても除く
        stations = {k: {} for k in self.GONE + self.KEPT}
        orig_st, orig_fa = build_pack.japan_stations, build_pack.foreign_airports
        build_pack.japan_stations = lambda: stations
        build_pack.foreign_airports = lambda c: {"LFBF": {}, "VYNT": {}, "KJFK": {}}
        try:
            airports, _ = build_pack.resolve_airports(cfg)
            targets = build_pack.swim_targets(cfg)
        finally:
            build_pack.japan_stations, build_pack.foreign_airports = orig_st, orig_fa
        self.assertEqual(airports, sorted(self.KEPT + ["KJFK"]))
        self.assertEqual(targets, sorted(self.KEPT))
        self.assertFalse(set(airports) & set(self.GONE))

    def test_stale_swim_staging_entries_stay_out_of_pack(self):
        sp = {"RJTT": {"ok": True}, "RJBH": {"ok": False}, "RORA": {"ok": True}}
        self.assertEqual(build_pack.swim_profiles_in_pack(sp, ["RJTT", "RJFF"]), {"RJTT": {"ok": True}})
        self.assertEqual(build_pack.swim_profiles_in_pack(None, ["RJTT"]), {})

    def test_foreign_file_has_no_removed_airport(self):
        fa = json.load(open(os.path.join(ROOT, "config", "foreign_airports.json"), encoding="utf-8"))["airports"]
        self.assertFalse({"LFBF", "OIII", "OLBA", "VYNT"} & set(fa))
        self.assertEqual(len(fa), 148)


if __name__ == "__main__":
    unittest.main()
