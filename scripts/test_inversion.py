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
    e = {"t0": "2026-12-04T03:00Z", "n": 30, "elev": 5, "s": {k: "1,2" for k in I.KEYS}, "fetchedAt": I._iso(NOW - dt.timedelta(minutes=minutes_ago))}
    if tried is not None:
        e["triedAt"] = I._iso(NOW - dt.timedelta(minutes=tried))
    return e


class T(unittest.TestCase):
    def test_due(self):
        ids = ["RJFR", "RJTT"]
        # NOW = 2026-12-04 06:00Z = 15:00 JST。枠の開始は 12:00 JST（03:00Z）
        self.assertEqual(I.slot_start(NOW), dt.datetime(2026, 12, 4, 3, 0, tzinfo=dt.timezone.utc))
        self.assertTrue(I.is_due({}, ids, NOW))                                      # 初回
        self.assertFalse(I.is_due({i: ent(60) for i in ids}, ids, NOW))              # 14:00 JST 取得 → まだこの枠
        self.assertFalse(I.is_due({i: ent(179) for i in ids}, ids, NOW))             # 12:01 JST 取得 → まだ
        self.assertTrue(I.is_due({i: ent(181) for i in ids}, ids, NOW))              # 11:59 JST 取得 → 新しい枠
        self.assertTrue(I.is_due({"RJFR": ent(10)}, ids, NOW))                       # 空港が増えた
        self.assertEqual(I.stale_ids({"RJFR": ent(10)}, ids, NOW), ["RJTT"])            # 増えた空港だけ取る
        # この枠で失敗したばかり（15:00 JST の 5/10 分前）は待つ。枠の前の取得（11:00 JST ごろ）
        early = {"fetchedAt": I._iso(NOW - dt.timedelta(hours=4)), "triedAt": I._iso(NOW - dt.timedelta(minutes=5)),
                 "s": {k: "1,2" for k in I.KEYS}, "t0": "x", "n": 30}
        self.assertEqual(I.stale_ids({"RJFR": dict(early), "RJTT": ent(200)}, ids, NOW), ["RJTT"])
        # triedAt がこの枠の中（15:00-10分）なら 30 分待つ
        self.assertFalse(I.is_due({i: dict(ent(200), triedAt=I._iso(NOW - dt.timedelta(minutes=10)), tries=1) for i in ids}, ids, NOW))
        self.assertTrue(I.is_due({i: dict(ent(200), triedAt=I._iso(NOW - dt.timedelta(minutes=40)), tries=1) for i in ids}, ids, NOW))
        # 同じ枠で既に2回試していれば、次の枠まで待つ
        self.assertFalse(I.is_due({i: dict(ent(200), triedAt=I._iso(NOW - dt.timedelta(minutes=40)), tries=2) for i in ids}, ids, NOW))

    def test_slots_are_fixed_jst(self):
        def j(h, m=0, day=4):
            return dt.datetime(2026, 12, day, h, m, tzinfo=I.JST)
        self.assertEqual(I.slot_start(j(0, 0)).astimezone(I.JST).hour, 0)
        self.assertEqual(I.slot_start(j(3, 59)).astimezone(I.JST).hour, 0)
        self.assertEqual(I.slot_start(j(4, 0)).astimezone(I.JST).hour, 4)
        self.assertEqual(I.slot_start(j(7, 59)).astimezone(I.JST).hour, 4)
        self.assertEqual(I.slot_start(j(8, 0)).astimezone(I.JST).hour, 8)
        self.assertEqual(I.slot_start(j(11, 59)).astimezone(I.JST).hour, 8)
        self.assertEqual(I.slot_start(j(20, 0)).astimezone(I.JST).hour, 20)
        self.assertEqual(I.slot_start(j(23, 59)).astimezone(I.JST).hour, 20)
        # 08:00 JST ちょうど：04:00 取得分は取り直す。07:59 はまだ 04:00 枠
        ids = ["RJFR"]
        t0800 = j(8, 0).astimezone(dt.timezone.utc)
        t0759 = j(7, 59).astimezone(dt.timezone.utc)
        t0400 = j(4, 0)
        e = {"t0": "x", "n": 30, "elev": 5, "s": {k: "1" for k in I.KEYS}, "fetchedAt": I._iso(t0400)}
        self.assertTrue(I.is_due({"RJFR": e}, ids, t0800))
        self.assertFalse(I.is_due({"RJFR": e}, ids, t0759))
        e8 = dict(e, fetchedAt=I._iso(j(8, 0)))
        self.assertFalse(I.is_due({"RJFR": e8}, ids, j(8, 15).astimezone(dt.timezone.utc)))

    def test_retry_does_not_exceed_daily_cap(self):
        ids = ["RJFR", "RJTT"]
        # すでに 8 回分取っている日は、再試行を足さない（足りない系列の取り直しはする）
        day = I._jst_day(NOW)
        cap = {i: dict(ent(200), triedAt=I._iso(NOW - dt.timedelta(minutes=40)), tries=1,
                       fetchDay=day, dayFetches=I.MAX_CYCLES_PER_DAY) for i in ids}
        self.assertEqual(I.day_fetch_count(cap, ids, NOW), 2 * I.MAX_CYCLES_PER_DAY)
        self.assertEqual(I.stale_ids(cap, ids, NOW), [])
        missing = dict(cap["RJFR"]); missing["s"] = {"t2": "1"}
        self.assertEqual(I.stale_ids({"RJFR": missing, "RJTT": cap["RJTT"]}, ids, NOW), ["RJFR"])
        # 余裕があれば再試行する
        room = {i: dict(ent(200), triedAt=I._iso(NOW - dt.timedelta(minutes=40)), tries=1,
                        fetchDay=day, dayFetches=1) for i in ids}
        self.assertEqual(I.stale_ids(room, ids, NOW), ids)

    def test_build_failure_carries_over(self):
        prev = {"RJFR": ent(200)}
        with mock.patch.object(I, "fetch", side_effect=RuntimeError("x")), mock.patch.object(I, "_utcnow", return_value=NOW):
            out = I.build({"RJFR": (33.8, 131.0)}, prev)
        self.assertTrue(out["RJFR"]["carriedOver"])
        self.assertEqual(out["RJFR"]["triedAt"], I._iso(NOW))
        self.assertEqual(out["RJFR"]["s"], prev["RJFR"]["s"])
        self.assertEqual(out["RJFR"]["tries"], 1)
        self.assertEqual(out["RJFR"]["fetchDay"], I._jst_day(NOW))
        self.assertEqual(out["RJFR"]["dayFetches"], 1)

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
            out, failed = I.fetch({"RJFR": (33.8, 131.0), "RJAF": (36.1, 137.9)}, {"RJAF": 657})
        self.assertEqual(failed, [])
        e = out["RJFR"]
        self.assertEqual(e["t0"], "2026-12-04T03:00Z"); self.assertEqual(e["elev"], 6); self.assertEqual(e["n"], 2)
        self.assertEqual(e["s"]["t2"], "0.0,"); self.assertEqual(e["s"]["z1000"].split(",")[1], "")
        self.assertEqual(out["RJAF"]["elev"], 657)
        self.assertEqual(set(e["s"]), set(I.KEYS))   # 気温・高さ・露点の全系列
        self.assertEqual(len(I.VARS), len(I.KEYS)); self.assertEqual(len(I.VARS), 43)
        self.assertIn("temperature_975hPa", I.VARS); self.assertIn("dew_point_800hPa", I.VARS)
        with mock.patch.object(I, "_get", return_value=([loc(6)], {})):
            out, failed = I.fetch({"A": (1, 1), "B": (2, 2)})   # 応答の地点数が合わない → その分は失敗として返す
        self.assertEqual((out, sorted(failed)), ({}, ["A", "B"]))

    def test_chunking_and_partial_failure(self):
        coords = {f"A{i:03d}": (1.0, 2.0) for i in range(286)}
        calls = []

        def fake(c, ids, el):
            calls.append(len(ids))
            if len(calls) == 2:
                raise RuntimeError("x")
            return {i: ent(0) for i in ids}
        with mock.patch.object(I, "_fetch_chunk", side_effect=fake), mock.patch.object(I.time, "sleep") as sl:
            out, failed = I.fetch(coords)
        self.assertEqual(calls, [96, 96, 94]); self.assertEqual(len(out), 190); self.assertEqual(len(failed), 96)
        self.assertEqual(sl.call_count, 2); sl.assert_called_with(I.CHUNK_PAUSE_S)

    def test_old_format_without_dewpoint_is_refetched(self):
        e = ent(10); e["s"] = {"t2": "1"}
        self.assertEqual(I.stale_ids({"RJFR": e}, ["RJFR"], NOW), ["RJFR"])

    def test_old_format_without_upper_levels_is_refetched(self):
        e = ent(10)
        e["s"] = {k: "1" for k in I.KEYS if not k.endswith(("200", "250", "300", "400", "500", "600")) and k != "d700"}
        self.assertIn("d2", e["s"]); self.assertNotIn("p200", e["s"]); self.assertNotIn("d700", e["s"])
        self.assertEqual(I.stale_ids({"RJFR": e}, ["RJFR"], NOW), ["RJFR"])
        full = ent(10); full["s"] = {k: "1" for k in I.KEYS}
        self.assertEqual(I.stale_ids({"RJFR": full}, ["RJFR"], NOW), [])
        mid = ent(10)
        mid["s"] = {k: "1" for k in I.KEYS if k not in ("p975", "z975", "d975", "p900", "z900", "d900", "p800", "z800", "d800")}
        self.assertNotIn("p975", mid["s"]); self.assertIn("p200", mid["s"])
        self.assertEqual(I.stale_ids({"RJFR": mid}, ["RJFR"], NOW), ["RJFR"])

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
