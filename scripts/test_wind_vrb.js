#!/usr/bin/env node
// WIND 早見表：通報が VRB のとき、真ん中＝3時間前までに最後に風向が出ていた ATIS/METAR（無ければ滑走路の向き） v1.9.135
// 龍斗さん 2026-12-15 01:11 t547u／12:03 t556u／12:24 t570u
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
const mv = { deg: -8, text: '8°W（2021）' }; // 西偏 8°
const rwy05 = { id: '05', trueBrg: 42.56, mag: 50.56 };
const lim = W.compute({ phase: 'TO', type: 'neo', pilot: 'cap', rwycc: 6, appr: 'none', autoland: false });
const NOW = Date.parse('2026-12-15T03:10:00Z');
const iso = (hm) => '2026-12-15T' + hm + ':00Z';
const reset = () => { for (const k of Object.keys(store)) delete store[k]; };
const atis = (id, hm, wind) => 'ATIS RJTT ' + id + '\nM' + hm.replace(':', '') + '\nLDG RWY 34L\n15' + hm.replace(':', '') + 'Z ' + wind + ' 35KM FEW030\n 09/02 Q1025=';
const metar = (hm, wind) => ({ raw: 'METAR RJTT 15' + hm.replace(':', '') + 'Z ' + wind + ' 9999 FEW030 09/02 Q1025 NOSIG', obsTime: iso(hm) });

// 真ん中の行を quickref と同じ手順で作る
function tableFor(ap, span = 30) {
  const src = W.quickrefResolve(ap, mv);
  assert.ok(src.wind && src.wind.dir === 'VRB', 'source is VRB: ' + JSON.stringify(src));
  assert.ok(!src.note, 'no note: ' + src.note);
  const c = W.vrbCenter(ap, mv, rwy05, NOW);
  const tbl = W.quickrefRows(lim, rwy05, { dir: c.mag, spd: src.wind.spd, gust: src.wind.gust, ref: 'mag' }, mv, span);
  return { src, c, tbl };
}

// 1) ATIS が VRB。3時間以内に風向の出ていた ATIS（端末に覚えた過去の ATIS）があればそれ
{
  reset();
  W.rememberAtis([{ icao: 'RJTT', atis: { text: atis('A', '01:00', '32009KT'), fetchedAt: iso('01:05') } }], NOW);
  W.rememberAtis([{ icao: 'RJTT', atis: { text: atis('B', '02:00', '30012KT'), fetchedAt: iso('02:05') } }], NOW);
  const ap = { icao: 'RJTT', atis: { text: atis('C', '03:00', 'VRB03KT'), fetchedAt: iso('03:05') }, metars: [metar('03:00', 'VRB03KT'), metar('01:30', 'VRB02KT')] };
  const { src, c, tbl } = tableFor(ap);
  assert.strictEqual(c.from, 'atis');
  assert.strictEqual(c.mag, 300);
  assert.strictEqual(tbl.center, 300);
  assert.deepStrictEqual(Array.from(tbl.rows.map((r) => r.dir)), [270, 280, 290, 300, 310, 320, 330]);
  assert.ok(src.label.includes('VRB/03'), src.label);
  assert.strictEqual(tbl.use, 3);
}
// 2) METAR の履歴に風向あり（ATIS の履歴なし）。METAR は真→磁（8°W なので +8）
{
  reset();
  const ap = { icao: 'RJTT', atis: { text: atis('C', '03:00', 'VRB03KT'), fetchedAt: iso('03:05') }, metars: [metar('03:00', 'VRB03KT'), metar('02:30', 'VRB03KT'), metar('02:00', '20210KT')] };
  const { c, tbl } = tableFor(ap);
  assert.strictEqual(c.from, 'metar');
  assert.strictEqual(c.mag, 210);
  assert.strictEqual(tbl.center, 210);
}
// 3) ATIS と METAR の両方にあれば新しい方（METAR 02:30 が ATIS 02:00 より新しい）
{
  reset();
  W.rememberAtis([{ icao: 'RJTT', atis: { text: atis('B', '02:00', '30012KT'), fetchedAt: iso('02:05') } }], NOW);
  let ap = { icao: 'RJTT', atis: { text: atis('C', '03:00', 'VRB03KT'), fetchedAt: iso('03:05') }, metars: [metar('03:00', 'VRB03KT'), metar('02:30', '10210KT')] };
  let r = tableFor(ap);
  assert.strictEqual(r.c.from, 'metar'); assert.strictEqual(r.c.mag, 110);
  // 逆：ATIS 02:40 が METAR 02:30 より新しい
  W.rememberAtis([{ icao: 'RJTT', atis: { text: atis('B', '02:40', '28014KT'), fetchedAt: iso('02:45') } }], NOW);
  r = tableFor(ap);
  assert.strictEqual(r.c.from, 'atis'); assert.strictEqual(r.c.mag, 280); assert.strictEqual(r.tbl.center, 280);
}
// 4) 3時間より古いものは使わない → 選択中の滑走路の磁方位（050.56 → 真ん中 050）
{
  reset();
  // 02:00 時点で 22:30 の ATIS を覚える → 03:10 から見ると 4時間40分前。保存時に捨てられるか、参照時に窓外
  W.rememberAtis([{ icao: 'RJTT', atis: { text: 'ATIS RJTT Z\nM2330\n142330Z 30012KT 35KM\n', fetchedAt: '2026-12-14T23:35:00Z' } }], Date.parse('2026-12-15T00:00:00Z'));
  const ap = { icao: 'RJTT', atis: { text: atis('C', '03:00', 'VRB03KT'), fetchedAt: iso('03:05') },
    metars: [metar('03:00', 'VRB03KT'), { raw: 'METAR RJTT 142350Z 30012KT 9999', obsTime: '2026-12-14T23:50:00Z' }] };
  const { c, tbl } = tableFor(ap);
  assert.strictEqual(c.from, 'rwy');
  assert.strictEqual(tbl.center, 50);
  assert.deepStrictEqual(Array.from(tbl.rows.map((r) => r.dir)), [20, 30, 40, 50, 60, 70, 80]);
  // ちょうど3時間前（00:10）は含む
  reset();
  const ap2 = { icao: 'RJTT', metar: metar('03:00', 'VRB03KT'), metars: [metar('03:00', 'VRB03KT'), metar('00:10', '20210KT')] };
  const r2 = tableFor(ap2);
  assert.strictEqual(r2.c.from, 'metar');
  const ap3 = { icao: 'RJTT', metar: metar('03:00', 'VRB03KT'), metars: [metar('03:00', 'VRB03KT'), { raw: 'METAR RJTT 150009Z 20210KT 9999', obsTime: iso('00:09') }] };
  assert.strictEqual(tableFor(ap3).c.from, 'rwy');
}
// 5) METAR が VRB（ATIS なし）でも同じ。判定の風速は今の VRB の風速、G があれば G
{
  reset();
  const ap = { icao: 'RJTT', metar: metar('03:00', 'VRB12G25KT'), metars: [metar('03:00', 'VRB12G25KT'), metar('02:00', '30012KT')] };
  const { src, c, tbl } = tableFor(ap);
  assert.strictEqual(src.src, 'metar');
  assert.ok(src.label.includes('VRB/12G25'), src.label);
  assert.strictEqual(c.from, 'metar'); assert.strictEqual(tbl.center, 310 - 0 + 0); // 300°T + 8 = 308°M → 310
  assert.strictEqual(tbl.use, 25); assert.ok(tbl.usedGust);
  const plain = tableFor({ ...ap, metar: metar('03:00', 'VRB12KT'), metars: [metar('03:00', 'VRB12KT'), metar('02:00', '30012KT')] });
  assert.strictEqual(plain.tbl.use, 12);
  // 過去の報の風速は使わない（真ん中の向きだけ）
  assert.notStrictEqual(tbl.use, 12 - 1);
}
// 6) LIVE の ATIS も候補
{
  reset();
  const ap = { icao: 'RJTT', atis: { text: atis('C', '03:00', 'VRB03KT'), fetchedAt: iso('03:05') }, atisLive: { text: atis('B', '02:30', '34010KT'), fetchedAt: iso('02:35') }, metars: [metar('03:00', 'VRB03KT')] };
  const { c } = tableFor(ap);
  assert.strictEqual(c.from, 'atis'); assert.strictEqual(c.mag, 340);
}
// 7) 履歴は3時間より古いものを捨てる・空港ごと
{
  reset();
  W.rememberAtis([{ icao: 'RJTT', atis: { text: atis('A', '01:00', '32009KT'), fetchedAt: iso('01:05') } }, { icao: 'RJFF', atis: { text: 'ATIS RJFF A\nM0100\n150100Z 16008KT\n', fetchedAt: iso('01:05') } }], NOW);
  const h = JSON.parse(store['fb.windAtisHist']);
  assert.strictEqual(h.RJTT.length, 1); assert.strictEqual(h.RJFF.length, 1);
  W.rememberAtis([], Date.parse('2026-12-15T05:00:00Z'));
  assert.deepStrictEqual(JSON.parse(store['fb.windAtisHist'] || '{}'), {});
}
// 8) 通常の風（VRB でない）は従来どおり
{
  reset();
  const src = W.quickrefResolve({ icao: 'RJTT', atis: { text: atis('C', '03:00', '32009KT'), fetchedAt: iso('03:05') } }, mv);
  assert.strictEqual(src.wind.dir, 320);
  const tbl = W.quickrefRows(lim, rwy05, src.wind, mv, 30);
  assert.strictEqual(tbl.center, 320);
}
assert.ok(!code.includes('特定の風向の±範囲は表示できません'));
console.log('OK test_wind_vrb.js');

// --- 追加：VRB ラベルの真/磁を外す（12/15 23:03「おすすめでいいよ。」）と 00000KT を飛ばす（13:16「2. は任せます」→飛ばす） ---
{
  reset();
  const src = W.quickrefResolve({ icao: 'RJTT', atis: { text: atis('C', '03:00', 'VRB02KT'), fetchedAt: iso('03:05') } }, mv);
  assert.ok(/（\d\d:\d\d JST）$/.test(src.label), src.label);
  assert.ok(!/磁|真/.test(src.label), src.label);
  assert.ok(src.label.startsWith('ATIS C 0300Z VRB/02（'), src.label);
  const g = W.quickrefResolve({ icao: 'RJTT', atis: { text: atis('C', '03:00', 'VRB15G28KT'), fetchedAt: iso('03:05') } }, mv);
  assert.ok(g.label.includes('VRB/15G28（'), g.label);
  const m = W.quickrefResolve({ icao: 'RJTT', metar: metar('03:00', 'VRB02KT') }, mv);
  assert.ok(m.label.startsWith('METAR 0300Z VRB/02（') && !/磁|真/.test(m.label), m.label);
  const mg = W.quickrefResolve({ icao: 'RJTT', metar: metar('03:00', 'VRB15G28KT') }, mv);
  assert.ok(mg.label.includes('VRB/15G28（') && !/真/.test(mg.label), mg.label);
  // VRB でない報は従来どおり
  const n = W.quickrefResolve({ icao: 'RJTT', atis: { text: atis('C', '03:00', '32009KT'), fetchedAt: iso('03:05') } }, mv);
  assert.ok(n.label.includes('（磁・'), n.label);
  const nm = W.quickrefResolve({ icao: 'RJTT', metar: metar('03:00', '31009KT') }, mv);
  assert.ok(nm.label.includes('（真）→') && nm.label.includes('（磁'), nm.label);
}
{
  // 00000KT は飛ばして、その前の風向のある報を使う
  reset();
  let ap = { icao: 'RJTT', metar: metar('03:00', 'VRB03KT'), metars: [metar('03:00', 'VRB03KT'), metar('02:30', '00000KT'), metar('02:00', '20210KT')] };
  let c = W.vrbCenter(ap, mv, rwy05, NOW);
  assert.strictEqual(c.from, 'metar'); assert.strictEqual(c.mag, 210);
  // ATIS の 00000KT も飛ばす
  reset();
  W.rememberAtis([{ icao: 'RJTT', atis: { text: atis('B', '02:40', '00000KT'), fetchedAt: iso('02:45') } }], NOW);
  ap = { icao: 'RJTT', atis: { text: atis('C', '03:00', 'VRB03KT'), fetchedAt: iso('03:05') }, metars: [metar('03:00', 'VRB03KT'), metar('02:00', '20210KT')] };
  c = W.vrbCenter(ap, mv, rwy05, NOW);
  assert.strictEqual(c.from, 'metar'); assert.strictEqual(c.mag, 210);
  // 00000KT しかなければ滑走路の向き
  reset();
  ap = { icao: 'RJTT', metar: metar('03:00', 'VRB03KT'), metars: [metar('03:00', 'VRB03KT'), metar('02:30', '00000KT')] };
  c = W.vrbCenter(ap, mv, rwy05, NOW);
  assert.strictEqual(c.from, 'rwy');
  // 000 で風速があれば風向あり（北風）として使う
  ap = { icao: 'RJTT', metar: metar('03:00', 'VRB03KT'), metars: [metar('03:00', 'VRB03KT'), metar('02:30', '00005KT')] };
  c = W.vrbCenter(ap, mv, rwy05, NOW);
  assert.strictEqual(c.from, 'metar'); assert.strictEqual(c.mag, 8);
}
console.log('OK test_wind_vrb.js (label/calm)');
