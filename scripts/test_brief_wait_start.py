#!/usr/bin/env python3
"""brief_request.py wait-start / wx-merged のテスト（AW-113）。外部への通信はしない。"""
import datetime as dt
import fcntl
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "brief_request.py")
JST = dt.timezone(dt.timedelta(hours=9))
TAF24 = ["RJCC", "RJSS", "RJSN", "RJTT", "RJAA", "RJGG", "RJAH", "RJOM", "RJBB", "RJOO", "RJOA", "RJFF",
         "RJFR", "ROAH", "RJCH", "RJOT", "RJOK", "RJFS", "RJFU", "RJFT", "RJFO", "RJFM", "RJFK", "ROIG"]


def utc(jst_str):
    t = dt.datetime.strptime(jst_str, "%Y-%m-%d %H:%M:%S").replace(tzinfo=JST)
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Base(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="aw113-")
        self.data = os.path.join(self.d, "data")
        self.pid = "20261221T180000Z"
        os.makedirs(os.path.join(self.data, "packs", self.pid, "ap"))
        self.wj(os.path.join(self.data, "index.json"), {"latest": self.pid})
        self.wj(os.path.join(self.data, "packs", self.pid, "atis.json"), {"fetchedAt": "2026-12-21T14:51:31Z"})
        self.live = os.path.join(self.d, "wx-live.json")
        self.wj(self.live, {"generatedAt": "x", "airports": {}})
        self.sched = os.path.join(self.d, "sched")
        os.makedirs(os.path.join(self.sched, "runs"))
        self.duty = os.path.join(self.d, "duty.json")
        self.state = os.path.join(self.d, "state.json")
        self.wj(self.state, {})
        self.set_duty([])
        self.lock = os.path.join(self.d, "update.lock")

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def wj(self, p, o):
        with open(p, "w", encoding="utf-8") as f:
            json.dump(o, f, ensure_ascii=False)

    def set_duty(self, stds, date="2026-12-22"):
        self.wj(self.duty, {"date": date, "flights": [{"airline": "SFJ", "flightNumber": str(70 + i), "std": s} for i, s in enumerate(stds)]})

    def pack_ap(self, icao, taf_raw=None, taf_issue=None, metar=None, atis=None, taf_src="AWC", metar_src="AWC"):
        wx = {"metar": metar or [], "taf": ({"raw": taf_raw, "issueTime": taf_issue} if taf_raw else None),
              "metarSource": metar_src, "tafSource": taf_src}
        self.wj(os.path.join(self.data, "packs", self.pid, "ap", icao + ".json"), {"icao": icao, "wx": wx, "atis": atis})

    def set_live(self, aps):
        self.wj(self.live, {"generatedAt": "x", "airports": aps})

    def tafs_23z(self, airports, where="pack"):
        for a in airports:
            raw = f"TAF {a} 212305Z 2200/2306 36008KT 9999 FEW020"
            if where == "pack":
                self.pack_ap(a, raw, "2026-12-21T23:05:00.000Z")
            else:
                live = json.load(open(self.live))
                live["airports"].setdefault(a, {})["taf"] = {"raw": raw, "issueTime": "2026-12-21T23:05:00Z", "source": "AWC"}
                self.wj(self.live, live)

    def old_tafs(self):
        for a in TAF24:
            self.pack_ap(a, f"TAF {a} 211705Z 2118/2224 36008KT 9999 FEW020", "2026-12-21T17:05:00.000Z")

    def run_slot(self, slot_jst, result="OK", ended=True, started=None):
        s = dt.datetime.strptime(slot_jst, "%Y-%m-%d %H:%M").replace(tzinfo=JST)
        name = s.isoformat(timespec="seconds").replace(":", "").replace("-", "") + ".json"
        st = started or s
        self.wj(os.path.join(self.sched, "runs", name), {
            "scheduledAt": s.isoformat(timespec="seconds"), "startedAt": st.isoformat(timespec="seconds"),
            "endedAt": (st + dt.timedelta(minutes=2)).isoformat(timespec="seconds") if ended else None,
            "result": result if ended else "running"})
        if not ended:
            self.wj(os.path.join(self.sched, "latest.json"), {"result": "running", "endedAt": None})
            self.wj(os.path.join(self.sched, "heartbeat.json"), {"state": "running", "at": dt.datetime.now(JST).isoformat(timespec="seconds")})

    def env(self, now_jst):
        e = dict(os.environ)
        e.update({"FB_NOW": utc(now_jst), "FB_BRIEF_STATE": self.state, "FB_DUTY_DEFAULT": self.duty, "FB_PACK_DATA": self.data,
                  "FB_WX_LIVE_FILE": self.live, "FB_SCHED_DIR": self.sched, "FB_UPDATE_LOCK": self.lock,
                  "FB_BRIEF_WAIT_LOCK": os.path.join(self.d, "wait.lock")})
        return e

    def wait_start(self, now_jst, *args, timeout=120):
        r = subprocess.run([sys.executable, SCRIPT, "wait-start", *args], env=self.env(now_jst), capture_output=True, text=True, timeout=timeout)
        return r.returncode, r.stdout.strip()


class SlotTests(Base):
    def test_std_0700(self):
        self.set_duty(["07:00"])
        self.run_slot("2026-12-22 03:45")
        rc, out = self.wait_start("2026-12-22 03:47:00", "--no-wait")
        self.assertEqual(rc, 0, out)
        self.assertIn("待つ更新 03:45", out)

    def test_std_0710(self):
        self.set_duty(["07:10", "09:00"])
        self.run_slot("2026-12-22 03:45")
        rc, out = self.wait_start("2026-12-22 03:47:00", "--no-wait")
        self.assertEqual(rc, 0, out)
        self.assertIn("待つ更新 03:45", out)

    def test_std_0700_before_slot_done(self):
        self.set_duty(["07:00"])
        rc, out = self.wait_start("2026-12-22 03:47:00", "--no-wait")
        self.assertEqual(rc, 10, out)          # 03:45 の更新の記録がまだ無い
        self.assertIn("03:45の更新の終了待ち", out)

    def test_std_0715_next_slot(self):
        self.set_duty(["07:15"])
        rc, out = self.wait_start("2026-12-22 03:30:00", "--no-wait")
        self.assertIn("待つ更新 04:00", out)

    def test_far_returns_immediately(self):
        self.set_duty(["07:00"])
        t0 = time.monotonic()
        rc, out = self.wait_start("2026-12-22 02:17:00")
        self.assertEqual(rc, 10, out)
        self.assertTrue(out.startswith("NOT-YET"), out)
        self.assertLess(time.monotonic() - t0, 10)


class TafTests(Base):
    def test_no_flight_taf_complete_0805(self):
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 0, out)
        self.assertIn("8時TAF 24空港そろった", out)

    def test_taf_in_live_only_counts(self):
        self.old_tafs()
        self.tafs_23z(TAF24[:20])
        self.tafs_23z(TAF24[20:], where="live")
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 0, out)

    def test_taf_incomplete_before_0830(self):
        self.old_tafs()
        self.tafs_23z(TAF24[:-1])
        rc, out = self.wait_start("2026-12-22 08:20:00", "--no-wait")
        self.assertEqual(rc, 10, out)
        self.assertIn("未着 ROIG", out)

    def test_taf_incomplete_0830(self):
        self.old_tafs()
        self.tafs_23z(TAF24[:-1])
        rc, out = self.wait_start("2026-12-22 08:30:00", "--no-wait")
        self.assertEqual(rc, 0, out)
        self.assertIn("08:30 になったので届いた分で書く", out)

    def test_rjdc_rjbe_not_needed(self):
        self.old_tafs()
        self.tafs_23z(TAF24)
        self.pack_ap("RJDC")
        self.pack_ap("RJBE")
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 0, out)

    def test_1130_taf_first(self):
        # STD 11:30 → 見たい 09:00 → A の枠 08:15。B（8時TAF）が先にそろえば B で書く
        self.set_duty(["11:30"])
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 0, out)
        self.assertIn("待つ更新 08:15", out)
        self.assertIn("reason=B", out)

    def test_1130_taf_missing_then_a(self):
        self.set_duty(["11:30"])
        self.old_tafs()
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 10, out)
        self.run_slot("2026-12-22 08:15")
        rc, out = self.wait_start("2026-12-22 08:18:00", "--no-wait")
        self.assertEqual(rc, 0, out)
        self.assertIn("reason=A", out)


class WaitTests(Base):
    def test_pack_running_waits(self):
        self.set_duty(["07:00"])
        self.run_slot("2026-12-22 03:45", ended=False)
        def finish():
            time.sleep(2)
            self.run_slot("2026-12-22 03:45", ended=True)
            self.wj(os.path.join(self.sched, "latest.json"), {"result": "OK", "endedAt": "x"})
        threading.Thread(target=finish).start()
        t0 = time.monotonic()
        rc, out = self.wait_start("2026-12-22 03:47:00", "--poll", "0.5", "--max-wait", "1")
        self.assertEqual(rc, 0, out)
        self.assertGreater(time.monotonic() - t0, 1.5)

    def test_update_lock_held_waits(self):
        self.set_duty(["07:00"])
        self.run_slot("2026-12-22 03:45")
        f = open(self.lock, "w")
        fcntl.flock(f, fcntl.LOCK_EX)
        def release():
            time.sleep(2)
            fcntl.flock(f, fcntl.LOCK_UN)
        threading.Thread(target=release).start()
        rc, out = self.wait_start("2026-12-22 03:47:00", "--poll", "0.5", "--max-wait", "1")
        f.close()
        self.assertEqual(rc, 0, out)
        self.assertIn("waited=", out)
        self.assertNotIn("waited=0s", out)

    def test_near_polls_until_taf(self):
        self.old_tafs()
        def arrive():
            time.sleep(2)
            self.tafs_23z(TAF24)
        threading.Thread(target=arrive).start()
        rc, out = self.wait_start("2026-12-22 07:47:00", "--poll", "0.5", "--max-wait", "1")
        self.assertEqual(rc, 0, out)

    def test_near_gives_up_at_max_wait(self):
        self.old_tafs()
        rc, out = self.wait_start("2026-12-22 07:47:00", "--poll", "0.2", "--max-wait", "0.05")
        self.assertEqual(rc, 10, out)
        self.assertTrue(out.startswith("NOT-YET"), out)

    def test_two_runs_only_one_go(self):
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc1, out1 = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        rc2, out2 = self.wait_start("2026-12-22 08:17:00", "--no-wait")
        self.assertEqual(rc1, 0, out1)
        self.assertEqual(rc2, 10, out2)
        self.assertIn("SKIP claimed", out2)

    def test_claim_kept_while_writing(self):
        # GO のあと書いている間（16〜26分かかる）は印が残り、次の回も その次の回も SKIP claimed
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc1, out1 = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc1, 0, out1)
        for t in ("2026-12-22 08:20:00", "2026-12-22 08:31:00", "2026-12-22 08:44:59"):
            rc, out = self.wait_start(t, "--no-wait")
            self.assertEqual(rc, 10, out)
            self.assertIn("SKIP claimed", out)

    def test_claim_expires_after_40_min(self):
        # 印を外せないまま終わったときは、40分たったら自動的に外れる
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc1, out1 = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        rc2, out2 = self.wait_start("2026-12-22 08:45:00", "--no-wait")
        self.assertEqual(rc1, 0, out1)
        self.assertEqual(rc2, 0, out2)
        self.assertTrue(out2.startswith("GO"), out2)

    def test_no_retry_if_published(self):
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc1, out1 = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.wj(self.state, dict(json.load(open(self.state)), lastAutoAt="2026-12-22T08:25:00+09:00"))
        rc2, out2 = self.wait_start("2026-12-22 08:32:00", "--no-wait")
        self.assertEqual(rc1, 0, out1)
        self.assertEqual(rc2, 10, out2)
        self.assertIn("SKIP auto-done", out2)

    def test_taf_before_0745_not_counted(self):
        self.old_tafs()
        for a in TAF24:
            self.pack_ap(a, f"TAF {a} 212240Z 2121/2224 36008KT 9999 FEW020", "2026-12-21T22:40:00.000Z")   # 07:40 JST
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 10, out)
        for a in TAF24:
            self.pack_ap(a, f"TAF {a} 212245Z 2121/2224 36008KT 9999 FEW020", "2026-12-21T22:45:00.000Z")   # 07:45 JST
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 0, out)


class SkipTests(Base):
    def test_manual_after_0300(self):
        self.wj(self.state, {"lastManualAt": "2026-12-22T03:30:00+09:00"})
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 10, out)
        self.assertIn("SKIP manual-done", out)

    def test_auto_done(self):
        self.wj(self.state, {"lastAutoAt": "2026-12-22T04:05:00+09:00"})
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 10, out)
        self.assertIn("SKIP auto-done", out)

    def test_yesterday_auto_not_skip(self):
        self.wj(self.state, {"lastAutoAt": "2026-12-21T08:37:00+09:00", "lastManualAt": "2026-12-21T20:00:00+09:00"})
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 0, out)


class ReleaseTests(Base):
    def release(self, now_jst):
        r = subprocess.run([sys.executable, SCRIPT, "release"], env=self.env(now_jst), capture_output=True, text=True, timeout=60)
        return r.returncode, r.stdout.strip()

    def state_now(self):
        with open(self.state, encoding="utf-8") as f:
            return json.load(f)

    def go(self):
        self.old_tafs()
        self.tafs_23z(TAF24)
        rc, out = self.wait_start("2026-12-22 08:05:00", "--no-wait")
        self.assertEqual(rc, 0, out)
        self.assertIn("autoGoAt", self.state_now())

    def test_release_then_next_check_retries(self):
        self.go()
        rc, out = self.release("2026-12-22 08:12:00")
        self.assertEqual(rc, 0, out)
        self.assertTrue(out.startswith("RELEASED"), out)
        self.assertNotIn("autoGoAt", self.state_now())
        rc2, out2 = self.wait_start("2026-12-22 08:20:00", "--no-wait")
        self.assertEqual(rc2, 0, out2)
        self.assertTrue(out2.startswith("GO"), out2)

    def test_release_idempotent(self):
        self.go()
        rc1, out1 = self.release("2026-12-22 08:12:00")
        before = self.state_now()
        rc2, out2 = self.release("2026-12-22 08:13:00")
        self.assertEqual((rc1, rc2), (0, 0))
        self.assertTrue(out2.startswith("RELEASE nothing"), out2)
        self.assertEqual(self.state_now(), before)

    def test_release_without_claim(self):
        self.wj(self.state, {"lastAutoAt": "2026-12-21T08:37:00+09:00"})
        rc, out = self.release("2026-12-22 08:12:00")
        self.assertEqual(rc, 0, out)
        self.assertTrue(out.startswith("RELEASE nothing"), out)
        self.assertEqual(self.state_now(), {"lastAutoAt": "2026-12-21T08:37:00+09:00"})

    def test_release_keeps_yesterday_claim_untouched_is_not_today(self):
        self.wj(self.state, {"autoGoAt": "2026-12-21T08:05:00+09:00"})
        rc, out = self.release("2026-12-22 08:12:00")
        self.assertEqual(rc, 0, out)
        self.assertTrue(out.startswith("RELEASE nothing"), out)
        self.assertEqual(self.state_now(), {"autoGoAt": "2026-12-21T08:05:00+09:00"})

    def test_release_after_auto_published_keeps_done(self):
        self.go()
        self.wj(self.state, dict(self.state_now(), lastAutoAt="2026-12-22T08:25:00+09:00"))
        before = self.state_now()
        rc, out = self.release("2026-12-22 08:26:00")
        self.assertEqual(rc, 0, out)
        self.assertTrue(out.startswith("RELEASE kept auto-done"), out)
        self.assertEqual(self.state_now(), before)
        rc2, out2 = self.wait_start("2026-12-22 08:32:00", "--no-wait")
        self.assertEqual(rc2, 10, out2)
        self.assertIn("SKIP auto-done", out2)

    def test_release_after_manual_published_keeps_state(self):
        self.go()
        self.wj(self.state, dict(self.state_now(), lastManualAt="2026-12-22T08:10:00+09:00"))
        before = self.state_now()
        rc, out = self.release("2026-12-22 08:12:00")
        self.assertEqual(rc, 0, out)
        self.assertTrue(out.startswith("RELEASE kept manual-done"), out)
        self.assertEqual(self.state_now(), before)

    def test_release_does_not_touch_other_keys(self):
        self.go()
        self.wj(self.state, dict(self.state_now(), lastManualAt="2026-12-12T12:30:45+09:00", lastAutoAt="2026-12-21T08:37:00+09:00"))
        rc, out = self.release("2026-12-22 08:12:00")
        self.assertEqual(rc, 0, out)
        self.assertEqual(self.state_now(), {"lastManualAt": "2026-12-12T12:30:45+09:00", "lastAutoAt": "2026-12-21T08:37:00+09:00"})

    def test_release_uses_temp_state_only(self):
        # テストは FB_BRIEF_STATE の一時ファイルだけを使う
        self.assertTrue(self.state.startswith(self.d))
        self.assertNotEqual(os.path.realpath(self.state), "/workspace/fb-staging/brief_state.json")


class MergeTests(Base):
    def merged(self, now_jst="2026-12-22 09:10:00"):
        r = subprocess.run([sys.executable, SCRIPT, "wx-merged"], env=self.env(now_jst), capture_output=True, text=True, timeout=60)
        return json.loads(r.stdout)["airports"]

    def m(self, raw, obs, src):
        return {"raw": raw, "obsTime": obs, "source": src}

    def test_newer_live(self):
        self.pack_ap("RJTT", metar=[self.m("METAR RJTT 211600Z", "2026-12-21T16:00:00Z", "SWIM")], metar_src="SWIM")
        self.set_live({"RJTT": {"metar": [self.m("METAR RJTT 211700Z", "2026-12-21T17:00:00Z", "AWC")], "metarSource": "AWC"}})
        self.assertEqual(self.merged()["RJTT"]["metarFrom"], "LIVE")

    def test_newer_pack(self):
        self.pack_ap("RJTT", metar=[self.m("METAR RJTT 211700Z", "2026-12-21T17:00:00Z", "AWC")])
        self.set_live({"RJTT": {"metar": [self.m("METAR RJTT 211600Z", "2026-12-21T16:00:00Z", "SWIM")], "metarSource": "SWIM"}})
        self.assertEqual(self.merged()["RJTT"]["metarFrom"], "pack")

    def test_tie_source_order(self):
        self.pack_ap("RJTT", metar=[self.m("METAR RJTT 211700Z", "2026-12-21T17:00:00Z", "MetAir")], metar_src="MetAir")
        self.set_live({"RJTT": {"metar": [self.m("METAR RJTT 211700Z", "2026-12-21T17:00:00Z", "AWC")], "metarSource": "AWC"}})
        self.assertEqual(self.merged()["RJTT"]["metarFrom"], "pack")
        self.set_live({"RJTT": {"metar": [self.m("METAR RJTT 211700Z", "2026-12-21T17:00:00Z", "SWIM")], "metarSource": "SWIM"}})
        self.assertEqual(self.merged()["RJTT"]["metarFrom"], "LIVE")

    def test_taf_issue_from_raw_when_missing(self):
        self.pack_ap("RJTT", "TAF RJTT 211105Z 2112/2218 36008KT 9999", None)
        self.set_live({"RJTT": {"taf": {"raw": "TAF RJTT 212305Z 2200/2306 36008KT 9999", "issueTime": None, "source": "SWIM"}}})
        e = self.merged()["RJTT"]
        self.assertEqual(e["tafFrom"], "LIVE")
        self.assertEqual(e["tafIssueTime"], "2026-12-21T23:05:00Z")


if __name__ == "__main__":
    unittest.main()
