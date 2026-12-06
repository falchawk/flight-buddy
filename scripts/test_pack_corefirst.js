#!/usr/bin/env node
// コア先行パック（v1.9.83〜）：コアがそろった時点で登録・表示でき、図の画像は後から届く／途中で切れても古いコマが残る
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const code = fs.readFileSync(path.join(__dirname, '../js/pack.js'), 'utf8');

function makeEnv() {
  const ls = new Map();
  const stores = new Map();
  const mkCache = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      match: async (u) => { const e = m.get(u); return e ? new Response(e.buf, { headers: e.headers }) : undefined; },
      put: async (u, res) => { m.set(u, { buf: Buffer.from(await res.arrayBuffer()), headers: [...res.headers.entries()] }); },
      keys: async () => [...m.keys()].map((url) => ({ url })),
      delete: async (r) => m.delete(typeof r === 'string' ? r : r.url),
    };
  };
  const site = new Map();           // URL → Buffer
  const env = { net: { up: true, failAfter: Infinity, log: [] } };
  const fetchFn = async (url, o) => {
    const u = String(url).split('?')[0];
    env.net.log.push(u);
    if (!env.net.up || env.net.failAfter-- <= 0) throw new TypeError('network down');
    if (o && o.signal && o.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    await new Promise((r) => setTimeout(r, 1));
    const b = site.get(u);
    if (!b) return new Response('nf', { status: 404 });
    return new Response(b, { status: 200 });
  };
  const sandbox = {
    window: {}, location: { href: 'https://example.test/fb/' },
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => { ls.set(k, String(v)); }, removeItem: (k) => { ls.delete(k); } },
    caches: { open: async (n) => mkCache(n), keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n), has: async (n) => stores.has(n) },
    crypto: { subtle: null }, fetch: fetchFn,
    URL, Response, Request, Headers, AbortController, Date, Math, JSON, Number, Boolean, String, Array, Object, RegExp, Error, TypeError, Map, Set,
    parseInt, isNaN, parseFloat, Infinity, NaN, setTimeout, clearTimeout, setInterval, clearInterval, console, Uint8Array, Promise,
    document: undefined,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  return Object.assign(env, { P: sandbox.window.FBPack, ls, stores, site });
}

// 合成パック：図 2 種（各 2 コマ）＋空港 RJTT の時系列（2 コマ）＋コアの blob 1 つ
function addPack(env, id, gen) {
  const base = `data/packs/${id}/`;
  const put = (rel, obj) => { const b = Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)); env.site.set(`https://example.test/fb/${rel}`, b); return b.length; };
  const blob = (n) => { put(`data/blobs/${n}.webp`, `img-${n}`); return { file: `data/blobs/${n}.webp`, bytes: `img-${n}`.length }; };
  const fr = (n) => ({ time: `T${n}`, images: [blob(n)] });
  const charts = { categories: [{ id: 'c1', items: [
    { id: 'i1', product: { variants: [
      { id: 'v1', frames: [fr(`${gen}a1`), fr(`${gen}a2`)], defaultFrame: 1 },
      { id: 'v2', frames: [fr(`${gen}b1`), fr(`${gen}b2`)], defaultFrame: 1 }] } },
    { id: 'apseries', product: { variants: [] } }] }] };
  const series = { id: 'RJTT', frames: [fr(`${gen}s1`), fr(`${gen}s2`)] };
  const core = blob(`${gen}core`);
  const files = [{ path: 'wx.json', bytes: put(`${base}wx.json`, { gen }), type: 'application/json' },
    { path: 'charts.json', bytes: put(`${base}charts.json`, charts), type: 'application/json' }];
  const ap = { path: 'ap/RJTT.json', bytes: put(`${base}ap/RJTT.json`, { series, ground: { ok: false } }), type: 'application/json' };
  const imgs = [];
  for (const c of charts.categories) for (const it of c.items) for (const v of it.product.variants) for (const f of v.frames) imgs.push(f.images[0]);
  const m = { packId: id, generatedAt: gen, base, files, sections: { charts: 'charts.json' }, airportFiles: { RJTT: { ...ap, blobs: series.frames.map((f) => f.images[0]) } },
    blobs: [core, ...imgs.filter((b) => !/s\d\.webp$/.test(b.file))], sharedBytes: 1 };
  put(`${base}manifest.json`, m);
  return m;
}

(async () => {
  const E = makeEnv();
  const P = E.P;
  const sel = ['RJTT'];
  const blobKeys = async () => (await (await E.stores.get('fb-blobs') ? { keys: async () => [...E.stores.get('fb-blobs').keys()] } : { keys: async () => [] }).keys());
  const v1 = () => JSON.parse(E.ls.get('fb.packs.v1') || '[]').map((p) => p.packId);
  const v2 = () => JSON.parse(E.ls.get('fb.packs.v2') || '[]').map((p) => p.packId);

  // --- 1) コア先行：図の画像を1枚も取らずに新しいパックが登録・表示できる（旧版のアプリからは見えない v2 キー）
  const m1 = addPack(E, 'P1', 'g1');
  E.net.log.length = 0;
  const r1 = await P.downloadCore(m1, null, sel);
  assert.strictEqual(r1.complete, false);
  assert.ok(!E.net.log.some((u) => /\/data\/blobs\/g1[abs]/.test(u)), 'コアの段階では図の画像を取らない');
  assert.ok(E.net.log.some((u) => /g1core/.test(u)), 'コアの blob は取る');
  assert.deepStrictEqual(v1(), [], '未完了のパックは旧キー fb.packs.v1 に入れない');
  assert.deepStrictEqual(v2(), ['P1']);
  assert.strictEqual(P.list()[0].complete, false);
  let ver = await P.verify('P1', sel);
  assert.ok(ver.coreOk && !ver.ok, 'コアは OK・全体は未完');
  let L = await P.load('P1', sel);
  assert.ok(L && L.imageState && !L.imageState.complete);
  const vs = L.charts.categories[0].items[0].product.variants;
  assert.strictEqual(vs[0].imgState, 'loading');
  assert.deepStrictEqual(vs[0].frames, [], '1コマも来ていない図は空（空白ではなく「取得中」の印を出す）');
  const ser = L.charts.categories[0].items[1].product.variants;
  assert.strictEqual(ser.length, 1, '空港の時系列は空港別ファイル（コア）から来る');
  assert.strictEqual(ser[0].imgState, 'loading');

  // --- 2) 図の画像が届く → 図ごとに表示が増え、全部そろうと完了（旧キーへ移る）
  let changes = 0;
  const j = P.downloadImages(m1, sel, { onChange: () => { changes++; } });
  const r = await j.promise;
  assert.strictEqual(r.complete, true);
  assert.ok(changes >= 1, 'onChange が呼ばれる');
  assert.deepStrictEqual(v1(), ['P1']);
  assert.deepStrictEqual(v2(), []);
  L = await P.load('P1', sel);
  assert.ok(L.imageState.complete);
  assert.strictEqual(L.charts.categories[0].items[0].product.variants[0].frames.length, 2);
  assert.ok((await P.verify('P1', sel)).ok);

  // --- 3) 新しいパック P2：コアだけで登録 → 図の画像が届くまで P1 の古いコマを出す（空白にしない）
  const m2 = addPack(E, 'P2', 'g2');
  const r2 = await P.downloadCore(m2, null, sel);
  assert.strictEqual(r2.complete, false);
  assert.deepStrictEqual(v1(), ['P1']);
  assert.deepStrictEqual(v2(), ['P2']);
  L = await P.load('P2', sel);
  let v = L.charts.categories[0].items[0].product.variants[0];
  assert.strictEqual(v.imgState, 'stale', '新しい図が未着の間は古いコマ');
  assert.strictEqual(v.frames.length, 2);
  assert.ok(v.frames[0].images[0].file.includes('g1a1'), '前のパックのコマ');
  assert.strictEqual(L.charts.categories[0].items[1].product.variants[0].imgState, 'stale', '空港の時系列も古いコマ');
  assert.ok(!L.imageState.complete && L.imageState.stale === 3 && L.imageState.loading === 0);
  assert.ok(await L.imageUrl(v.frames[0].images[0].file) !== undefined);

  // --- 4) 途中で回線が切れる：古いコマは残り、取れた分は端末に残る
  E.net.failAfter = 3;
  const j2 = P.downloadImages(m2, sel, {});
  await assert.rejects(j2.promise, /図の画像の保存に失敗/);
  E.net.failAfter = Infinity;
  L = await P.load('P2', sel);
  assert.ok(!L.imageState.complete);
  for (const it of L.charts.categories[0].items) for (const vv of it.product.variants) assert.ok(vv.frames.length > 0, `${vv.id} が空白にならない`);
  assert.ok((await blobKeys()).some((k) => k.includes('g1a1')), '古いパックの画像は消さない');
  assert.deepStrictEqual(v1(), ['P1']);
  const have2 = (await blobKeys()).filter((k) => /g2[abs]\d/.test(k)).length;
  assert.ok(have2 >= 1 && have2 < 6, `一部だけ届いている (${have2})`);

  // オフラインで開き直しても同じ
  E.net.up = false;
  L = await P.load('P2', sel);
  for (const it of L.charts.categories[0].items) for (const vv of it.product.variants) assert.ok(vv.frames.length > 0);
  E.net.up = true;

  // --- 5) 続きから再開：届いている分は取り直さない。全部そろうと古いコマが新しいコマに切り替わる
  E.net.log.length = 0;
  const r3 = await P.downloadImages(m2, sel, {}).promise;
  assert.strictEqual(r3.complete, true);
  const refetched = E.net.log.filter((u) => /g2[abs]\d/.test(u)).length;
  assert.strictEqual(refetched, 6 - have2, '再開は足りない分だけ');
  L = await P.load('P2', sel);
  v = L.charts.categories[0].items[0].product.variants[0];
  assert.ok(!v.imgState && v.frames[0].images[0].file.includes('g2a1'));
  assert.deepStrictEqual(v1(), ['P2', 'P1'], '完了パックは最新＋1つ前');

  // --- 6) 取得中に更に新しいパック P3 が来た：P2 は完了済みなので P1 が落ちる。P3 が未完のうちは P2 が古いコマの出どころ
  const m3 = addPack(E, 'P3', 'g3');
  await P.downloadCore(m3, null, sel);
  assert.deepStrictEqual(v1(), ['P2']);
  assert.deepStrictEqual(v2(), ['P3']);
  assert.ok(!(await blobKeys()).some((k) => k.includes('g1a1')), 'P1 だけの画像は掃除される');
  L = await P.load('P3', sel);
  assert.ok(L.charts.categories[0].items[0].product.variants[0].frames[0].images[0].file.includes('g2a1'));
  // P4 が来て P3 が未完のまま落ちる（P2 が最後の完了パック）
  const m4 = addPack(E, 'P4', 'g4');
  await P.downloadCore(m4, null, sel);
  assert.deepStrictEqual([...v1(), ...v2()].sort(), ['P2', 'P4']);

  // --- 7) 新しいパックの取得で、先に走っている図の画像取得が終わって掃除が走っても、コアの blob を巻き込まない（pin）
  assert.ok((await P.verify('P4', sel)).coreOk);

  // --- 8) resolveChartImages：全コマそろった図はそのまま（同一参照）
  const raw = { categories: [{ id: 'c', items: [{ id: 'i', product: { variants: [{ id: 'a', frames: [{ images: [{ file: 'data/blobs/x.webp' }] }] }] } }] }] };
  const res = P._resolveChartImages(raw, null, () => true);
  assert.strictEqual(res.charts.categories[0].items[0], raw.categories[0].items[0]);
  assert.strictEqual(res.sig, '');
  const res2 = P._resolveChartImages(raw, null, () => false);
  assert.strictEqual(res2.stats.loading, 1);
  assert.strictEqual(raw.categories[0].items[0].product.variants[0].frames.length, 1, '元のデータは書き換えない');

  // --- 9) 旧版の読み方：fb.packs.v1 は完了パックだけ・形式は従来どおり
  for (const p of JSON.parse(E.ls.get('fb.packs.v1'))) assert.ok(!('complete' in p) && p.packId && p.base);

  console.log('OK test_pack_corefirst.js');
})().catch((e) => { console.error(e); process.exit(1); });
