#!/usr/bin/env python3
"""alt_trend の分類・巡航判定・集計の単体テスト（通信なし）。python3 scripts/test_alt_trend.py"""
import os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import alt_trend as at

R = {"routes": {"ANA241": "RJTT-RJFF", "SFJ40": "RJFF-RJTT", "SKY101": "RJTT-RJBE", "APJ101": "RJBB-RJCC", "JAL2001": "RJOO-RJCC",
                "ANA1": "RJTT-RJCC", "KAL1": "RJAA-RKSI", "X1": "RJTT-RJFF-RJFK", "ANA691": "RJTT-RJDC", "ANA692": "RJDC-RJTT", "SFJ1": "RJAA-RJDT", "NA1": "RJTT-ROAH"},
     "airports": {"RJFF": [33.5859, 130.451], "RJTT": [35.5523, 139.78], "RJBE": [34.632, 135.224], "RJDC": [33.93, 131.279], "RJDT": [34.285, 129.331]}}
c = lambda *a: at.classify(*a, R)[:2]
assert c("ANA241", 35.3, 137.0, 257) == ("kanto-kyushu", "WB")
assert c("SFJ40", 34.5, 136.7, 81) == ("kanto-kyushu", "EB")
assert c("ANA691", 35.0, 136.5, 255) == ("kanto-kyushu", "WB")   # RJD*（山口宇部）も九州側
assert c("ANA692", 34.6, 135.0, 75) == ("kanto-kyushu", "EB")
assert c("SFJ1", 35.0, 136.5, 255) == ("kanto-kyushu", "WB")     # RJD* は前方一致（対馬など）
assert c("NA1", 35.0, 136.5, 230)[0] != "kanto-kyushu"            # ROAH は九州側に含めない
assert at.is_kyushu("RJDB") and at.is_kyushu("RJFF") and not at.is_kyushu("ROAH") and not at.is_kyushu("RJOA")
assert c("SKY101", 35.3, 137.0, 263) == ("kanto-kinki", "WB")
assert c("ANA241", 35.3, 137.0, 80)[0] is None          # 向きが逆（東向き）は除く
assert c("ANA241", 45.0, 137.0, 257)[0] is None         # 位置の範囲外
assert c("APJ101", 38.0, 138.7, 29) == ("japan-sea", "EB")
assert c("JAL2001", 38.5, 138.6, 31) == ("japan-sea", "EB")
assert c("JAL2001", 36.1, 137.2, 31)[0] is None         # 北陸の内陸上空はまだ日本海ではない
assert c("JAL2001", 34.5, 135.5, 100)[0] is None        # 海上ではない
assert c("KAL1", 38.0, 138.0, 60) [0] is None           # 国際線は数えない
assert c("X1", 34.0, 134.0, 250)[0] is None             # 多区間
assert c("ZZZ9", 34.0, 134.0, 250) == (None, "noroute")
ok = {"alt_baro": 38000, "baro_rate": 64, "gs": 400, "seen_pos": 1, "nav_altitude_mcp": 38000, "lat": 35, "lon": 137, "track": 257}
assert at.is_cruise(ok)
assert not at.is_cruise(dict(ok, baro_rate=1500))
assert not at.is_cruise(dict(ok, alt_baro=19000))
assert not at.is_cruise(dict(ok, nav_altitude_mcp=10000))     # 降下中
assert not at.is_cruise(dict(ok, alt_baro="ground"))
now = int(time.time())
obs = {"cycles": [now - 3500, now - 3200, now - 100], "firstCycle": now - 3500, "other": {},
       "flights": {"a|ANA241|RJTT-RJFF|380": {"t0": now - 3000, "t1": now - 100, "n": 9, "c": "kanto-kyushu", "d": "WB", "fl": 380},
                   "a|ANA241|RJTT-RJFF|400": {"t0": now - 500, "t1": now - 100, "n": 3, "c": "kanto-kyushu", "d": "WB", "fl": 400},
                   "b|SFJ40|RJFF-RJTT|370": {"t0": now - 7000, "t1": now - 5000, "n": 5, "c": "kanto-kyushu", "d": "EB", "fl": 370},
                   "c|X|RJTT-RJFF|380": {"t0": now - 60, "t1": now - 10, "n": 2, "c": "kanto-kyushu", "d": "WB", "fl": 380}}}
w = at.aggregate(obs, R)["windows"]
assert w["1h"]["corridors"]["kanto-kyushu"]["WB"]["fl"] == {"380": 1, "400": 1}   # 1便が2つの高度で1回ずつ。4分未満の観測は除く
assert w["1h"]["corridors"]["kanto-kyushu"]["WB"]["flights"] == 1
assert w["3h"]["corridors"]["kanto-kyushu"]["EB"]["flights"] == 1 and w["1h"]["corridors"]["kanto-kyushu"]["EB"]["flights"] == 0
# タップで便名を出すための明細（ac）：fl の件数と一致し、便名・区間・時刻を持つ。新しい観測が先
ac = w["1h"]["corridors"]["kanto-kyushu"]["WB"]["ac"]
assert sorted(ac) == ["380", "400"] and all(len(ac[k]) == w["1h"]["corridors"]["kanto-kyushu"]["WB"]["fl"][k] for k in ac)
assert ac["380"][0][0] == "ANA241" and ac["380"][0][3:] == [now - 3000, now - 100]      # 便名は観測キーから補える
for c_ in w["3h"]["corridors"].values():
    for d_ in c_.values():
        assert set(d_["ac"]) == set(d_["fl"]) and all(len(d_["ac"][k]) == d_["fl"][k] for k in d_["fl"])
obs["flights"]["d|SFJ40|RJFF-RJTT|380"] = {"t0": now - 900, "t1": now - 300, "n": 3, "c": "kanto-kyushu", "d": "WB", "fl": 380, "cs": "SFJ40", "o": "RJFF", "dst": "RJTT"}
w2 = at.aggregate(obs, R)["windows"]["1h"]["corridors"]["kanto-kyushu"]["WB"]
assert w2["fl"]["380"] == 2 and [x[0] for x in w2["ac"]["380"]] == ["ANA241", "SFJ40"]   # t1 の新しい順
assert w2["ac"]["380"][1] == ["SFJ40", "RJFF", "RJTT", now - 900, now - 300]
print("alt_trend tests OK")
