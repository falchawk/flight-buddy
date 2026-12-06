#!/usr/bin/env python3
"""海外空港の IANA タイムゾーン表 js/airport-tz.js を作る（DUTY の TAF 時間帯を現地時刻→UTC に直すため）。
国内（RJ/RO）は表に入れず Asia/Tokyo 扱い。夏時間は端末の Intl（tz データ内蔵・オフライン可）が処理する。
出典：mwgg/Airports airports.json（MIT。ICAO ごとの tz）。対象＝config/foreign_airports.json の全空港＋時刻表に出てくる海外 ICAO。
使い方: curl -sLo /tmp/mwgg.json https://raw.githubusercontent.com/mwgg/Airports/master/airports.json
        python3 scripts/gen_airport_tz.py /tmp/mwgg.json [flights.json]"""
import json
import os
import re
import sys
import zoneinfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    src = json.load(open(sys.argv[1], encoding="utf-8"))
    codes = set(json.load(open(os.path.join(ROOT, "config", "foreign_airports.json"), encoding="utf-8")).get("airports", {}))
    if len(sys.argv) > 2:
        codes |= {c for r in json.load(open(sys.argv[2], encoding="utf-8"))["rows"] for c in r[1:3]}
    codes = sorted(c for c in codes if re.fullmatch(r"[A-Z]{4}", c) and c[:2] not in ("RJ", "RO"))
    out, miss = {}, []
    for c in codes:
        tz = (src.get(c) or {}).get("tz")
        try:
            zoneinfo.ZoneInfo(tz)
            out[c] = tz
        except Exception:  # noqa: BLE001
            miss.append(c)
    body = ",\n".join(f"    {c}: '{tz}'" for c, tz in out.items())
    js = ("// 海外空港の IANA タイムゾーン（scripts/gen_airport_tz.py で生成。手で編集しない）。国内 RJ/RO は Asia/Tokyo。\n"
          "// 出典 mwgg/Airports（MIT）。DUTY の TAF 時間帯（現地時刻→UTC、夏時間は端末の Intl が処理）に使う。\n"
          "(function (root) {\n  const TZ = {\n" + body + ",\n  };\n"
          "  const tzOf = (icao) => (/^R[JO]/.test(icao || '') ? 'Asia/Tokyo' : TZ[icao] || null);\n"
          "  const api = { TZ, tzOf };\n"
          "  if (typeof window !== 'undefined') window.FBAirportTz = api;\n"
          "  if (typeof module !== 'undefined' && module.exports) module.exports = api;\n"
          "})(typeof globalThis !== 'undefined' ? globalThis : this);\n")
    open(os.path.join(ROOT, "js", "airport-tz.js"), "w", encoding="utf-8").write(js)
    print(f"airport-tz.js: {len(out)} airports, missing {miss}")


if __name__ == "__main__":
    main()
