"""build_pack.sun_times（Python）と js/sun.js の calc が同じ式か（差 1 秒未満）を確かめる。"""
import datetime as dt
import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import build_pack  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CASES = [(42.7759, 141.6917, "2026-06-21"), (35.5496, 139.786, "2026-12-21"), (24.3949, 124.2447, "2026-03-20"),
         (63.9849, -22.6221, "2026-06-21"), (21.3187, -157.9225, "2026-09-23"), (40.6398, -73.7789, "2026-12-06")]


class SunPyJs(unittest.TestCase):
    def test_same(self):
        js = ("global.window={};const S=require(%r);const C=%s;console.log(JSON.stringify(C.map(([a,o,d])=>{const [y,m,dd]=d.split('-').map(Number);"
              "return [S.calc(a,o,y,m,dd,true),S.calc(a,o,y,m,dd,false)];})))") % (os.path.join(ROOT, "js", "sun.js"), json.dumps(CASES))
        out = json.loads(subprocess.run(["node", "-e", js], capture_output=True, text=True, check=True).stdout)
        for (lat, lon, d), (jr, js_) in zip(CASES, out):
            sr, ss = build_pack.sun_times(lat, lon, dt.date.fromisoformat(d))
            self.assertLess(abs(sr.timestamp() * 1000 - jr), 1000, d)
            self.assertLess(abs(ss.timestamp() * 1000 - js_), 1000, d)


if __name__ == "__main__":
    unittest.main()
