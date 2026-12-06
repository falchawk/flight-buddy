"""METAR/TAF の引き継ぎ期限（CARRY_METAR_MAX_H）と Ogimet の問い合わせ間隔のテスト（通信なし）。"""
import datetime as dt
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
import build_pack as bp  # noqa: E402

UTC = dt.timezone.utc
NOW = dt.datetime(2026, 12, 6, 12, 0, tzinfo=UTC)


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def metar(h_ago, raw="RJTA 060300Z 20016KT 9999 FEW030 18/10 Q1007"):
    return {"raw": raw, "obsTime": iso(NOW - dt.timedelta(hours=h_ago)), "source": "AWC", "fltCat": "VFR"}


class ExpireCarry(unittest.TestCase):
    def test_metar_within_limit_kept_old_dropped(self):
        prev = {"ok": True, "metar": [metar(2), metar(11.9), metar(12.5)], "taf": None, "fetchedAt": iso(NOW)}
        got = bp.expire_carry(prev, NOW)
        self.assertEqual(len(got["metar"]), 2)
        self.assertEqual(len(prev["metar"]), 3)   # 元のエントリは変えない

    def test_12_day_old_metar_dropped(self):   # 11/24 の METAR が 12 日間出ていた件
        prev = {"ok": True, "metar": [metar(297)], "taf": None}
        self.assertEqual(bp.expire_carry(prev, NOW)["metar"], [])

    def test_no_obs_time_and_nil_dropped(self):
        prev = {"ok": True, "metar": [{"raw": "RJTA 060300Z 20016KT 9999 FEW030", "obsTime": None}, dict(metar(1), raw="METAR RJTA NIL")]}
        self.assertEqual(bp.expire_carry(prev, NOW)["metar"], [])

    def test_taf_valid_kept_expired_dropped(self):
        ok = {"raw": "TAF RJTT 060500Z 0606/0712 18010KT 9999", "validTo": iso(NOW + dt.timedelta(hours=24))}
        old = {"raw": "TAF RJTT 050500Z 0506/0612 18010KT 9999", "validTo": iso(NOW - dt.timedelta(minutes=1))}
        self.assertIsNotNone(bp.expire_carry({"metar": [], "taf": ok}, NOW)["taf"])
        self.assertIsNone(bp.expire_carry({"metar": [], "taf": old}, NOW)["taf"])

    def test_taf_valid_to_from_text(self):   # SWIM の TAF は validTo が無い。本文の DDHH/DDHH から
        t = bp.taf_valid_to({"raw": "TAF RJTT 060500Z 0606/0712 18010KT", "validTo": None}, NOW)
        self.assertEqual(t, dt.datetime(2026, 12, 7, 12, tzinfo=UTC))
        t = bp.taf_valid_to({"raw": "TAF RJTT 302300Z 0100/0206 18010KT"}, dt.datetime(2026, 11, 30, 23, 30, tzinfo=UTC))
        self.assertEqual(t, dt.datetime(2026, 12, 2, 6, tzinfo=UTC))   # 月またぎ
        t = bp.taf_valid_to({"raw": "TAF RJTT 060500Z 0606/0624 18010KT"}, NOW)
        self.assertEqual(t, dt.datetime(2026, 12, 7, 0, tzinfo=UTC))   # 24 時

    def test_unreadable_taf_kept_only_30h(self):
        taf = {"raw": "TAF RJTT 18010KT 9999"}
        self.assertIsNotNone(bp.expire_carry({"metar": [], "taf": taf, "fetchedAt": iso(NOW - dt.timedelta(hours=5))}, NOW)["taf"])
        self.assertIsNone(bp.expire_carry({"metar": [], "taf": taf, "fetchedAt": iso(NOW - dt.timedelta(hours=31))}, NOW)["taf"])


class FetchWxCarry(unittest.TestCase):
    def run_fetch(self, prev_ap):
        with mock.patch.object(bp, "http_get_json", return_value=[]), mock.patch.object(bp, "utcnow", return_value=NOW), \
                mock.patch.object(bp.schedule, "is_due", return_value=False), mock.patch.object(bp.schedule, "record"), \
                mock.patch.object(bp, "log"):
            wx, fetched = bp.fetch_wx(list(prev_ap), {"airports": prev_ap})
        return wx["airports"]

    def test_short_gap_still_carried(self):
        got = self.run_fetch({"RJTT": {"icao": "RJTT", "ok": True, "metar": [metar(0.5)], "taf": None, "fetchedAt": iso(NOW)}})["RJTT"]
        self.assertTrue(got["ok"] and got["carriedOver"])
        self.assertEqual(len(got["metar"]), 1)

    def test_expired_becomes_no_data_and_keeps_last_obs(self):
        got = self.run_fetch({"RJTA": {"icao": "RJTA", "ok": True, "metar": [metar(297)], "taf": None}})["RJTA"]
        self.assertFalse(got["ok"])
        self.assertFalse(got.get("carriedOver"))
        self.assertEqual(got["metar"], [])
        self.assertEqual(got["lastMetarObs"], iso(NOW - dt.timedelta(hours=297)))

    def test_last_obs_survives_next_pack(self):
        got = self.run_fetch({"RJTA": {"icao": "RJTA", "ok": False, "metar": [], "taf": None, "lastMetarObs": "2026-11-24T03:19:00Z"}})["RJTA"]
        self.assertFalse(got["ok"])
        self.assertEqual(got["lastMetarObs"], "2026-11-24T03:19:00Z")

    def test_taf_only_carry_when_metar_expired(self):
        taf = {"raw": "TAF RJTA 060500Z 0606/0712 18010KT", "validTo": iso(NOW + dt.timedelta(hours=20))}
        got = self.run_fetch({"RJTA": {"icao": "RJTA", "ok": True, "metar": [metar(20)], "taf": taf}})["RJTA"]
        self.assertTrue(got["carriedOver"])
        self.assertEqual(got["metar"], [])
        self.assertIsNotNone(got["taf"])


class OgimetPrefetch(unittest.TestCase):
    def test_slow_airports_capped_and_long_ttl(self, ):
        calls = []

        def fake(i):
            calls.append(i)
            return {"ok": False, "reason": "NIL"}
        import tempfile
        with tempfile.TemporaryDirectory() as d, mock.patch.object(bp, "DATA", d), mock.patch.object(bp, "fetch_ogimet", side_effect=fake):
            slow = [f"RJ{i:02d}" for i in range(20)]
            bp.ogimet_prefetch(slow + ["RJXX"], slow=frozenset(slow))
            self.assertEqual(len(calls), bp.OGIMET_SLOW_PER_RUN + 1)   # 長期間 METAR の無い空港は1回に8つまで
            first = set(calls)
            calls.clear()
            bp.ogimet_prefetch(slow + ["RJXX"], slow=frozenset(slow))
            self.assertTrue(first.isdisjoint(set(calls) - {"RJXX"}))   # 確認済みの空港は6時間は再問い合わせしない


class PriorityKeepsCarriedLabel(unittest.TestCase):
    def test_carried_source_label_not_overwritten(self):
        import swim_staging
        wx = {"fetchedAt": iso(NOW), "airports": {"RJTT": {"icao": "RJTT", "ok": True, "carriedOver": True, "metarSource": "SWIM",
                                                           "metar": [dict(metar(1), source="SWIM")], "taf": None}}}
        swim_staging.apply_priority(wx, None, [], None, {"RJTT"})
        self.assertEqual(wx["airports"]["RJTT"]["metarSource"], "SWIM")
        self.assertEqual(wx["airports"]["RJTT"]["metar"][0]["source"], "SWIM")


if __name__ == "__main__":
    unittest.main()
