// DUTY の TAF：定刻±バッファの時間帯に有効な要素ごとに印（龍斗さん 2026-12-21 22:35〜23:58 JST の決まり）。node scripts/test_taf_elements.js
global.window = {};
const assert = require('assert');
const W = require('../js/wx.js');
const H = (d, h, m = 0) => Date.UTC(2026, 11, d, h, m);
const strip = (s) => s.replace(/<\/span>/g, '').replace(/<span[^>]*>/g, '');
function marks(taf, d, h, buf, m = 0) {
  const a = H(d, h, m);
  const out = W.tafLinesWithWindow(taf, { startEpoch: a - buf * 3600e3, endEpoch: a + buf * 3600e3, anchorEpoch: a }, 'RJTT').replace(/<span class="hl-ifr">([^<]*)<\/span>/g, '$1');
  assert.ok(!/taf-line-relevant/.test(out), '行ごとの強調は残さない');
  const grab = (cls) => [...out.matchAll(new RegExp(`<span class="${cls}">([\\s\\S]*?)</span>(?![^<]*</span>\\S)`, 'g'))].map((x) => strip(x[1]));
  const rel = [...out.matchAll(/<span class="taf-el-relevant">([\s\S]*?)<\/span>/g)].map((x) => strip(x[1]));
  const prob = [...out.matchAll(/<span class="taf-el-prob">([\s\S]*?)<\/span>/g)].map((x) => strip(x[1]));
  return { rel: rel.join(' ').split(/\s+/).filter(Boolean), prob: prob.join(' ').split(/\s+/).filter(Boolean), out };
}
const eq = (a, b, msg) => assert.deepStrictEqual([...a].sort(), [...b].sort(), msg);
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

const EX = 'TAF RJTT 211105Z 2112/2218 36008KT 9999 FEW020 BECMG 2203/2206 10006KT 3000 TEMPO 2207/2209 34006KT';
t('例 RJTT 22日08Z BUFFER 0：34006KT・3000・FEW020', () => { const r = marks(EX, 22, 8, 0); eq(r.rel, ['34006KT', '3000', 'FEW020']); eq(r.prob, []); });
t('例 BUFFER 2（06〜10Z）：TEMPO 34006KT・BECMG 3000・FEW020、BECMG の終わり 06Z に触れるので変化前の 9999。風は TEMPO が優先なので変化前の 36008KT は付けない', () => {
  const r = marks(EX, 22, 8, 2); eq(r.rel, ['34006KT', '3000', 'FEW020', '9999']);
});
t('BECMG の終わり 06Z ちょうど（BUFFER 0）で TEMPO はまだ：変化前と後の両方', () => { eq(marks(EX, 22, 6, 0).rel, ['36008KT', '9999', 'FEW020', '10006KT', '3000']); });
const TR = 'TAF RJTT 211105Z 2112/2218 36008KT 9999 FEW020 BECMG 2203/2206 10006KT 3000 TEMPO 2204/2205 34006KT';
t('BECMG 変化中に TEMPO がその項目で優先：風は TEMPO だけ（変化前 36008KT も変化後 10006KT も付けない）', () => { eq(marks(TR, 22, 4, 0).rel, ['34006KT', '9999', '3000', 'FEW020']); });
t('BUFFER 0 で BECMG の変化中（04Z）：変わる前と後の両方', () => { eq(marks(EX, 22, 4, 0).rel, ['36008KT', '9999', 'FEW020', '10006KT', '3000']); });
t('BUFFER 0 で BECMG の始まり 03Z（端）も変化中', () => { eq(marks(EX, 22, 3, 0).rel, ['36008KT', '9999', 'FEW020', '10006KT', '3000']); });
t('BECMG より前（02Z）：基本の予報', () => { eq(marks(EX, 22, 2, 0).rel, ['36008KT', '9999', 'FEW020']); });
t('TEMPO の後（10Z）：BECMG 後の値と基本の雲', () => { eq(marks(EX, 22, 10, 0).rel, ['10006KT', '3000', 'FEW020']); });
t('赤（IFR）と変化群の色はそのまま', () => { const a = H(22, 8); const o = W.tafLinesWithWindow(EX, { startEpoch: a, endEpoch: a, anchorEpoch: a }, 'RJTT'); assert.ok(o.includes('<span class="hl-ifr">3000</span>')); assert.ok(o.includes('taf-token-tempo')); assert.ok(o.includes('taf-token-becmg')); });

const T2 = 'TAF RJTT 211105Z 2112/2218 36008KT 9999 FEW020 TEMPO 2206/2207 3000 BR TEMPO 2209/2210 4000 SHRA';
t('同じ項目を持つ TEMPO が2つ時間帯に重なる：両方', () => { const r = marks(T2, 22, 8, 2); assert.ok(r.rel.includes('3000') && r.rel.includes('BR') && r.rel.includes('4000') && r.rel.includes('SHRA')); });
t('TEMPO が1つだけ重なる', () => { const r = marks(T2, 22, 6, 0); assert.ok(r.rel.includes('3000') && !r.rel.includes('4000')); });
const B2 = 'TAF RJTT 211105Z 2112/2218 36008KT 9999 FEW020 BECMG 2202/2203 8000 BECMG 2206/2207 5000';
t('BECMG が2つ：1つ目の後〜2つ目の変化中にかかる時間帯なら両方の視程？ 2つ目の変化中は前（8000）と後（5000）', () => { eq(marks(B2, 22, 6, 0).rel.filter((x) => /^\d{4}$/.test(x)), ['8000', '5000']); });

const FM = 'TAF RJTT 211105Z 2112/2218 36008KT 9999 FEW020 FM220600 18010KT 5000 BR BKN015 TEMPO 2208/2210 3000';
t('FM の後：FM が基本の予報', () => { eq(marks(FM, 22, 7, 0).rel, ['18010KT', '5000', 'BR', 'BKN015']); });
t('FM の前：元の基本の予報', () => { eq(marks(FM, 22, 5, 0).rel, ['36008KT', '9999', 'FEW020']); });
t('FM の時刻ちょうど：FM だけ', () => { eq(marks(FM, 22, 6, 0).rel, ['18010KT', '5000', 'BR', 'BKN015']); });
t('FM の後の TEMPO が優先', () => { eq(marks(FM, 22, 9, 0).rel, ['18010KT', '3000', 'BR', 'BKN015']); });
t('FM をまたぐ時間帯（BUFFER 2, 06Z）：FM 前後の両方が時間帯の中で有効', () => { const r = marks(FM, 22, 6, 2); assert.ok(r.rel.includes('36008KT') && r.rel.includes('18010KT')); });
t('FM の時刻の色（FM は緑、時刻は普通）はそのまま', () => { const o = marks(FM, 22, 7, 0).out; assert.ok(/<span class="taf-token-fm">FM<\/span>220600/.test(o), o); });

const PR = 'TAF RJTT 211105Z 2112/2218 36008KT 9999 FEW020 PROB30 2207/2209 2000 BR TEMPO 2210/2212 4000 PROB40 TEMPO 2213/2215 1000 FG';
t('PROB30：別の色で付け、通常の印は優先どおり', () => { const r = marks(PR, 22, 8, 0); eq(r.prob, ['2000', 'BR']); eq(r.rel, ['36008KT', '9999', 'FEW020']); });
t('PROB40 TEMPO：別の色', () => { const r = marks(PR, 22, 14, 0); eq(r.prob, ['1000', 'FG']); });
t('PROB が時間帯に重ならない：付けない', () => { const r = marks(PR, 22, 11, 0); eq(r.prob, []); eq(r.rel, ['36008KT', '4000', 'FEW020']); });
t('PROB の端が時間帯の端に触れるだけでも付ける', () => { eq(marks(PR, 22, 9, 0).prob, ['2000', 'BR']); });

const CV = 'TAF RJTT 211105Z 2112/2218 36008KT CAVOK BECMG 2203/2206 3000 BR BKN010 TEMPO 2207/2209 NSW NSC';
t('CAVOK は視程・天気・雲', () => { eq(marks(CV, 22, 2, 0).rel, ['36008KT', 'CAVOK']); });
t('CAVOK から BECMG の変化中', () => { eq(marks(CV, 22, 5, 0).rel, ['36008KT', 'CAVOK', '3000', 'BR', 'BKN010']); });
t('NSW は天気、NSC は雲（TEMPO）', () => { eq(marks(CV, 22, 8, 0).rel, ['36008KT', '3000', 'NSW', 'NSC']); });

const MC = 'TAF RJTT 211105Z 2112/2218 36008KT 9999 FEW010 BKN030 TEMPO 2207/2209 BKN008';
t('雲が複数層：TEMPO の BKN008 だけ', () => { eq(marks(MC, 22, 8, 0).rel, ['36008KT', '9999', 'BKN008']); });
t('雲が複数層：基本の全層をまとめて', () => { eq(marks(MC, 22, 5, 0).rel, ['36008KT', '9999', 'FEW010', 'BKN030']); });

const EP = 'TAF RJTT 211105Z 2112/2218 36008KT 9999 FEW020 TEMPO 2207/2209 34006KT';
t('端：TEMPO の終わり 09Z ちょうどでも TEMPO', () => { eq(marks(EP, 22, 9, 0).rel, ['9999', 'FEW020', '34006KT']); });
t('端：TEMPO の始まり 07Z ちょうどでも TEMPO', () => { eq(marks(EP, 22, 7, 0).rel, ['9999', 'FEW020', '34006KT']); });
t('TEMPO の後', () => { eq(marks(EP, 22, 10, 0).rel, ['36008KT', '9999', 'FEW020']); });
t('BUFFER 0 は幅 0', () => { eq(marks(EP, 22, 9, 0).rel, marks(EP, 22, 9, 0).rel); });

t('時間帯が無いときは印なし', () => { const o = W.tafLinesWithWindow(EX, null, 'RJTT'); assert.ok(!/taf-el-/.test(o) && !/taf-line-relevant/.test(o)); });
t('変化群の無い TAF でも基本の要素に印', () => { const o = W.tafLinesWithWindow('TAF RJTT 211105Z 2112/2218 36008KT 3000 BR FEW020', { startEpoch: H(22, 8), endEpoch: H(22, 8), anchorEpoch: H(22, 8) }, 'RJTT'); assert.ok(/taf-el-relevant">36008KT/.test(o) && /hl-ifr/.test(o), o); });
console.log(`test_taf_elements OK (${n})`);
