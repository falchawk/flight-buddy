"""MetAir を SWIM→MetAir→AWC の順に入れる件のテスト（ネットワークに出ない。SWIM には一切問い合わせない）。"""
import datetime as dt
import json
import urllib.parse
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
        # 2026-12-25 14:01 JST「直していい」：発出時刻が新しい報を採る（ここでは MetAir T2 > SWIM T1）
        self.assertEqual(wx["airports"]["RJTT"]["metarSource"], "MetAir")

    def test_swim_first_on_same_time(self):
        wx = {"fetchedAt": iso(NOW), "airports": {"RJTT": awc("RJTT", T1)}}
        swim = {"envSet": True, "profile": {"ok": True, "byIcao": {"RJTT": {"ok": True, "metarText": f"METAR RJTT {z(T2)} 01005KT CAVOK 05/00 Q1020"}}}}
        metair = {"metarByIcao": {"RJTT": f"METAR RJTT {z(T2)} 02005KT CAVOK 05/00 Q1020"}}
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



class AutoBulletinOnly7(unittest.TestCase):
    """「従来型 METAR AUTO 全国」は RJER, RJEO, RJTQ, RJTH, RJNO, RJFC, ROKJ だけに使う（2026-12-18 12:20 JST「ok」）。
    2026-12-18 14:03 JST「なんで関空とか福岡とか中部とか北九州とか宇部のMETARがAUTOになっちゃってるの？」"""
    STAFFED = {
        "RJBB": "METAR RJBB 180430Z 29010KT 9999 FEW020 BKN/// 13/05 Q1023 NOSIG",
        "RJFF": "METAR RJFF 180430Z 29004KT 250V330 9999 FEW030 SCT040 BKN/// 13/06 Q1026 NOSIG",
        "RJGG": "METAR RJGG 180430Z 31021KT 9999 FEW020 BKN/// 15/05 Q1020 NOSIG",
        "RJFR": "METAR RJFR 180400Z 32010KT 9999 FEW040 BKN200 13/04 Q1026",
        "RJDC": "METAR RJDC 180400Z 29009KT 9999 FEW035 BKN/// 13/05 Q1026",
    }
    AUTO = {
        "RJBB": "METAR RJBB 180440Z AUTO 30011KT //// R24L/P2000N R24R/P2000N // ///////// 13/05 Q1023 RMK A3023 RI000",
        "RJFF": "METAR RJFF 180440Z AUTO 29004KT 220V350 //// R16L/P2000N // ///////// 13/06 Q1025 RMK A3029 RI000",
        "RJGG": "METAR RJGG 180440Z AUTO 31023KT //// R36/P2000N // ///////// 15/05 Q1020 RMK A3013 RI000",
        "RJFR": "METAR RJFR 180440Z AUTO 31009KT //// R18/P2000N // ///////// 12/05 Q1026 RMK A3030 RI000",
        "RJDC": "METAR RJDC 180440Z AUTO 29010KT 260V320 //// R07/P2000N // ///////// 13/04 Q1026 RMK A3030 RI000",
        "RJER": "METAR RJER 180440Z AUTO 30016KT 9999 FEW032/// SCT040/// BKN044/// 01/M06 Q1003 RMK A2963 RI000",
        "RJFC": "METAR RJFC 180440Z AUTO 31006KT 270V340 //// // ///////// 17/11 Q1023 RMK A3022 RI000",
    }

    def run_fetch(self, staffed, auto):
        def ds(date, raws):
            return [{"date": date, "html": "<PRE>\n" + "=\n".join(raws) + "=\n</PRE>"}]
        pages = {
            "RJTD,SAJP82": [],
            "RJTD,SAXX95": ds("20261218044000", list(auto.values())),
        }
        dates = {"RJBB": "20261218043000", "RJFF": "20261218043000", "RJGG": "20261218043000",
                 "RJFR": "20261218040000", "RJDC": "20261218040000"}
        for icao, raw in staffed.items():
            pages[icao + ",SAJP"] = ds(dates[icao], [raw]) if raw else []
        mlist = "".join("openContentsCommon('%s', 'SAJP', this.innerHTML)" % i for i in self.STAFFED)
        mlist += "openContentsCommon('RJER', 'SCAN', this.innerHTML) openContentsCommon('RJFC', 'SCAN', this.innerHTML)"

        def fake_get(op, url, data=None, referer=None):
            if url == metair_wx.METAR_LIST_URL:
                return url, mlist
            if url == metair_wx.TAF_LIST_URL:
                return url, ""
            if url.startswith(metair_wx.AJAX_URL):
                k = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)["dbKey"][0]
                return url, json.dumps({"dataSet": pages.get(k, [])})
            raise AssertionError(url)
        saved = {n: getattr(metair_wx, n) for n in ("_get", "login", "_opener")}
        env = {n: os.environ.get(n) for n in ("METAIR_USER", "METAIR_PASS")}
        metair_wx._get, metair_wx.login, metair_wx._opener = fake_get, (lambda op: None), (lambda: None)
        os.environ["METAIR_USER"], os.environ["METAIR_PASS"] = "u-test", "p-test"
        try:
            return metair_wx.fetch(list(self.STAFFED) + ["RJER", "RJFC"])
        finally:
            for n, v in saved.items():
                setattr(metair_wx, n, v)
            for n, v in env.items():
                if v is None:
                    os.environ.pop(n, None)
                else:
                    os.environ[n] = v

    def test_staffed_airports_keep_staffed_metar(self):
        r = self.run_fetch(self.STAFFED, self.AUTO)
        for icao, raw in self.STAFFED.items():
            self.assertEqual(r["metarByIcao"].get(icao), raw, icao)

    def test_seven_airports_still_use_auto_bulletin(self):
        r = self.run_fetch(self.STAFFED, self.AUTO)
        self.assertEqual(r["metarByIcao"].get("RJER"), self.AUTO["RJER"])
        self.assertEqual(r["metarByIcao"].get("RJFC"), self.AUTO["RJFC"])

    def test_staffed_airport_without_staffed_report_does_not_take_auto_bulletin(self):
        # 通常の METAR が MetAir に無いときは MetAir の報なし → 今までどおり次の取得先（AWC → Ogimet）へ
        staffed = dict(self.STAFFED, RJDC="")
        r = self.run_fetch(staffed, self.AUTO)
        self.assertNotIn("RJDC", r["metarByIcao"])


if __name__ == "__main__":
    unittest.main()
