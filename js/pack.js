// パックの取得・端末保存（Cache Storage）・読み出し。
// - data/latest/manifest.json をネットから確認（失敗したら保存済みパックを使う）
// - 新しいパックなら JSON 類を Cache "fb-pack-<id>" に、図の画像（data/blobs/<sha256>.<ext>）を共有 Cache "fb-blobs" に保存。
//   画像は内容アドレスなので、前のパックと同じ画像は再ダウンロードしない（差分だけ）。sha256 で検証する
// - v1.9.83〜：2段階で保存する（コア先行）。
//   1) コア＝JSON（wx・notam・brief・flights・atis・airports…）と選んだ空港の空港別ファイル・図以外の blob（BRIEF の画像・地上図の地図データ）。
//      これがそろった時点で新しいパックを登録して表示する（ここまで数秒）。
//   2) 図の画像は裏で続きを取る。図（種類×コマ）ごとに、全コマがそろったものから新しいコマに切り替わる。
//      それまでの図は、最後に全部そろっていたパックの古いコマをそのまま出す（空白にしない・オフラインでも同じ）。
//      取得中・古いコマの図には load() が imgState（'loading' / 'stale'）を付け、画面が印を出す。
//   図の画像が全部そろったパックだけ「完了」。完了していないパックは別キー（fb.packs.v2）に入れ、旧版のアプリからは見えない
// - 完了パックは最新と1つ前（KEEP=2件）を保持。どちらからも参照されない画像は削除
// - v1.7〜：パックは「共有ファイル（図など）」＋「空港別ファイル（ap/<ICAO>.json と飛行場時系列の画像）」。
//   端末は SETTINGS で選んだ空港の分だけダウンロードする（選択を増やすと、オンライン時にその空港の分だけ追加で取る）
(function () {
  const BASE = new URL('./', location.href).href;
  const LS_KEY = 'fb.packs.v1';          // 完了したパック（旧版のアプリも読む。形式は変えない）
  const LS_PENDING = 'fb.packs.v2';      // コアだけ保存して図の画像を取得中のパック（complete:false）
  const KEEP = 2;
  const PARALLEL = 6;          // キャッシュの有無確認など（取得を伴わない処理）
  // パックは約1300ファイル（中央値 約40KB）の小さい画像が大半で、所要時間は「回線の速さ」より「往復待ち×件数÷同時数」で決まる。
  // GitHub Pages は HTTP/2 で多重化できるので同時取得を 16 に（6 → 16 で実測 25秒→約9秒、遅延100msの回線を想定）。
  const FETCH_PARALLEL = 16;
  const PROGRESS_MS = 100;
  const CHANGE_MS = 1500;       // 図の画像が届いた時の画面の描き直しの最短間隔
  const BLOBS = 'fb-blobs';
  // 旧「WX だけ更新」（v1.9.x まで）が端末に残した保存（別 Cache と localStorage）。機能を廃止したので、起動時に一度だけ消す
  const LEGACY_WXO = 'fb-wx-overlay', LEGACY_LS = ['fb.wxo.v1', 'fb.wxLast.v1'];
  const cacheName = (id) => `fb-pack-${id}`;
  const packUrl = (m, path) => new URL(`${m.base}${path}`, BASE).href;
  const siteUrl = (p) => new URL(p, BASE).href;

  const readKey = (k) => { try { const v = JSON.parse(localStorage.getItem(k)); return Array.isArray(v) ? v : []; } catch { return []; } };
  // 新しい順。complete が false のものは図の画像が取得中（付いていなければ完了）
  function list() {
    return readKey(LS_KEY).map((p) => ({ ...p, complete: true })).concat(readKey(LS_PENDING).map((p) => ({ ...p, complete: false })))
      .sort((a, b) => (a.packId < b.packId ? 1 : -1));
  }
  function saveList(l) {
    const done = l.filter((p) => p.complete !== false).map(({ complete, ...p }) => p);
    const pend = l.filter((p) => p.complete === false).map(({ complete, ...p }) => p);
    localStorage.setItem(LS_KEY, JSON.stringify(done));
    if (pend.length) localStorage.setItem(LS_PENDING, JSON.stringify(pend)); else localStorage.removeItem(LS_PENDING);
  }

  async function fetchWithTimeout(url, opts = {}, ms = 8000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
  }
  // 本文の受信が止まった時も時間切れにする（ヘッダだけ届いて本文が来ない場合に、取得が永久に終わらず以後の SYNC が無視されるのを防ぐ）
  async function fetchRead(url, opts, ms, read, outer) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    const onOuter = () => ctl.abort();
    if (outer) { if (outer.aborted) ctl.abort(); else outer.addEventListener('abort', onOuter); }
    try {
      const res = await fetch(url, { ...opts, signal: ctl.signal });
      return { res, body: res.ok ? await read(res) : null };
    } finally { clearTimeout(t); if (outer) outer.removeEventListener('abort', onOuter); }
  }
  async function sha256Hex(buf) {
    if (!crypto.subtle) return null;
    const h = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', json: 'application/json' };

  async function checkRemote() {
    const { res, body } = await fetchRead(new URL(`data/latest/manifest.json?ts=${Date.now()}`, BASE).href, { cache: 'no-store' }, 10000, (r) => (r.headers.get('X-FB-From-Cache') ? null : r.json()));
    if (res.headers.get('X-FB-From-Cache')) throw new Error('オフライン（最新を確認できません）');
    if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
    return body;
  }

  async function fetchVerified(url, expectSha, type, outer) {
    let lastErr = null;
    for (let i = 0; i < 3; i++) {
      if (outer && outer.aborted) throw Object.assign(new Error('中断'), { name: 'AbortError' });
      try {
        const { res, body: buf } = await fetchRead(url, { cache: 'reload' }, 30000, (r) => r.arrayBuffer(), outer);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (expectSha) {
          const h = await sha256Hex(buf);
          if (h && h !== expectSha) throw new Error('sha256不一致');
        }
        return new Response(buf, { headers: { 'Content-Type': type || res.headers.get('Content-Type') || 'application/octet-stream' } });
      } catch (e) { lastErr = e; if (outer && outer.aborted) throw e; await new Promise((r) => setTimeout(r, 800 * (i + 1))); }
    }
    throw lastErr;
  }

  async function pool(items, n, fn) {
    let i = 0;
    const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const k = i++; await fn(items[k], k); }
    });
    await Promise.all(workers);
  }
  // 保存の合間に描画・入力を通す。パック取得そのものは止めない。
  function yieldToMain() {
    if (typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function') return scheduler.yield();
    return new Promise((r) => setTimeout(r, 0));
  }
  function throttleProgress(fn, ms) {
    if (!fn) {
      const noop = () => {};
      noop.flush = () => {};
      return noop;
    }
    let last = 0, timer = null, pending = null;
    const flush = () => {
      timer = null;
      last = Date.now();
      if (pending) { const a = pending; pending = null; fn(...a); }
    };
    const wrapped = (...args) => {
      pending = args;
      const now = Date.now();
      if (now - last >= ms) {
        if (timer) { clearTimeout(timer); timer = null; }
        flush();
      } else if (!timer) {
        timer = setTimeout(flush, Math.max(0, ms - (now - last)));
      }
    };
    wrapped.flush = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (pending) flush();
    };
    return wrapped;
  }

  // 選んだ空港のうち、このパックに空港別ファイルがあるもの
  const apList = (manifest, selected) => (manifest.airportFiles ? (selected || []).filter((i) => manifest.airportFiles[i]) : []);
  // 端末がダウンロードする量（共有＋選んだ空港）
  function deviceBytes(manifest, selected) {
    if (!manifest.airportFiles) return manifest.totalBytes || 0;
    const af = manifest.airportFiles;
    return (manifest.sharedBytes || 0) + apList(manifest, selected).reduce((a, i) => a + af[i].bytes + (af[i].blobs || []).reduce((x, b) => x + b.bytes, 0), 0);
  }

  // ---------------------------------------------------------------- コアと図の画像
  const isBlobPath = (f) => typeof f === 'string' && f.startsWith('data/blobs/');
  // 図（charts.json）の全コマの画像。図の並び順・重複なし
  function chartFiles(charts) {
    const out = [], seen = new Set();
    for (const c of charts?.categories || []) for (const it of c.items || []) for (const v of it.product?.variants || []) for (const fr of v.frames || []) for (const im of fr.images || []) {
      if (im && isBlobPath(im.file) && !seen.has(im.file)) { seen.add(im.file); out.push(im.file); }
    }
    return out;
  }
  function seriesFiles(series) {
    const out = [];
    for (const fr of series?.frames || []) for (const im of fr.images || []) if (im && isBlobPath(im.file)) out.push(im.file);
    return out;
  }
  const readJson = async (cache, url) => { const r = await cache.match(url); return r ? r.json() : null; };
  const chartsPath = (m) => (m.sections && m.sections.charts) || 'charts.json';
  const clsCache = new Map();
  // このパックの blob を「コア」（図以外：BRIEF の画像・地上図の地図データなど）と「図の画像」に分ける。
  // charts.json と選んだ空港のファイルが保存済みであること。images は取得する順（空港の時系列 → 図の並び順）
  async function classify(m, cache, selected) {
    const aps = apList(m, selected);
    const key = `${m.packId}|${aps.join(',')}`;
    if (clsCache.has(key)) return clsCache.get(key);
    const sizeOf = new Map();
    for (const b of m.blobs || []) sizeOf.set(b.file, b);
    for (const i of aps) for (const b of m.airportFiles[i].blobs || []) sizeOf.set(b.file, b);
    const charts = await readJson(cache, packUrl(m, chartsPath(m)));
    const order = [];
    for (const i of aps) {
      const doc = await readJson(cache, packUrl(m, m.airportFiles[i].path));
      for (const f of seriesFiles(doc?.series)) order.push(f);
    }
    for (const f of chartFiles(charts)) order.push(f);
    const imgSet = new Set(order);
    const images = [], seen = new Set();
    for (const f of order) if (sizeOf.has(f) && !seen.has(f)) { seen.add(f); images.push(sizeOf.get(f)); }
    const core = [...sizeOf.values()].filter((b) => !imgSet.has(b.file));
    const res = { core, images };
    clsCache.set(key, res);
    return res;
  }

  // 取得中の blob は pruneBlobs で消さない（コアの取得中に、裏の図の画像取得が終わって掃除が走っても巻き込まない）
  const pinned = new Map();
  const pin = (id, blobs) => { pinned.set(id, new Set(blobs.map((b) => siteUrl(b.file)))); };
  const unpin = (id) => { pinned.delete(id); };
  let pinSeq = 0;

  // 保存するパックは、最新と「最後に図の画像まで完全にそろっていた1つ」。後者は、最新の図の画像が届くまでの古いコマの出どころ
  function keepPolicy(l) {
    const newest = l[0];
    const full = l.slice(1).find((p) => p.complete !== false);
    return [newest, full].filter(Boolean);
  }
  async function finishList(l) {
    l.sort((a, b) => (a.packId < b.packId ? 1 : -1));
    const keep = keepPolicy(l);
    saveList(keep);
    const names = await caches.keys();
    for (const n of names) if (n.startsWith('fb-pack-') && !keep.some((p) => cacheName(p.packId) === n)) await caches.delete(n);
    await pruneBlobs(keep);
    verified.clear();
    clsCache.clear();
    return keep;
  }

  // onProgress(doneFiles, totalFiles, doneBytes, totalBytesToGet)
  // コア：JSON・選んだ空港の空港別ファイル・図以外の blob を取り、そろったらパックを登録する（図の画像は downloadImages が続きを取る）。
  // selected: SETTINGS で選んだ空港。既に保存済みのファイルは飛ばすので、選択を増やした時もこれで差分だけ取れる
  async function downloadCore(manifest, onProgress, selected) {
    const cache = await caches.open(cacheName(manifest.packId));
    const bc = await caches.open(BLOBS);
    const aps = apList(manifest, selected);
    const files = (manifest.files || []).concat(aps.map((i) => manifest.airportFiles[i]));
    const pid = `core${++pinSeq}`;
    pin(pid, (manifest.blobs || []).concat(...aps.map((i) => manifest.airportFiles[i].blobs || [])));
    try {
      const needFiles = [];
      await pool(files, PARALLEL, async (f) => {
        if (!(await cache.match(packUrl(manifest, f.path)))) needFiles.push(f);
      });
      let total = needFiles.length;
      let totalBytes = needFiles.reduce((a, f) => a + (f.bytes || 0), 0);
      let done = 0, doneBytes = 0;
      const report = throttleProgress(onProgress, PROGRESS_MS);
      const tick = (bytes) => { done++; doneBytes += bytes || 0; report(done, total, doneBytes, totalBytes); };
      report(0, total, 0, totalBytes);
      await pool(needFiles, FETCH_PARALLEL, async (f) => {
        const url = packUrl(manifest, f.path);
        try { await cache.put(url, await fetchVerified(url, f.sha256, f.type)); } catch (e) { throw new Error(`${f.path} の保存に失敗: ${e.message}`); }
        tick(f.bytes);
        await yieldToMain();
      });
      // charts.json と空港別ファイルがそろったので、コアの blob と図の画像を分けられる
      const cls = await classify(manifest, cache, selected);
      const haveBlobs = new Set((await bc.keys()).map((r) => r.url));
      const needBlobs = cls.core.filter((b) => !haveBlobs.has(siteUrl(b.file)));
      total += needBlobs.length;
      totalBytes += needBlobs.reduce((a, b) => a + (b.bytes || 0), 0);
      report(done, total, doneBytes, totalBytes);
      await pool(needBlobs, FETCH_PARALLEL, async (b) => {
        const url = siteUrl(b.file);
        const name = b.file.split('/').pop();
        const [sha, ext] = name.split('.');
        try { await bc.put(url, await fetchVerified(url, sha, MIME[ext])); } catch (e) { throw new Error(`${b.file} の保存に失敗: ${e.message}`); }
        tick(b.bytes);
        await yieldToMain();
      });
      report.flush();
      await cache.put(packUrl(manifest, 'manifest.json'), new Response(JSON.stringify(manifest), { headers: { 'Content-Type': 'application/json' } }));
      const haveNow = new Set((await bc.keys()).map((r) => r.url));
      const missing = cls.images.filter((b) => !haveNow.has(siteUrl(b.file))).length;
      const prev = list().find((p) => p.packId === manifest.packId);
      const gotAps = [...new Set([...(prev?.airports || []), ...aps])];
      const l = list().filter((p) => p.packId !== manifest.packId);
      l.push({ packId: manifest.packId, generatedAt: manifest.generatedAt, totalBytes: deviceBytes(manifest, gotAps), files: (manifest.files || []).length + gotAps.length,
        savedAt: new Date().toISOString(), base: manifest.base, newBytes: (prev?.newBytes || 0) + totalBytes, airports: manifest.airportFiles ? gotAps : null, complete: missing === 0 });
      await finishList(l);
      return { manifest, complete: missing === 0, images: { total: cls.images.length, missing } };
    } finally { unpin(pid); }
  }

  // 図の画像の続きを裏で取る。戻り値 { promise, abort }。
  // hooks.onProgress(done, total, doneBytes, totalBytes)＝進み具合 ／ hooks.onChange()＝図が新しく取れた（間引いて呼ぶ。画面はここで図を描き直す）
  // 取れたら（全部そろったら）パックを「完了」にする。途中で切れたら reject（取れた分は端末に残り、次の SYNC が続きから取る）
  function downloadImages(manifest, selected, hooks = {}) {
    const ctl = new AbortController();
    const pid = `img${++pinSeq}`;
    const promise = (async () => {
      const cache = await caches.open(cacheName(manifest.packId));
      const bc = await caches.open(BLOBS);
      const cls = await classify(manifest, cache, selected);
      const have = new Set((await bc.keys()).map((r) => r.url));
      const need = cls.images.filter((b) => !have.has(siteUrl(b.file)));
      pin(pid, cls.images);
      try {
        const total = need.length, totalBytes = need.reduce((a, b) => a + (b.bytes || 0), 0);
        let done = 0, doneBytes = 0, stopped = false, failed = null;
        const report = throttleProgress(hooks.onProgress, PROGRESS_MS);
        const change = throttleProgress(hooks.onChange, CHANGE_MS);
        report(0, total, 0, totalBytes);
        await pool(need, FETCH_PARALLEL, async (b) => {
          if (stopped || ctl.signal.aborted) return;
          const url = siteUrl(b.file);
          const name = b.file.split('/').pop();
          const [sha, ext] = name.split('.');
          try {
            await bc.put(url, await fetchVerified(url, sha, MIME[ext], ctl.signal));
            done++; doneBytes += b.bytes || 0;
            report(done, total, doneBytes, totalBytes);
            change();
          } catch (e) { if (!failed) failed = e; stopped = true; return; }
          await yieldToMain();
        });
        report.flush();
        if (ctl.signal.aborted) throw Object.assign(new Error('中断'), { name: 'AbortError' });
        change.flush();
        if (failed) throw new Error(`図の画像の保存に失敗: ${failed.message}`);
        return await markComplete(manifest, cls);
      } finally { unpin(pid); }
    })();
    return { promise, abort: () => ctl.abort() };
  }
  async function markComplete(manifest, cls) {
    const bc = await caches.open(BLOBS);
    const have = new Set((await bc.keys()).map((r) => r.url));
    if (cls.images.some((b) => !have.has(siteUrl(b.file)))) return { complete: false };
    const l = list();
    const e = l.find((p) => p.packId === manifest.packId);
    if (!e) return { complete: false, dropped: true };   // 取得中により新しいパックが来て、このパックは保存対象から外れた
    e.complete = true;
    await finishList(l);
    return { complete: true };
  }
  // 従来どおり「コア→図の画像」を最後まで待つ（テスト・他からの呼び出し用）
  async function download(manifest, onProgress, selected) {
    await downloadCore(manifest, onProgress, selected);
    await downloadImages(manifest, selected, { onProgress }).promise;
    return manifest;
  }

  // 図ごとの表示：全コマの画像が端末にある図はそのまま。そろっていない図は、
  //   - 古いパック（最後に全部そろっていたもの）にその図があり、そのコマが端末にあれば、それを出す（imgState='stale'＝古いコマ）
  //   - 無ければ、そろっているコマだけを出す（imgState='loading'＝取得中。1コマも無ければ空）
  // raw は触らず、変えた図だけ複製する。old は同じ形の古い charts（無ければ null）。have(file)＝その画像が端末にあるか
  function resolveChartImages(raw, old, have) {
    const stats = { variants: 0, loading: 0, stale: 0, framesTotal: 0, framesHave: 0 };
    if (!raw || !raw.categories) return { charts: raw, stats, sig: '' };
    const okFrame = (fr) => (fr.images || []).every((im) => !im || !isBlobPath(im.file) || have(im.file));
    const oldMap = new Map();
    for (const c of old?.categories || []) for (const it of c.items || []) for (const v of it.product?.variants || []) oldMap.set(`${c.id}/${it.id}/${v.id}`, v);
    // v1.9.103 WX 案A：FBJP・福岡FIR解説報は高層天気図→悪天予想へ移した。分類が変わっても前回の古いコマを使えるよう、図の id だけでも引けるようにする
    const oldByItem = new Map();
    for (const c of old?.categories || []) for (const it of c.items || []) for (const v of it.product?.variants || []) if (!oldByItem.has(`${it.id}/${v.id}`)) oldByItem.set(`${it.id}/${v.id}`, v);
    const MOVED_CHART_ITEMS = new Set(['fbjp', 'fircmnt']);
    const sig = [];
    const categories = raw.categories.map((c) => ({
      ...c,
      items: (c.items || []).map((it) => {
        const vs = it.product?.variants;
        if (!vs || !vs.length) return it;
        let changed = false;
        const variants = vs.map((v) => {
          const frames = v.frames || [];
          stats.variants++;
          stats.framesTotal += frames.length;
          const present = frames.filter(okFrame);
          stats.framesHave += present.length;
          if (present.length === frames.length) return v;
          changed = true;
          const o = oldMap.get(`${c.id}/${it.id}/${v.id}`) || (MOVED_CHART_ITEMS.has(it.id) ? oldByItem.get(`${it.id}/${v.id}`) : undefined);
          const oPresent = o ? (o.frames || []).filter(okFrame) : [];
          let out;
          if (oPresent.length) {
            const di = Math.min(o.defaultFrame ?? oPresent.length - 1, oPresent.length - 1);
            out = { ...v, frames: oPresent, defaultFrame: di, imgState: 'stale', imgHave: present.length, imgTotal: frames.length };
            stats.stale++;
          } else {
            out = { ...v, frames: present, defaultFrame: Math.max(0, Math.min(v.defaultFrame ?? present.length - 1, present.length - 1)), imgState: 'loading', imgHave: present.length, imgTotal: frames.length };
            stats.loading++;
          }
          sig.push(`${c.id}/${it.id}/${v.id}:${out.imgState}:${out.frames.length}`);
          return out;
        });
        return changed ? { ...it, product: { ...it.product, variants } } : it;
      }),
    }));
    return { charts: { ...raw, categories }, stats, sig: sig.join('|') };
  }

  async function dropLegacyOverlay() {
    try { LEGACY_LS.forEach((k) => localStorage.removeItem(k)); await caches.delete(LEGACY_WXO); } catch (e) { /* 消せなくても表示には影響しない */ }
  }

  async function manifestOf(entry) {
    const c = await caches.open(cacheName(entry.packId));
    const r = await c.match(new URL(`${entry.base}manifest.json`, BASE).href);
    return r ? r.json() : null;
  }

  async function pruneBlobs(keep) {
    const want = new Set();
    for (const p of keep) {
      const m = await manifestOf(p);
      if (!m) return; // 安全側: 目録が読めなければ消さない
      for (const b of m.blobs || []) want.add(siteUrl(b.file));
      for (const i of p.airports || []) for (const b of m.airportFiles?.[i]?.blobs || []) want.add(siteUrl(b.file));
    }
    for (const set of pinned.values()) for (const u of set) want.add(u);
    const bc = await caches.open(BLOBS);
    for (const r of await bc.keys()) if (!want.has(r.url)) await bc.delete(r);
  }

  function setSeries(out) {
    for (const c of out.charts?.categories || []) for (const it of c.items || []) if (it.id === 'apseries') it.product.variants = Object.values(out.seriesByIcao || {});
  }
  // 空港別ファイルを、画面側が使う元の形（wx.airports / notam.airports / atis.airports / airports.airports / 飛行場時系列）に組み立てる
  async function load(packId, selected) {
    const entry = list().find((p) => p.packId === packId);
    if (!entry) return null;
    const cache = await caches.open(cacheName(packId));
    const mres = await cache.match(new URL(`${entry.base}manifest.json`, BASE).href);
    if (!mres) return null;
    const manifest = await mres.json();
    const out = { manifest };
    for (const [key, path] of Object.entries(manifest.sections || {})) {
      const r = await cache.match(packUrl(manifest, path));
      out[key] = r ? await r.json() : null;
    }
    out.loadedAirports = new Set();
    if (manifest.airportFiles) {
      for (const k of ['wx', 'notam', 'atis', 'airports']) { out[k] = out[k] || {}; out[k].airports = {}; }
      out.atis.reasons = {};
      const series = {};
      for (const icao of apList(manifest, selected)) {
        const r = await cache.match(packUrl(manifest, manifest.airportFiles[icao].path));
        if (!r) continue;
        const d = await r.json();
        out.loadedAirports.add(icao);
        if (d.wx) out.wx.airports[icao] = d.wx;
        if (d.notam) out.notam.airports[icao] = d.notam;
        if (d.atis) out.atis.airports[icao] = d.atis;
        if (d.atisReason) out.atis.reasons[icao] = d.atisReason;
        if (d.profile) out.airports.airports[icao] = d.profile;
        if (d.series) series[icao] = d.series;
        if (d.inv) { out.inv = out.inv || {}; out.inv[icao] = d.inv; }
        if (d.ground) {
          out.ground = out.ground || {};
          out.ground[icao] = d.ground;
        }
      }
      out.seriesByIcao = series;
      setSeries(out);
      const bcG = await caches.open(BLOBS);
      let coast = null;
      for (const icao of Object.keys(out.ground || {})) {
        const g = out.ground[icao];
        if (!g || !g.ok || !g.file) continue;
        try {
          const r = await bcG.match(siteUrl(g.file));
          if (r) g.layout = await r.json();
          else g.loadError = '地図データの読み込みに失敗しました（再ダウンロードしてください）。';
        } catch (e) {
          g.loadError = '地図データの読み込みに失敗しました。';
        }
        if (g.photoFile) {
          try {
            const rp = await bcG.match(siteUrl(g.photoFile));
            if (rp) g.photoUrl = URL.createObjectURL(await rp.blob());
          } catch (e) { /* 写真は無くても地図は出る */ }
        }
        if (g.coastFile) {
          try {
            if (!coast) {
              const rc = await bcG.match(siteUrl(g.coastFile));
              if (rc) coast = await rc.json();
            }
            g.coast = coast;
          } catch (e) { /* 海岸線は広域の背景。無くても点は出る */ }
        }
      }
      out.groundCoast = coast;
    } else {
      for (const icao of Object.keys(out.wx?.airports || {})) out.loadedAirports.add(icao); // 旧形式（全空港入り）
    }
    dropLegacyOverlay();
    const bc = await caches.open(BLOBS);
    const blobUrls = new Map();
    out.imageUrl = async (path) => {
      if (blobUrls.has(path)) return blobUrls.get(path);
      const isBlob = path.startsWith('data/blobs/');
      const url = isBlob ? siteUrl(path) : packUrl(manifest, path);
      const r = await (isBlob ? bc : cache).match(url);
      if (!r) return url;
      const u = URL.createObjectURL(await r.blob());
      blobUrls.set(path, u);
      // メモリ節約: 古い objectURL を解放（最大 300）
      if (blobUrls.size > 300) { const [k, v] = blobUrls.entries().next().value; URL.revokeObjectURL(v); blobUrls.delete(k); }
      return u;
    };
    // 図の画像がそろっていない図の扱い（resolveChartImages）。raw は charts.json＋空港の時系列のまま、charts は画面に出す形
    out.rawCharts = out.charts;
    let fallbackCharts;   // undefined＝未読み込み、null＝使える古いパックなし
    const loadFallback = async () => {
      const others = list().filter((p) => p.packId !== packId);
      const src = others.find((p) => p.complete !== false && p.packId < packId) || others.find((p) => p.complete !== false);
      fallbackCharts = src ? await chartsOf(src, selected) : null;
    };
    out.refreshCharts = async () => {
      const bset = new Set((await bc.keys()).map((r) => r.url));
      const have = (f) => bset.has(siteUrl(f));
      let r = resolveChartImages(out.rawCharts, fallbackCharts || null, have);
      if (fallbackCharts === undefined && r.stats.loading + r.stats.stale > 0) {
        await loadFallback();
        r = resolveChartImages(out.rawCharts, fallbackCharts || null, have);
      }
      out.charts = r.charts;
      out.imageState = { complete: r.stats.loading + r.stats.stale === 0, loading: r.stats.loading, stale: r.stats.stale, variants: r.stats.variants, framesHave: r.stats.framesHave, framesTotal: r.stats.framesTotal, sig: r.sig };
      return out.imageState;
    };
    await out.refreshCharts();
    return out;
  }
  // 保存済みパックの図（charts.json＋選んだ空港の時系列）。古いコマの出どころ
  async function chartsOf(entry, selected) {
    try {
      const m = await manifestOf(entry);
      if (!m) return null;
      const cache = await caches.open(cacheName(entry.packId));
      const charts = await readJson(cache, packUrl(m, chartsPath(m)));
      if (!charts) return null;
      const out = { charts, seriesByIcao: {} };
      for (const icao of apList(m, selected)) {
        const doc = await readJson(cache, packUrl(m, m.airportFiles[icao].path));
        if (doc?.series) out.seriesByIcao[icao] = doc.series;
      }
      setSeries(out);
      return out.charts;
    } catch (e) { return null; }
  }

  const verified = new Map();
  // ok＝ファイルも図の画像も全部ある ／ coreOk＝コア（JSON・選んだ空港のファイル・図以外の blob）がある（図の画像は無くてもよい）
  async function verify(packId, selected) {
    const key = `${packId}|${(selected || []).join(',')}`;
    if (verified.has(key)) return verified.get(key);
    const entry = list().find((p) => p.packId === packId);
    if (!entry) return { ok: false, coreOk: false, have: 0, total: 0 };
    const cache = await caches.open(cacheName(packId));
    const m = await manifestOf(entry);
    if (!m) return { ok: false, coreOk: false, have: 0, total: 0 };
    const aps = apList(m, selected);
    const files = m.files.concat(aps.map((i) => m.airportFiles[i]));
    const blobs = (m.blobs || []).concat(...aps.map((i) => m.airportFiles[i].blobs || []));
    let have = 0;
    await pool(files, PARALLEL, async (f) => { if (await cache.match(packUrl(m, f.path))) have++; });
    const filesHave = have;
    const bkeys = new Set((await (await caches.open(BLOBS)).keys()).map((r) => r.url));
    for (const b of blobs) if (bkeys.has(siteUrl(b.file))) have++;
    const total = files.length + blobs.length;
    let coreOk = false, images = { have: 0, total: 0 };
    if (filesHave === files.length) {
      const cls = await classify(m, cache, selected);
      coreOk = cls.core.every((b) => bkeys.has(siteUrl(b.file)));
      images = { have: cls.images.filter((b) => bkeys.has(siteUrl(b.file))).length, total: cls.images.length };
    }
    const res = { ok: have === total, coreOk, have, total, images, bytes: deviceBytes(m, aps) };
    if (res.ok) verified.set(key, res);
    return res;
  }

  async function clearAll() {
    for (const n of await caches.keys()) if (n.startsWith('fb-pack-') || n === BLOBS) await caches.delete(n);
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem(LS_PENDING);
    await dropLegacyOverlay();
    verified.clear();
  }

  // アプリから外した空港（2026-12-06：METAR を出す観測が無く、SWIM・AWC・Ogimet のどこからも METAR が取れなかった国内15空港＋海外4空港）。
  // 端末に保存済みの空港の選択に残っていても外す（config/pack_config.json の exclude_airports と同じ内容。scripts/test_pack.js が一致を確認）。
  const REMOVED_AIRPORTS = ['RJAM', 'RJBH', 'RJCR', 'RJCS', 'RJCY', 'RJDK', 'RJDO', 'RJFW', 'RJNN', 'RJTD', 'RJTX', 'RODE', 'ROHF', 'RORA', 'RORH', 'LFBF', 'OIII', 'OLBA', 'VYNT'];
  const dropRemovedAirports = (l) => (Array.isArray(l) ? l.filter((i) => !REMOVED_AIRPORTS.includes(i)) : l);

  window.FBPack = { REMOVED_AIRPORTS, dropRemovedAirports, list, checkRemote, download, downloadCore, downloadImages, load, verify, clearAll, cacheName, deviceBytes, _throttleProgress: throttleProgress, _yieldToMain: yieldToMain, _resolveChartImages: resolveChartImages, _classify: classify, _keepPolicy: keepPolicy, PROGRESS_MS, CHANGE_MS, FETCH_PARALLEL };
})();
