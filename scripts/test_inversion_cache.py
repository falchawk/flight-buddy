#!/usr/bin/env python3
"""気温の鉛直分布の「取れた分の控え」と、別スレッド取得の待ち時間の上限のテスト。

- Open-Meteo・SWIM・GitHub には一切問い合わせない（取得関数は差し替える）。
- 実行: python3 -m unittest scripts/test_inversion_cache.py
"""
import datetime as dt
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import inversion  # noqa: E402
import build_pack  # noqa: E402

UTC = dt.timezone.utc


def entry(fetched):
    return {"t0": "2026-12-30T00:00Z", "n": 30, "elev": 10, "modelElev": 12,
            "s": {k: "1.0" for k in inversion.KEYS}, "fetchedAt": fetched}


class CacheTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "inv.json")

    def tearDown(self):
        self.tmp.cleanup()

    def test_save_and_apply_newer_only(self):
        now = inversion._iso(inversion._utcnow())
        old = "2026-01-01T00:00:00Z"
        inversion.save_cache(self.path, {"RJTT": entry(now), "RJFF": entry(now)})
        prev = {"RJTT": dict(entry(old), fetchDay="2026-01-01", dayFetches=1), "RJFF": entry(now)}
        out, n = inversion.apply_cache(prev, {"RJTT": (35, 139), "RJFF": (33, 130)}, self.path)
        self.assertEqual(n, 1)                       # RJFF は前回と同じ時刻なので使わない
        self.assertEqual(out["RJTT"]["fetchedAt"], now)
        self.assertEqual(out["RJTT"]["dayFetches"], 1)   # 日が違うので 1 から（取得回数の記録が付く）
        self.assertIs(out["RJFF"], prev["RJFF"])

    def test_old_entries_pruned(self):
        stale = inversion._iso(inversion._utcnow() - dt.timedelta(days=3))
        inversion.save_cache(self.path, {"RJTT": entry(stale)})
        inversion.save_cache(self.path, {"RJFF": entry(inversion._iso(inversion._utcnow()))})
        self.assertEqual(sorted(inversion.load_cache(self.path)), ["RJFF"])

    def test_build_uses_cache_without_fetching(self):
        coords = {"RJTT": (35.5, 139.8), "RJFF": (33.6, 130.4)}
        now = inversion._iso(inversion._utcnow())
        inversion.save_cache(self.path, {i: entry(now) for i in coords})
        with mock.patch.object(inversion, "fetch", side_effect=AssertionError("取り直してはいけない")):
            res = inversion.build(coords, {}, None, cache_path=self.path)
        self.assertEqual(set(res), set(coords))
        self.assertTrue(all(res[i]["fetchedAt"] == now for i in coords))

    def test_fetch_saves_each_chunk_even_if_later_chunk_fails(self):
        coords = {f"X{i:03d}": (30.0, 130.0 + i / 1000) for i in range(150)}
        calls = []

        def fake_chunk(c, ids, elev):
            calls.append(len(ids))
            if len(calls) == 2:
                raise RuntimeError("timeout")
            return {i: entry(inversion._iso(inversion._utcnow())) for i in ids}
        with mock.patch.object(inversion, "_fetch_chunk", side_effect=fake_chunk), \
                mock.patch.object(inversion, "CHUNK_PAUSE_S", 0):
            out, failed = inversion.fetch(coords, cache_path=self.path)
        self.assertEqual(len(calls), 2)
        self.assertEqual(len(inversion.load_cache(self.path)), calls[0])
        self.assertEqual(len(failed), calls[1])


class FinishInversionTest(unittest.TestCase):
    def tearDown(self):
        build_pack.RUN_DEADLINE_MONO = None

    def _job(self, seconds, result):
        ev = threading.Event()

        def slow(*a, **k):
            ev.wait(seconds)
            return result
        with mock.patch.object(build_pack.inversion, "build", side_effect=slow):
            job = build_pack.start_inversion({"RJTT": (35, 139)}, {"RJTT": {"old": 1}, "XXXX": {}}, {})
            time.sleep(0.05)
        return job, ev

    def test_deadline_passed_carries_previous(self):
        build_pack.RUN_DEADLINE_MONO = time.monotonic() + 0.2
        job, ev = self._job(30, {"RJTT": {"new": 1}})
        t = time.monotonic()
        inv = build_pack.finish_inversion(job)
        ev.set()
        self.assertLess(time.monotonic() - t, 2)
        self.assertEqual(inv, {"RJTT": {"old": 1}})

    def test_no_deadline_waits_for_result(self):
        build_pack.RUN_DEADLINE_MONO = None
        job, ev = self._job(0.3, {"RJTT": {"new": 1}})
        self.assertEqual(build_pack.finish_inversion(job), {"RJTT": {"new": 1}})


if __name__ == "__main__":
    unittest.main()
