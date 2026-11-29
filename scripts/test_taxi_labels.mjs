#!/usr/bin/env node
// RJTT 誘導路ラベルの配置検証（広域は無数字のみ、拡大時は全 named ref）
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACK = path.join(ROOT, 'data', 'packs');
const ids = fs.readdirSync(PACK).filter((d) => fs.statSync(path.join(PACK, d)).isDirectory()).sort();
let layoutPath = null, icao = 'RJTT';
for (const id of ids.slice().reverse()) {
  const ap = path.join(PACK, id, 'ap', `${icao}.json`);
  if (!fs.existsSync(ap)) continue;
  const d = JSON.parse(fs.readFileSync(ap, 'utf8'));
  const rel = d.ground && d.ground.file;
  if (rel && fs.existsSync(path.join(ROOT, rel))) { layoutPath = path.join(ROOT, rel); break; }
}
if (!layoutPath) {
  console.error('RJTT layout blob not found');
  process.exit(1);
}
const layout = JSON.parse(fs.readFileSync(layoutPath, 'utf8'));

const ctx = { window: {}, console, Math, Number, String, Boolean, Array, Object, JSON, Set, Map, Date, parseInt, parseFloat, isNaN, Infinity, NaN };
ctx.window = ctx;
ctx.globalThis = ctx;
vm.createContext(ctx);
const src = fs.readFileSync(path.join(ROOT, 'js/ground.js'), 'utf8');
vm.runInContext(src, ctx, { filename: 'ground.js' });
const G = ctx.window.FBGround;
if (!G) { console.error('FBGround missing'); process.exit(1); }

const all = G.taxiCandidates(layout).map((t) => t.ref).sort();
const base = all.filter((r) => G.isBaseRef(r));
const numbered = all.filter((r) => !G.isBaseRef(r));
const fail = [];

function check(name, cond, detail) {
  if (!cond) fail.push(`${name}: ${detail || 'failed'}`);
  else console.log('OK', name, detail || '');
}

check('osm named count', all.length >= 100, `${all.length} refs`);
check('has R H H1 H2 G A', ['R', 'H', 'H1', 'H2', 'G', 'A'].every((r) => all.includes(r)), all.filter((r) => ['R','H','H1','H2','G','A'].includes(r)).join(','));
check('base unnumbered', base.includes('R') && base.includes('G') && base.includes('H') && !base.includes('H1') && !base.includes('H2'), `base=${base.length}`);

// 広域（空港全体フィット 390x281, zoom=1）
const b = layout.bbox;
const midLat = (b[0] + b[2]) / 2;
const hM = (b[2] - b[0]) * 110950;
const wM = (b[3] - b[1]) * 111320 * Math.cos(midLat * Math.PI / 180);
const W = 390, H = 281, pad = 18;
const fitMpp = Math.max(wM / Math.max(1, W - pad * 2), hM / Math.max(1, H - pad * 2));
// labelCoverage はキャンバスを広げるので、phone サイズの計画は taxiLabelPlan を直接使う
function planAt(mpp, W0, H0, zoom) {
  // reconstruct View via labelCoverage's sister: use a custom coverage
  const midLon = (b[1] + b[3]) / 2;
  // We need View; expose through labelCoverage by passing mpp with exact W,H is hard.
  // labelCoverage expands W,H to the whole airport. For overview phone test, call a local View.
  return G.labelCoverage(layout, mpp, zoom);
}

// Phone-sized overview: build a view of the whole airport at fit mpp (labelCoverage uses large canvas at that mpp, zoom 1)
const overview = (() => {
  // Simulate fit: mpp=fitMpp, zoom=1, canvas = airport size / mpp + pad ≈ phone size
  return G.labelCoverage(layout, fitMpp, 1);
})();
const ovSet = new Set(overview.placed);
const ovExtra = overview.placed.filter((r) => !G.isBaseRef(r));
const ovMissingBase = base.filter((r) => !ovSet.has(r));
check('overview only base names', ovExtra.length === 0, ovExtra.length ? `leaked ${ovExtra.join(',')}` : `placed ${overview.placed.length}`);
check('overview has R, G, H', ['R', 'G', 'H'].every((r) => ovSet.has(r)), `missing ${['R','G','H'].filter((r)=>!ovSet.has(r)).join(',') || 'none'}`);
check('overview omits H1 H2', !ovSet.has('H1') && !ovSet.has('H2'), `H1=${ovSet.has('H1')} H2=${ovSet.has('H2')}`);
check('overview places all base', ovMissingBase.length === 0, ovMissingBase.length ? `missing ${ovMissingBase.join(',')}` : `${base.length} base`);
const ovCounts = {};
for (const r of overview.placed) ovCounts[r] = (ovCounts[r] || 0) + 1;
const ovMax = Math.max(0, ...Object.values(ovCounts));
check('overview at most 2 per TWY', ovMax <= 2, `max=${ovMax} ${Object.entries(ovCounts).filter(([,n])=>n>1).map(([k,n])=>k+'x'+n).join(',')||'all 1'}`);

// 最大拡大相当：空港全体を高解像度キャンバスに（mpp≈2m/px, zoom=1 → showAll because mpp<=11.5）
const maxCov = G.labelCoverage(layout, 2.0, 1);
const maxSet = new Set(maxCov.placed);
const maxMissing = all.filter((r) => !maxSet.has(r));
const maxUnique = new Set(maxCov.placed);
check('max zoom places every named TWY', maxMissing.length === 0, maxMissing.length ? `missing ${maxMissing.join(',')}` : `${maxUnique.size}/${all.length} (${maxCov.placed.length} labels)`);
const maxCounts = {};
for (const r of maxCov.placed) maxCounts[r] = (maxCounts[r] || 0) + 1;
const maxPer = Math.max(0, ...Object.values(maxCounts));
check('max zoom at most 2 per TWY', maxPer <= 2, `max=${maxPer} A=${maxCounts.A||0}`);

// 交差点から離れていること（長い誘導路）
const tooClose = [];
for (const t of maxCov.plan) {
  const cand = G.taxiCandidates(layout).find((x) => x.ref === t.ref);
  const longEnough = cand && cand.L >= 80;
  if (longEnough && (t.clear == null || t.clear < 18)) tooClose.push(`${t.ref} clear=${t.clear}`);
}
check('max zoom labels away from junctions (L>=80m)', tooClose.length === 0, tooClose.length ? tooClose.slice(0, 15).join('; ') : `cleared ${maxCov.plan.filter(p=>p.clear>=18).length}/${maxCov.plan.length}`);

function sameNameTooClose(plan, minPx) {
  const by = {};
  for (const p of plan || []) {
    (by[p.ref] ||= []).push(p);
  }
  const close = [];
  for (const [ref, arr] of Object.entries(by)) {
    for (let i = 0; i < arr.length; i++) {
      for (let j = i + 1; j < arr.length; j++) {
        const d = Math.hypot(arr[i].x - arr[j].x, arr[i].y - arr[j].y);
        if (d < minPx) close.push(`${ref} d=${d.toFixed(0)}`);
      }
    }
  }
  return close;
}
// labelCoverage uses zoomS=1, so plan x,y are screen pixels
const closeOv = sameNameTooClose(overview.plan, 200);
check('overview same-name spacing >=200px', closeOv.length === 0, closeOv.join('; ') || 'ok');
const closeMax = sameNameTooClose(maxCov.plan, 200);
check('max zoom same-name spacing >=200px', closeMax.length === 0, closeMax.join('; ') || 'ok');

console.log('RJTT named TWYs (' + all.length + '): ' + all.join(' '));
console.log('overview placed: ' + overview.placed.sort().join(' '));
console.log('max missing: ' + (maxMissing.join(' ') || '(none)'));

if (fail.length) {
  console.error('FAIL ' + fail.length);
  fail.forEach((f) => console.error(' -', f));
  process.exit(1);
}
console.log('ALL PASS');
