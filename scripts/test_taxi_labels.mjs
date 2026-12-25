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

// 誘導路名：画面に対して水平、枠なし、黒文字＋白い縁取り。滑走路番号の黒い四角は残す
// 龍斗さん 2026-12-25 14:20 JST「まず誘導路の文字は誘導路に垂直じゃなくて普通にアプリの画面に対して垂直にして 文字を囲む□も要らない」
// 龍斗さん 2026-12-25 14:50 JST 誘導路名の文字「黒文字に白い縁取り（おすすめ）」／滑走路番号の黒い四角「今のまま残す」
// 配置（交差点に置かない・拡大時に欠かさない・縮尺で変わる・長い誘導路は複数箇所）は 11/29 のまま変えない
// 龍斗さん 2026-12-25 14:52 JST「前に決めた交差点に置かないのと、表示されないのが絶対ないようにと、縮尺によって表示されるものが変わるのと、長いものは何ヶ所かってやつは守ってね」
const bt = String.fromCharCode(96);
const twyBlock = (src.match(/for \(const t of taxiLabelPlan[\s\S]*?\n    \}/) || [''])[0];
const twyTpl = (twyBlock.match(new RegExp('labs\\.push\\(ns\\(t\\.x, t\\.y, ' + bt + '([^' + bt + ']*)' + bt)) || [])[1] || '';
check('taxi label template found', !!twyTpl, twyTpl ? '' : 'not found');
check('taxi label drawn horizontal (rotate 0)', /const rot = '0';/.test(twyBlock) && twyTpl.includes('rotate(' + '$' + '{rot})'), '');
check('taxi label has no box (no <rect>)', !!twyTpl && !twyTpl.includes('<rect'), twyTpl.includes('<rect') ? 'rect present' : 'no rect');
check('taxi label black text with white outline', twyTpl.includes('fill="#111"') && twyTpl.includes('stroke="#fff"') && twyTpl.includes('paint-order="stroke"'), '');
check('taxi label keeps font-size from plan', twyTpl.includes('font-size="' + '$' + '{fs}"'), '');
const rwyTpl = (src.match(new RegExp('labs\\.push\\(ns\\(lx, ly, ' + bt + '([^' + bt + ']*)' + bt)) || [])[1] || '';
check('runway number keeps black box', rwyTpl.includes('<rect') && rwyTpl.includes('fill="#121820"') && rwyTpl.includes('fill="#fff"'), rwyTpl ? '' : 'runway template not found');
check('placement unchanged: sample angle still from taxiway (positions as before)', /const deg = screenDeg\(toScreen, sm\.way, sm\.pt\);/.test(src), '');

// 長い誘導路は縮尺に応じて同じ名前を複数箇所に（現状は最大2つ、同一名は約200px以上離す）
const repMax = Object.entries(maxCounts).filter(([, n]) => n >= 2).map(([k]) => k);
check('max zoom repeats long TWY names (>=2 places)', repMax.length >= 1, 'repeated: ' + (repMax.join(',') || 'none'));
console.log('RJTT named TWYs (' + all.length + '): ' + all.join(' '));
console.log('overview placed: ' + overview.placed.sort().join(' '));
console.log('max missing: ' + (maxMissing.join(' ') || '(none)'));


// 案C：龍斗さん 2026-12-25 15:35 JST「案C：線に沿ってずらし、滑走路も避ける（おすすめ）」
// 文字の中心は常に自分の誘導路の線の上。滑走路・滑走路番号の四角にかかる場所には置かない（置けないときだけ線の上に残す）。
{
  const srcPlan = src.slice(src.indexOf('function taxiLabelPlan'), src.indexOf('function labelsOf'));
  check('plan C: no perpendicular offset from the taxiway', !/deg \+ 90/.test(srcPlan) && /alongShift\(chain, sm\.pt/.test(srcPlan), '');
  check('plan C: avoids runways and runway number boxes', /onRunwayArea/.test(srcPlan) && /rwyNumBoxes/.test(srcPlan), '');
  const o = layout.origin, sc = layout.scale;
  const dec = (pts) => { const out = []; for (let i = 0; i < pts.length; i += 2) out.push([o[0] + pts[i] / sc, o[1] + pts[i + 1] / sc]); return out; };
  const waysByRef = {};
  for (const t of layout.taxiways || []) if (t.ref) waysByRef[t.ref] = (t.ways || []).map(dec);
  const dseg = (p, a, b) => {
    const lat = (a[0] + b[0]) / 2, kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110950;
    const ax = a[1] * kx, ay = a[0] * ky, bx = b[1] * kx, by = b[0] * ky, px = p[1] * kx, py = p[0] * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const u = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    return Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
  };
  const offLine = [];
  for (const mpp of [12, 8, 5, 3, 2]) {
    const cov = G.labelCoverage(layout, mpp, 1);
    for (const p of cov.plan) {
      const ll = [o[0] + p.y * 0, 0];
      // plan x,y は View 座標（layout px）。View は空港中心
      const b = layout.bbox;
      const midLat = (b[0] + b[2]) / 2, midLon = (b[1] + b[3]) / 2;
      const lon = midLon + (p.x - cov.W / 2) * mpp / (111320 * Math.cos(midLat * Math.PI / 180));
      const lat = midLat - (p.y - cov.H / 2) * mpp / 110950;
      let best = Infinity;
      for (const w of waysByRef[p.ref] || []) for (let i = 0; i < w.length - 1; i++) best = Math.min(best, dseg([lat, lon], w[i], w[i + 1]));
      if (best > 1.0) offLine.push(`${p.ref}@${mpp} ${best.toFixed(1)}m`);
    }
  }
  check('plan C: every label center stays on its own taxiway line', offLine.length === 0, offLine.slice(0, 10).join('; ') || 'ok');
  // RJFF も拡大時に全 named ref
  const ff = (() => {
    for (const id of ids.slice().reverse()) {
      const ap = path.join(PACK, id, 'ap', 'RJFF.json');
      if (!fs.existsSync(ap)) continue;
      const d = JSON.parse(fs.readFileSync(ap, 'utf8'));
      const rel = d.ground && d.ground.file;
      if (rel && fs.existsSync(path.join(ROOT, rel))) return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    }
    return null;
  })();
  if (ff) {
    const cov = G.labelCoverage(ff, 2.0, 1);
    const set = new Set(cov.placed);
    const allF = G.taxiCandidates(ff).map((t) => t.ref);
    const miss = allF.filter((r) => !set.has(r));
    check('RJFF max zoom places every named TWY', miss.length === 0, miss.length ? `missing ${miss.join(',')}` : `${set.size}/${allF.length}`);
  }
}

if (fail.length) {
  console.error('FAIL ' + fail.length);
  fail.forEach((f) => console.error(' -', f));
  process.exit(1);
}
console.log('ALL PASS');
