#!/usr/bin/env python3
"""scripts/inversion.py と build_pack の受け渡しのテスト（ネットワークは使わない）。python3 scripts/test_inversion.py"""
import datetime as dt
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pack  # noqa: E402
import inversion as I  # noqa: E402

NOW = dt.datetime(2026, 12, 4, 6, 0, tzinfo=dt.timezone.utc)


def ent(minutes_ago, tried=None):
    e = {"t0": "2026-12-04T03:00Z", "n": 30, "elev": 5, "s": {"t2": "1,2"}, "fetchedAt": I._iso(NOW - dt.timedelta(minutes=minutes_ago))}
    if tried is not None:
        e["triedAt"] = I._iso(NOW - dt.timedelta(minutes=tried))
    return e


class T(unittest.TestCase):
    def test_due(self):
        ids = ["RJFR", "RJTT"]
        self.assertTrue(I.is_due({}, ids, NOW))                                      # 初回
        self.assertFalse(I.is_due({i: ent(60) for i in ids}, ids, NOW))              # 60分前 → まだ
        self.assertFalse(I.is_due({i: ent(174) for i in ids}, ids, NOW))
        self.assertTrue(I.is_due({i: ent(176) for i in ids}, ids, NOW))              # 3時間ごと
        self.assertTrue(I.is_due({"RJFR": ent(10)}, ids, NOW))                       # 空港が増えた
        self.assertFalse(I.is_due({"RJFR": ent(10, tried=5)}, ids, NOW))             # 直近に失敗 → 待つ
        self.assertFalse(I.is_due({i: ent(200, tried=10) for i in ids}, ids, NOW))   # 失敗から30分たつまで待つ
        self.assertTrue(I.is_due({i: ent(200, tried=40) for i in ids}, ids, NOW))

    def test_build_failure_carries_over(self):
        prev = {"RJFR": ent(200)}
        with mock.patch.object(I, "fetch", side_effect=RuntimeError("x")), mock.patch.object(I, "_utcnow", return_value=NOW):
            out = I.build({"RJFR": (33.8, 131.0)}, prev)
        self.assertTrue(out["RJFR"]["carriedOver"])
        self.assertEqual(out["RJFR"]["triedAt"], I._iso(NOW))
        self.assertEqual(out["RJFR"]["s"], prev["RJFR"]["s"])

    def test_build_reuses_fresh(self):
        prev = {"RJFR": ent(30), "OLD": ent(30)}
        with mock.patch.object(I, "fetch", side_effect=AssertionError("呼ばれないはず")), mock.patch.object(I, "_utcnow", return_value=NOW):
            out = I.build({"RJFR": (33.8, 131.0)}, prev)
        self.assertEqual(list(out), ["RJFR"])

    def test_fetch_parse(self):
        def loc(e):
            h = {"time": ["2026-12-04T03:00", "2026-12-04T04:00"]}
            for k, v in zip(I.VARS, range(len(I.VARS))):
                h[k] = [v + 0.04, None]
            return {"elevation": e, "hourly": h}
        with mock.patch.object(I, "_get", return_value=([loc(6), loc(657)], {"x-ratelimit-cost": "1"})):
            out = I.fetch({"RJFR": (33.8, 131.0), "RJAF": (36.1, 137.9)}, {"RJAF": 657})
        e = out["RJFR"]
        self.assertEqual(e["t0"], "2026-12-04T03:00Z"); self.assertEqual(e["elev"], 6); self.assertEqual(e["n"], 2)
        self.assertEqual(e["s"]["t2"], "0.0,"); self.assertEqual(e["s"]["z1000"].split(",")[1], "")
        self.assertEqual(out["RJAF"]["elev"], 657)
        with mock.patch.object(I, "_get", return_value=([loc(6)], {})):
            with self.assertRaises(RuntimeError):
                I.fetch({"A": (1, 1), "B": (2, 2)})

    def test_split_join_roundtrip(self):
        with tempfile.TemporaryDirectory() as d:
            for n, o in (("wx.json", {"airports": {"RJFR": {"ok": True, "metar": []}}}), ("notam.json", {"airports": {}}), ("atis.json", {"airports": {}}),
                         ("airports.json", {"airports": {"RJFR": {"name": "x", "lat": 1, "lon": 2}}})):
                build_pack.write_json(os.path.join(d, n), o)
            inv = {"RJFR": ent(10)}
            build_pack.split_pack(d, {"categories": []}, {}, inv)
            self.assertEqual(build_pack.read_json(os.path.join(d, "ap", "RJFR.json"))["inv"], inv["RJFR"])
            self.assertEqual(build_pack.join_pack(d)["inv"], inv)


if __name__ == "__main__":
    unittest.main()
