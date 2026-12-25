// node scripts/test_ground_initial.mjs
// NOTAM 地上図の初期空港（龍斗さん 2026-12-26 07:53 JST「ほかの画面と同じ決まり（DUTYの最初の便の出発空港、なければ東京駅に一番近い空港）にして。出発空港の地上図がない時は東京駅に一番近い空港で」）
// 手元のファイルを配信して headless Chrome で確かめる。SWIM・中継への通信は止める。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core');

const ROOT = path.resolve(path.join(path.dirname(new URL(import.meta.url).pathname), '..'));
const DATA = '/workspace/flight-buddy/data';
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/flight-buddy\/?/, '');
  if (!p) p = 'index.html';
  const f = p.startsWith('data/') ? path.join(DATA, p.slice(5)) : path.join(ROOT, p);
  fs.readFile(f, (e, buf) => {
    if (e) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;

let pass = 0, fail = 0;
const check = (name, got, want) => { const ok = got === want; ok ? pass++ : fail++; console.log((ok ? 'OK ' : 'NG ') + name + ': ' + got + (ok ? '' : ' (expected ' + want + ')')); };

const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
async function waitReady(p) {
  for (let i = 0; i < 60; i++) { await p.waitForTimeout(1000); const t = await p.textContent('#status-text').catch(() => ''); if (/オフライン保存済み/.test(t || '')) break; }
  await p.waitForTimeout(2500);
}
async function open(duty, viewport = { width: 820, height: 1180 }) {
  const ctx = await b.newContext({ viewport, hasTouch: true, isMobile: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', serviceWorkers: 'block' });
  await ctx.route(/swim|workers\.dev/i, (r) => r.abort());
  if (duty) await ctx.addInitScript((duty) => {
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    localStorage.setItem('fb.duty', JSON.stringify({ date: today, buffer: 0, airline: 'SFJ', flights: duty, source: 'manual', manualOn: today }));
    localStorage.setItem('fb.dutyBufferZero', '1');
  }, duty);
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(origin + '/flight-buddy/', { waitUntil: 'load' });
  await waitReady(p);
  return { ctx, p, errors };
}
const active = (p, sel) => p.evaluate((sel) => [...document.querySelectorAll(sel)].filter((c) => c.classList.contains('active') || c.selected).map((c) => c.textContent.trim().split(' ')[0]).join(','), sel);
async function ground(p) {
  await p.click('.tab-btn[data-tab=notam]'); await p.waitForTimeout(800);
  await p.click('#notam-mode .chip[data-mode=ground]'); await p.waitForTimeout(1200);
  return active(p, '#notam-ground .gc-airports .chip');
}
async function notamAp(p) {
  await p.click('.tab-btn[data-tab=notam]'); await p.waitForTimeout(800);
  await p.click('#notam-mode .chip[data-mode=ap]'); await p.waitForTimeout(800);
  return active(p, '#notam-ap .ap-pick .chip, #notam-ap select option');
}

// 1) 自動 DUTY SFJ800（台北発）
{
  const { ctx, p, errors } = await open(null);
  console.log('duty', await p.evaluate(() => localStorage.getItem('fb.duty')));
  check('自動DUTY NOTAM空港別', await notamAp(p), 'RCTP');
  check('自動DUTY 地上図', await ground(p), 'RCTP');
  await p.click('#notam-ground .gc-airports .chip[data-icao=RJFF]'); await p.waitForTimeout(800);
  await p.click('#notam-mode .chip[data-mode=ap]'); await p.waitForTimeout(500);
  await p.click('#notam-mode .chip[data-mode=ground]'); await p.waitForTimeout(800);
  check('手で選んだ RJFF は同じ起動中は残る', await active(p, '#notam-ground .gc-airports .chip'), 'RJFF');
  check('ページエラーなし', errors.join('|'), '');
  await ctx.close();
}
// 2) 宇部発（SFJ14）→ 東京駅に一番近い、地上図がある空港＝羽田
{
  const { ctx, p, errors } = await open(['SFJ14', 'SFJ15']);
  check('宇部発 NOTAM空港別', await notamAp(p), 'RJDC');
  check('宇部発 地上図', await ground(p), 'RJTT');
  check('ページエラーなし', errors.join('|'), '');
  await ctx.close();
}
// 3) DUTY なし → 東京駅に一番近い空港＝羽田
{
  const { ctx, p, errors } = await open([]);
  check('DUTYなし NOTAM空港別', await notamAp(p), 'RJTT');
  check('DUTYなし 地上図', await ground(p), 'RJTT');
  check('ページエラーなし', errors.join('|'), '');
  await ctx.close();
}
// 4) 地上図がある出発空港（SFJ15）は空港別と同じ
{
  const { ctx, p } = await open(['SFJ15']);
  const ap = await notamAp(p);
  console.log('SFJ15 NOTAM空港別', ap);
  check('SFJ15 地上図は空港別と同じ', await ground(p), ap);
  await ctx.close();
}
// 5) iPhone 宇部発
{
  const { ctx, p } = await open(['SFJ14'], { width: 390, height: 844 });
  check('iPhone 宇部発 地上図', await ground(p), 'RJTT');
  await ctx.close();
}
await b.close();
server.close();
console.log(pass + '/' + (pass + fail) + ' passed');
process.exit(fail ? 1 : 0);
