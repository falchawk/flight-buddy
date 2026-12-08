// 雲量グループに雲の種類（CB/TCU/ST/CU/SC/AC/…）が付いても、シーリング（BKN/OVC/VV）として読む（2026-12-08）。
// 対象：js/wx.js（画面・MAP の色・赤）、fetchers/swim/lib/flightCategory.js（SWIM METAR）。scripts/flightcat.py は test_flightcat.py。node scripts/test_ceiling.js
global.window = {};
const assert = require('assert');
const W = require('../js/wx.js');
const FC = require('../fetchers/swim/lib/flightCategory.js');
const base = (cloud) => `RJTT 081200Z 18010KT 9999 ${cloud} 18/10 Q1010`;
const cases = [
  // [雲グループ, シーリング ft, 天候区分]
  ['BKN008CB', 800, 'IFR'], ['BKN008TCU', 800, 'IFR'], ['BKN008ST', 800, 'IFR'], ['BKN008SC', 800, 'IFR'], ['BKN008CU', 800, 'IFR'],
  ['OVC004ST', 400, 'LIFR'], ['OVC004', 400, 'LIFR'], ['BKN008', 800, 'IFR'], ['VV003', 300, 'LIFR'],
  ['BKN012CB', 1200, 'MVFR'], ['BKN020AC', 2000, 'MVFR'], ['OVC030NS', 3000, 'MVFR'], ['BKN040CI', 4000, 'VFR'],
  ['BKN008///', 800, 'IFR'],       // 種類が /// の時も高さは読む
  ['FEW008CB', null, 'VFR'], ['SCT008TCU', null, 'VFR'],   // FEW/SCT はシーリングではない
  ['BKN///', null, 'VFR'], ['BKN///CB', null, 'VFR'],      // 高さが読めない時は無視（従来どおり）
];
for (const [cloud, ft, cat] of cases) {
  const raw = base(`SCT030 ${cloud}`);
  assert.strictEqual(FC.parseMetarCeilingVisibility(raw).ceilingFt, ft, `SWIM ceiling ${cloud}`);
  assert.strictEqual(FC.classifyMetarText(raw, 'RJTT').category, cat, `SWIM category ${cloud}`);
  assert.strictEqual(W.flightCategory(raw, 'RJTT'), cat, `画面 category ${cloud}`);
}
// 複数層は一番低い層
assert.strictEqual(W.flightCategory(base('FEW005CB BKN009TCU OVC030ST'), 'RJTT'), 'IFR');
assert.strictEqual(FC.parseMetarCeilingVisibility(base('FEW005CB BKN009TCU OVC030ST')).ceilingFt, 900);
// 赤（IFR/LIFR の要因）：METAR と TAF
const reds = (h) => [...h.matchAll(/<span class="hl-ifr">([^<]*)<\/span>/g)].map((m) => m[1]);
assert.deepStrictEqual(reds(W.highlight(base('BKN008CB'), 'RJTT')), ['BKN008CB']);
assert.deepStrictEqual(reds(W.highlight(base('BKN008ST'), 'RJTT')), ['BKN008ST']);
assert.deepStrictEqual(reds(W.highlight(base('BKN008TCU'), 'RJTT')), ['BKN008TCU']);
assert.deepStrictEqual(reds(W.highlight(base('BKN012CB'), 'RJTT')), []);   // 1000ft 以上は赤にしない
assert.deepStrictEqual(reds(W.highlight(base('FEW008CB'), 'RJTT')), []);
// 変化群が1つも無い TAF でも IFR の要因は赤
const tafNo = 'TAF RJTT 081100Z 0812/0918 18010KT 3000 BR BKN008ST';
assert.deepStrictEqual(reds(W.tafLines(tafNo, 'RJTT')), ['3000', 'BKN008ST']);
assert.deepStrictEqual(reds(W.tafLinesWithWindow(tafNo, null, 'RJTT')), ['3000', 'BKN008ST']);
assert.deepStrictEqual(reds(W.tafLines('TAF RJTT 081100Z 0812/0918 18010KT 9999 FEW030', 'RJTT')), []);
assert.ok(!/\n|<div/.test(W.tafLines(tafNo, 'RJTT')), '変化群が無ければ1行のまま');
// 変化群ありの TAF（従来どおり）
const tafYes = 'TAF RJTT 081100Z 0812/0918 18010KT 9999 FEW030 BECMG 0900/0902 3000 BKN008CB TEMPO 0903/0906 0800 OVC002ST';
assert.deepStrictEqual(reds(W.tafLines(tafYes, 'RJTT')), ['3000', 'BKN008CB', '0800', 'OVC002ST']);
// 告示空港の基準（1500ft）は従来どおり効く
console.log('test_ceiling OK');
// ---- TAF/METAR の途中の改行・字下げ（SWIM の本文は「BECMG」の直後で改行して次の行を字下げする）は空白1つにそろえる（2026-12-08）
{
  const swimTaf = 'RJTT  222305\nTAF   222305Z 2300/2406 03006KT 9999 FEW030 BECMG 2302/2304 10006KT\n      BECMG 2305/2307 20012KT TEMPO 2312/2321 21020G30KT BECMG\n                   2321/2400 21022G34KT BECMG\n      2400/2402 3000 BKN008=\n';
  const plain = (h) => h.replace(/<[^>]+>/g, '');
  const out = W.tafLines(swimTaf, 'RJTT');
  const rows = plain(out).split('\n');
  assert.strictEqual(rows.length, 6, rows.join(' | '));
  for (const r of rows.slice(1)) assert.ok(/^(BECMG|TEMPO) \S+/.test(r) && !/\s{2,}/.test(r), `キーワードと時刻は同じ行・空白1つ: ${JSON.stringify(r)}`);
  assert.ok(!/\n\s/.test(rows.join('\n').replace(/\n(?=(BECMG|TEMPO))/g, '')), '行の中に改行・字下げが残らない');
  assert.ok(/^BECMG 2321\/2400 21022G34KT$/.test(rows[4]), JSON.stringify(rows[4]));
  const w = W.tafLinesWithWindow(swimTaf, null, 'RJTT');
  assert.strictEqual((plain(w).match(/\n/g) || []).length, 0, 'DUTY の行も1つの <div> に1行');
  assert.ok(!/BECMG\s{2,}\S/.test(plain(w)) && !/BECMG\n/.test(plain(w)));
  assert.strictEqual(plain(W.highlight('M     M 281400Z 33005KT 15KM -SHRA FEW010CU BKN130AC 23/22\n      Q1010/A2985=\n', 'RJTT')), 'M M 281400Z 33005KT 15KM -SHRA FEW010CU BKN130AC 23/22 Q1010/A2985=');
  assert.strictEqual(plain(W.tafLines('TAF RJTT 081100Z 0812/0918 18010KT 9999 FEW030', 'RJTT')), 'TAF RJTT 081100Z 0812/0918 18010KT 9999 FEW030');   // 普通の TAF は今までどおり
}
console.log('test_ceiling (taf whitespace) OK');
