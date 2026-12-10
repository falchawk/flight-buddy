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
