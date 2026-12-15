#!/usr/bin/env node
// WIND 入力欄の移動（AW-82）：一番新しい ATIS（LIVE 含む）/METAR、METAR の磁・10°丸め、丸め前の磁方位での注意
// 龍斗さん 2026-12-15 13:13「取れている中で１番新しいもの。時間が同じならATIS」、23:08 ④「ok」、23:16「それから10°単位で丸めて。」、23:23「ok」
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const code = fs.readFileSync(path.join(__dirname, '../js/wind.js'), 'utf8');
const store = {};
const sandbox = {
  window: {},
  document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
  localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
  console, Math, JSON, Number, Boolean, String, Array, Object, RegExp, Error, Date, parseInt, isNaN, parseFloat, Infinity, NaN,
};
sandbox.globalThis = sandbox; sandbox.window = sandbox;
vm.runInNewContext(code, sandbox);
const W = sandbox.window.FBWind;
const mv = { deg: -7, text: '7°W（2020）' }; // 西偏 7°（羽田の例）
const iso = (hm) => '2026-12-15T' + hm + ':00Z';
const atis = (id, hm, wind) => 'ATIS RJTT ' + id + '\nM' + hm.replace(':', '') + '\nLDG RWY 34L\n15' + hm.replace(':', '') + 'Z ' + wind + ' 35KM FEW030\n 09/02 Q1025=';
const metar = (hm, wind) => ({ raw: 'METAR RJTT 15' + hm.replace(':', '') + 'Z ' + wind + ' 9999 FEW030 09/02 Q1025 NOSIG', obsTime: iso(hm) });

// 1) 一番新しい報
{
  const ap = { icao: 'RJTT', atis: { text: atis('C', '03:00', '02012KT'), fetchedAt: iso('03:05') }, metar: metar('03:30', '01012KT') };
  assert.strictEqual(W.newestReport(ap, mv).src, 'metar', 'METAR が新しければ METAR');
}
{
  const ap = { icao: 'RJTT', atis: { text: atis('C', '03:30', '02012KT'), fetchedAt: iso('03:35') }, metar: metar('03:00', '01012KT') };
  assert.strictEqual(W.newestReport(ap, mv).src, 'atis');
}
{
  const ap = { icao: 'RJTT', atis: { text: atis('C', '03:00', '02012KT'), fetchedAt: iso('03:05') }, metar: metar('03:00', '01012KT') };
  assert.strictEqual(W.newestReport(ap, mv).src, 'atis', '同じ時刻なら ATIS');
}
{
  // LIVE ATIS がパックの ATIS・METAR より新しい
  const ap = { icao: 'RJTT', atis: { text: atis('C', '03:00', '02012KT'), fetchedAt: iso('03:05') }, atisLive: { text: atis('D', '03:40', '05013KT'), fetchedAt: iso('03:41') }, metar: metar('03:30', '01012KT') };
  const r = W.newestReport(ap, mv);
  assert.strictEqual(r.src, 'atis');
  assert.strictEqual(r.wind.dir, 50);
  assert.ok(r.label.startsWith('ATIS D 0340Z 050/13'), r.label);
}
{
  // ATIS CLOSE → METAR（ラベルの「ATIS CLOSE のため」は従来どおり）
  const ap = { icao: 'RJTT', atis: { text: 'ATIS RJTT\nCLOSE', fetchedAt: iso('03:05') }, metar: metar('03:00', '33006KT') };
  const r = W.newestReport(ap, mv);
  assert.strictEqual(r.src, 'metar');
  assert.ok(r.label.startsWith('ATIS CLOSE のため METAR'), r.label);
}
{
  const r = W.newestReport({ icao: 'RJTT' }, mv);
  assert.strictEqual(r.note, 'この空港の ATIS / METAR がありません。');
}

// 2) METAR 真→磁→10° 四捨五入（335→340、334→330）
assert.deepStrictEqual({ ...W.metarMagRounded(328, mv) }, { rounded: 340, exact: 335 });
assert.deepStrictEqual({ ...W.metarMagRounded(327, mv) }, { rounded: 330, exact: 334 });
assert.deepStrictEqual({ ...W.metarMagRounded(330, { deg: -9 }) }, { rounded: 340, exact: 339 }); // 羽田 330真 → 339磁 → 340
{
  const c = W.reportCalcWind({ src: 'metar', wind: { dir: 330, spd: 6, gust: null, ref: 'true', src: 'metar' } }, { deg: -9 });
  assert.strictEqual(c.dir, 340);
  assert.strictEqual(c.ref, 'mag');
  assert.strictEqual(c.exactMag, 339);
  const a = W.reportCalcWind({ src: 'atis', wind: { dir: 20, spd: 12, gust: null, ref: 'mag', src: 'atis' } }, mv);
  assert.strictEqual(a.dir, 20);
  assert.strictEqual(a.exactMag, undefined);
}

// 3) 判定は丸めた値、注意は丸める前の磁方位（既存の注意の仕組み）
{
  const lim = W.compute({ phase: 'LDG', type: 'neo', pilot: 'cap', rwycc: 6, appr: 'none', autoland: false });
  const rwy = { id: '34L', trueBrg: 0, mag: 0 };
  // 丸めた値だけで判定した場合と、丸める前の値で判定した場合を比べる
  let found = null;
  for (let rr = 1; rr <= 18 && !found; rr++) {
    const r2 = { id: String(rr).padStart(2, '0'), trueBrg: rr * 10, mag: rr * 10 };
    for (let d = 0; d < 360 && !found; d += 10) {
      for (let spd = 5; spd <= 60 && !found; spd += 1) {
        const rounded = W.evaluate(lim, r2, { dir: d, spd, ref: 'mag' }, mv);
        const exact = W.evaluate(lim, r2, { dir: d, spd, ref: 'mag', exactMag: d + 5 }, mv);
        if (rounded && rounded.state === 'ok' && exact && exact.state === 'chk') found = { r2, d, spd, rounded, exact };
      }
    }
  }
  assert.ok(found, 'exactMag が注意の判定に使われる例がある');
  const same = W.evaluate(lim, found.r2, { dir: found.d, spd: found.spd, ref: 'mag', exactMag: found.d }, mv);
  assert.strictEqual(same.state, 'ok', 'exactMag が同じなら注意なし');
  void rwy;
}
console.log('OK test_wind_input.js');
