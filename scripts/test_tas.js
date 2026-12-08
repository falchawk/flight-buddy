// TAS 早見表：IAS 相当 330kt を超えるマス、または M0.79 を超えるマスは「‐」。気温差（ISA+◯）・交差高度の薄い線・タップ説明もここで検証。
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

// ---- 気温差（ISA+◯℃）：別に書いた計算（衝撃圧・静圧・外気温から TAS を直接求める式／a=38.9678√T の式。/workspace/fb-audit-1206/tas-temp/indep.py）との照合
{
  const INDEP = [
  ['IAS250 FL100 +10', 294.03],
  ['IAS280 FL200 -10', 366.98],
  ['IAS310 FL240 +10', 447.27],
  ['IAS330 FL250 +10', 481.26],
  ['IAS330 FL200 -10', 429.05],
  ['M0.78 FL250 +10', 479.26],
  ['M0.78 FL400 -10', 436.94],
  ['M0.76 FL100 +10', 494.09],
  ['M0.79 FL260 -10', 463.45],
  ];
  for (const [k, ref] of INDEP) {
    const m = k.match(/^(IAS\d+|M[\d.]+) FL(\d+) ([+-]\d+)/);
    const c = T.COLS.find((x) => x.label === m[1]);
    const got = T.tas(c, Number(m[2]) * 100, Number(m[3]));
    assert.ok(Math.abs(got - ref) < 0.05, `${k}: ${got} vs ${ref}`);
  }
  // 気温差 0 は従来と同じ（引数なし＝ISA）
  for (const c of T.COLS) for (const h of T.ALTS) assert.strictEqual(T.tas(c, h, 0), T.tas(c, h));
  // 気温差は音速にだけ効く：TAS(dT)/TAS(0) = √((T_isa+dT)/T_isa)。マッハ・「‐」・交差高度は変わらない
  for (const dT of [-30, -10, 10, 30]) {
    for (const c of T.COLS) for (const h of T.ALTS) {
      if (T.over(c, h)) continue;
      const r = T.tas(c, h, dT) / T.tas(c, h, 0);
      assert.ok(Math.abs(r - Math.sqrt((T.isaTempK(h) + dT) / T.isaTempK(h))) < 1e-12);
    }
  }
  // 交差高度（IAS 列が M0.78 になる高度）：Python の別計算 37426 / 32464 / 27779 / 26268 / 24780 ft
  const want = { IAS250: 37426, IAS280: 32464, IAS310: 27779, IAS320: 26268, IAS330: 24780 };
  for (const [lab, ft] of Object.entries(want)) assert.ok(Math.abs(T.crossAlt(T.COLS.find((c) => c.label === lab).v, T.XOVER_MACH) - ft) < 1, lab);
  // 線は「その高度以下の最初の行」の上：IAS250→FL370、IAS280→FL320、IAS310→FL270、IAS320→FL260、IAS330→FL240。Mach 列は線なし
  assert.deepStrictEqual(T.COLS.map((c) => { const r = T.crossRow(c); return r == null ? null : T.ALTS[r]; }), [37000, 32000, 27000, 26000, 24000, null, null, null]);
  // 表の HTML：温度を変えても「‐」の位置と線の位置は同じ。値だけ変わる。タップ選択は枠線クラス
  const mk = () => ({ innerHTML: '' });
  const t0 = mk(), t1 = mk();
  T.build(t0, 0); T.build(t1, 15);
  const dashes = (h) => [...h.innerHTML.matchAll(/<td class="([^"]*)" data-c="(\d+)" data-r="(\d+)"/g)].filter((m) => m[1].includes('tas-cell-dash')).map((m) => m[2] + ',' + m[3]).join(' ');
  const lines = (h) => [...h.innerHTML.matchAll(/class="[^"]*tas-xl[^"]*" data-c="(\d+)" data-r="(\d+)"/g)].map((m) => m[1] + ',' + m[2]).join(' ');
  assert.strictEqual(dashes(t0), dashes(t1));
  assert.strictEqual(lines(t0), lines(t1));
  assert.strictEqual(lines(t0).split(' ').length, 5);
  assert.notStrictEqual(t0.innerHTML, t1.innerHTML);
  // 説明の1行
  const c330 = T.COLS.find((c) => c.label === 'IAS330'), c079 = T.COLS.find((c) => c.label === 'M0.79');
  assert.ok(/^FL250.*IAS 330kt → M0\.783 ／ TAS 471kt ／ 外気温 −34\.5℃（ISA\+0）$/.test(T.detail(c330, 25000, 0)), T.detail(c330, 25000, 0));
  assert.ok(T.detail(c330, 26000, 0).includes('M0.79 を超えるので ‐'), T.detail(c330, 26000, 0));
  assert.ok(T.detail(c079, 25000, 0).includes('IAS 333.1kt（IAS 330kt を超えるので ‐）'), T.detail(c079, 25000, 0));
  assert.ok(T.detail(c079, 26000, 10).includes('ISA+10') && T.detail(c079, 26000, 10).includes('TAS ' + Math.round(T.tas(c079, 26000, 10)) + 'kt'));
  console.log('test_tas temperature/crossover/detail: PASS');
}
