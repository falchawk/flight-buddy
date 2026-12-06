"""build_pack の小さな関数のテスト（2026-12-06 監査）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from build_pack import inv_elevations  # noqa: E402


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


if __name__ == "__main__":
    unittest.main()
