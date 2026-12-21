// Flight Buddy service worker
// - アプリ本体(シェル)はインストール時に全部キャッシュ。HTML・CSS・JS・manifest は network-first（v1.9.111〜：
//   オンラインなら毎回サーバーに確認して最新を返し、キャッシュも更新。遅い・オフラインのときだけキャッシュを返す）。
//   アイコン・vendor は cache-first。cache-first だけだと、ホーム画面アプリは起動したとき古い版のままで、新しい版は「次の起動」まで出なかった
// - data/packs/* は不変URL。保存済みパック(fb-pack-*)から返す（cache-first）
// - data/blobs/* は内容アドレスの画像。fb-blobs から返す（cache-first・パック間で共有）
// - 外部（Windy等）は一切キャッシュしない（オンライン専用）
// - data/latest/*, data/index.json は network-first（オフライン時はキャッシュ）
// v1.9.19 rev2: PM2.5 予測のクライアント側の過去コマ非表示を廃止（同一版のまま再配布するためこの行でバイト列を変える）
const VERSION = 'v1.9.159';
const SHELL_CACHE = `fb-shell-${VERSION}`;
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/sel-store.js', 'js/airports-data.js', 'js/map.js', 'js/areamap.js', 'js/flights.js', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'vendor/basemap.js', 'vendor/leaflet/images/layers.png', 'vendor/leaflet/images/layers-2x.png', 'vendor/leaflet/images/marker-icon.png', 'vendor/leaflet/images/marker-icon-2x.png', 'vendor/leaflet/images/marker-shadow.png', 'js/sun.js', 'js/tas.js', 'js/wind.js', 'js/manuals.js', 'js/fpchange-data.js', 'js/fpchange.js', 'js/recent-changes-data.js', 'js/recent-changes.js', 'js/briefing.js', 'js/alttrend.js', 'js/inversion.js', 'js/pa.js', 'js/vmc-designated.js', 'js/airport-tz.js', 'js/city-center.js', 'js/duty-time.js', 'js/wx.js', 'js/wx-relay-config.js', 'js/wx-live.js', 'js/radar-live.js', 'js/pack.js', 'js/sync-retry.js', 'js/ground.js', 'js/viewer.js', 'js/app.js',
  'icons/antlers-emblem-32.png', 'icons/brand-fb-96.png', 'icons/brand-fb-512.webp', 'icons/brand-fb-1024.webp', 'icons/favicon-32.png', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(SHELL_CACHE);
    await c.addAll(SHELL.map((p) => new Request(p, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    let updated = false;
    for (const n of await caches.keys()) if (n.startsWith('fb-shell-') && n !== SHELL_CACHE) { await caches.delete(n); updated = true; }
    await self.clients.claim();
    // 新しい版に入れ替わったとき（初回インストールではない）：開いている画面は古い版の JS/CSS のままなので、ここで読み込み直す。
    // 古い版（v1.9.110 以前）のページは自分では更新を検知できないので、SW 側から読み込み直す
    if (updated) {
      for (const cl of await self.clients.matchAll({ type: 'window' })) {
        // await しない：navigate は SW が active になるまで終わらず、activate はここの終了を待つので、待つとデッドロックする
        try { cl.navigate(cl.url).catch(() => {}); } catch (err) { /* 読み込み直せなくても次の起動で新しくなる */ }
      }
    }
  })());
});

async function matchPacks(req) {
  // パック URL は packId を含むので、該当キャッシュだけ見ればよい（新規パックの一括保存時に全 fb-pack-* を毎回走査しない）
  const url = new URL(req.url);
  const m = url.pathname.match(/\/data\/packs\/([^/]+)\//);
  if (m) {
    const n = `fb-pack-${m[1]}`;
    if (await caches.has(n)) return (await caches.open(n)).match(req, { ignoreSearch: true });
    return null;
  }
  for (const n of await caches.keys()) {
    if (!n.startsWith('fb-pack-')) continue;
    const r = await (await caches.open(n)).match(req, { ignoreSearch: true });
    if (r) return r;
  }
  return null;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const scope = new URL(self.registration.scope).pathname;
  const path = url.pathname.startsWith(scope) ? url.pathname.slice(scope.length) : url.pathname;

  if (path.startsWith('data/blobs/')) {
    e.respondWith((async () => (await (await caches.open('fb-blobs')).match(url.origin + url.pathname)) || fetch(req))());
    return;
  }
  if (path.startsWith('data/packs/')) {
    e.respondWith((async () => (await matchPacks(req)) || fetch(req))());
    return;
  }
  if (path.startsWith('data/')) {
    e.respondWith((async () => {
      try {
        const res = await fetch(req, { cache: 'no-store' });
        if (res.ok) (await caches.open('fb-meta')).put(url.origin + url.pathname, res.clone());
        return res;
      } catch (err) {
        const c = await (await caches.open('fb-meta')).match(url.origin + url.pathname);
        if (c) {
          const h = new Headers(c.headers); h.set('X-FB-From-Cache', '1');
          return new Response(await c.blob(), { status: 200, headers: h });
        }
        throw err;
      }
    })());
    return;
  }
  // アプリ本体の HTML・CSS・JS・manifest：network-first（3秒で返らなければキャッシュ。取得は続けてキャッシュを更新）
  const netFirst = req.mode === 'navigate' || path === '' || path === 'index.html' || path === 'manifest.webmanifest' || path.startsWith('css/') || path.startsWith('js/');
  if (netFirst) {
    e.respondWith((async () => {
      const c = await caches.open(SHELL_CACHE);
      const key = url.origin + url.pathname;
      const cached = async () => await c.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' ? await c.match('index.html') : null);
      // HTTP キャッシュ（GitHub Pages は10分）を使わず、毎回サーバーに「変わったか」を確認する（変わっていなければ 304 で軽い）
      const net = fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' }).then((res) => {
        if (res && res.ok && res.type !== 'opaque') {
          try { c.put(key, res.clone()); if (req.mode === 'navigate' || path === '') c.put(new URL('index.html', self.registration.scope).href, res.clone()); } catch (err) { /* ignore */ }
        }
        return res;
      });
      net.catch(() => {});
      try {
        const res = await Promise.race([net, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
        if (res && res.ok) return res;
      } catch (err) { /* オフライン・遅い → キャッシュ */ }
      return (await cached()) || net.catch(() => Response.error());
    })());
    return;
  }
  e.respondWith((async () => {
    const c = await caches.open(SHELL_CACHE);
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    return fetch(req);
  })());
});

self.addEventListener('message', (e) => {
  if (e.data === 'version') e.source && e.source.postMessage({ type: 'version', version: VERSION });
});
