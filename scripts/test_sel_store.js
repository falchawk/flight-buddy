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
assert.strictEqual(S.has('fb.duty'), false); assert.strictEqual(S.has('fb.theme'), false); assert.strictEqual(S.has('fb.wind'), true);
console.log('test_sel_store: OK');
