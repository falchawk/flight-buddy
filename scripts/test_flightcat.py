"""飛行状態の判定（scripts/flightcat.py と swim_staging の後処理）。判定できない METAR は VFR にしない。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import flightcat as fc  # noqa: E402
import swim_staging  # noqa: E402


class Classify(unittest.TestCase):
    def test_basic(self):
        self.assertEqual(fc.classify_metar("RJTT 061200Z 18010KT 9999 FEW030 18/10 Q1010", "RJTT"), "VFR")
        self.assertEqual(fc.classify_metar("RJTT 061200Z 18010KT 3000 BR BKN008 18/10 Q1010", "RJTT"), "IFR")

    def test_unreadable_is_none(self):
        self.assertIsNone(fc.classify_metar("RJTT 061200Z 18010KT //// ///////// 18/10 Q1010", "RJTT"))
        self.assertIsNone(fc.classify_metar("RJTT 061200Z AUTO NIL", "RJTT"))

    def test_slash_ceiling_ignored_judged_by_visibility(self):   # VV/// BKN/// は雲高を無視して視程で判定（従来どおり）
        self.assertEqual(fc.classify_metar("RJTA 240319Z 20016G26KT 9999 SCT030 BKN/// 18/10 Q1007", "RJTA"), "VFR")
        self.assertEqual(fc.classify_metar("RJTT 061200Z 00000KT 0400 FG VV/// 10/10 Q1010", "RJTT"), "LIFR")

    def test_cloud_type_suffix_is_still_a_ceiling(self):   # BKN008CB / TCU / ST など雲の種類が付いてもシーリング（SWIM の国内 METAR には必ず付く）
        for cloud, want in [("BKN008CB", "IFR"), ("BKN008TCU", "IFR"), ("BKN008ST", "IFR"), ("OVC004ST", "LIFR"), ("BKN008///", "IFR"),
                            ("BKN012CB", "MVFR"), ("BKN040CI", "VFR"), ("FEW008CB", "VFR"), ("BKN///CB", "VFR")]:
            self.assertEqual(fc.classify_metar(f"RJTT 081200Z 18010KT 9999 SCT030 {cloud} 18/10 Q1010", "RJTT"), want, cloud)
        self.assertEqual(fc.ceil_ft("FEW005CB BKN009TCU OVC030ST"), 900)
        self.assertIsNone(fc.ceil_ft("FEW008CB SCT010"))

    def test_three_digit_wind(self):   # 100kt 以上の風でも視程を読む
        self.assertEqual(fc.classify_metar("RJXX 061200Z 270105G130KT 3000 RA FEW020 10/05 Q0990", "RJXX"), "IFR")
        self.assertEqual(fc.classify_metar("KXXX 061200Z 27100KT 2SM RA OVC040 10/05 A2990", "KXXX"), "IFR")

    def test_priority_post_does_not_default_vfr(self):
        wx = {"fetchedAt": "2026-12-06T12:00:00Z", "airports": {"RJTT": {"icao": "RJTT", "ok": True, "metar": [
            {"raw": "RJTT 061200Z 18010KT //// ///////// 18/10 Q1010", "obsTime": "2026-12-06T12:00:00Z", "fltCat": "VFR"}], "taf": None}}}
        swim_staging.apply_priority(wx, None, [], None, {"RJTT"})
        self.assertIsNone(wx["airports"]["RJTT"]["metar"][0]["fltCat"])


if __name__ == "__main__":
    unittest.main()
