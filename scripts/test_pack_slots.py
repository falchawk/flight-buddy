#!/usr/bin/env python3
"""パック自動更新の :00/:15/:30/:45 スロットと、:00/:30 での SWIM/MetAir スキップのテスト。"""
import datetime as dt
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import auto_update  # noqa: E402
import auto_update_scheduler as sched  # noqa: E402
import build_pack  # noqa: E402
import schedule  # noqa: E402

JST = dt.timezone(dt.timedelta(hours=9))
UTC = dt.timezone.utc


class TestPackSlots(unittest.TestCase):
    def test_scheduler_default_slots_00_15_30_45(self):
        self.assertEqual(sched.SLOTS, [0, 15, 30, 45])
        t = dt.datetime(2026, 12, 22, 1, 0, 1, tzinfo=JST)
        self.assertEqual(sched.next_slot(t), dt.datetime(2026, 12, 22, 1, 15, tzinfo=JST))
        self.assertEqual(sched.prev_slot(t), dt.datetime(2026, 12, 22, 1, 0, tzinfo=JST))

    def test_is_swim_metair_slot_env_and_clock(self):
        old = os.environ.pop("FB_SCHED_SLOT_MIN", None)
        try:
            for m, expected in [(0, False), (14, False), (15, True), (29, True), (30, False), (44, False), (45, True), (59, True)]:
                t = dt.datetime(2026, 12, 22, 1, m, 0, tzinfo=JST).astimezone(UTC)
                self.assertEqual(auto_update.is_swim_metair_slot(t), expected, f"minute={m}")
            os.environ["FB_SCHED_SLOT_MIN"] = "0"
            self.assertFalse(auto_update.is_swim_metair_slot(dt.datetime(2026, 12, 22, 1, 16, tzinfo=JST).astimezone(UTC)))
            os.environ["FB_SCHED_SLOT_MIN"] = "15"
            self.assertTrue(auto_update.is_swim_metair_slot(dt.datetime(2026, 12, 22, 1, 31, tzinfo=JST).astimezone(UTC)))
            os.environ["FB_SCHED_SLOT_MIN"] = "30"
            self.assertFalse(auto_update.is_swim_metair_slot())
            os.environ["FB_SCHED_SLOT_MIN"] = "45"
            self.assertTrue(auto_update.is_swim_metair_slot())
        finally:
            if old is None:
                os.environ.pop("FB_SCHED_SLOT_MIN", None)
            else:
                os.environ["FB_SCHED_SLOT_MIN"] = old

    def test_notam_due_at_00_waits_for_15_without_failure(self):
        state = {"notam": {"okAt": "2026-12-21T09:15:00Z"}}  # 18:15 JST
        t00 = dt.datetime(2026, 12, 22, 0, 0, tzinfo=JST).astimezone(UTC)
        t15 = dt.datetime(2026, 12, 22, 0, 15, tzinfo=JST).astimezone(UTC)
        self.assertTrue(schedule.is_due("notam", state, t00))
        # :00 は SWIM を呼ばず mark も呼ばないので、:15 でも due のまま（失敗扱い・60分待ちにならない）
        self.assertFalse(auto_update.is_swim_metair_slot(t00))
        self.assertTrue(auto_update.is_swim_metair_slot(t15))
        self.assertTrue(schedule.is_due("notam", state, t15))

    def test_build_pack_no_metair_flag(self):
        args = build_pack.make_parser().parse_args(["--no-metair"])
        self.assertTrue(args.no_metair)
        args2 = build_pack.make_parser().parse_args([])
        self.assertFalse(args2.no_metair)


if __name__ == "__main__":
    unittest.main()
