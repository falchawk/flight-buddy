"""MetAir を SWIM→MetAir→AWC の順に入れる件のテスト（ネットワークに出ない。SWIM には一切問い合わせない）。"""
import datetime as dt
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import metair_wx  # noqa: E402
import swim_staging  # noqa: E402

NOW = dt.datetime.now(dt.timezone.utc).replace(second=0, microsecond=0)


def z(t):
    return t.strftime("%d%H%MZ")


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


T1 = NOW - dt.timedelta(minutes=50)   # 古い方
T2 = NOW - dt.timedelta(minutes=20)   # 新しい方


def awc(icao, t, taf_t=None):
    e = {"icao": icao, "ok": True, "metar": [{"raw": f"METAR {icao} {z(t)} 36005KT 9999 FEW030 10/02 Q1020", "obsTime": iso(t)}],
         "taf": None, "fetchedAt": iso(NOW)}
    if taf_t:
        e["taf"] = {"raw": f"TAF {icao} {z(taf_t)} 1700/1806 36005KT 9999 FEW030"}
    return e


class Priority(unittest.TestCase):
    def build(self):
        wx = {"fetchedAt": iso(NOW), "airports": {
            "RJSD": {"icao": "RJSD", "ok": False, "metar": [], "taf": None},          # AWC なし・MetAir あり
            "RJDC": awc("RJDC", T2, T2),                                              # AWC の方が新しい
            "RJTT": awc("RJTT", T1, T1),                                              # MetAir の方が新しい
            "RJXX": {"icao": "RJXX", "ok": False, "metar": [], "taf": None},          # どこにもない → Ogimet
            "KLAX": awc("KLAX", T2),                                                  # 海外（MetAir 対象外）
        }}
        metair = {"ok": True, "metarByIcao": {
            "RJSD": f"METAR RJSD {z(T2)} 27010KT 9999 FEW020 08/01 Q1018",
            "RJDC": f"METAR RJDC {z(T1)} 08012KT 3800 RA BR BKN002 12/12 Q1016",
            "RJTT": f"SPECI RJTT {z(T2)} 34015KT 4000 -SN BKN008 01/00 Q1012",
        }, "tafByIcao": {
            "RJSD": f"TAF RJSD {z(T1)} 1700/1724 27010KT 9999 FEW020",
            "RJDC": f"TAF RJDC {z(T1)} 1700/1806 08012KT 9999 BKN010",
            "RJTT": f"TAF RJTT {z(T2)} 1700/1806 34015KT 9999 FEW020",
        }}
        og_calls = []

        def og(i):
            og_calls.append(i)
            return {"ok": True, "rawText": f"METAR {i} {z(T1)} 00000KT 9999 SKC 05/00 Q1020"} if i == "RJXX" else {"ok": False, "reason": "報なし"}
        swim_staging.apply_priority(wx, None, ["RJSD", "RJDC", "RJTT", "RJXX"], og, set(wx["airports"]), metair)
        return wx["airports"], og_calls

    def test_metair_fills_missing(self):
        a, og = self.build()
        self.assertEqual(a["RJSD"]["metarSource"], "MetAir")
        self.assertEqual(a["RJSD"]["metar"][0]["source"], "MetAir")
        self.assertTrue(a["RJSD"]["ok"])
        self.assertEqual(a["RJSD"]["tafSource"], "MetAir")
        self.assertNotIn("RJSD", og)

    def test_awc_newer_wins(self):
        a, _ = self.build()
        self.assertEqual(a["RJDC"]["metarSource"], "AWC")
        self.assertIn("AWC の観測が新しい", a["RJDC"]["metairFailReason"])
        self.assertEqual(a["RJDC"]["tafSource"], "AWC")

    def test_metair_newer_than_awc(self):
        a, _ = self.build()
        self.assertEqual(a["RJTT"]["metarSource"], "MetAir")
        self.assertTrue(a["RJTT"]["metar"][0]["raw"].startswith("SPECI"))
        self.assertEqual([m["source"] for m in a["RJTT"]["metar"]], ["MetAir", "AWC"])   # AWC の古い報は履歴に残る
        self.assertEqual(a["RJTT"]["tafSource"], "MetAir")

    def test_ogimet_last(self):
        a, og = self.build()
        self.assertEqual(a["RJXX"]["metarSource"], "OGIMET")
        self.assertIn("RJXX", og)

    def test_foreign_untouched(self):
        a, _ = self.build()
        self.assertEqual(a["KLAX"]["metarSource"], "AWC")

    def test_swim_first(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJTT": awc("RJTT", T1)}}
        swim = {"envSet": True, "profile": {"ok": True, "byIcao": {"RJTT": {"ok": True, "metarText": f"METAR RJTT {z(T1)} 01005KT CAVOK 05/00 Q1020"}}}}
        metair = {"metarByIcao": {"RJTT": f"METAR RJTT {z(T2)} 01005KT CAVOK 05/00 Q1020"}}
        orig = swim_staging.env_note
        swim_staging.env_note = lambda s: None
        try:
            swim_staging.apply_priority(wx, swim, ["RJTT"], None, {"RJTT"}, metair)
        finally:
            swim_staging.env_note = orig
        self.assertEqual(wx["airports"]["RJTT"]["metarSource"], "SWIM")

    def test_no_metair_same_as_before(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJDC": awc("RJDC", T2, T2)}}
        swim_staging.apply_priority(wx, None, ["RJDC"], None, {"RJDC"})
        self.assertEqual(wx["airports"]["RJDC"]["metarSource"], "AWC")


class Parse(unittest.TestCase):
    def test_no_env_no_network(self):
        old = {k: os.environ.pop(k, None) for k in ("METAIR_USER", "METAIR_PASS")}
        try:
            called = []
            orig = metair_wx._get
            metair_wx._get = lambda *a, **k: called.append(1)
            r = metair_wx.fetch(["RJTT"])
            metair_wx._get = orig
            self.assertFalse(r["ok"])
            self.assertEqual(r["reason"], "ID/PASSWORD未設定")
            self.assertEqual(called, [])
        finally:
            for k, v in old.items():
                if v is not None:
                    os.environ[k] = v

    def test_links(self):
        page = '<a href="../winKyoutsuu/CSA019.html?editPlace=RJTT&amp;dataKindCode=SAJP&amp;contentsName=x">東京</a><a href="CSA019.html?editPlace=KLAX&dataKindCode=SA">x</a>'
        links = metair_wx.extract_links(page, metair_wx.METAR_LIST_URL, {"RJTT"})
        self.assertEqual(list(links), ["RJTT"])
        self.assertEqual(links["RJTT"], ("RJTT", "SAJP"))
        page2 = "<div id='link@a0-1'>openContentsCommon('RJTT', 'SAJP', this.innerHTML); return(false);</div><div>openContentsCommon('RJER', 'SCAN', this.innerHTML);</div>"
        self.assertEqual(metair_wx.extract_links(page2, metair_wx.METAR_LIST_URL, {"RJTT", "RJER"}), {"RJTT": ("RJTT", "SAJP")})

    def test_report(self):
        page = "<html><body><div>東京</div><pre>METAR RJTT 230300Z 01010KT 4000 -RA BR<br>FEW004 BKN007 20/19 Q1019=</pre><p>戻る</p></body></html>"
        self.assertEqual(metair_wx.extract_report(page), "METAR RJTT 230300Z 01010KT 4000 -RA BR FEW004 BKN007 20/19 Q1019")
        self.assertIsNone(metair_wx.extract_report("<pre>METAR RJAI NIL=</pre>"))
        self.assertIsNone(metair_wx.extract_report("<pre>ここには電文がありません</pre>"))

    def test_force_login(self):
        os.environ["METAIR_USER"], os.environ["METAIR_PASS"] = "u-test", "p-test"
        login_page = ('<form id="loginForm" action="/metair/view/login/index.html"><input type="hidden" name="loginForm" value="loginForm">'
                      '<input name="loginForm:username"><input type="password" name="loginForm:password">'
                      '<input type="text" name="loginForm:forceflg" value="false"><input type="hidden" name="javax.faces.ViewState" value="v1">'
                      '<input type="submit" name="loginForm:doLogin" value="ログイン"></form>')
        busy = login_page.replace('v1', 'v2').replace('</form>', '<input type="submit" name="loginForm:doforcelogin" value="force"></form>') + '<div style="display: none"><span id="confirmDialog">true</span></div>'
        posts = []

        def fake(op, url, data=None, referer=None):
            posts.append(data)
            if data is None:
                return url, login_page
            if "loginForm:doforcelogin" in data:
                return "https://www3.metair.go.jp/metair/view/start/XS001.html", "<frameset></frameset>"
            return url, busy
        orig = metair_wx._get
        metair_wx._get = fake
        try:
            metair_wx.login(None)
        finally:
            metair_wx._get = orig
            del os.environ["METAIR_USER"], os.environ["METAIR_PASS"]
        self.assertEqual(posts[2]["loginForm:doforcelogin"], "force")
        self.assertEqual(posts[2]["javax.faces.ViewState"], "v2")
        self.assertEqual(posts[2]["loginForm:forceflg"], "true")


class Decisions0151(unittest.TestCase):
    """2026-12-17 01:51 JST「SCAN形式は使わない」「全部欠測の報は表示しない」"""
    def test_scan_format_not_used(self):
        page = "<pre>RJER 161600Z 27010KT 9999 FEW020 08/01 Q1018=</pre><p>戻る</p>"
        self.assertIsNone(metair_wx.extract_report(page))
        self.assertIsNone(metair_wx.extract_report("<div>SCAN</div><pre>RJTH 161630Z AUTO 01005KT 9999 SCT030=</pre>"))

    def test_metar_speci_taf_still_used(self):
        self.assertTrue(metair_wx.extract_report("<pre>METAR RJSD 161600Z 27010KT 9999 FEW020 08/01 Q1018=</pre>").startswith("METAR"))
        self.assertTrue(metair_wx.extract_report("<pre>SPECI RJSD 161620Z 27010KT 3000 RA=</pre>").startswith("SPECI"))

    def test_entirely_missing_definition(self):
        self.assertTrue(metair_wx.entirely_missing("METAR RJKN 161600Z AUTO /////KT //// // /////// 10/10 Q1015"))
        self.assertTrue(metair_wx.entirely_missing("SPECI RJKN 161620Z /////KT ////"))
        self.assertFalse(metair_wx.entirely_missing("METAR RJDC 161620Z AUTO 08012KT //// R07/P2000N // ///////// 13/12 Q1016"))
        self.assertFalse(metair_wx.entirely_missing("METAR RJKN 161600Z /////KT 9999 FEW020"))
        self.assertFalse(metair_wx.entirely_missing("METAR RJTT 161600Z VRB02KT ////"))
        self.assertFalse(metair_wx.entirely_missing("METAR RJTT 161600Z 35010KT 330V020 0800 FG"))

    def test_entirely_missing_not_extracted(self):
        self.assertIsNone(metair_wx.extract_report("<pre>METAR RJKN 161600Z AUTO /////KT //// // /////// ///// Q////=</pre>"))
        self.assertIsNotNone(metair_wx.extract_report("<pre>METAR RJDC 161620Z AUTO 08012KT //// R07/P2000N // ///////// 13/12 Q1016=</pre>"))

    def test_entirely_missing_falls_through(self):
        # MetAir の報が全部欠測なら metarByIcao に入らない → AWC、AWC も無ければ Ogimet
        wx = {"fetchedAt": iso(NOW), "airports": {"RJAA": awc("RJAA", T2), "RJKN": {"icao": "RJKN", "ok": False, "metar": [], "taf": None}}}
        metair = {"metarByIcao": {}, "tafByIcao": {}}
        og = lambda i: {"ok": True, "rawText": f"METAR {i} {z(T1)} 00000KT 9999 SKC 05/00 Q1020"} if i == "RJKN" else {"ok": False}
        swim_staging.apply_priority(wx, None, ["RJAA", "RJKN"], og, {"RJAA", "RJKN"}, metair)
        self.assertEqual(wx["airports"]["RJAA"]["metarSource"], "AWC")
        self.assertEqual(wx["airports"]["RJKN"]["metarSource"], "OGIMET")

    def test_no_force_without_prompt(self):
        # 確認が出ていないログイン画面（強制ログインのボタンは隠れている）では強制ログインを押さない
        os.environ["METAIR_USER"], os.environ["METAIR_PASS"] = "u-test", "p-test"
        page = ('<form id="loginForm" action="/x"><input name="loginForm:username"><input type="password" name="loginForm:password">'
                '<input type="submit" name="loginForm:doLogin" value="ログイン"><input type="submit" name="loginForm:doforcelogin" value="force">'
                '<input type="text" name="loginForm:forceflg" value="false"></form><span id="confirmDialog">false</span>')
        posts = []

        def fake(op, url, data=None, referer=None):
            posts.append(data)
            return url, page
        orig = metair_wx._get
        metair_wx._get = fake
        try:
            with self.assertRaises(metair_wx.MetairError):
                metair_wx.login(None)
        finally:
            metair_wx._get = orig
            del os.environ["METAIR_USER"], os.environ["METAIR_PASS"]
        self.assertEqual(len(posts), 2)

    def test_ajax_reports(self):
        html = "\n<PRE>\nSAJP RJTT 180300\n\nMETAR RJTT 180300Z 05004KT 9999 FEW030 16/06 Q1014 BECMG TL0400\n           10006KT RMK 1CU030 A2997=\n\n</PRE>\n"
        self.assertEqual(metair_wx.reports_in(html), ["METAR RJTT 180300Z 05004KT 9999 FEW030 16/06 Q1014 BECMG TL0400 10006KT RMK 1CU030 A2997"])
        scan = "\n<PRE>\nSCAN RJER 180300\n\nRJER 180300Z 30014KT 9999 SCT040 BKN050 02/M04 Q1002 RMK A2960=\n\n</PRE>\n"
        self.assertEqual(metair_wx.reports_in(scan), [])
        multi = "<PRE>\nSAXX95 RJTD 180300 RRB\n\nMETAR RJER 180300Z AUTO 30014KT 9999 FEW024/// 02/M04\n           Q1002 RMK A2960 RI000=\nMETAR ROKJ 180300Z AUTO 08013KT 050V110 //// // ///////// 24/19\n           Q1021 RMK A3016 RI000=\n</PRE>"
        self.assertEqual(metair_wx.reports_in(multi), ["METAR RJER 180300Z AUTO 30014KT 9999 FEW024/// 02/M04 Q1002 RMK A2960 RI000",
                                                        "METAR ROKJ 180300Z AUTO 08013KT 050V110 //// // ///////// 24/19 Q1021 RMK A3016 RI000"])

    def test_newest_entirely_missing_falls_through(self):
        raw, why = metair_wx._newest([("20261218020000", "METAR RJKN 180200Z AUTO 05009KT 9999 FEW029 22/15 Q1023"),
                                     ("20261218030000", "METAR RJKN 180300Z AUTO /////KT //// // ///////// 21/15 Q1022")], "metar")
        self.assertIsNone(raw)
        self.assertEqual(why, "全部欠測")
        raw, _ = metair_wx._newest([("20261218023000", "METAR RJTT 180230Z 04004KT 9999 FEW030"),
                                    ("20261218030500", "SPECI RJTT 180305Z 04014KT 3000 SHRA")], "metar")
        self.assertTrue(raw.startswith("SPECI"))


if __name__ == "__main__":
    unittest.main()
