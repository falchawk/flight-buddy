// 日の出・日没（js/sun.js）を国立天文台 暦計算室の値（scripts/fixtures/naoj_sun_2026.json、6空港×春分・夏至・秋分・冬至、分単位）と比べる。
// 表示（分に四捨五入）が NAOJ と 1 分以内、48件中 44 件以上は同じ分。
const assert = require('assert');
global.window = {};
const S = require('../js/sun.js');
const ref = require('./fixtures/naoj_sun_2026.json');
const AP = { RJCC: [42.7759, 141.6917, 'Asia/Tokyo'], RJTT: [35.5496, 139.786, 'Asia/Tokyo'], RJFF: [33.5857, 130.4507, 'Asia/Tokyo'], ROAH: [26.1932, 127.6458, 'Asia/Tokyo'], ROIG: [24.3949, 124.2447, 'Asia/Tokyo'], BIKF: [63.9849, -22.6221, 'Atlantic/Reykjavik'] };
const m = (s) => { const [h, mi] = s.split(':').map(Number); return h * 60 + mi; };
let same = 0, n = 0;
for (const [k, [r, st]] of Object.entries(ref)) {
  const [c, date] = k.split(' '); const [la, lo, tz] = AP[c];
  const got = c.startsWith('R') ? S.sunTimesJst(la, lo, date) : S.sunTimesLocal(la, lo, date, tz);
  for (const [g, e] of [[got.sunrise, r], [got.sunset, st]]) {
    const d = Math.abs(m(g) - m(e)) % 1440; const dd = Math.min(d, 1440 - d);
    assert.ok(dd <= 1, `${k} ${g} vs NAOJ ${e}`);
    n++; if (dd === 0) same++;
  }
}
assert.ok(same >= 44, `same minute ${same}/${n}`);
console.log(`sun vs NAOJ ok: ${same}/${n} same minute, all within 1 min`);
