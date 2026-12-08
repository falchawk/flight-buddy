// TAS 早見表：IAS 相当 330kt を超えるマス、または M0.79 を超えるマスは「‐」。列構成は変えない。
const assert = require('assert');
const T = require('../js/tas.js');

assert.strictEqual(T.MAX_IAS_KT, 330);
assert.strictEqual(T.MAX_MACH, 0.79);
assert.deepStrictEqual(T.COLS.map((c) => c.label), ['IAS250', 'IAS280', 'IAS310', 'IAS320', 'IAS330', 'M0.76', 'M0.78', 'M0.79']);
assert.strictEqual(T.COLS.find((c) => c.label === 'IAS320').v, 320);

// 龍斗さんの確認例：M0.79 は FL250（約 333kt）は「‐」、FL260（約 326kt）は値を出す
assert.ok(T.machToIas(0.79, 25000) > 330, T.machToIas(0.79, 25000));
assert.ok(T.over({ kind: 'mach', v: 0.79 }, 25000));
assert.ok(T.machToIas(0.79, 26000) > 320 && T.machToIas(0.79, 26000) <= 330, T.machToIas(0.79, 26000));
assert.ok(!T.over({ kind: 'mach', v: 0.79 }, 26000));

const changed = [];
for (const c of T.COLS) {
  for (const h of T.ALTS) {
    const was = c.kind === 'ias' ? T.iasToMach(c.v, h) > 0.79 : T.machToIas(c.v, h) > 320;
    const now = T.over(c, h);
    if (was && !now) changed.push(`${c.label} FL${String(h / 100).padStart(3, '0')} TAS ${Math.round(T.tas(c, h))}`);
    assert.ok(!(!was && now), 'no cell should newly become ‐');
  }
}
assert.deepStrictEqual(changed, ['M0.76 FL240 TAS 459', 'M0.78 FL260 TAS 468', 'M0.78 FL250 TAS 470', 'M0.79 FL260 TAS 474']);

// IAS 列の「‐」判定はこれまでどおりマッハ 0.79（上限 330 にしても IAS 列は変わらない）
assert.strictEqual(T.over({ kind: 'ias', v: 320 }, 28000), T.iasToMach(320, 28000) > 0.79);

console.log('test_tas: ALL PASS', changed.length, 'cells newly shown');

// IAS330 列：ほかの IAS 列と同じ式・同じ丸め・同じ「‐」判定（M0.79 超）
{
  const c = T.COLS.find((x) => x.label === 'IAS330');
  assert.ok(c && c.kind === 'ias' && c.v === 330);
  const cls = (r) => (r >= 470 ? 'red' : r >= 460 ? 'yellow' : r >= 450 ? 'green' : '');
  const got = T.ALTS.map((h) => (T.over(c, h) ? '‐' : Math.round(T.tas(c, h))));
  assert.deepStrictEqual(got, ['‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐',
    471, 465, 458, 451, 444, 438, 432, 425, 419, 413, 407, 401, 396, 390, 385, 379]);
  // FL250（M0.783）は出す・FL260（M0.798）は「‐」。M0.79 との交差 約25,450ft の下側だけ値
  assert.strictEqual(got[T.ALTS.indexOf(25000)], 471);
  assert.strictEqual(got[T.ALTS.indexOf(26000)], '‐');
  // 既存の IAS320 列は変わらない（同じ式）
  const c320 = T.COLS.find((x) => x.label === 'IAS320');
  assert.strictEqual(Math.round(T.tas(c320, 28000)), Math.round(T.iasToMach(320, 28000) * (() => { const m = 28000 * 0.3048; const th = m <= 11000 ? (288.15 - 0.0065 * m) / 288.15 : 216.65 / 288.15; return (Math.sqrt(1.4 * 287.05287 * 288.15) * 3600 / 1852) * Math.sqrt(th); })()));
  console.log('IAS330 colors', T.ALTS.map((h) => (T.over(c, h) ? '-' : cls(Math.round(T.tas(c, h))))).filter(Boolean).join(' '));
}
