#!/usr/bin/env python3
"""wx_live_poller の組み立て（METAR/TAF＝AWC だけ、ATIS＝SWIM を 120 秒以上あけて）と ATIS 時刻抽出。"""
import datetime as dt
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import wx_live_poller as w  # noqa: E402

UTC = dt.timezone.utc
FIXTURE = ROOT / "scripts" / "fixtures" / "wx_live_swim.json"
REF = dt.datetime(2026, 11, 23, 3, 20, tzinfo=UTC)


AWC_TT = {"metar": [{"raw": "METAR RJTT 230300Z 08005KT 9999 FEW030 15/05 Q1020", "obsTime": "2026-11-23T03:00:00Z",
                     "source": "AWC", "type": "METAR", "fltCat": "VFR"}],
          "taf": {"raw": "TAF RJTT 222300Z 2300/2406 08005KT 9999 FEW030", "issueTime": "2026-11-22T23:00:00Z",
                  "validFrom": None, "validTo": None, "source": "AWC"}}


class TestBuildPayload(unittest.TestCase):
    """2026-11-24 から METAR/TAF は AWC だけ、ATIS は SWIM。"""
    def setUp(self):
        self.cfg = {"atisAirports": ["RJTT"], "profileAirports": ["RJTT", "RJDC"]}
        self.swim_raw = json.loads(FIXTURE.read_text())
        self.atis = self.swim_raw["atis"]

    def test_metar_taf_from_awc_atis_from_swim(self):
        awc = {"fetchedAt": "2026-11-23T03:20:00Z", "airports": {"RJTT": AWC_TT, "RJDC": {"metar": [], "taf": None}}}
        payload, stats = w.build_payload(self.cfg, self.atis, awc, ref=REF)
        self.assertEqual(payload["schema"], "flight-buddy-wx-live/1")
        tt = payload["airports"]["RJTT"]
        self.assertEqual(tt["metarSource"], "AWC")
        self.assertEqual(tt["tafSource"], "AWC")
        self.assertEqual(tt["atisSource"], "SWIM")
        self.assertTrue(tt["atis"]["text"].startswith("ATIS"))
        self.assertIsNone(payload["airports"]["RJDC"]["metarSource"])
        self.assertEqual(stats["metarAwc"], 1)
        self.assertNotIn("SWIM（国交省）／失敗時のみ", payload["source"])
        self.assertIn("AWC", payload["source"])

    def test_swim_profile_and_metair_priority_over_awc(self):
        # SWIM → MetAir → AWC の優先順（AWC の方が新しい時だけ AWC）
        prof = {"ok": True, "fetchedAt": "2026-11-23T03:05:00Z", "byIcao": {
            "RJTT": {"ok": True, "metarText": "METAR RJTT 230300Z 09008KT 9999 FEW030 15/05 Q1020",
                     "tafText": "TAF RJTT 222300Z 2300/2406 09008KT 9999 FEW030"},
        }}
        metair = {"ok": True, "fetchedAt": "2026-11-23T03:05:10Z",
                  "metarByIcao": {"RJDC": "METAR RJDC 230300Z AUTO 08012KT 9999 FEW020 13/08 Q1021"},
                  "tafByIcao": {"RJDC": "TAF RJDC 222300Z 2300/2406 08010KT 9999 FEW020"}}
        awc = {"fetchedAt": "2026-11-23T03:05:15Z", "airports": {"RJTT": AWC_TT, "RJDC": {"metar": [], "taf": None}}}
        payload, stats = w.build_payload(self.cfg, self.atis, awc, ref=REF, profile_part=prof, metair=metair)
        self.assertEqual(payload["airports"]["RJTT"]["metarSource"], "SWIM")
        self.assertEqual(payload["airports"]["RJTT"]["tafSource"], "SWIM")
        self.assertEqual(payload["airports"]["RJDC"]["metarSource"], "MetAir")
        self.assertEqual(payload["airports"]["RJDC"]["tafSource"], "MetAir")
        self.assertEqual(stats["metarSwim"], 1)
        self.assertEqual(stats["metarMetair"], 1)
        # AWC が厳密に新しい場合は AWC が勝つ
        awc_newer = {"fetchedAt": "2026-11-23T03:15:00Z", "airports": {
            "RJTT": {"metar": [{"raw": "SPECI RJTT 230312Z 09020KT 3000 RA", "obsTime": "2026-11-23T03:12:00Z",
                                "source": "AWC", "type": "SPECI", "fltCat": "MVFR"}], "taf": AWC_TT["taf"]},
            "RJDC": {"metar": [], "taf": None},
        }}
        p2, s2 = w.build_payload(self.cfg, self.atis, awc_newer, ref=REF, profile_part=prof, metair=metair)
        self.assertEqual(p2["airports"]["RJTT"]["metarSource"], "AWC")
        self.assertEqual(s2["speci"], 1)

    def test_run_swim_refuses_other_parts(self):
        with self.assertRaises(ValueError):
            w.run_swim(["RJTT"], parts="notam")
        with self.assertRaises(ValueError):
            w.run_swim(["RJTT"], parts="aip")
        with self.assertRaises(ValueError):
            w.run_swim(["RJTT"], parts="atis,profile")

    def test_atis_meta(self):
        ident, tm = w.atis_meta("ATIS RJTT X\nM0300\nM\n230300Z 08005KT 50KM=\n", REF)
        self.assertEqual(ident, "X")
        self.assertEqual(tm, "2026-11-23T03:00:00Z")

    def test_speci_type(self):
        e = w.metar_entry("SPECI RJTT 230317Z 08020G35KT 2000 TSRA=", REF, "AWC")
        self.assertEqual(e["type"], "SPECI")
        self.assertEqual(e["obsTime"], "2026-11-23T03:17:00Z")


class TestAtisIntervalAndCycle(unittest.TestCase):
    def test_atis_due_at_least_120s(self):
        t0 = dt.datetime(2026, 11, 24, 10, 0, tzinfo=UTC)
        st = {"lastAtisRequestAt": "2026-11-24T10:00:00Z"}
        self.assertFalse(w.atis_due(st, {}, t0 + dt.timedelta(seconds=119)))
        self.assertTrue(w.atis_due(st, {}, t0 + dt.timedelta(seconds=120)))
        # 設定で短くしても 120 秒未満にはならない
        self.assertFalse(w.atis_due(st, {"atisMinSeconds": 30}, t0 + dt.timedelta(seconds=60)))
        self.assertTrue(w.atis_due({}, {}, t0))

    def test_cycle_calls_atis_at_02_and_profile_metair_at_05(self):
        calls = []
        orig_run, orig_awc, orig_ma = w.run_swim, w.fetch_awc, w.fetch_metair
        fix = json.loads(FIXTURE.read_text())
        w.run_swim = lambda icaos, **k: calls.append(("swim", tuple(icaos), k.get("parts", "atis"))) or {
            "ok": True,
            "atis": fix["atis"] if k.get("parts") == "atis" else None,
            "profile": {"ok": True, "fetchedAt": "2026-11-24T10:05:00Z", "byIcao": {
                "RJTT": {"ok": True, "metarText": "METAR RJTT 241000Z 09005KT 9999 FEW030 15/05 Q1020", "tafText": None}
            }} if k.get("parts") == "profile" else None,
        }
        awc_now = {"metar": [{"raw": "METAR RJTT 241000Z 08005KT 9999 FEW030 15/05 Q1020", "obsTime": "2026-11-24T10:00:00Z",
                              "source": "AWC", "type": "METAR", "fltCat": "VFR"}], "taf": AWC_TT["taf"]}
        w.fetch_awc = lambda icaos, hours=12: calls.append(("awc", len(icaos))) or {"fetchedAt": "x", "airports": {"RJTT": awc_now}, "ok": True, "error": None, "covered": list(icaos)}
        w.fetch_metair = lambda icaos: calls.append(("metair", len(icaos))) or {
            "ok": True, "fetchedAt": "2026-11-24T10:05:05Z",
            "metarByIcao": {"RJDC": "METAR RJDC 241000Z AUTO 08010KT 9999 FEW020 12/06 Q1020"}, "tafByIcao": {},
        }
        try:
            cfg = {"atisAirports": ["RJTT"], "profileAirports": ["RJTT", "RJDC"]}
            with tempfile.TemporaryDirectory() as td:
                out, cur, tlog = os.path.join(td, "live.json"), os.path.join(td, "cur.json"), os.path.join(td, "timing.jsonl")
                # 19:02 JST = 10:02 UTC (ATIS), 19:05 JST = 10:05 UTC (SWIM profile + MetAir), 19:07 JST = 10:07 UTC (AWC only)
                for m in (2, 3, 5, 7):
                    w.cycle(cfg, out, local_only=True, cursor_path=cur, kv_state_path=None, timing_log_path=tlog,
                            now=dt.datetime(2026, 11, 24, 10, m, tzinfo=UTC))
                swim_calls = [c for c in calls if c[0] == "swim"]
                self.assertEqual([c[2] for c in swim_calls], ["atis", "profile"])
                self.assertEqual(len([c for c in calls if c[0] == "metair"]), 1)
                self.assertEqual(len([c for c in calls if c[0] == "awc"]), 4)
                # 19:07 の AWC ポーリングで 19:05 の SWIM / MetAir が上書きされないこと
                d = json.loads(Path(out).read_text())
                self.assertEqual(d["airports"]["RJTT"]["metarSource"], "SWIM")
                self.assertEqual(d["airports"]["RJDC"]["metarSource"], "MetAir")
                self.assertEqual(d["airports"]["RJTT"]["atisSource"], "SWIM")
                # 計測ログが1行書かれていること
                lines = Path(tlog).read_text().strip().splitlines()
                self.assertEqual(len(lines), 1)
                rec = json.loads(lines[0])
                self.assertEqual(rec["slot"], "2026-11-24T19:05")
                self.assertIn("RJTT", rec["swimObs"])
                self.assertIn("RJDC", rec["metairObs"])
        finally:
            w.run_swim, w.fetch_awc, w.fetch_metair = orig_run, orig_awc, orig_ma


class TestAllAirports(unittest.TestCase):
    def test_production_config_has_no_subset_lists(self):
        cfg = w.load_cfg()
        self.assertFalse(cfg.get("atisAirports"))
        self.assertFalse(cfg.get("profileAirports"))
        self.assertNotIn("profileCycleSeconds", cfg)
        self.assertGreaterEqual(int(cfg["pollSeconds"]), 120)
        self.assertGreaterEqual(w.atis_min_seconds(cfg), 120)
        self.assertEqual(int(cfg["kvMinWriteSeconds"]), 180)
        self.assertEqual(int(cfg["kvDailyWriteBudget"]), 600)

    def test_atis_supported_is_swim_set(self):
        atis = w.atis_supported_icaos()
        self.assertEqual(len(atis), 23)
        self.assertIn("RJTT", atis)
        self.assertIn("ROAH", atis)
        self.assertIn("ROIG", atis)
        self.assertEqual(len(set(atis)), 23)

    def test_all_domestic_airports(self):
        prof = w.profile_airports()
        self.assertGreaterEqual(len(prof), 119)   # 2026-12-06 に METAR が取れない国内15空港をパックから外した（134→119）
        self.assertFalse({"RJAM", "RJBH", "RJCR", "RJCS", "RJCY", "RJDK", "RJDO", "RJFW", "RJNN", "RJTD", "RJTX", "RODE", "ROHF", "RORA", "RORH"} & set(prof))
        self.assertTrue(all(x.startswith("RJ") or x.startswith("RO") for x in prof))
        atis, watched = w.watched({})
        self.assertEqual(atis, w.atis_supported_icaos())
        self.assertTrue(set(atis).issubset(set(watched)))
        self.assertGreaterEqual(len(watched), 119)

    def test_merge_keeps_uncovered_metar_and_unfetched_atis(self):
        prev = {"airports": {
            "RJTT": {"metar": [{"raw": "OLD METAR"}], "taf": {"raw": "OLD TAF"}, "metarSource": "AWC", "tafSource": "AWC",
                     "atis": {"text": "OLD ATIS", "ident": "A"}, "atisSource": "SWIM", "atisReason": None,
                     "atisFetchedAt": "2026-11-23T03:00:00Z"},
            "RJDC": {"metar": [{"raw": "OLD DC"}], "taf": None, "metarSource": "AWC", "tafSource": None,
                     "atis": None, "atisSource": None, "atisReason": "対象外", "atisFetchedAt": None},
        }, "fetchedAt": {"atis": "2026-11-23T03:00:00Z", "awc": "2026-11-23T03:00:00Z"}}
        payload = {"airports": {
            "RJTT": {"metar": [{"raw": "NEW METAR"}], "taf": {"raw": "NEW TAF"}, "metarSource": "AWC", "tafSource": "AWC",
                     "atis": {"text": "NEW ATIS", "ident": "B"}, "atisSource": "SWIM", "atisReason": None,
                     "atisFetchedAt": "2026-11-23T03:30:00Z"},
            "RJDC": {"metar": [], "taf": None, "metarSource": None, "tafSource": None,
                     "atis": None, "atisSource": None, "atisReason": "対象外", "atisFetchedAt": None},
        }, "fetchedAt": {"atis": "2026-11-23T03:30:00Z", "awc": "2026-11-23T03:30:00Z"}}
        out = w.merge_airports(prev, payload, awc_covered=["RJDC"], atis_fresh=True)
        self.assertEqual(out["airports"]["RJTT"]["metar"][0]["raw"], "OLD METAR")
        self.assertEqual(out["airports"]["RJTT"]["atis"]["ident"], "B")
        self.assertEqual(out["airports"]["RJDC"]["metar"], [])
        out2 = w.merge_airports(prev, payload, awc_covered=["RJTT"], atis_fresh=False)
        self.assertEqual(out2["airports"]["RJTT"]["metar"][0]["raw"], "NEW METAR")
        self.assertEqual(out2["airports"]["RJTT"]["atis"]["ident"], "A")
        self.assertEqual(out2["fetchedAt"]["atis"], "2026-11-23T03:00:00Z")


class TestKvWriteGate(unittest.TestCase):
    def _payload(self, metar_raw="METAR RJTT 230300Z", generated="2026-11-24T00:00:00Z",
                 atis_fetched="2026-11-24T00:00:00Z"):
        return {
            "schema": w.SCHEMA,
            "generatedAt": generated,
            "fetchedAt": {"atis": generated, "profile": generated, "awc": None},
            "swimOk": True,
            "swimReason": None,
            "stats": {"metarSwim": 1},
            "airports": {
                "RJTT": {
                    "metar": [{"raw": metar_raw, "obsTime": "2026-11-23T03:00:00Z"}],
                    "taf": None,
                    "atis": {"text": "ATIS RJTT X", "ident": "X", "time": "2026-11-23T03:00:00Z"},
                    "atisFetchedAt": atis_fetched,
                }
            },
        }

    def test_hash_ignores_volatile_timestamps_and_stats(self):
        a = self._payload(generated="2026-11-24T00:00:00Z", atis_fetched="2026-11-24T00:00:00Z")
        b = self._payload(generated="2026-11-24T00:01:30Z", atis_fetched="2026-11-24T00:01:30Z")
        b["stats"] = {"metarSwim": 99}
        b["swimOk"] = False
        b["swimReason"] = "flicker"
        b["fetchedAt"]["profile"] = "2026-11-24T00:01:30Z"
        self.assertEqual(w.payload_content_hash(a), w.payload_content_hash(b))

    def test_hash_changes_when_report_changes(self):
        a = self._payload("METAR RJTT 230300Z")
        b = self._payload("METAR RJTT 230400Z")
        c = self._payload("METAR RJTT 230300Z")
        c["airports"]["RJTT"]["atis"]["ident"] = "Y"
        self.assertNotEqual(w.payload_content_hash(a), w.payload_content_hash(b))
        self.assertNotEqual(w.payload_content_hash(a), w.payload_content_hash(c))

    def test_skip_unchanged(self):
        p = self._payload()
        now = dt.datetime(2026, 11, 24, 0, 10, tzinfo=UTC)
        st = {"utcDay": "2026-11-24", "writesToday": 3, "lastWriteAt": "2026-11-24T00:07:00Z",
              "lastWrittenHash": w.payload_content_hash(p), "pending": False}
        should, reason, st2 = w.decide_kv_write({}, p, st, now=now)
        self.assertFalse(should)
        self.assertEqual(reason, "skip(unchanged)")
        self.assertEqual(st2["writesToday"], 3)
        self.assertFalse(st2["pending"])

    def test_wait_then_put_latest(self):
        cfg = {"kvMinWriteSeconds": 180, "kvDailyWriteBudget": 600}
        p1 = self._payload("OLD")
        p2 = self._payload("NEW1")
        p3 = self._payload("NEW2")
        t0 = dt.datetime(2026, 11, 24, 0, 0, tzinfo=UTC)
        st = w.mark_kv_written({"utcDay": "2026-11-24", "writesToday": 0}, p1, now=t0)
        should, reason, st = w.decide_kv_write(cfg, p2, st, now=t0 + dt.timedelta(seconds=90))
        self.assertFalse(should)
        self.assertEqual(reason, "skip(wait)")
        self.assertTrue(st["pending"])
        # 待ち時間中の更新は捨てず、間隔後の周期で最新を書く
        should, reason, st = w.decide_kv_write(cfg, p3, st, now=t0 + dt.timedelta(seconds=180))
        self.assertTrue(should)
        self.assertEqual(reason, "put")
        st = w.mark_kv_written(st, p3, now=t0 + dt.timedelta(seconds=180))
        self.assertEqual(st["lastWrittenHash"], w.payload_content_hash(p3))
        self.assertNotEqual(st["lastWrittenHash"], w.payload_content_hash(p2))
        self.assertEqual(st["writesToday"], 2)

    def test_budget_blocks_until_utc_reset(self):
        cfg = {"kvMinWriteSeconds": 0, "kvDailyWriteBudget": 2}
        p1 = self._payload("A")
        p2 = self._payload("B")
        t0 = dt.datetime(2026, 11, 24, 23, 59, tzinfo=UTC)
        st = {"utcDay": "2026-11-24", "writesToday": 2, "lastWriteAt": "2026-11-24T23:50:00Z",
              "lastWrittenHash": w.payload_content_hash(p1), "pending": False}
        should, reason, st = w.decide_kv_write(cfg, p2, st, now=t0)
        self.assertFalse(should)
        self.assertEqual(reason, "skip(budget)")
        self.assertTrue(st["pending"])
        t1 = dt.datetime(2026, 11, 25, 0, 0, tzinfo=UTC)
        should, reason, st = w.decide_kv_write(cfg, p2, st, now=t1)
        self.assertTrue(should)
        self.assertEqual(reason, "put")
        st = w.mark_kv_written(st, p2, now=t1)
        self.assertEqual(st["utcDay"], "2026-11-25")
        self.assertEqual(st["writesToday"], 1)

    def test_defaults_and_worst_case_under_budget(self):
        self.assertEqual(w.kv_min_write_seconds({}), 180)
        self.assertEqual(w.kv_daily_write_budget({}), 600)
        cfg = w.load_cfg()
        self.assertEqual(w.kv_min_write_seconds(cfg), 180)
        self.assertEqual(w.kv_daily_write_budget(cfg), 600)
        # 内容が毎回変わっても 24h / 180s = 480 回で、日次上限 600 より少ない
        self.assertLessEqual(86400 // w.kv_min_write_seconds(cfg), w.kv_daily_write_budget(cfg))

    def test_state_file_roundtrip_and_day_roll(self):
        p = self._payload("X")
        t0 = dt.datetime(2026, 11, 24, 23, 50, tzinfo=UTC)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "kv-state.json")
            st = w.mark_kv_written({"utcDay": "2026-11-24", "writesToday": 5}, p, now=t0)
            w.write_json(path, st)
            loaded = w.load_kv_write_state(path, now=t0)
            self.assertEqual(loaded["writesToday"], 6)
            self.assertEqual(loaded["lastWrittenHash"], w.payload_content_hash(p))
            rolled = w.load_kv_write_state(path, now=dt.datetime(2026, 11, 25, 0, 0, tzinfo=UTC))
            self.assertEqual(rolled["utcDay"], "2026-11-25")
            self.assertEqual(rolled["writesToday"], 0)
            self.assertEqual(rolled["lastWrittenHash"], loaded["lastWrittenHash"])


class TestAtisSlots(unittest.TestCase):
    """2026-12-22 01:12 JST: ATIS は毎時 02・32 分、SWIM プロファイル・MetAir は毎時 05・35 分。"""
    JST = dt.timezone(dt.timedelta(hours=9))

    def jst(self, h, m, sec=0):
        return dt.datetime(2026, 12, 22, h, m, sec, tzinfo=self.JST).astimezone(UTC)

    def run_cycle(self, cfg, out, cur, now, calls):
        w.cycle(cfg, out, local_only=True, cursor_path=cur, kv_state_path=None, timing_log_path=None, now=now)

    def test_slot_minutes(self):
        cfg = w.load_cfg()
        self.assertEqual(tuple(cfg["atisSlotMinutesJst"]), (2, 32))
        self.assertEqual(tuple(cfg["wxSlotMinutesJst"]), (5, 35))
        for m in range(60):
            got = w.atis_slot(self.jst(22, m, 30), cfg)
            # 2026-12-25 14:37 JST 承認の案3: 取れる時間は :02:00〜:03:59 / :32:00〜:33:59
            if m in (2, 3):
                self.assertEqual(got, "2026-12-22T22:02")
            elif m in (32, 33):
                self.assertEqual(got, "2026-12-22T22:32")
            else:
                self.assertIsNone(got)
            wgot = w.wx_slot(self.jst(22, m, 30), cfg)
            if m in (5, 35):
                self.assertEqual(wgot, f"2026-12-22T22:{m:02d}")
            else:
                self.assertIsNone(wgot)
        # UTC で見ても JST の分で判定する（13:02 UTC = 22:02 JST）
        self.assertEqual(w.atis_slot(dt.datetime(2026, 12, 22, 13, 2, tzinfo=UTC), cfg), "2026-12-22T22:02")
        self.assertIsNone(w.atis_slot(dt.datetime(2026, 12, 22, 22, 1, tzinfo=UTC), cfg))

    def test_next_slot_start(self):
        cfg = {}
        self.assertEqual(w.next_slot_start(self.jst(22, 0, 10), cfg), self.jst(22, 2))
        self.assertEqual(w.next_slot_start(self.jst(22, 2, 10), cfg), self.jst(22, 32))
        self.assertEqual(w.next_slot_start(self.jst(22, 32, 59), cfg), self.jst(23, 2))
        self.assertEqual(w.next_slot_start(self.jst(23, 40), cfg), self.jst(0, 2) + dt.timedelta(days=1))
        self.assertEqual(w.next_any_slot_start(self.jst(22, 2, 10), cfg), self.jst(22, 5))
        self.assertEqual(w.next_any_slot_start(self.jst(22, 5, 10), cfg), self.jst(22, 32))
        self.assertEqual(w.next_any_slot_start(self.jst(22, 32, 10), cfg), self.jst(22, 35))

    def _patched(self):
        calls = []
        orig = (w.run_swim, w.fetch_awc, w.fetch_metair, w.swim_lock_busy)
        w.run_swim = lambda icaos, **k: calls.append(("swim", k.get("parts", "atis"))) or {"ok": True, "atis": json.loads(FIXTURE.read_text())["atis"], "profile": {"ok": True, "byIcao": {}}}
        w.fetch_awc = lambda icaos, hours=12: {"fetchedAt": "x", "airports": {"RJTT": AWC_TT}, "ok": True, "error": None, "covered": list(icaos)}
        w.fetch_metair = lambda icaos: calls.append(("metair", len(icaos))) or {"ok": True, "metarByIcao": {}, "tafByIcao": {}}
        w.swim_lock_busy = lambda: False
        return calls, orig

    def _restore(self, orig):
        w.run_swim, w.fetch_awc, w.fetch_metair, w.swim_lock_busy = orig

    def test_slots_per_hour_once_each(self):
        calls, orig = self._patched()
        try:
            cfg = {"atisAirports": ["RJTT"], "profileAirports": ["RJTT"]}
            with tempfile.TemporaryDirectory() as td:
                out, cur = os.path.join(td, "live.json"), os.path.join(td, "cur.json")
                t = self.jst(21, 50)
                hits = []
                while t < self.jst(23, 0):
                    before = len(calls)
                    self.run_cycle(cfg, out, cur, t, calls)
                    for c in calls[before:]:
                        hits.append((t.astimezone(self.JST).strftime("%H:%M:%S"), c[0], c[1]))
                    t += dt.timedelta(seconds=20)
                self.assertEqual(hits, [
                    ("22:02:00", "swim", "atis"),
                    ("22:05:00", "swim", "profile"),
                    ("22:05:00", "metair", 1),
                    ("22:32:00", "swim", "atis"),
                    ("22:35:00", "swim", "profile"),
                    ("22:35:00", "metair", 1),
                ])
        finally:
            self._restore(orig)

    def test_gap_crossing_slot_end_skips_slot_without_later_retry(self):
        calls, orig = self._patched()
        try:
            cfg = {"atisAirports": ["RJTT"], "profileAirports": ["RJTT"]}
            with tempfile.TemporaryDirectory() as td:
                out, cur = os.path.join(td, "live.json"), os.path.join(td, "cur.json")
                Path(cur).write_text(json.dumps({"lastAtisRequestAt": w.iso(self.jst(22, 1, 30))}))
                self.run_cycle(cfg, out, cur, self.jst(22, 2, 5), calls)    # 120 秒たつのは 22:03:30（:03:59 までの中）
                self.assertEqual(len(calls), 0)
                self.assertIsNone(json.loads(Path(cur).read_text()).get("lastAtisSlot"))  # まだ行っていない扱い
                self.run_cycle(cfg, out, cur, self.jst(22, 3, 40), calls)   # :03 の中なので取りに行く（案3）
                self.assertEqual(calls, [("swim", "atis")])
        finally:
            self._restore(orig)

    def test_lock_busy_skips_slot_and_does_not_retry_in_slot(self):
        calls, orig = self._patched()
        try:
            cfg = {"atisAirports": ["RJTT"], "profileAirports": ["RJTT"]}
            with tempfile.TemporaryDirectory() as td:
                out, cur = os.path.join(td, "live.json"), os.path.join(td, "cur.json")
                w.swim_lock_busy = lambda: True
                self.run_cycle(cfg, out, cur, self.jst(22, 2, 0), calls)
                self.assertEqual(len(calls), 0)
                w.swim_lock_busy = lambda: False
                self.run_cycle(cfg, out, cur, self.jst(22, 2, 30), calls)  # 同じ枠では見直さない
                self.assertEqual(len(calls), 0)
                self.run_cycle(cfg, out, cur, self.jst(22, 32, 0), calls)  # 次の枠は普通に問い合わせる
                self.assertEqual(calls, [("swim", "atis")])
                st = json.loads(Path(cur).read_text())
                self.assertEqual(st.get("lastAtisRequestAt"), w.iso(self.jst(22, 32, 0)))
        finally:
            self._restore(orig)

    def test_outside_slots_never_calls_swim_or_metair(self):
        calls, orig = self._patched()
        try:
            cfg = {"atisAirports": ["RJTT"], "profileAirports": ["RJTT"]}
            with tempfile.TemporaryDirectory() as td:
                out, cur = os.path.join(td, "live.json"), os.path.join(td, "cur.json")
                for m in (0, 1, 4, 6, 30, 31, 34, 36, 59):   # :03/:33 は案3で取れる時間に入った
                    self.run_cycle(cfg, out, cur, self.jst(22, m, 5), calls)
                self.assertEqual(calls, [])
        finally:
            self._restore(orig)

    def test_swim_lock_busy_detects_held_lock(self):
        import fcntl
        with tempfile.TemporaryDirectory() as td:
            lock = os.path.join(td, "swim.lock")
            orig = w.swim_lock.LOCK
            w.swim_lock.LOCK = lock
            try:
                self.assertFalse(w.swim_lock_busy())
                with open(lock, "w") as f:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    self.assertTrue(w.swim_lock_busy())
                self.assertFalse(w.swim_lock_busy())
            finally:
                w.swim_lock.LOCK = orig


class TestLateSlotAfterCrossingCycle(unittest.TestCase):
    """2026-12-22 02:09 JST 承認: 直前の周期が :02/:32・:05/:35 の枠の始まりをまたいだら、その周期が終わり次第すぐその枠を行う。"""
    JST = dt.timezone(dt.timedelta(hours=9))

    def jst(self, h, m, sec=0):
        return dt.datetime(2026, 12, 22, h, m, sec, tzinfo=self.JST).astimezone(UTC)

    def test_slots_crossed(self):
        f = w.slots_crossed
        # 02:03:40 開始 → 02:05:04 終了: 02:05 をまたいだ
        self.assertEqual(f(self.jst(2, 3, 40), self.jst(2, 5, 4), (5, 35)), ["2026-12-22T02:05"])
        self.assertEqual(f(self.jst(2, 3, 40), self.jst(2, 5, 4), (2, 32)), [])
        # 枠の始まりちょうどに始まった周期はまたいでいない（その周期自身が枠を行う）
        self.assertEqual(f(self.jst(2, 5, 0), self.jst(2, 5, 20), (5, 35)), [])
        # 枠の始まりちょうどに終わった周期はまたいだ
        self.assertEqual(f(self.jst(2, 4, 0), self.jst(2, 5, 0), (5, 35)), ["2026-12-22T02:05"])
        # 02:01 開始 → 02:06 終了: ATIS 02:02 と WX 02:05
        self.assertEqual(f(self.jst(2, 1, 0), self.jst(2, 6, 0), (2, 32)), ["2026-12-22T02:02"])
        self.assertEqual(f(self.jst(2, 1, 0), self.jst(2, 6, 0), (5, 35)), ["2026-12-22T02:05"])
        # 02:28 開始 → 02:36 終了: 前の30分の枠は無い。02:32 と 02:35
        self.assertEqual(f(self.jst(2, 28, 0), self.jst(2, 36, 0), (2, 32)), ["2026-12-22T02:32"])
        self.assertEqual(f(self.jst(2, 28, 0), self.jst(2, 36, 0), (5, 35)), ["2026-12-22T02:35"])
        # 02:04 開始 → 02:31 終了: 02:05 は前の30分なので取り返さない
        self.assertEqual(f(self.jst(2, 4, 0), self.jst(2, 31, 0), (5, 35)), [])
        # 時をまたぐ 02:59 → 03:03
        self.assertEqual(f(self.jst(2, 59, 0), self.jst(3, 3, 0), (2, 32)), ["2026-12-22T03:02"])
        self.assertEqual(f(self.jst(2, 59, 0), self.jst(3, 3, 0), (5, 35)), [])
        # 日をまたぐ 23:59 → 00:06
        nxt = dt.datetime(2026, 12, 23, 0, 6, tzinfo=self.JST).astimezone(UTC)
        self.assertEqual(f(self.jst(23, 59, 0), nxt, (2, 32)), ["2026-12-23T00:02"])
        self.assertEqual(f(self.jst(23, 59, 0), nxt, (5, 35)), ["2026-12-23T00:05"])
        self.assertTrue(w.slot_in_half_hour_of("2026-12-22T02:05", self.jst(2, 29, 59)))
        self.assertFalse(w.slot_in_half_hour_of("2026-12-22T02:05", self.jst(2, 30, 0)))

    def simulate(self, start, end, awc_plan, cursor0=None, lock_busy=False, pauses=()):
        """main(--loop) を模擬時計で動かす。awc_plan(開始時刻JST) → その AWC 取得に掛かる秒数。
        pauses: [(始まり, 終わり)] パソコンが止まっていた時間（壁時計だけ進み、time.sleep は数えない）。"""
        clock = {"t": start}
        calls = []
        cfg = w.load_cfg()
        orig = (w.run_swim, w.fetch_awc, w.fetch_metair, w.swim_lock_busy, w.now_utc, w.time.sleep,
                w.acquire_self_lock, w.put_kv, w.CURSOR_PATH, w.load_cfg)
        state = {"awc_dur": 5}

        def jlabel(t=None):
            return (t or clock["t"]).astimezone(self.JST).strftime("%H:%M:%S")

        def fake_awc(icaos, hours=12):
            calls.append((jlabel(), "awc"))
            clock["t"] += dt.timedelta(seconds=state["awc_dur"])
            return {"fetchedAt": "x", "airports": {"RJTT": AWC_TT}, "ok": True, "error": None, "covered": list(icaos)}

        def fake_swim(icaos, **k):
            calls.append((jlabel(), "swim", k.get("parts", "atis")))
            clock["t"] += dt.timedelta(seconds=2)
            return {"ok": True, "atis": json.loads(FIXTURE.read_text())["atis"], "profile": {"ok": True, "byIcao": {}}}

        def fake_metair(icaos):
            calls.append((jlabel(), "metair"))
            clock["t"] += dt.timedelta(seconds=2)
            return {"ok": True, "metarByIcao": {}, "tafByIcao": {}}

        class Stop(Exception):
            pass

        mono = {"m": 0.0}   # 止まっていた時間を数えない時計（time.sleep 用）

        def fake_sleep(s):
            target = mono["m"] + s
            t = clock["t"]
            # 眠っている間に止まる時間帯があれば、その分だけ壁時計が余計に進む
            extra = dt.timedelta(0)
            for p0, p1 in pauses:
                if t < p0 and mono["m"] + (p0 - t).total_seconds() < target:
                    extra += p1 - p0
            mono["m"] = target
            clock["t"] = t + dt.timedelta(seconds=s) + extra
            if clock["t"] >= end:
                raise Stop()

        with tempfile.TemporaryDirectory() as td:
            cur = os.path.join(td, "cur.json")
            if cursor0:
                Path(cur).write_text(json.dumps(cursor0))
            env_keys = ("FB_WX_LIVE_FILE", "FB_WX_LIVE_KV_STATE", "FB_WX_LIVE_TIMING_LOG", "FB_WX_LIVE_LOCK",
                        "FB_WX_LIVE_CURSOR", "FB_WX_LIVE_SWIM_DIR")
            saved_env = {k: os.environ.get(k) for k in env_keys}
            os.environ["FB_WX_LIVE_FILE"] = os.path.join(td, "live.json")
            os.environ["FB_WX_LIVE_KV_STATE"] = os.path.join(td, "kv.json")
            os.environ["FB_WX_LIVE_TIMING_LOG"] = os.path.join(td, "timing.jsonl")
            os.environ["FB_WX_LIVE_LOCK"] = os.path.join(td, "lock")
            # cycle() の既定引数は読み込み時に決まるので、本番の cursor を触らないよう環境変数で差し替える
            os.environ["FB_WX_LIVE_CURSOR"] = cur
            os.environ["FB_WX_LIVE_SWIM_DIR"] = os.path.join(td, "swim")
            import importlib
            ww = importlib.reload(w)
            try:
                ww.run_swim = fake_swim
                ww.fetch_awc = fake_awc
                ww.fetch_metair = fake_metair
                ww.swim_lock_busy = lambda: lock_busy
                ww.now_utc = lambda: clock["t"]
                ww.time.sleep = fake_sleep
                ww.acquire_self_lock = lambda: open(os.path.join(td, "self.lock"), "w")
                ww.put_kv = lambda body: "ok"
                ww.CURSOR_PATH = cur
                ww.load_cfg = lambda *a, **k: cfg
                orig_cycle = ww.cycle

                def cycle_wrap(*a, **k):
                    state["awc_dur"] = awc_plan(clock["t"].astimezone(self.JST))
                    k["now"] = clock["t"]
                    k["timing_log_path"] = os.environ["FB_WX_LIVE_TIMING_LOG"]
                    return orig_cycle(*a, **k)
                ww.cycle = cycle_wrap
                import io
                import contextlib
                try:
                    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                        ww.main(["--loop", "--local"])
                except Stop:
                    pass
                tl = os.environ["FB_WX_LIVE_TIMING_LOG"]
                timing = Path(tl).read_text().strip().splitlines() if os.path.exists(tl) else []
                curd = json.loads(Path(cur).read_text()) if os.path.exists(cur) else {}
            finally:
                for k, v in saved_env.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v
                importlib.reload(w)
        return calls, timing, curd

    def test_wx_slot_crossed_by_awc_cycle_runs_right_after(self):
        # AWC 周期が 02:03:40 ごろ始まり、02:05 をまたいで 02:05 過ぎに終わる
        def plan(j):
            return 110 if (j.hour == 2 and j.minute == 4) else 5   # 02:04:20 開始 → 02:06:10 終了
        calls, timing, curd = self.simulate(self.jst(2, 0, 10), self.jst(2, 12), plan)
        wx = [c for c in calls if c[1] in ("swim", "metair") and not (c[1] == "swim" and c[2] == "atis")]
        self.assertEqual([c[1] for c in wx], ["swim", "metair"], calls)
        self.assertTrue(wx[0][0] >= "02:06:10", calls)   # 枠の分を過ぎてから、前の周期の終わりに行う
        self.assertEqual(curd.get("lastWxSlot"), "2026-12-22T02:05")
        self.assertEqual(len(timing), 1)
        self.assertEqual(json.loads(timing[0])["slot"], "2026-12-22T02:05")

    def test_atis_slot_crossed_by_awc_cycle_runs_right_after(self):
        def plan(j):
            return 110 if (j.hour == 2 and j.minute == 1) else 5   # 02:01:20 開始 → 02:03:10 終了
        calls, timing, curd = self.simulate(self.jst(1, 57, 10), self.jst(2, 10), plan)
        atis = [c for c in calls if c[1] == "swim" and c[2] == "atis"]
        # 起動時（01:57:10）は同じ30分の 01:32 をまだ行っていなければ取り返す（案3）。02:02 は1回だけ
        self.assertEqual(atis[0][0], "01:57:10", calls)
        self.assertEqual(len(atis), 2, calls)
        self.assertTrue("02:03:10" <= atis[1][0] < "02:04:00", calls)   # 長い周期が終わった直後（:03 の中）
        self.assertEqual(curd.get("lastAtisSlot"), "2026-12-22T02:02")

    def test_normal_slots_run_once_each(self):
        calls, timing, curd = self.simulate(self.jst(1, 50), self.jst(2, 50), lambda j: 5)
        atis = [c[0][:5] for c in calls if c[1] == "swim" and c[2] == "atis"]
        prof = [c[0][:5] for c in calls if c[1] == "swim" and c[2] == "profile"]
        met = [c[0][:5] for c in calls if c[1] == "metair"]
        # 起動時（01:50）は同じ30分の 01:32 をまだ行っていなければ取り返す（案3）
        self.assertEqual(atis, ["01:50", "02:02", "02:32"])
        self.assertEqual(prof, ["02:05", "02:35"])
        self.assertEqual(met, ["02:05", "02:35"])
        self.assertEqual(len(timing), 2)

    def test_restart_catches_up_same_half_hour(self):
        # 案3（2026-12-25 14:37 JST）: 起きたとき、同じ30分の中のまだ取っていない枠をその場で取りに行く（起動直後も）
        calls, timing, curd = self.simulate(self.jst(2, 8), self.jst(2, 20), lambda j: 5)
        self.assertEqual([c for c in calls if c[1] != "awc"], [("02:08:00", "swim", "atis")], calls)
        self.assertEqual(curd.get("lastAtisSlot"), "2026-12-22T02:02")

    def test_restart_does_not_catch_previous_half_hour(self):
        # 前の30分の枠（02:02）は、02:31 の起動ではさかのぼらない。02:32 は枠どおり
        calls, timing, curd = self.simulate(self.jst(2, 31), self.jst(2, 31, 50), lambda j: 5,
                                            cursor0={"lastAtisSlot": "2026-12-22T01:32"})
        self.assertEqual([c for c in calls if c[1] == "swim" and c[2] == "atis"], [], calls)

    def test_both_slots_crossed_run_once_each(self):
        # 02:01:20 開始の周期が 02:02 と 02:05 をまたいで 02:06:20 に終わる
        calls, timing, curd = self.simulate(self.jst(1, 57, 10), self.jst(2, 12),
                                            lambda j: 300 if (j.hour == 2 and j.minute == 1) else 5)
        atis = [c for c in calls if c[1] == "swim" and c[2] == "atis"]
        prof = [c for c in calls if c[1] == "swim" and c[2] == "profile"]
        met = [c for c in calls if c[1] == "metair"]
        # 起動時（01:57:10）の 01:32 の取り返しと、02:06:20 の 02:02 の取り返しの2回（案3）
        self.assertEqual(len(atis), 2, calls)
        self.assertEqual(atis[0][0], "01:57:10", calls)
        self.assertEqual(len(prof), 1, calls)
        self.assertEqual(len(met), 1, calls)
        self.assertTrue(atis[1][0] >= "02:06:20" and prof[0][0] >= "02:06:20", calls)

    def test_slot_in_previous_half_hour_not_caught_up(self):
        # 02:04:20 開始の周期が 02:05 をまたいで 02:32 過ぎに終わる → 02:05 は前の30分なので行わない
        calls, timing, curd = self.simulate(self.jst(2, 0, 10), self.jst(2, 45),
                                            lambda j: 1700 if (j.hour == 2 and j.minute == 4) else 5)
        self.assertNotIn("2026-12-22T02:05", [json.loads(x)["slot"] for x in timing], calls)
        prof = [c[0][:5] for c in calls if c[1] == "swim" and c[2] == "profile"]
        self.assertEqual(prof, ["02:35"], calls)


class TestOption3AtisCatchUp(TestLateSlotAfterCrossingCycle):
    """2026-12-25 14:37 JST 承認の案3（模擬時計。SWIM は呼ばない）。"""

    def atis_calls(self, calls):
        return [c[0] for c in calls if c[1] == "swim" and c[2] == "atis"]

    def test_window_covers_until_end_of_03_and_33(self):
        cfg = w.load_cfg()
        self.assertEqual(w.atis_slot(self.jst(14, 2, 0), cfg), "2026-12-22T14:02")
        self.assertEqual(w.atis_slot(self.jst(14, 3, 59), cfg), "2026-12-22T14:02")
        self.assertIsNone(w.atis_slot(self.jst(14, 4, 0), cfg))
        self.assertIsNone(w.atis_slot(self.jst(14, 1, 59), cfg))
        self.assertEqual(w.atis_slot(self.jst(14, 32, 0), cfg), "2026-12-22T14:32")
        self.assertEqual(w.atis_slot(self.jst(14, 33, 59), cfg), "2026-12-22T14:32")
        self.assertIsNone(w.atis_slot(self.jst(14, 34, 0), cfg))
        self.assertIsNone(w.atis_slot(self.jst(14, 31, 59), cfg))

    def test_sleep_past_02_is_caught_up_on_wake(self):
        # 14:02 の前に眠りに入り、止まって 14:03:30 に起きる（14:02 の1分を寝過ごす）
        done = {"lastAtisSlot": "2026-12-22T13:32", "lastAtisRequestAt": w.iso(self.jst(13, 32, 1))}
        calls, timing, curd = self.simulate(
            self.jst(14, 0, 30), self.jst(14, 12), lambda j: 5, cursor0=done,
            pauses=[(self.jst(14, 1, 30), self.jst(14, 3, 30))])
        atis = self.atis_calls(calls)
        self.assertEqual(len(atis), 1, calls)
        self.assertTrue("14:03:30" <= atis[0] < "14:05:00", calls)
        self.assertEqual(curd.get("lastAtisSlot"), "2026-12-22T14:02")

    def test_wake_inside_03_fetches_in_window(self):
        done = {"lastAtisSlot": "2026-12-22T13:32", "lastAtisRequestAt": w.iso(self.jst(13, 32, 1))}
        calls, timing, curd = self.simulate(
            self.jst(14, 0, 30), self.jst(14, 10), lambda j: 5, cursor0=done,
            pauses=[(self.jst(14, 1, 40), self.jst(14, 3, 20))])
        atis = self.atis_calls(calls)
        self.assertEqual(len(atis), 1, calls)
        self.assertTrue("14:03:20" <= atis[0] <= "14:03:59", calls)

    def test_catch_up_after_window_within_same_half_hour(self):
        # :03:59 を過ぎて起きても、同じ30分の中なら取り返す
        done = {"lastAtisSlot": "2026-12-22T13:32", "lastAtisRequestAt": w.iso(self.jst(13, 32, 1))}
        calls, timing, curd = self.simulate(
            self.jst(14, 0, 30), self.jst(14, 20), lambda j: 5, cursor0=done,
            pauses=[(self.jst(14, 1, 30), self.jst(14, 9, 0))])
        atis = self.atis_calls(calls)
        self.assertEqual(len(atis), 1, calls)
        self.assertTrue("14:09:00" <= atis[0] < "14:30:00", calls)
        self.assertEqual(curd.get("lastAtisSlot"), "2026-12-22T14:02")

    def test_one_request_per_slot_even_with_catch_up(self):
        done = {"lastAtisSlot": "2026-12-22T13:32", "lastAtisRequestAt": w.iso(self.jst(13, 32, 1))}
        calls, timing, curd = self.simulate(
            self.jst(14, 0, 30), self.jst(14, 59), lambda j: 5, cursor0=done,
            pauses=[(self.jst(14, 1, 30), self.jst(14, 3, 30)), (self.jst(14, 31, 30), self.jst(14, 36, 0))])
        atis = self.atis_calls(calls)
        self.assertEqual(len(atis), 2, calls)
        self.assertTrue(atis[0] < "14:30:00" <= atis[1], calls)
        self.assertEqual(curd.get("lastAtisSlot"), "2026-12-22T14:32")

    def test_fetch_does_not_start_before_02(self):
        done = {"lastAtisSlot": "2026-12-22T13:32", "lastAtisRequestAt": w.iso(self.jst(13, 32, 1))}
        calls, timing, curd = self.simulate(self.jst(13, 40), self.jst(14, 4), lambda j: 5, cursor0=done)
        atis = self.atis_calls(calls)
        self.assertEqual(atis, ["14:02:00"], calls)

    def test_short_wake_interval_is_5_seconds(self):
        # 2026-12-25 14:53 JST「5秒！」
        self.assertEqual(w.ATIS_SHORT_WAKE_SECONDS, 5)
        cfg = w.load_cfg()
        for m, want in ((0, False), (1, True), (2, True), (3, True), (4, False), (30, False), (31, True), (33, True), (34, False)):
            self.assertEqual(w.atis_short_wake_zone(self.jst(14, m, 30), cfg), want, m)


class TestOption3KvImmediateAtis(unittest.TestCase):
    """ATIS の中身が変わったときだけ 180 秒を待たずに KV へ書く。"""

    def payload(self, ident="X", metar="METAR RJTT 230300Z"):
        return {
            "schema": w.SCHEMA, "generatedAt": "2026-12-25T05:00:00Z",
            "airports": {"RJTT": {
                "metar": [{"raw": metar, "obsTime": "2026-12-25T03:00:00Z"}],
                "atis": {"text": "ATIS RJTT " + ident, "ident": ident, "time": "2026-12-25T05:00:00Z"},
            }},
        }

    def test_atis_change_writes_immediately(self):
        cfg = {"kvMinWriteSeconds": 180, "kvDailyWriteBudget": 600}
        t0 = dt.datetime(2026, 12, 25, 5, 2, tzinfo=UTC)
        st = w.mark_kv_written({"utcDay": "2026-12-25", "writesToday": 0}, self.payload("X"), now=t0)
        should, reason, st = w.decide_kv_write(cfg, self.payload("Y"), st, now=t0 + dt.timedelta(seconds=30))
        self.assertTrue(should)
        self.assertEqual(reason, "put")

    def test_metar_change_still_waits(self):
        cfg = {"kvMinWriteSeconds": 180, "kvDailyWriteBudget": 600}
        t0 = dt.datetime(2026, 12, 25, 5, 2, tzinfo=UTC)
        st = w.mark_kv_written({"utcDay": "2026-12-25", "writesToday": 0}, self.payload("X"), now=t0)
        should, reason, st = w.decide_kv_write(cfg, self.payload("X", "METAR RJTT 230330Z"), st,
                                              now=t0 + dt.timedelta(seconds=30))
        self.assertFalse(should)
        self.assertEqual(reason, "skip(wait)")

    def test_budget_still_blocks_atis_change(self):
        cfg = {"kvMinWriteSeconds": 180, "kvDailyWriteBudget": 2}
        t0 = dt.datetime(2026, 12, 25, 5, 2, tzinfo=UTC)
        st = w.mark_kv_written({"utcDay": "2026-12-25", "writesToday": 1}, self.payload("X"), now=t0)
        should, reason, st = w.decide_kv_write(cfg, self.payload("Y"), st, now=t0 + dt.timedelta(seconds=30))
        self.assertFalse(should)
        self.assertEqual(reason, "skip(budget)")


if __name__ == "__main__":
    unittest.main()
