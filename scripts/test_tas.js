// TAS 早見表：IAS 相当 330kt を超えるマス、または M0.79 を超えるマスは「‐」。列構成は変えない。
const assert = require('assert');
const T = require('../js/tas.js');

assert.strictEqual(T.MAX_IAS_KT, 330);
assert.strictEqual(T.MAX_MACH, 0.79);
assert.deepStrictEqual(T.COLS.map((c) => c.label), ['IAS250', 'IAS280', 'IAS310', 'IAS320', 'M0.76', 'M0.78', 'M0.79']);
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
