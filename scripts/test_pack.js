#!/usr/bin/env node
// パック保存の進行表示間引きと、先読みと同時でもメインスレッドを譲るヘルパー
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const code = fs.readFileSync(path.join(__dirname, '../js/pack.js'), 'utf8');
const ls = new Map();
const sandbox = {
  module: { exports: {} },
  exports: {},
  window: {},
  location: { href: 'https://example.test/flight-buddy/' },
  localStorage: {
    getItem: (k) => (ls.has(k) ? ls.get(k) : null),
    setItem: (k, v) => { ls.set(k, String(v)); },
    removeItem: (k) => { ls.delete(k); },
  },
  caches: { open: async () => ({}), keys: async () => [], delete: async () => {}, has: async () => false },
  crypto: { subtle: null },
  fetch: async () => { throw new Error('no network in test'); },
  URL, Response, Request, Headers, AbortController, Date, Math, JSON, Number, Boolean, String, Array, Object, RegExp, Error,
  parseInt, isNaN, parseFloat, Infinity, NaN,
  setTimeout, clearTimeout, setInterval, clearInterval, console, Uint8Array, Promise,
};
sandbox.globalThis = sandbox;
sandbox.window = sandbox.window;
vm.runInNewContext(code, sandbox);
const P = sandbox.window.FBPack;
assert.ok(P, 'FBPack exported');
assert.strictEqual(P.PROGRESS_MS, 100);

(async () => {
const calls = [];
const t = P._throttleProgress((a, b) => { calls.push([a, b]); }, 40);
t(1, 10);
t(2, 10);
t(3, 10);
assert.deepStrictEqual(calls, [[1, 10]], 'first call goes through immediately');
await new Promise((r) => setTimeout(r, 60));
assert.deepStrictEqual(calls, [[1, 10], [3, 10]], 'later calls are coalesced to the last pending args');
t(4, 10);
t(5, 10);
t.flush();
assert.deepStrictEqual(calls, [[1, 10], [3, 10], [5, 10]], 'flush emits the last pending progress');

const none = P._throttleProgress(null, 40);
none(1);
none.flush();

const y0 = Date.now();
await P._yieldToMain();
assert.ok(Date.now() - y0 >= 0);

assert.ok(code.includes('yieldToMain'), 'download loop must yield to the main thread');
assert.ok(code.includes('throttleProgress'), 'progress UI must be throttled');

// checkRemote：正常系、そして「ヘッダは届いたが本文が止まった」時も時間切れで失敗する（取得が終わらず SYNC が無視され続けるのを防ぐ）
{
  sandbox.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ packId: 'X' }) });
  assert.deepStrictEqual(await P.checkRemote(), { packId: 'X' });
  const realST = sandbox.setTimeout;
  sandbox.setTimeout = (fn, ms) => realST(fn, ms >= 10000 ? 20 : ms); // 10 秒の時間切れを 20ms に縮める
  sandbox.fetch = async (url, o) => ({ ok: true, status: 200, headers: { get: () => null },
    json: () => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) });
  await assert.rejects(() => P.checkRemote(), (e) => e.name === 'AbortError');
  sandbox.setTimeout = realST;
  sandbox.fetch = async () => ({ ok: false, status: 503, headers: { get: () => null }, json: async () => ({}) });
  await assert.rejects(() => P.checkRemote(), /manifest HTTP 503/);
}

// アプリから外した空港（METAR が取れない国内15＋海外4）：config と同じ一覧で、保存済みの選択から外れ、他の空港は残る
{
  const fs = require('fs'), path = require('path');
  const root = path.join(__dirname, '..');
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'pack_config.json'), 'utf8'));
  assert.deepStrictEqual([...P.REMOVED_AIRPORTS].sort(), [...cfg.exclude_airports].sort(), 'js/pack.js と config/pack_config.json の除外空港が同じ');
  assert.strictEqual(P.REMOVED_AIRPORTS.length, 19);
  assert.deepStrictEqual(P.dropRemovedAirports(['RJTT', 'RJTD', 'RORA', 'VYNT', 'RJFF', 'RJTH', 'LFBF']), ['RJTT', 'RJFF', 'RJTH']);
  assert.deepStrictEqual(P.dropRemovedAirports([]), []);
  const fa = JSON.parse(fs.readFileSync(path.join(root, 'config', 'foreign_airports.json'), 'utf8')).airports;
  const tz = fs.readFileSync(path.join(root, 'js', 'airport-tz.js'), 'utf8');
  const apd = fs.readFileSync(path.join(root, 'js', 'airports-data.js'), 'utf8');
  for (const i of P.REMOVED_AIRPORTS) {
    assert.ok(!(i in fa), `${i} は海外空港リストに無い`);
    assert.ok(!new RegExp(`\\b${i}\\b`).test(tz), `${i} は airport-tz.js に無い`);
    assert.ok(!apd.includes(`"icao": "${i}"`), `${i} は airports-data.js に無い`);
  }
  assert.ok(apd.includes('"icao": "ROKJ"'), '久米島は ROKJ（RODE は伊江島の補助飛行場で別の空港）');
  const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  assert.ok(app.includes('dropRemovedAirports'), '起動時に保存済みの空港選択から外す');
}

console.log('OK test_pack.js');
})().catch((e) => { console.error(e); process.exit(1); });
