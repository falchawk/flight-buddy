// ALT TREND の描画テスト（node scripts/test_alttrend.js）。DOM は最小のスタブ。
// FL 行のタップで便名の一覧が開くこと、閉じること、古いパック（明細なし）でも壊れないこと、便名がエスケープされること
const assert = require('assert');
const store = {};
global.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
let root;
const mkRoot = () => ({ className: '', innerHTML: '', rows: [], chips: [], appendChild() {},
  querySelectorAll(sel) {
    if (sel === '.at-row.tap') { if (this._for === this.innerHTML) return this.rows; this._for = this.innerHTML; this.rows = [...this.innerHTML.matchAll(/<div class="at-row[^"]*"[^>]*data-k="([^"]+)"/g)].map((m) => ({ dataset: { k: m[1] } })); return this.rows; }
    return [];
  } });
global.document = { createElement: () => (root = mkRoot()) };
global.window = global;
require('../js/alttrend.js');
const t0 = Date.UTC(2026, 11, 5, 2, 42) / 1000;   // 11:42 JST
const ac = (list) => list.reduce((m, x) => { (m[x[5]] = m[x[5]] || []).push(x.slice(0, 5)); return m; }, {});
const data = (withAc) => {
  const list = [['ANA241', 'RJTT', 'RJFF', t0, t0 + 1800, '340'], ['SFJ<b>7', 'RJTT', 'RJFF', t0 + 60, t0 + 2400, '340'], ['JAL7', 'RJAA', 'RJFF', t0, t0 + 900, '360']];
  const s = { flights: 3, fl: { 340: 2, 360: 1 } };
  if (withAc) s.ac = ac(list);
  const empty = { flights: 0, fl: {} };
  return { generatedAt: '2026-12-05T03:30:00Z', windows: { '1h': { hours: 1, start: '2026-12-05T02:30:00Z', end: '2026-12-05T03:30:00Z', snapshots: 12, expectedSnapshots: 12, coveredMinutes: 60,
    corridors: { 'kanto-kyushu': { WB: s, EB: empty }, 'kanto-kinki': { WB: empty, EB: empty }, 'japan-sea': { WB: empty, EB: empty } }, otherCruiseFlights: 0 } } };
};
// 1) 新しいパック：最初は閉じている
global.FBAltTrend.render({ innerHTML: '', appendChild() {} }, data(true));
let r = root;
assert.deepStrictEqual(r.querySelectorAll('.at-row.tap').map((x) => x.dataset.k), ['kanto-kyushu|WB|360', 'kanto-kyushu|WB|340']);
assert.ok(!/class="at-ac"/.test(r.innerHTML));
assert.ok(/aria-expanded="false"/.test(r.innerHTML) && /role="button" tabindex="0"/.test(r.innerHTML));
// 2) FL340 をタップ → 2便が出る（便名・区間・JST の時刻）。FL360 は閉じたまま。便名は HTML エスケープされる
const row340 = r.rows.find((x) => x.dataset.k.endsWith('|340'));
row340.onclick();
r = root;
assert.ok(/aria-expanded="true"/.test(r.innerHTML));
const html = r.innerHTML;
assert.strictEqual((html.match(/class="at-ac"/g) || []).length, 1);
assert.ok(html.includes('<b>ANA241</b>') && html.includes('<b>SFJ&lt;b&gt;7</b>') && !html.includes('SFJ<b>7'));
assert.ok(html.includes('RJTT-RJFF') && html.includes('11:42-12:12') && html.includes('11:43-12:22'));
assert.ok(!html.includes('JAL7'));
// 3) もう一度タップで閉じる
r.rows.find((x) => x.dataset.k.endsWith('|340')).onclick();
assert.ok(!/class="at-ac"/.test(root.innerHTML));
// 4) 明細のない古いパックでも描画でき、タップ対象は出ない
global.FBAltTrend.render({ innerHTML: '', appendChild() {} }, data(false));
assert.ok(/FL340/.test(root.innerHTML) && !/at-row[^"]* tap/.test(root.innerHTML) && !/data-k=/.test(root.innerHTML));
console.log('alttrend.js tests OK');
