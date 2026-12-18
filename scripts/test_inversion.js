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
// 上層（〜40,000ft）と 700hPa の露点、縦軸の配分
{
  const s = {
    t2: S([14]), t80: S([13]), t180: S([12]),
    p1000: S([11]), p975: S([10]), p950: S([9]), p925: S([7]), p900: S([6]), p850: S([5]), p800: S([3]), p700: S([0]),
    p600: S([-8]), p500: S([-18]), p400: S([-30]), p300: S([-44]), p250: S([-51]), p200: S([-58]),
    z1000: S([110]), z975: S([320]), z950: S([540]), z925: S([770]), z900: S([1000]), z850: S([1480]), z800: S([2000]), z700: S([3100]),
    z600: S([4200]), z500: S([5570]), z400: S([7180]), z300: S([9160]), z250: S([10360]), z200: S([11780]),
    d2: S([9]), d1000: S([8]), d975: S([7]), d950: S([5]), d925: S([3]), d900: S([1]), d850: S([-2]), d800: S([-10]), d700: S([-25]),
    d600: S([-30]), d500: S([-40]), d400: S([-50]),
  };
  const d = mk({ s, n: 1 });
  const x = I.analyze(d, 0);
  assert.ok(x.pts.some((p) => p.label === '200hPa'));
  assert.ok(x.pts.find((p) => p.label === '200hPa').ft > 38000, x.pts.find((p) => p.label === '200hPa').ft);
  const labs = x.pts.map((p) => p.label);
  for (const k of ['975hPa', '900hPa', '800hPa']) assert.ok(labs.includes(k), k);
  assert.ok(labs.indexOf('975hPa') < labs.indexOf('950hPa'));
  assert.ok(labs.indexOf('900hPa') < labs.indexOf('850hPa'));
  assert.ok(labs.indexOf('800hPa') < labs.indexOf('700hPa'));
  assert.ok(x.dews.some((p) => p.label === '975hPa'));
  assert.ok(x.dews.some((p) => p.label === '900hPa'));
  assert.ok(x.dews.some((p) => p.label === '800hPa'));
  assert.ok(x.dews.some((p) => p.label === '700hPa'));
  assert.ok(x.dews.some((p) => p.label === '400hPa'));
  assert.ok(!x.dews.some((p) => p.label === '200hPa'));
  const h3 = I.html('RJFR', d, Date.parse('2026-12-04T00:30:00Z'), {});
  assert.ok(h3.includes('40,000') && h3.includes('200hPa'), h3.slice(h3.indexOf('legend'), h3.indexOf('legend')+500));
  assert.ok(!h3.includes('<title'), 'no SVG title tooltips');
  // 縦軸：10,000ft 以下がグラフの半分以上。1,000ft の位置は、上限10,000ft の旧√目盛と同程度
  const H=400,T=14,B=28,h=H-B-T;
  const y0 = I.yPos(0, 40000, H, T, B), y10 = I.yPos(10000, 40000, H, T, B), y40 = I.yPos(40000, 40000, H, T, B);
  assert.ok(Math.abs(y0 - (H-B)) < 0.2);
  assert.ok(Math.abs(y40 - T) < 0.2);
  const lowShare = (y0 - y10) / h;
  assert.ok(lowShare >= 0.55 && lowShare <= 0.62, lowShare);
  const y1k = I.yPos(1000, 40000, H, T, B);
  const px1k = y0 - y1k;
  assert.ok(px1k >= 50 && px1k <= 80, px1k);  // 旧グラフ（高さ220・上限10,000）では約70px
  console.log('test_inversion upper OK');
}
