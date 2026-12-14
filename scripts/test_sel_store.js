// node scripts/test_sel_store.js — 選択の保存の 12 時間期限（js/sel-store.js）
const assert = require('assert');
const store = {};
global.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const S = require('../js/sel-store.js');
const H = 3600000, t0 = 1_800_000_000_000;
// 旧版の時刻なし保存 → いま保存した扱い、12時間以内は読める、12時間後は期限切れ
store['fb.wind'] = JSON.stringify({ type: 'ceo', phase: 'LDG' });
assert.deepStrictEqual(S.get('fb.wind', t0), { type: 'ceo', phase: 'LDG' });
assert.strictEqual(JSON.parse(store['fb.wind']).t, t0);
assert.deepStrictEqual(S.get('fb.wind', t0 + 11.9 * H), { type: 'ceo', phase: 'LDG' });
assert.strictEqual(S.get('fb.wind', t0 + 12 * H + 1), undefined);
// 同じ値の書き直しでは時刻が延びない
S.set('fb.tab', 'wx', t0); S.set('fb.tab', 'wx', t0 + 5 * H);
assert.strictEqual(JSON.parse(store['fb.tab']).t, t0);
assert.strictEqual(S.get('fb.tab', t0 + 11 * H), 'wx');
// 値を変えたら、そのときから 12 時間
S.set('fb.tab', 'duty', t0 + 11 * H);
assert.strictEqual(S.get('fb.tab', t0 + 22 * H), 'duty');
assert.strictEqual(S.get('fb.tab', t0 + 23 * H + 1), undefined);
// 期限切れの後に同じ値を保存 → 新しい保存
S.set('fb.tab', 'duty', t0 + 30 * H);
assert.strictEqual(S.get('fb.tab', t0 + 31 * H), 'duty');
// JSON でない文字列（fb.manualSub）
store['fb.manualSub'] = 'fpc';
assert.strictEqual(S.get('fb.manualSub', t0), 'fpc');
// 無い
assert.strictEqual(S.get('fb.altWin', t0), undefined);
// anyExpired
assert.strictEqual(S.anyExpired(t0 + 44 * H), true);
// 対象外のキーは has=false
assert.strictEqual(S.has('fb.duty'), false); assert.strictEqual(S.has('fb.theme'), true); assert.strictEqual(S.has('fb.wind'), true);
console.log('test_sel_store: OK');

// ---- v1.9.123 テーマと PA
for (const k of Object.keys(store)) delete store[k];
const t1 = 1_800_000_000_000;
// テーマ：旧版の時刻なし "dark" → いまから 12 時間、その後は undefined（＝AUTO）
store['fb.theme'] = '"dark"';
assert.strictEqual(S.get('fb.theme', t1), 'dark');
assert.strictEqual(S.get('fb.theme', t1 + 11 * H), 'dark');
assert.strictEqual(S.get('fb.theme', t1 + 12 * H + 1), undefined);
assert.strictEqual(S.has('fb.theme'), true);
// PA：選択と入力
const pa0 = { dep: 'delayed', arr: 'delayed', depReason: 'deice', arrReason: 'atc', enReasonFrom: 'arr', lang: 'en', scene: 'cruise', greet: 'evening', arrStyle: 'near', fujiMode: 'soon', fast: false,
  parts: { greeting: false }, open: { input: true, parts: true }, airline: 'スターフライヤー', fo: 'Ohashi', dest: 'Fukuoka', alt: '39000', pos1: '富士山', arrH: '12', arrM: '30', lateMin: '20', fujiMin: '5', wxIcao: 'RJTT', wxGust: 'yes', wxDir: 'west', wxMph: '14', wxC: '12', wxShift: 'east' };
S.paSave(pa0, t1);
assert.strictEqual(JSON.parse(store['fb.paSelT']), t1);
// 文章の入力だけでは時刻が延びない
S.paSave({ ...pa0, fo: 'Suzuki' }, t1 + 6 * H);
assert.strictEqual(JSON.parse(store['fb.paSelT']), t1);
// 11 時間後は選択も残る
let r = S.paLoad(t1 + 11 * H);
assert.strictEqual(r.lang, 'en'); assert.strictEqual(r.dep, 'delayed');
// 12 時間後は選択が消え、入力だけ残る
r = S.paLoad(t1 + 12 * H + 1);
assert.strictEqual(r.lang, undefined); assert.strictEqual(r.dep, undefined); assert.strictEqual(r.parts, undefined); assert.strictEqual(r.open, undefined);
assert.strictEqual(r.fo, 'Suzuki'); assert.strictEqual(r.dest, 'Fukuoka'); assert.strictEqual(r.pos1, '富士山'); assert.strictEqual(r.lateMin, '20'); assert.strictEqual(r.alt, '39000'); assert.strictEqual(r.fujiMin, '5'); assert.strictEqual(r.arrStyle, undefined); assert.strictEqual(r.fujiMode, undefined);
// v1.9.127 目的地の天気：空港・ガストは選択（期限あり）、風向・風速・気温・変化後の風向は入力（残る）
assert.strictEqual(r.wxIcao, undefined); assert.strictEqual(r.wxGust, undefined); assert.strictEqual(r.wxDir, 'west'); assert.strictEqual(r.wxMph, '14'); assert.strictEqual(r.wxC, '12'); assert.strictEqual(r.wxShift, 'east');
// 選択を変えたら、そのときから 12 時間
S.paSave({ ...JSON.parse(store['fb.pa']), lang: 'en' }, t1 + 13 * H);
assert.strictEqual(JSON.parse(store['fb.paSelT']), t1 + 13 * H);
assert.strictEqual(S.paLoad(t1 + 20 * H).lang, 'en');
// 開いたまま期限切れ：purgeExpired が PA の選択を片付ける
assert.strictEqual(S.purgeExpired(t1 + 26 * H) >= 1, true);
assert.strictEqual(JSON.parse(store['fb.pa']).lang, undefined);
assert.strictEqual(JSON.parse(store['fb.pa']).fo, 'Suzuki');
assert.strictEqual(S.purgeExpired(t1 + 26 * H), 0);   // 2回目は何もしない（読み込み直しの繰り返しを防ぐ）
// 旧版の時刻なし PA
for (const k of Object.keys(store)) delete store[k];
store['fb.pa'] = JSON.stringify(pa0);
assert.strictEqual(S.paLoad(t1).lang, 'en');
assert.strictEqual(S.paLoad(t1 + 12 * H + 1).lang, undefined);
console.log('test_sel_store (theme/PA): OK');
