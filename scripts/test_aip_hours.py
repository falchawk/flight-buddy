"""AIP AD 2.3 運用時間（scripts/aip_hours.py）のテスト（通信なし・本文は AIP の組版を模した抜粋）。"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import aip_hours as A  # noqa: E402


def doc(admin, ad220=""):
    return ("RJXX AD 2.3 OPERATIONAL HOURS\n\n\n      1     AD Administration                    " + admin +
            "\n\n      2    Customs and immigration              Nil\n\n RJXX AD 2.4 HANDLING\n" + ad220)


class Hours(unittest.TestCase):
    def show(self, admin, ad220=""):
        t = doc(admin, ad220)
        return A.display_hours(A.ad_administration(t), t)

    def test_simple_utc_to_jst(self):
        self.assertEqual(self.show("2200 - 1300"), ("0700-2200 JST", False))     # RJOM など
        self.assertEqual(self.show("2130 - 1500"), ("0630-2400 JST", False))     # 佐賀（終わり 24:00）
        self.assertEqual(self.show("2100 - 1300 Daily"), ("0600-2200 JST", False))

    def test_h24_and_nil(self):
        self.assertEqual(self.show("H24"), ("24H", False))
        self.assertEqual(self.show("Nil"), ("Nil（AIP）", False))

    def test_see_ad220_uses_curfew(self):   # RJFF：AD 2.20 1.1 の離着陸禁止 1300-2200 UTC → 0700-2200 JST
        ad220 = ("\n RJFF AD 2.20 LOCAL TRAFFIC REGULATIONS\n  1.1\n      No take off or landing shall be permitted during the hours from 1300 UTC to 2200 UTC with the exception of\n")
        self.assertEqual(self.show("H24 (See AIP RJFF AD2.20)", ad220), ("0700-2200 JST", False))
        ad220 = "\n RJAA AD 2.20 LOCAL TRAFFIC REGULATIONS\n    (A)   No take off or landing shall be permitted during the hours from 1500 UTC to 2100 UTC with\n"
        self.assertEqual(self.show("H24. (See RJAA AD 2.20)", ad220), ("0600-2400 JST", False))
        self.assertEqual(self.show("H24 (See AIP RJXX AD2.20)", ""), (None, True))   # 読めなければ出さない

    def test_conditions_kept_and_flagged(self):
        self.assertEqual(self.show("2330 - 0800 MON-FRI EXC HOL Other time 1HR PN"), ("0830-1700 JST MON-FRI EXC HOL Other time 1HR PN", True))
        d, amb = self.show("0000 - 0800 [0000 31st OCT - 0800 24th MAR]")
        self.assertEqual(d, "0900-1700 JST [0000 31st OCT - 0800 24th MAR UTC]")
        self.assertTrue(amb)

    def test_item_number_on_next_line(self):   # RJTC の組版（項番 1 が値の次の行）
        t = ("RJTC AD 2.3 OPERATIONAL HOURS\n\n\n           AD Administration                    2330 - 0800\n      1\n"
             "                                                Other time 1HR PN\n\n      2    Customs and immigration              Nil\n RJTC AD 2.4 X\n")
        self.assertEqual(A.ad_administration(t), "2330 - 0800 Other time 1HR PN")

    def test_source_label(self):
        self.assertEqual(A.source_of(("0700-2200 JST", False, "H24 (See AIP RJFF AD2.20)")), "AIP AD 2.3 / AD 2.20")
        self.assertEqual(A.source_of(("0700-2200 JST", False, "2200 - 1300")), "AIP AD 2.3")
        self.assertIsNone(A.source_of(None))

    def test_foreign_and_missing(self):
        self.assertEqual(A.load_all(["KJFK"], dirs=["/nonexistent"]), {})
        self.assertEqual(A.load_all(["RJTT"], dirs=["/nonexistent"]), {})


if __name__ == "__main__":
    unittest.main()
