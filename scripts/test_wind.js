#!/usr/bin/env node
// WIND 判定：冊子どおり 10° 丸め vs 精密計算、注意表示
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const code = fs.readFileSync(path.join(__dirname, '../js/wind.js'), 'utf8');
const sandbox = {
  window: {},
  document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  console,
  Math, JSON, Number, Boolean, String, Array, Object, RegExp, Error, Date,
  parseInt, isNaN, parseFloat, Infinity, NaN,
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
vm.runInNewContext(code, sandbox);
const W = sandbox.window.FBWind;
assert.ok(W, 'FBWind exported');
assert.equal(typeof W.evaluate, 'function');
assert.equal(typeof W.rwyTableMag, 'function');
assert.equal(typeof W.nearestWindTens, 'function');
const arr = (a) => Array.from(a);

const mv = { deg: -8, text: '8°W（2021）' }; // West
const rwy05 = { id: '05', trueBrg: 42.56, mag: 50.56 };
const rwy16L = { id: '16L', trueBrg: 149.88, mag: 157.88 };

const capDryTo = W.compute({ phase: 'TO', type: 'ceo', pilot: 'cap', rwycc: 6, appr: 'none', autoland: false });
const foDryTo = W.compute({ phase: 'TO', type: 'ceo', pilot: 'fo', rwycc: 6, appr: 'none', autoland: false });
assert.ok(capDryTo.permitted);
assert.ok(foDryTo.permitted);

// helpers
const mag = (dir, spd, extra = {}) => ({ dir, spd, gust: null, ref: 'mag', src: 'manual', ...extra });

// --- runway number × 10 ---
assert.strictEqual(W.rwyTableMag({ id: '05' }), 50);
assert.strictEqual(W.rwyTableMag({ id: '16L' }), 160);
assert.strictEqual(W.rwyTableMag({ id: '34R' }), 340);
assert.strictEqual(W.rwyTableMag({ id: '04' }), 40);
assert.strictEqual(W.rwyTableMag({ id: '36' }), 0); // 360° ≡ 0

// --- rounding (tie → both; caller picks stricter) ---
assert.deepStrictEqual(arr(W.nearestWindTens(330)), [330]);
assert.deepStrictEqual(arr(W.nearestWindTens(334)), [330]);
assert.deepStrictEqual(arr(W.nearestWindTens(336)), [340]);
assert.deepStrictEqual(arr(W.nearestWindTens(335)).sort((a, b) => a - b), [330, 340]);
assert.deepStrictEqual(arr(W.nearestWindTens(5)).sort((a, b) => a - b), [0, 10]);
assert.deepStrictEqual(arr(W.nearestWindTens(355)).sort((a, b) => a - b), [0, 350]);
assert.deepStrictEqual(arr(W.nearestWindTens(360)), [0]);

// 1) RJTT 05 330/25 TO CEO CPT DRY → both OK, normal OK
{
  const ev = W.evaluate(capDryTo, rwy05, mag(330, 25), mv);
  assert.strictEqual(ev.state, 'ok', '05 330/25 should be normal OK');
  assert.ok(!ev.caution, 'no caution when both OK');
  assert.strictEqual(ev.precise.state, 'ok');
  assert.ok(ev.use <= ev.worst.cell.v);
  assert.deepStrictEqual(arr(ev.tableRows), [80]); // 330 vs 050 → 80°
  assert.strictEqual(ev.worst.cell.v, 38);
  assert.ok(Math.abs(ev.angle - 80.56) < 0.05, 'precise angle ~80.56');
  assert.ok(ev.hw > 0 && ev.xw > 24, 'head + left/right cross displayed');
  assert.ok(ev.msg.includes('38kt') && ev.msg.includes('80°'));
}

// 2) RJTT 16L 270/35 TO CEO CPT DRY → table OK (110°/40kt), precise NG (112.1° → T30) → caution
{
  const ev = W.evaluate(capDryTo, rwy16L, mag(270, 35), mv);
  assert.strictEqual(W.rwyTableMag(rwy16L), 160);
  assert.strictEqual(ev.state, 'chk', '16L 270/35 should be OK with caution');
  assert.strictEqual(ev.precise.state, 'ng');
  assert.deepStrictEqual(arr(ev.tableRows), [110]);
  assert.strictEqual(ev.worst.cell.v, 40);
  assert.strictEqual(ev.precise.worst.cell.v, 30);
  assert.ok(ev.caution, 'caution text required');
  assert.ok(ev.caution.includes('157.9°M'), ev.caution);
  assert.ok(ev.caution.includes('30kt'), ev.caution);
  assert.ok(ev.caution.includes('滑走路番号×10°の表では OK'));
  assert.ok(Math.abs(ev.angle - 112.12) < 0.05, 'precise angle ~112.12, got ' + ev.angle);
}

// 3) both NG: 05 330/50 (38kt limit both ways)
{
  const ev = W.evaluate(capDryTo, rwy05, mag(330, 50), mv);
  assert.strictEqual(ev.state, 'ng');
  assert.strictEqual(ev.precise.state, 'ng');
  assert.ok(!ev.caution);
  assert.ok(50 > ev.worst.cell.v);
}

// 3b) 16L 270/45 also both NG (table 40, precise 30)
{
  const ev = W.evaluate(capDryTo, rwy16L, mag(270, 45), mv);
  assert.strictEqual(ev.state, 'ng');
  assert.strictEqual(ev.precise.state, 'ng');
}

// 4) FO: 05 330/25 exceeds FO 横風 1/2 → both NG; 15kt stays OK
{
  const ng = W.evaluate(foDryTo, rwy05, mag(330, 25), mv);
  assert.strictEqual(ng.state, 'ng', 'FO 330/25 should be NG');
  assert.ok(ng.worst.cell.mark === 'F' || ng.worst.cell.v <= 19, 'FO cell ' + JSON.stringify(ng.worst.cell));
  const ok = W.evaluate(foDryTo, rwy05, mag(330, 15), mv);
  assert.strictEqual(ok.state, 'ok', 'FO 330/15 should be OK');
  assert.ok(!ok.caution);
}

// 5) METAR true: 270°M = 262°T with 8°W. Same as case 2 (caution)
{
  const ev = W.evaluate(capDryTo, rwy16L, { dir: 262, spd: 35, gust: null, ref: 'true', src: 'metar' }, mv);
  assert.strictEqual(ev.magDir, 270, '262°T + 8°W → 270°M');
  assert.strictEqual(ev.state, 'chk');
  assert.strictEqual(ev.precise.state, 'ng');
  assert.deepStrictEqual(arr(ev.tableRows), [110]);
}

// 5b) rounding after true→mag: 266°T → 274°M → nearest 270
{
  const ev = W.evaluate(capDryTo, rwy16L, { dir: 266, spd: 35, gust: null, ref: 'true', src: 'metar' }, mv);
  assert.strictEqual(ev.magDir, 274);
  assert.deepStrictEqual(arr(W.nearestWindTens(274)), [270]);
  assert.strictEqual(ev.state, 'chk');
}

// 6) VRB: official samples 10° rows, precise samples 1°. Worst is tail 15kt. 10kt OK, 20kt NG
{
  const ev10 = W.evaluate(capDryTo, rwy05, mag('VRB', 10), mv);
  assert.strictEqual(ev10.state, 'ok');
  assert.strictEqual(ev10.worst.cell.v, 15);
  // all T15 from 160-180; first encountered with equal ratio may be any of them
  assert.ok([160, 170, 180].includes(ev10.tableRows[0]));
  const ev20 = W.evaluate(capDryTo, rwy05, mag('VRB', 20), mv);
  assert.strictEqual(ev20.state, 'ng');
  assert.ok(!ev20.caution);
}

// 7) tie 335° on RWY05: 330→80°/38 and 340→70°/40 → stricter 38, 25 still OK
{
  const ev = W.evaluate(capDryTo, rwy05, mag(335, 25), mv);
  assert.ok(arr(W.nearestWindTens(335)).includes(330) && arr(W.nearestWindTens(335)).includes(340));
  assert.strictEqual(ev.worst.cell.v, 38);
  assert.deepStrictEqual(arr(ev.tableRows), [80]);
  assert.strictEqual(ev.state, 'ok');
}

// 8) gust: 05 330/20 G40 uses 40 → NG; 20 G30 uses 30 → OK
{
  const g40 = W.evaluate(capDryTo, rwy05, mag(330, 20, { gust: 40 }), mv);
  assert.strictEqual(g40.use, 40);
  assert.strictEqual(g40.state, 'ng');
  const g30 = W.evaluate(capDryTo, rwy05, mag(330, 20, { gust: 30 }), mv);
  assert.strictEqual(g30.use, 30);
  assert.strictEqual(g30.state, 'ok');
}

console.log('OK test_wind.js');
