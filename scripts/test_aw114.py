"""AW-114：2026-12-25 14:01 JST に龍斗さんが承認した4件の直しのテスト（ネットワークに出ない。SWIM には一切問い合わせない）。
1. :00/:30 のパックで前回の MetAir の報を残す（同じ時刻なら MetAir > AWC）
2. パックと LIVE は発出時刻が新しい報、同じ時刻なら SWIM > MetAir > AWC > Ogimet
3. LIVE の ATIS も取得から1時間を超えたら使わない（js 側は test_aw114.js）
4. 動作記録：メンテナンス中の見送り、問い合わせていない回の ATIS 件数
"""
import datetime as dt
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pack  # noqa: E402
import swim_staging  # noqa: E402
import wx_live_poller as w  # noqa: E402
import auto_update  # noqa: E402

UTC = dt.timezone.utc
NOW = dt.datetime.now(UTC).replace(second=0, microsecond=0)


def z(t):
    return t.strftime("%d%H%MZ")


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


T1 = NOW - dt.timedelta(minutes=50)
T2 = NOW - dt.timedelta(minutes=20)


def awc(icao, t, taf_t=None):
    e = {"icao": icao, "ok": True, "fetchedAt": iso(NOW),
         "metar": [{"raw": f"METAR {icao} {z(t)} 36005KT 9999 FEW030 10/02 Q1020", "obsTime": iso(t), "source": "AWC"}], "taf": None}
    if taf_t:
        e["taf"] = {"raw": f"TAF {icao} {z(taf_t)} 1700/1806 36005KT 9999 FEW030", "source": "AWC"}
    return e


def swim_profile(icao, metar_t=None, taf_t=None):
    p = {"ok": True}
    if metar_t:
        p["metarText"] = f"METAR {icao} {z(metar_t)} 01005KT CAVOK 05/00 Q1020"
    if taf_t:
        p["tafText"] = f"TAF {icao} {z(taf_t)} 1700/1806 01005KT CAVOK"
    return {"envSet": True, "profile": {"ok": True, "byIcao": {icao: p}}}


class NoEnvNote:
    def __enter__(self):
        self.orig = swim_staging.env_note
        swim_staging.env_note = lambda s: None

    def __exit__(self, *a):
        swim_staging.env_note = self.orig


class PackNewest(unittest.TestCase):
    def run_pack(self, wx, swim, metair):
        with NoEnvNote():
            swim_staging.apply_priority(wx, swim, list(wx["airports"]), None, set(wx["airports"]), metair)
        return wx["airports"]

    def test_metair_newer_than_swim_wins(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJTT": awc("RJTT", T1)}}
        a = self.run_pack(wx, swim_profile("RJTT", T1), {"metarByIcao": {"RJTT": f"SPECI RJTT {z(T2)} 01005KT CAVOK 05/00 Q1020"}})
        self.assertEqual(a["RJTT"]["metarSource"], "MetAir")
        self.assertEqual(a["RJTT"]["metar"][0]["source"], "MetAir")

    def test_same_time_swim_over_metair(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJTT": awc("RJTT", T1)}}
        a = self.run_pack(wx, swim_profile("RJTT", T2), {"metarByIcao": {"RJTT": f"METAR RJTT {z(T2)} 01005KT CAVOK 05/00 Q1020"}})
        self.assertEqual(a["RJTT"]["metarSource"], "SWIM")

    def test_swim_newer_than_metair(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJTT": awc("RJTT", T1)}}
        a = self.run_pack(wx, swim_profile("RJTT", T2), {"metarByIcao": {"RJTT": f"METAR RJTT {z(T1)} 01005KT CAVOK 05/00 Q1020"}})
        self.assertEqual(a["RJTT"]["metarSource"], "SWIM")

    def test_awc_newest_wins_over_both(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJTT": awc("RJTT", NOW - dt.timedelta(minutes=5))}}
        a = self.run_pack(wx, swim_profile("RJTT", T1), {"metarByIcao": {"RJTT": f"METAR RJTT {z(T2)} 01005KT CAVOK 05/00 Q1020"}})
        self.assertEqual(a["RJTT"]["metarSource"], "AWC")

    def test_taf_metair_newer_than_swim_wins(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJTT": awc("RJTT", T1, T1)}}
        a = self.run_pack(wx, swim_profile("RJTT", None, T1), {"tafByIcao": {"RJTT": f"TAF RJTT {z(T2)} 1700/1806 02005KT CAVOK"}})
        self.assertEqual(a["RJTT"]["tafSource"], "MetAir")

    def test_taf_same_time_swim_over_metair(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJTT": awc("RJTT", T1, T1)}}
        a = self.run_pack(wx, swim_profile("RJTT", None, T2), {"tafByIcao": {"RJTT": f"TAF RJTT {z(T2)} 1700/1806 02005KT CAVOK"}})
        self.assertEqual(a["RJTT"]["tafSource"], "SWIM")


class PrevMetair(unittest.TestCase):
    def prev(self):
        return {"airports": {
            "RJSA": {"metarSource": "MetAir", "metar": [{"raw": f"METAR RJSA {z(T2)} 30008KT 9999 FEW020 05/00 Q1021", "obsTime": iso(T2), "source": "MetAir"}],
                     "tafSource": "MetAir", "taf": {"raw": f"TAF RJSA {z(T2)} 1700/1806 30008KT 9999 FEW020", "source": "MetAir"}},
            "RJTT": {"metarSource": "SWIM", "metar": [{"raw": f"METAR RJTT {z(T2)} 01005KT CAVOK", "obsTime": iso(T2), "source": "SWIM"}]},
        }}

    def test_extract_only_metair(self):
        r = build_pack.prev_metair_reports(self.prev())
        self.assertEqual(list(r["metarByIcao"]), ["RJSA"])
        self.assertEqual(list(r["tafByIcao"]), ["RJSA"])
        self.assertEqual(build_pack.prev_metair_reports(None), {"metarByIcao": {}, "tafByIcao": {}})

    def test_same_time_keeps_prev_metair(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJSA": awc("RJSA", T2, T2)}}
        with NoEnvNote():
            swim_staging.apply_priority(wx, None, ["RJSA"], None, {"RJSA"}, build_pack.prev_metair_reports(self.prev()))
        e = wx["airports"]["RJSA"]
        self.assertEqual(e["metarSource"], "MetAir")
        self.assertEqual(e["tafSource"], "MetAir")

    def test_newer_prev_metair_kept(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJSA": awc("RJSA", T1, T1)}}
        swim_staging.apply_priority(wx, None, ["RJSA"], None, {"RJSA"}, build_pack.prev_metair_reports(self.prev()))
        self.assertEqual(wx["airports"]["RJSA"]["metarSource"], "MetAir")

    def test_awc_newer_than_prev_metair_wins(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJSA": awc("RJSA", NOW, NOW)}}
        swim_staging.apply_priority(wx, None, ["RJSA"], None, {"RJSA"}, build_pack.prev_metair_reports(self.prev()))
        self.assertEqual(wx["airports"]["RJSA"]["metarSource"], "AWC")
        self.assertEqual(wx["airports"]["RJSA"]["tafSource"], "AWC")

    def test_build_pack_uses_prev_only_when_no_metair(self):
        src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "build_pack.py"), encoding="utf-8").read()
        self.assertIn('if metair is None and (getattr(args, "no_metair", False) or os.environ.get("FB_NO_METAIR")):', src)
        self.assertIn("metair = prev_metair_reports(prev_wx)", src)


class LiveNewest(unittest.TestCase):
    cfg = {"profileAirports": ["RJTT"], "atisAirports": []}

    def build(self, swim_t, metair_t, awc_t, swim_taf=None, metair_taf=None, awc_taf=None):
        prof = {"ok": True, "byIcao": {"RJTT": {"ok": True}}}
        if swim_t:
            prof["byIcao"]["RJTT"]["metarText"] = f"METAR RJTT {z(swim_t)} 01005KT CAVOK 05/00 Q1020"
        if swim_taf:
            prof["byIcao"]["RJTT"]["tafText"] = f"TAF RJTT {z(swim_taf)} 1700/1806 01005KT CAVOK"
        metair = {"ok": True, "metarByIcao": {}, "tafByIcao": {}}
        if metair_t:
            metair["metarByIcao"]["RJTT"] = f"SPECI RJTT {z(metair_t)} 02005KT CAVOK 05/00 Q1020"
        if metair_taf:
            metair["tafByIcao"]["RJTT"] = f"TAF RJTT {z(metair_taf)} 1700/1806 02005KT CAVOK"
        awc_ap = awc("RJTT", awc_t, awc_taf) if awc_t else {"metar": [], "taf": None}
        payload, stats = w.build_payload(self.cfg, {}, {"airports": {"RJTT": awc_ap}}, ref=NOW, atis_list=[], prof_list=["RJTT"],
                                         profile_part=prof, metair=metair)
        return payload["airports"]["RJTT"]

    def test_metair_newer_than_swim(self):
        self.assertEqual(self.build(T1, T2, T1)["metarSource"], "MetAir")

    def test_same_time_swim(self):
        self.assertEqual(self.build(T2, T2, T1)["metarSource"], "SWIM")

    def test_swim_newer(self):
        self.assertEqual(self.build(T2, T1, T1)["metarSource"], "SWIM")

    def test_awc_newest(self):
        self.assertEqual(self.build(T1, T2, NOW)["metarSource"], "AWC")

    def test_taf_metair_newer_than_swim(self):
        self.assertEqual(self.build(T1, T1, T1, swim_taf=T1, metair_taf=T2, awc_taf=T1)["tafSource"], "MetAir")

    def test_taf_same_time_swim(self):
        self.assertEqual(self.build(T1, T1, T1, swim_taf=T2, metair_taf=T2, awc_taf=T1)["tafSource"], "SWIM")


class Logs(unittest.TestCase):
    def refresh(self, line):
        cp = mock.Mock(returncode=0, stdout=line + "\n", stderr="")
        with mock.patch.object(auto_update.subprocess, "run", return_value=cp), \
                mock.patch.object(auto_update.swim_lock, "hold", mock.mock_open()), \
                mock.patch.object(auto_update.os.path, "exists", return_value=True), \
                tempfile.TemporaryDirectory() as td:
            return auto_update.refresh_swim(td, ["atis"])[0]

    def test_maintenance_skip_label(self):
        self.assertEqual(self.refresh("SWIM SKIP maintenance 2026-12-21T15:00:00Z/2026-12-21T17:15:00Z"), "skip(maintenance)")
        self.assertEqual(self.refresh("SWIM SKIP maintenance-file-invalid"), "skip(maintenance-file-invalid)")

    def test_env_missing_still_no_creds(self):
        self.assertEqual(self.refresh("SWIM SKIP env-missing"), "skip(no-creds)")

    def live_cycle(self, atis_state_line=None):
        fix_atis = {"ok": True, "fetchedAt": iso(NOW), "byIcao": {"RJTT": {"ok": True, "text": "ATIS RJTT A 0100Z", "fetchedAt": iso(NOW)}}}
        awc_now = {"metar": [{"raw": f"METAR RJTT {z(T1)} 08005KT 9999 FEW030 15/05 Q1020", "obsTime": iso(T1), "source": "AWC"}], "taf": None}
        with tempfile.TemporaryDirectory() as td:
            out, cur = os.path.join(td, "live.json"), os.path.join(td, "cur.json")
            with mock.patch.object(w, "fetch_awc", lambda icaos, hours=12: {"fetchedAt": "x", "airports": {"RJTT": awc_now}, "ok": True, "error": None, "covered": list(icaos)}), \
                    mock.patch.object(w, "_read_swim_json", lambda *a, **k: {"atis": fix_atis}), \
                    mock.patch.object(w, "swim_lock_busy", lambda: False), \
                    mock.patch.object(w, "STAGING", td):
                buf = io.StringIO()
                with redirect_stdout(buf):
                    # 枠の外（毎時 10 分）＝ ATIS を問い合わせない回
                    w.cycle({"atisAirports": ["RJTT"], "profileAirports": ["RJTT"]}, out, local_only=True, cursor_path=cur,
                            kv_state_path=None, timing_log_path=None, now=NOW.replace(minute=10))
                return [ln for ln in buf.getvalue().splitlines() if ln.startswith("WX-LIVE")][-1]

    def test_atis_count_zero_when_not_queried(self):
        line = self.live_cycle()
        self.assertIn("swimAtis=skip(slot)", line)
        self.assertIn(" atis=0 ", line)


if __name__ == "__main__":
    unittest.main()
