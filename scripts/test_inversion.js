// 逆転層の判定ロジックのテスト（node scripts/test_inversion.js）
const assert = require('assert');
const I = require('../js/inversion.js');
const mk = (o) => ({ t0: '2026-12-04T00:00Z', n: 3, elev: o.elev ?? 0, modelElev: o.modelElev ?? o.elev ?? 0, s: o.s });
const S = (a) => a.join(',');
// 1) 逆転なし（気温が高さとともに単調に下がる）
let a = I.analyze(mk({ s: { t2: S([15, 15, 15]), t80: S([14, 14, 14]), t180: S([13, 13, 13]), p1000: S([12, 12, 12]), p950: S([9, 9, 9]), p925: S([7, 7, 7]), p850: S([4, 4, 4]), p700: S([-5, -5, -5]),
  z1000: S([110, 110, 110]), z950: S([540, 540, 540]), z925: S([770, 770, 770]), z850: S([1480, 1480, 1480]), z700: S([3100, 3100, 3100]) } }), 0);
assert.strictEqual(a.layers.length, 0); assert.strictEqual(I.summaryText(a), '逆転層なし');
assert.deepStrictEqual(a.pts.map((p) => p.label), ['2m', '80m', '180m', '950hPa', '925hPa', '850hPa', '700hPa']);  // 1000hPa は高さ 110m < 180m なので使わない
// 2) 地表逆転（2m < 80m）＋上空の逆転（850 > 925）
a = I.analyze(mk({ s: { t2: S([5]), t80: S([8]), t180: S([7]), p1000: S([6]), p950: S([4]), p925: S([3]), p850: S([5]), p700: S([-6]),
  z1000: S([110]), z950: S([540]), z925: S([770]), z850: S([1480]), z700: S([3100]) }, n: 1 }), 0);
assert.strictEqual(a.layers.length, 2);
assert.ok(a.layers[0].surface); assert.ok(Math.abs(a.layers[0].rise - 3) < 1e-9);
assert.ok(!a.layers[1].surface); assert.strictEqual(a.layers[1].i0 > 0, true);
assert.ok(/地表〜.*\+3\.0℃.*ほか1層/.test(I.summaryText(a)), I.summaryText(a));
// 3) 標高の高い空港：地面より下の気圧面（1000/950hPa）は使わない
a = I.analyze(mk({ elev: 657, s: { t2: S([3.5]), t80: S([4.4]), t180: S([3.3]), p1000: S([5.8]), p950: S([3.7]), p925: S([2]), p850: S([1]), p700: S([-8]),
  z1000: S([196]), z950: S([618]), z925: S([843]), z850: S([1540]), z700: S([3128]) }, n: 1 }), 0);
assert.ok(!a.pts.some((p) => p.label === '1000hPa' || p.label === '950hPa'), JSON.stringify(a.pts.map((p) => p.label)));
assert.ok(!a.pts.some((p) => p.label === '925hPa')); // 843-657=186m は 180m 点と近すぎるので使わない
assert.ok(a.pts.some((p) => p.label === '850hPa'));
// 4) 0.1℃だけの上昇は逆転としない
a = I.analyze(mk({ s: { t2: S([10]), t80: S([10.1]), t180: S([9]), p1000: S([8]), p950: S([6]), p925: S([5]), p850: S([2]), p700: S([-9]),
  z1000: S([110]), z950: S([540]), z925: S([770]), z850: S([1480]), z700: S([3100]) }, n: 1 }), 0);
assert.strictEqual(a.layers.length, 0);
// 5) 欠損（空欄）は点にしない
a = I.analyze(mk({ s: { t2: S(['']), t80: S([8]), t180: S([7]), p1000: S(['']), p950: S([4]), p925: S([3]), p850: S([2]), p700: S([-6]),
  z1000: S(['']), z950: S([540]), z925: S([770]), z850: S([1480]), z700: S([3100]) }, n: 1 }), 0);
assert.ok(!a.pts.some((p) => p.label === '2m'));
// 6) 現在時刻の添字・html が例外なく出る
const inv = mk({ s: { t2: S([5, 6, 7]), t80: S([8, 8, 8]), t180: S([7, 7, 7]), p1000: S([6, 6, 6]), p950: S([4, 4, 4]), p925: S([3, 3, 3]), p850: S([5, 5, 5]), p700: S([-6, -6, -6]),
  z1000: S([110, 110, 110]), z950: S([540, 540, 540]), z925: S([770, 770, 770]), z850: S([1480, 1480, 1480]), z700: S([3100, 3100, 3100]) } });
assert.strictEqual(I.nowIndex(inv, Date.parse('2026-12-04T01:30:00Z')), 1);
assert.strictEqual(I.nowIndex(inv, Date.parse('2026-12-05T01:30:00Z')), 2);
const h = I.html('RJFR', inv, Date.parse('2026-12-04T01:30:00Z'), {});
assert.ok(h.includes('Open-Meteo（CC BY 4.0）') && h.includes('<svg') && h.includes('逆転層あり'));
assert.ok(I.html('RJXX', null, Date.now(), {}).includes('まだありません'));
console.log('test_inversion OK');
// 露点温度：2m と気圧面。地面より下の気圧面は使わない。系列が無い旧形式でも例外なく出る
{
  const d = mk({ elev: 657, s: { t2: S([3.5]), t80: S([4.4]), t180: S([3.3]), p1000: S([5.8]), p950: S([3.7]), p925: S([2]), p850: S([1]), p700: S([-8]),
    z1000: S([196]), z950: S([618]), z925: S([843]), z850: S([1540]), z700: S([3128]), d2: S([2.5]), d1000: S([4]), d950: S([2]), d925: S([1]), d850: S([-20]) }, n: 1 });
  const x = I.analyze(d, 0);
  assert.deepStrictEqual(x.dews.map((p) => p.label), ['2m', '850hPa']);
  const h2 = I.html('RJAF', d, Date.parse('2026-12-04T00:30:00Z'), {});
  assert.ok(h2.includes('inv-dline') && h2.includes('露点温度') && h2.includes('地表 気温−露点 1.0℃'), h2.slice(0, 300));
  const old = I.analyze(inv, 0); assert.deepStrictEqual(old.dews, []);   // 旧形式（露点なし）
  assert.ok(!I.html('RJFR', inv, Date.parse('2026-12-04T00:30:00Z'), {}).includes('inv-dline'));
  console.log('test_inversion dewpoint OK');
}
