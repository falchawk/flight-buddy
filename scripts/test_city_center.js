// node scripts/test_city_center.js — 都心基準点の表の健全性（国内の座標はパックの空港座標と比べて大きく外れていないか）と、既定の空港の選び方
const fs = require('fs'), path = require('path'), assert = require('assert');
const CC = require('../js/city-center.js');
global.window = {};
const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'airports-data.js'), 'utf8');
new Function('window', src)(global.window);
const aps = Object.fromEntries(global.window.FB_AIRPORTS.map((a) => [a.icao, a]));
// 座標が airports-data に無い海外空港はパックの airports.json から（最新のパックが手元にあるとき）
let pack = {};
try { const dir = [path.join(__dirname, '..', 'data', 'packs'), '/workspace/flight-buddy/data/packs'].find((p) => fs.existsSync(p)); const d = fs.readdirSync(dir).sort().pop(); pack = JSON.parse(fs.readFileSync(path.join(dir, d, 'index.json'), 'utf8')).airports || {}; } catch (e) { console.log('pack not read:', e.message); }
const pos = (i) => { const a = aps[i] || pack[i]; return a ? { lat: a.lat, lon: a.lon } : null; };
let n = 0, miss = [];
const far = [];
for (const [icao, c] of Object.entries(CC.CENTERS)) {
  assert(/^[A-Z]{4}$/.test(icao), icao);
  assert(c[0] >= -90 && c[0] <= 90 && c[1] >= -180 && c[1] <= 180 && c[2], icao);
  const p = pos(icao); if (!p) { miss.push(icao); continue; }
  const d = CC.distToCenter(icao, p.lat, p.lon); n++;
  if (d > 70) far.push(`${icao} ${d.toFixed(0)}km（${c[2]}）`);
}
console.log(`checked ${n}, no position: ${miss.join(' ') || '-'}`);
console.log('70km 超（座標の打ち間違いか、遠い都市の代表空港か要確認）:', far.join(' / ') || '-');
// 既定の7空港では福岡が最も近い
const def = ['RJTT', 'RJBB', 'RJGG', 'RJSS', 'RJFF', 'RJDC', 'RJFR'].map((i) => [i, CC.distToCenter(i, pos(i).lat, pos(i).lon)]).sort((a, b) => a[1] - b[1]);
console.log(def.map(([i, d]) => `${i} ${d.toFixed(1)}km`).join('  '));
assert.strictEqual(def[0][0], 'RJFF');
assert.strictEqual(CC.distToCenter('ZZZZ', 35, 135), null);
console.log('OK');

// v1.9.127 「都心」は東京の都心（東京駅）（龍斗さん 2026-12-15 01:00「東京の都心って意味！それぞれの街の中心じゃない！」）
assert.deepStrictEqual(CC.TOKYO.slice(0, 2), [35.6812, 139.7671]);
const defT = ['RJTT', 'RJBB', 'RJGG', 'RJSS', 'RJFF', 'RJDC', 'RJFR'].map((i) => [i, CC.distToTokyo(pos(i).lat, pos(i).lon)]).sort((a, b) => a[1] - b[1]);
console.log('東京駅から:', defT.map(([i, d]) => `${i} ${d.toFixed(1)}km`).join('  '));
assert.strictEqual(defT[0][0], 'RJTT', '既定の7空港では羽田が最も東京の都心に近い');
// 国内の全空港でも羽田が先頭
const domT = global.window.FB_AIRPORTS.filter((a) => /^RJ|^RO/.test(a.icao)).map((a) => [a.icao, CC.distToTokyo(a.lat, a.lon)]).sort((a, b) => a[1] - b[1]);
assert.strictEqual(domT[0][0], 'RJTT');
assert.strictEqual(CC.distToTokyo(undefined, undefined), null);
assert.strictEqual(CC.distToTokyo(-999, -999), null);
// アプリ側：初期表示の「都心に近い空港」は distToTokyo を使い、旧 distToCenter（各都市の中心）は使わない
const app = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const near = app.slice(app.indexOf('function nearestCenterAirport'), app.indexOf('function defaultAirport'));
assert(/distToTokyo/.test(near) && !/distToCenter/.test(near), 'nearestCenterAirport は東京の都心からの距離');
// AIRPORT タブも同じ initialAirport を使う
const apt = app.slice(app.indexOf('function renderAirport()'), app.indexOf('function renderAirport()') + 2500);
assert(/initialAirport\('airportTab'/.test(apt) && !/pickAirport\(/.test(apt), 'AIRPORT タブは initialAirport');
// 三十分大気解析の経度の断面図の既定は 140E（cs252）（龍斗さん 2026-12-15 00:41「三十分大気解析の経度は140Eにして。」）
const charts = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'charts.py'), 'utf8');
assert(/\("252", "52", "140E"\)/.test(charts), '140E は経度の断面図の選択肢にある（cs252）');
assert(/"断面図（経度）": "cs252"/.test(charts), 'パックの groupDefaults 経度 = cs252');
assert(/g === '断面図（経度）' && item\.id === 'a30'[^\n]*'cs252'/.test(app), 'アプリ側でも経度の既定は cs252（既存パック用）');
console.log('OK v1.9.127 defaults');
