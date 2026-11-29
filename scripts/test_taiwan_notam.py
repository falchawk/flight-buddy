#!/usr/bin/env python3
"""taiwan_notam：FAA日付・本文整形・SWIM非干渉のマージ・キャッシュ。"""
import datetime as dt
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import taiwan_notam as t

FIX = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "taiwan_notam_sample.json")


def _sample_rows():
    with open(FIX, encoding="utf-8") as f:
        return json.load(f)["notamList"]


class TestParse(unittest.TestCase):
    def test_faa_dates(self):
        self.assertEqual(t._parse_faa_date("03/13/2024 0130"), "2024-03-13T01:30:00Z")
        self.assertEqual(t._parse_faa_date("12/31/2026 1000"), "2026-12-31T10:00:00Z")
        self.assertIsNone(t._parse_faa_date("PERM"))
        self.assertIsNone(t._parse_faa_date(""))
        self.assertIsNone(t._parse_faa_date(None))

    def test_strip_usns_junk(self):
        raw = "A0669/24 NOTAMN\nQ) RCAA/QOBCE/IV/M/AE/000/004/2503N12133E005\nA) RCSS B) 2404302300 C) 2705311100\nE) TOWER CRANES.\n\n\nCNS123W SEQUENCE CHECK FOR RCTPYNYX A -- \n  EXPECTED A2649/25 -- RECEIVED A0669/24\nCNN038W DUPLICATE NOTAM\nTRANSACTION ROLLED BACK, RETCODE = 14"
        s = t.strip_usns_junk(raw)
        self.assertIn("TOWER CRANES", s)
        self.assertNotIn("CNS123W", s)
        self.assertNotIn("TRANSACTION ROLLED BACK", s)

    def test_item_from_faa_sample(self):
        rows = _sample_rows()
        ids = {n["notamNumber"] for n in rows}
        self.assertGreaterEqual(len(ids), 3)
        item, icao = t.item_from_faa([n for n in rows if n["notamNumber"] == "A3865/26"][0])
        self.assertEqual(icao, "RCTP")
        self.assertEqual(item["id"], "A3865/26")
        self.assertIn("TWY L", item["text"])
        self.assertTrue(item["issued"].startswith("2026-"))
        self.assertNotIn("CNS", item["text"])


class TestMergeIsolation(unittest.TestCase):
    def test_merge_does_not_touch_japan_or_swim_fields(self):
        swim = {
            "ok": False,
            "source": "SWIM（国交省）デジタルNOTAM",
            "fetchedAt": "2026-11-27T03:11:01Z",
            "note": "SWIM のNOTAMが古いため不使用",
            "airports": {
                "RJTT": {"items": [{"id": "A0001/26", "text": "RWY 16L CLSD"}], "status": None},
                "RCTP": {"items": []},
            },
        }
        rows = _sample_rows()

        def fake_fetch(icaos):
            return t._to_payload(rows, icaos, "2026-11-29T14:00:00Z")

        with tempfile.TemporaryDirectory() as td:
            cache = os.path.join(td, "tw.json")
            out = t.merge_into(swim, ["RCTP", "RCSS", "RCKH"], cache_path=cache, force=True, fetch_fn=fake_fetch)
        self.assertEqual(out["source"], "SWIM（国交省）デジタルNOTAM")
        self.assertFalse(out["ok"])
        self.assertEqual(out["note"], "SWIM のNOTAMが古いため不使用")
        self.assertEqual(out["airports"]["RJTT"]["items"][0]["id"], "A0001/26")
        self.assertTrue(out["airports"]["RCTP"]["ok"])
        self.assertTrue(any(i["id"] == "A3865/26" for i in out["airports"]["RCTP"]["items"]))
        self.assertEqual(out["airports"]["RCTP"]["source"], t.SOURCE)
        self.assertTrue(out["airports"]["RCKH"]["items"])

    def test_cache_reuse_and_failover(self):
        rows = _sample_rows()
        fetched = t._to_payload(rows, ["RCTP", "RCKH"], "2026-11-29T14:00:00Z")
        with tempfile.TemporaryDirectory() as td:
            cache = os.path.join(td, "tw.json")
            t._write_cache(cache, fetched)
            # fresh cache, fetch_fn must not be called
            def boom(_):
                raise AssertionError("should not fetch")
            out = t.load_or_fetch(["RCTP", "RCKH"], cache_path=cache, ttl=24 * 3600, fetch_fn=boom)
            self.assertTrue(out["ok"])
            self.assertEqual(out["count"], fetched["count"])
            # stale cache (older than TTL, but within last-good window), fetch fails → last-good
            stale_at = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
            expired = dict(fetched, fetchedAt=stale_at)
            t._write_cache(cache, expired)
            def fail(_):
                raise RuntimeError("network down")
            out2 = t.load_or_fetch(["RCTP", "RCKH"], cache_path=cache, ttl=60, fetch_fn=fail)
            self.assertTrue(out2.get("carriedOver"))
            self.assertTrue(out2["airports"]["RCTP"]["items"])

    def test_taiwan_icaos_filter(self):
        self.assertEqual(t.taiwan_icaos(["RJTT", "rctp", "RCKH", "VHHH", "RCSS"]), ["RCKH", "RCSS", "RCTP"])


if __name__ == "__main__":
    unittest.main()
