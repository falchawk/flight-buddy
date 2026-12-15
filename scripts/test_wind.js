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
assert.equal(typeof W.tableWindDirs, 'function');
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

// --- 早見表（v1.9.58、手入力とは独立） ---
assert.equal(typeof W.parseAtisWind, 'function');
assert.equal(typeof W.quickrefRows, 'function');
assert.equal(typeof W.quickrefResolve, 'function');
assert.equal(typeof W.qrCenterMag, 'function');

assert.strictEqual(W.qrCenterMag(318), 320);
assert.strictEqual(W.qrCenterMag(314), 310);
assert.strictEqual(W.qrCenterMag(315), 320); // ちょうど 5° は上側
assert.strictEqual(W.qrCenterMag(5), 10);
assert.strictEqual(W.qrCenterMag(355), 0);
assert.strictEqual(W.qrCenterMag(360), 0);
assert.strictEqual(W.qrCenterMag(320), 320);

const RJTT_ATIS = `ATIS RJTT P
M1500
(APCH)ILS Y RWY34R
LDG RWY 34R
DEP RWY 05
DEP FREQ 126.0,
RWY16R/34L AND RWY04/22 CLSD,
M
291500Z 32009KT 30KM FEW030SC 08/M05 
Q1025/A3027=
Q/THREE ZERO TWO SEVEN`;

{
  const p = W.parseAtisWind(RJTT_ATIS);
  assert.strictEqual(p.dir, 320);
  assert.strictEqual(p.spd, 9);
  assert.strictEqual(p.gust, null);
  assert.strictEqual(p.ident, 'P');
  assert.strictEqual(p.timeZ, '1500');
  assert.strictEqual(p.ddhhmm, '291500');
  assert.strictEqual(p.close, false);
}

{
  const p = W.parseAtisWind('ATIS RJAA\nCLOSE');
  assert.ok(p);
  assert.strictEqual(p.close, true);
  assert.strictEqual(p.dir, null);
  assert.strictEqual(p.spd, null);
}

{
  const p = W.parseAtisWind('ATIS RJBB T\nM1500\nM\n291500Z AUTO 13007KT 9999 FEW031//\n10/05 Q1027/A3033=');
  assert.strictEqual(p.dir, 130);
  assert.strictEqual(p.spd, 7);
  assert.strictEqual(p.ident, 'T');
  assert.strictEqual(p.close, false);
}

{
  const ap = {
    atis: { text: RJTT_ATIS, fetchedAt: '2026-11-29T15:10:00Z' },
    metar: { raw: 'METAR RJTT 291500Z 31009KT 9999 FEW030 08/M05 Q1025 NOSIG', obsTime: '2026-11-29T15:00:00Z' },
  };
  const src = W.quickrefResolve(ap, mv);
  assert.strictEqual(src.src, 'atis');
  assert.strictEqual(src.wind.dir, 320);
  assert.strictEqual(src.wind.spd, 9);
  assert.strictEqual(src.wind.ref, 'mag');
  assert.ok(src.label.includes('ATIS P 1500Z'));
  assert.ok(src.label.includes('320/09'));
  assert.ok(src.label.includes('磁'));
  assert.ok(src.label.includes('00:00 JST'), src.label);
}

{
  // ATIS CLOSE → METAR 真→磁（310°T + 8°W = 318°M → 320）
  const ap = {
    atis: { text: 'ATIS RJAA\nCLOSE', fetchedAt: '2026-11-29T15:10:00Z' },
    metar: { raw: 'METAR RJTT 291500Z 31009KT 9999 FEW030 08/M05 Q1025 NOSIG', obsTime: '2026-11-29T15:00:00Z' },
  };
  const src = W.quickrefResolve(ap, mv);
  assert.strictEqual(src.src, 'metar');
  assert.strictEqual(src.wind.dir, 310);
  assert.strictEqual(src.wind.ref, 'true');
  assert.ok(src.label.includes('ATIS CLOSE のため'));
  assert.ok(src.label.includes('METAR 1500Z'));
  assert.ok(src.label.includes('310/09'));
  assert.ok(src.label.includes('320/09'), src.label);
  assert.ok(src.label.includes('真') && src.label.includes('磁'), src.label);
}

{
  const src = W.quickrefResolve({ atis: { text: 'ATIS RJTT Z\nM1200\n121200Z VRB03KT 9999 SKC 10/05 Q1020=' } }, mv);
  // v1.9.135 VRB でも早見表を出す（旧：note で「表示できません」）
  assert.ok(!src.note, src.note);
  assert.ok(src.label && src.label.includes('VRB/03'), src.label);
  assert.strictEqual(src.wind.dir, 'VRB');
}

{
  // 例：羽田 05 離陸 機長 CEO DRY、ATIS 320/09、±30
  const tbl = W.quickrefRows(capDryTo, rwy05, { dir: 320, spd: 9, gust: null, ref: 'mag', src: 'atis' }, mv, 30);
  assert.ok(tbl.ok);
  assert.strictEqual(tbl.center, 320);
  assert.strictEqual(tbl.use, 9);
  assert.deepStrictEqual(arr(tbl.rows.map((r) => r.dir)), [290, 300, 310, 320, 330, 340, 350]);
  const by = Object.fromEntries(tbl.rows.map((r) => [r.dir, r]));
  assert.strictEqual(by[290].off.text, 'T30');
  assert.strictEqual(by[300].off.text, '40');
  assert.strictEqual(by[310].off.text, '38');
  assert.strictEqual(by[320].off.text, '38');
  assert.strictEqual(by[330].off.text, '38');
  assert.strictEqual(by[340].off.text, '40');
  assert.strictEqual(by[350].off.text, '43');
  assert.strictEqual(by[290].prec.text, 'T23');
  assert.strictEqual(by[300].prec.text, 'T30');
  assert.strictEqual(by[310].prec.v, 38);
  assert.strictEqual(by[340].prec.v, 38);
  assert.strictEqual(by[350].prec.v, 40);
  assert.ok(by[290].caut && by[300].caut && by[340].caut && by[350].caut);
  assert.ok(!by[310].caut && !by[320].caut && !by[330].caut);
  assert.ok(tbl.rows.every((r) => r.state === 'ok'));
}

{
  assert.strictEqual(W.quickrefRows(capDryTo, rwy05, { dir: 320, spd: 9, gust: null, ref: 'mag' }, mv, 20).rows.length, 5);
  assert.strictEqual(W.quickrefRows(capDryTo, rwy05, { dir: 320, spd: 9, gust: null, ref: 'mag' }, mv, 40).rows.length, 9);
  const d40 = arr(W.quickrefRows(capDryTo, rwy05, { dir: 320, spd: 9, gust: null, ref: 'mag' }, mv, 40).rows.map((r) => r.dir));
  assert.deepStrictEqual(d40, [280, 290, 300, 310, 320, 330, 340, 350, 0]);
  const by = Object.fromEntries(W.quickrefRows(capDryTo, rwy05, { dir: 320, spd: 9, gust: null, ref: 'mag' }, mv, 40).rows.map((r) => [r.dir, r]));
  assert.strictEqual(by[280].off.text, 'T23');
  assert.strictEqual(by[0].off.text, '49');
}

{
  // 真方位 METAR 310°T → 中心 320、値は ATIS と同じ
  const tbl = W.quickrefRows(capDryTo, rwy05, { dir: 310, spd: 9, gust: null, ref: 'true', src: 'metar' }, mv, 30);
  assert.strictEqual(tbl.magDir, 318);
  assert.strictEqual(tbl.center, 320);
  assert.strictEqual(tbl.rows.find((r) => r.dir === 320).off.v, 38);
}

{
  // 突風があればそれで OK/NG。320 の許容 38、G40 は NG、9 は OK
  const g = W.quickrefRows(capDryTo, rwy05, { dir: 320, spd: 9, gust: 40, ref: 'mag' }, mv, 30);
  assert.strictEqual(g.use, 40);
  assert.ok(g.usedGust);
  assert.strictEqual(g.rows.find((r) => r.dir === 320).state, 'ng');
  const no = W.quickrefRows(capDryTo, rwy05, { dir: 320, spd: 9, gust: null, ref: 'mag' }, mv, 30);
  assert.strictEqual(no.rows.find((r) => r.dir === 320).state, 'ok');
}

{
  // 副操縦士操縦：90° 付近は F19
  const tbl = W.quickrefRows(foDryTo, rwy05, { dir: 320, spd: 9, gust: null, ref: 'mag' }, mv, 30);
  assert.strictEqual(tbl.rows.find((r) => r.dir === 320).off.text, 'F19');
  assert.strictEqual(tbl.rows.find((r) => r.dir === 320).off.v, 19);
}

{
  const ev = W.evaluate(capDryTo, rwy16L, mag(270, 35), mv);
  assert.strictEqual(ev.state, 'chk', 'existing evaluate must stay caution for 16L 270/35');
}

// --- 0–180° 表の左右磁方位は滑走路番号×10°（北は 360） ---
assert.strictEqual(W.tableWindDirs(rwy05, 0), '050');
assert.strictEqual(W.tableWindDirs(rwy05, 80), '330 ／ 130');
assert.strictEqual(W.tableWindDirs(rwy05, 90), '320 ／ 140');
assert.strictEqual(W.tableWindDirs(rwy05, 50), '360 ／ 100');
assert.strictEqual(W.tableWindDirs(rwy05, 180), '230');
assert.strictEqual(W.tableWindDirs(rwy16L, 0), '160');
assert.strictEqual(W.tableWindDirs(rwy16L, 110), '050 ／ 270');
assert.strictEqual(W.tableWindDirs({ id: '34R' }, 0), '340');
assert.strictEqual(W.tableWindDirs({ id: '34R' }, 20), '320 ／ 360');
assert.strictEqual(W.tableWindDirs({ id: '36' }, 0), '360'); // 36→360≡0 → d3 は 360
assert.strictEqual(W.tableWindDirs({ id: '04' }, 0), '040');

// 精密磁方位（見出し 051°M）は表の列と独立
assert.strictEqual(rwy05.mag, 50.56);
assert.notStrictEqual(W.tableWindDirs(rwy05, 0), '051');

// --- magVar: 数値 0 は 0°（E/W なしの 0 / "0" / "0.0"）。欠損・NIL は除外 ---
{
  const z = W.magVar({ magdec: 0 });
  assert.ok(z && z.deg === 0, 'numeric 0 is valid 0°');
  assert.strictEqual(z.text, '0°');
  assert.strictEqual(W.magVar({ magdec: '0' }).deg, 0);
  assert.strictEqual(W.magVar({ magdec: '0.0' }).deg, 0);
  assert.ok(W.magVar({ magdec: '0E' }).deg === 0);
  assert.ok(W.magVar({ magdec: '0W' }).deg === 0);
  assert.strictEqual(W.magVar({ magdec: '8W' }).deg, -8);
  assert.strictEqual(W.magVar({ magdec: '8E' }).deg, 8);
  assert.strictEqual(W.magVar({ magdec: null }), null);
  assert.strictEqual(W.magVar({ magdec: undefined }), null);
  assert.strictEqual(W.magVar({}), null);
  assert.strictEqual(W.magVar({ magdec: '' }), null);
  assert.strictEqual(W.magVar({ magdec: '--' }), null);
  assert.strictEqual(W.magVar({ magdec: 8 }), null, 'number without E/W is not 0 and stays excluded');
  assert.strictEqual(W.magVar({ swim: { aip: { magvar: { nil: true } } } }), null);
  assert.strictEqual(W.magVar({ swim: { aip: { magvar: { nil: true } } }, magdec: '--' }), null);
  const aip0 = W.magVar({ swim: { aip: { magvar: { deg: 0, dir: 'E', year: 2020 } } } });
  assert.ok(aip0 && aip0.deg === 0);

  const egll = { magdec: 0, runways: [{ id: '09L/27R', alignment: 89 }, { id: '09R/27L', alignment: 89 }] };
  const rws = W.runways(egll);
  assert.ok(rws.length >= 4, 'EGLL-like magdec 0 must yield runways');
  assert.ok(rws.some((r) => r.id === '09L' && r.trueBrg === 89));
  assert.strictEqual(W.runways({ runways: [{ id: '09/27', alignment: 96 }] }).length, 0);
  assert.strictEqual(W.runways({ magdec: '--', runways: [{ id: '09/27', alignment: 96 }] }).length, 0);
  assert.strictEqual(W.runways({ swim: { aip: { magvar: { nil: true }, runways: [{ id: '07', trueBrg: 67.85 }] } } }).length, 0);
}

console.log('OK test_wind.js tableWindDirs');
