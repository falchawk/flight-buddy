// WIND（Wind Limitation）。滑走路ごとに「どの風向から何ktまで」を1つの範囲で表示（背風・横風を分けない）。完全オフライン。
// 主たる出典は Applicable Performance Table / Wind Component Table REV6（値と印は表のとおり）。AOM と食い違えば AOM が優先。
// ほかの数値も SFJ 規程類（AOM REV31 / OM REV145 / OEN 050 REV1 / OEN 104 ISSUE 04/DEC/2025）で確認済みのものだけ。推測値は入れない。
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const REV = { aom: 'AOM REV32', om: 'OM REV145', oen050: 'OEN 050 REV1', oen104: 'OEN 104 ISSUE 04/DEC/2025', aac000: 'Attention All Crew No.000 運航Q&A（Rev.46）' };

  const WCT = {
    ref: 'Applicable Performance Table / Wind Component Table REV6（10/SEP/2026）',
    // 行＝機首からの風の角度 0〜180°（10°ごと・左右同じ）。値は許容風速 kt（gust 含む）。印は表のとおり
    // 列：RWYCC 6 DRY / 5 GOOD / 4 GOOD-MED / 3 MED / 2 MED-POOR / 1 POOR（着陸はさらに CAT I(1) RVR/CMV<1200m・CAT II/Autoland）
    TO_NEO: [
      ['*80', '*80', '*80', '*80', '*80', '*80'],  // 0°
      ['*80', '*80', '*80', '*80', '*80', '*80'],  // 10°
      ['*80', '*80', '*80', '73', '58', '43'],  // 20°
      ['76', '58', '58', '50', '40', '30'],  // 30°
      ['59', '45', '45', '38', '31', '23'],  // 40°
      ['49', '37', '37', '32', '26', '19'],  // 50°
      ['43', '33', '33', '28', '23', '17'],  // 60°
      ['40', '30', '30', '26', '21', '15'],  // 70°
      ['38', '29', '29', '25', '20', '15'],  // 80°
      ['38', '29', '29', '25', '20', '15'],  // 90°
      ['E31', '29', '29', '25', '20', '15'],  // 100°
      ['E28', 'E28', 'E28', '26', '21', '15'],  // 110°
      ['E25', 'E25', 'E25', 'E25', '23', '17'],  // 120°
      ['T23', 'T23', 'T23', 'T23', 'T23', '19'],  // 130°
      ['T19', 'T19', 'T19', 'T19', 'T19', 'T19'],  // 140°
      ['T17', 'T17', 'T17', 'T17', 'T17', 'T17'],  // 150°
      ['T15', 'T15', 'T15', 'T15', 'T15', 'T15'],  // 160°
      ['T15', 'T15', 'T15', 'T15', 'T15', 'T15'],  // 170°
      ['T15', 'T15', 'T15', 'T15', 'T15', 'T15'],  // 180°
    ],
    TO_CEO: [
      ['*80', '*80', '*80', '*80', '*80', '*80'],  // 0°
      ['*80', '*80', '*80', '*80', '*80', '*80'],  // 10°
      ['*80', '*80', '*80', '73', '58', '43'],  // 20°
      ['76', '58', '58', '50', '40', '30'],  // 30°
      ['59', '45', '45', '38', '31', '23'],  // 40°
      ['49', '37', '37', '32', '26', '19'],  // 50°
      ['43', '33', '33', '28', '23', '17'],  // 60°
      ['40', '30', '30', '26', '21', '15'],  // 70°
      ['38', '29', '29', '25', '20', '15'],  // 80°
      ['38', '29', '29', '25', '20', '15'],  // 90°
      ['38', '29', '29', '25', '20', '15'],  // 100°
      ['40', '30', '30', '26', '21', '15'],  // 110°
      ['T30', 'T30', 'T30', '28', '23', '17'],  // 120°
      ['T23', 'T23', 'T23', 'T23', 'T23', '19'],  // 130°
      ['T19', 'T19', 'T19', 'T19', 'T19', 'T19'],  // 140°
      ['T17', 'T17', 'T17', 'T17', 'T17', 'T17'],  // 150°
      ['T15', 'T15', 'T15', 'T15', 'T15', 'T15'],  // 160°
      ['T15', 'T15', 'T15', 'T15', 'T15', 'T15'],  // 170°
      ['T15', 'T15', 'T15', 'T15', 'T15', 'T15'],  // 180°
    ],
    LDG: [
      ['*80', '*80', '*80', '*80', '*80', '*80', '*80', 'H30'],  // 0°
      ['*80', '*80', '*80', '*80', '*80', '*80', '57', 'H30'],  // 10°
      ['*80', '*80', '*80', '73', '58', '43', '29', '29'],  // 20°
      ['76', '58', '58', '50', '40', '30', '20', '20'],  // 30°
      ['59', '45', '45', '38', '31', '23', '15', '15'],  // 40°
      ['49', '37', '37', '32', '26', '19', '13', '13'],  // 50°
      ['43', '33', '33', '28', '23', '17', '11', '11'],  // 60°
      ['40', '30', '30', '26', '21', '15', '10', '10'],  // 70°
      ['38', '29', '29', '25', '20', '15', '10', '10'],  // 80°
      ['38', '29', '29', '25', '20', '15', '10', '10'],  // 90°
      ['38', '29', '29', '25', '20', '15', '10', '10'],  // 100°
      ['40', '30', '30', '26', '21', '15', '10', '10'],  // 110°
      ['T30', 'T30', 'T30', '28', '23', '17', '11', '11'],  // 120°
      ['T23', 'T23', 'T23', 'T23', 'T23', '19', '13', '13'],  // 130°
      ['T19', 'T19', 'T19', 'T19', 'T19', 'T19', '15', 'T13'],  // 140°
      ['T17', 'T17', 'T17', 'T17', 'T17', 'T17', 'T17', 'T11'],  // 150°
      ['T15', 'T15', 'T15', 'T15', 'T15', 'T15', 'T15', 'T10'],  // 160°
      ['T15', 'T15', 'T15', 'T15', 'T15', 'T15', 'T15', 'T10'],  // 170°
      ['T15', 'T15', 'T15', 'T15', 'T15', 'T15', 'T15', 'T10'],  // 180°
    ],
  };
  // 印：* 制限なし（80 と表示）／ T 背風制限（15kt、CAT II/Autoland は 10kt）／ E エンジン制限 ／ H 向かい風 30kt 制限
  const MARKS = {
    '*': { label: '制限なし（80 と表示）', kind: 'none' },
    T: { label: '背風制限（15kt・CAT II/Autoland は 10kt）', kind: 'afm' },
    E: { label: 'エンジン制限', kind: 'eng' },
    H: { label: '向かい風 30kt 制限', kind: 'afm' },
    F: { label: '副操縦士操縦の条件からアプリで計算', kind: 'app' },
    '': { label: '横風制限（RCAM・会社の最大値）', kind: 'company' },
  };
  const COLS = { 6: 0, 5: 1, 4: 2, 3: 3, 2: 4, 1: 5, cat1: 6, cat2al: 7 };
  const COL_LABEL = { 6: 'RWYCC 6 DRY', 5: 'RWYCC 5 GOOD', 4: 'RWYCC 4 GOOD-MED', 3: 'RWYCC 3 MED', 2: 'RWYCC 2 MED-POOR', 1: 'RWYCC 1 POOR', cat1: 'CAT I(1) RVR/CMV<1200m', cat2al: 'CAT II/Autoland' };
  const RWYCC = { 6: '6 DRY', 5: '5 GOOD（WET 3mm以下 等）', 4: '4 GOOD TO MEDIUM', 3: '3 MEDIUM', 2: '2 MEDIUM TO POOR', 1: '1 POOR', 0: '0 LESS THAN POOR（離着陸不可）' };
  // 副操縦士（右席）が離着陸を操縦する場合。表には含まれないのでアプリで計算
  const FO = { xwFactor: 0.5, tw: 10, rwycc: [6, 5], ref: `${REV.om} 8-11-1(3)②` };
  const REFS = { rcam: `${REV.aom} LIM-AG-OPS RCAM`, tw: `${REV.aom} LIM-AG-OPS`, afs: `${REV.aom} LIM-AFS-20`, cat1: `${REV.om} 6-4-1(6)`, cat2: `${REV.om} 6-5-1(7)`, neoTo: REV.oen050 };

  const PILOTS = [
    { id: 'cap', label: '機長操縦' },
    { id: 'fo', label: '副操縦士操縦' },
  ];
  const TYPES = [{ id: 'ceo', label: 'CEO' }, { id: 'neo', label: 'NEO' }];
  const parseCell = (s) => { const m = String(s).match(/^([*TEH]?)(\d+)$/); return { mark: m[1], v: Number(m[2]), text: String(s), noLimit: m[1] === '*' }; };
  const fold = (th) => { const a = Math.abs((((th % 360) + 540) % 360) - 180); return a; }; // 0〜180
  function geom(xw, tw, a) { const t = (a * Math.PI) / 180, s = Math.abs(Math.sin(t)), c = Math.cos(t); let v = Infinity; if (s > 1e-9) v = Math.min(v, xw / s); if (c < -1e-9) v = Math.min(v, tw / -c); return v; }

  // 選択 → 使う列と条件
  function compute(sel) {
    const r = { permitted: true, reasons: [], cols: [], fo: null, notes: [] };
    if (!RWYCC[sel.rwycc] || Number(sel.rwycc) === 0) { r.permitted = false; r.reasons.push(`RWYCC 0：離着陸不可（${REFS.rcam}）`); }
    if (sel.pilot === 'fo' && !FO.rwycc.includes(Number(sel.rwycc))) { r.permitted = false; r.reasons.push(`副操縦士操縦は DRY / WET のみ（${FO.ref}）`); }
    if (!r.permitted) return r;
    r.table = sel.phase === 'LDG' ? WCT.LDG : sel.type === 'neo' ? WCT.TO_NEO : WCT.TO_CEO;
    r.tableName = sel.phase === 'LDG' ? 'Landing（ceo・neo 共通）' : sel.type === 'neo' ? 'Takeoff NEO' : 'Takeoff CEO';
    r.cols.push(String(sel.rwycc));
    if (sel.phase === 'LDG') {
      if (sel.appr === 'cat1low') r.cols.push('cat1');
      if (sel.appr === 'cat2' || sel.autoland) r.cols.push('cat2al');
    }
    if (sel.pilot === 'fo') {
      const xw90 = parseCell(r.table[9][COLS[sel.rwycc]]).v;
      r.fo = { xw: xw90 * FO.xwFactor, tw: FO.tw, xw90 };
    }
    return r;
  }
  // 表の行（10°ごと）の値。複数の列・副操縦士条件のうち最も厳しいもの
  function rowCell(lim, row) {
    let best = null;
    for (const c of lim.cols) { const cell = parseCell(lim.table[row][COLS[c]]); cell.col = c; if (!best || cell.v < best.v) best = cell; }
    if (lim.fo) { const g = Math.floor(geom(lim.fo.xw, lim.fo.tw, row * 10) + 1e-9); if (g < best.v) best = { mark: 'F', v: g, text: `F${g}`, col: 'fo' }; }
    return best;
  }
  // 任意の角度：10°の行ならその値、行の間は両隣の厳しい方（アプリ独自・安全側）
  function cellAt(lim, th) {
    const a = fold(th), lo = Math.floor(a / 10 + 1e-9), hi = Math.ceil(a / 10 - 1e-9);
    const c1 = rowCell(lim, lo), c2 = rowCell(lim, Math.min(hi, 18));
    let c = c2.v < c1.v ? { ...c2 } : { ...c1 };
    c.between = lo !== hi; c.rows = c.between ? [lo * 10, hi * 10] : [lo * 10];
    if (lim.fo && c.between) { const g = Math.floor(geom(lim.fo.xw, lim.fo.tw, a) + 1e-9); if (g < c.v) c = { mark: 'F', v: g, text: `F${g}`, col: 'fo', between: true, rows: c.rows }; }
    return c;
  }
  const vmax = (lim, th) => (lim.permitted ? cellAt(lim, th).v : 0);
  const norm = (d) => ((d % 360) + 360) % 360;
  const d3 = (d) => String(Math.round(norm(d)) || 360).padStart(3, '0');

  // ---------------------------------------------------------------- 空港・滑走路データ（SWIM AIP AD 2.12 の真方位＋AD 2.2 の磁気偏差）
  function magVar(prof) {
    const mv = prof?.swim?.aip?.magvar;
    if (mv && mv.deg != null) return { deg: Number(mv.deg) * (mv.dir === 'E' ? 1 : -1), text: `${mv.deg}°${mv.dir}${mv.year ? `（${mv.year}）` : ''}`, src: 'SWIM AIP AD 2.2' };
    if (prof?.magdec == null || prof.magdec === '') return null;
    const s = String(prof.magdec).trim();
    const m = s.match(/^(\d+(?:\.\d+)?)\s*([EW])$/);
    if (m) return { deg: Number(m[1]) * (m[2] === 'E' ? 1 : -1), text: `${m[1]}°${m[2]}`, src: '参考 NOAA' };
    // 0 と "0"（E/W なし）は 0°。`--`・空・NIL は欠損のまま除外
    if (/^0(?:\.0+)?$/.test(s)) return { deg: 0, text: '0°', src: '参考 NOAA' };
    return null;
  }
  // 戻り値: [{id, trueBrg, mag, src}]  mag = 真方位 − 偏差（東偏が＋）
  function runways(prof) {
    const mv = magVar(prof); if (!mv) return [];
    const aip = prof?.swim?.aip?.runways;
    if (aip?.length) return aip.filter((r) => r.trueBrg != null).map((r) => ({ id: r.id, trueBrg: Number(r.trueBrg), mag: norm(Number(r.trueBrg) - mv.deg), src: 'SWIM AIP AD 2.12' }));
    const out = [];
    for (const r of prof?.runways || []) {
      if (r.alignment == null) continue; const [a, b] = String(r.id).split('/');
      if (a) out.push({ id: a, trueBrg: Number(r.alignment), mag: norm(r.alignment - mv.deg), src: '参考 NOAA' });
      if (b) out.push({ id: b, trueBrg: norm(Number(r.alignment) + 180), mag: norm(r.alignment + 180 - mv.deg), src: '参考 NOAA' });
    }
    return out;
  }
  // METAR の風（真方位）。dddff(Gff)KT / VRB / dddVddd / MPS
  function parseMetarWind(raw) {
    const s = String(raw || '').replace(/\s+/g, ' ');
    const m = s.match(/\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)\b/); if (!m) return null;
    const k = m[4] === 'MPS' ? 1.94384 : 1;
    const w = { dir: m[1] === 'VRB' ? 'VRB' : Number(m[1]), spd: Math.round(Number(m[2]) * k), gust: m[3] ? Math.round(Number(m[3]) * k) : null, raw: m[0] };
    const v = s.slice(m.index + m[0].length).match(/^\s(\d{3})V(\d{3})\b/); if (v) { w.vfrom = Number(v[1]); w.vto = Number(v[2]); w.raw += ` ${v[1]}V${v[2]}`; }
    return w;
  }

  // ---------------------------------------------------------------- 状態
  const LSK = 'fb.wind';
  // v1.9.117 選択の保存は 12 時間で期限切れ（js/sel-store.js）。期限切れなら {} ＝ 既定（NEO・離陸）
  let windExpired = false;
  const lsGet = () => {
    try {
      if (!window.FBSel) return JSON.parse(localStorage.getItem(LSK) || '{}');
      const v = window.FBSel.get(LSK);
      if (v && typeof v === 'object') return v;
      // 期限切れ（保存はあるのに読めない）：手で入れた風（入力したデータ）だけは 12 時間の期限の対象外として残す
      const m = JSON.parse(localStorage.getItem('fb.windManual') || 'null');
      if (m?.src === 'manual') windExpired = m;
      return {};
    } catch { return {}; }
  };
  const st = Object.assign({ icao: null, rwy: null, pilot: 'cap', type: 'neo', phase: 'TO', rwycc: 6, appr: 'none', autoland: false, wind: null, qrLayout: 'list', qrSpan: 30 }, lsGet());
  if (windExpired) st.wind = windExpired;
  if (!['cap', 'fo'].includes(st.pilot)) st.pilot = 'cap'; // 旧版で保存された選択肢は機長操縦に戻す
  if (!['list', 'grid'].includes(st.qrLayout)) st.qrLayout = 'list';
  if (![20, 30, 40, '20', '30', '40'].includes(st.qrSpan)) st.qrSpan = 30;
  // AW-82（龍斗さん 2026-12-15 23:16「9. ok」）：更新後に一度だけ、前の版で保存した手入力の風を消す
  const INPUT_RESET_KEY = 'fb.windInputResetAW82';
  try {
    if (!localStorage.getItem(INPUT_RESET_KEY)) {
      if (st.wind && st.wind.src === 'manual') st.wind = null;
      localStorage.removeItem('fb.windManual');
      localStorage.setItem(INPUT_RESET_KEY, '1');
    }
  } catch { /* ignore */ }
  // 前の版の自動 METAR（src 'metar'）は空欄扱い
  if (st.wind && st.wind.src === 'metar') st.wind = null;
  if (st.wind && st.wind.src === 'manual' && !['manual', 'auto', 'empty'].includes(st.wind.mode)) st.wind = null;
  const save = () => { try { if (window.FBSel) window.FBSel.set(LSK, st); else localStorage.setItem(LSK, JSON.stringify(st)); } catch { /* ignore */ } };
  let ctxFn = () => ({ airports: [] });

  // ---------------------------------------------------------------- 評価
  // 滑走路番号×10°（05→050、16L→160、34R→340）。冊子（Wind Component Table_RWY別）と同じ磁方位。
  function rwyTableMag(rwy) {
    const n = parseInt(String(rwy?.id ?? ''), 10);
    if (!Number.isFinite(n)) return null;
    return norm(n * 10);
  }
  // 0–180° 表の「風向（磁）左／右」。滑走路番号×10°（05→050）。北は 360。
  function tableWindDirs(rwy, a) {
    const tableRwy = rwyTableMag(rwy);
    if (tableRwy == null) return '';
    if (a === 0) return d3(tableRwy);
    if (a === 180) return d3(tableRwy + 180);
    return `${d3(tableRwy - a)} ／ ${d3(tableRwy + a)}`;
  }
  // 風向（磁）を 10° に丸める。ちょうど 5°（例 335）は両隣を返し、呼び出し側で厳しい方を使う。
  function nearestWindTens(dirMag) {
    const d = norm(dirMag);
    const n = d / 10;
    const lo = Math.floor(n + 1e-12);
    const frac = n - lo;
    const rLo = norm(lo * 10);
    const rHi = norm((lo + 1) * 10);
    if (frac < 0.5 - 1e-9) return [rLo];
    if (frac > 0.5 + 1e-9) return [rHi];
    return rLo === rHi ? [rLo] : [rLo, rHi];
  }
  function officialCandidates(w, mv, tableRwy) {
    const toMag = (d) => (w.ref === 'true' ? norm(d - mv.deg) : norm(d));
    if (w.dir === 'VRB') return Array.from({ length: 19 }, (_, i) => ({ mag: null, th: i * 10, a: i * 10, row: i }));
    const seen = new Set();
    const mags = [];
    const add = (dir) => { for (const t of nearestWindTens(dir)) { if (!seen.has(t)) { seen.add(t); mags.push(t); } } };
    if (w.vfrom != null) {
      const a0 = toMag(w.vfrom), span = norm(w.vto - w.vfrom);
      for (let i = 0; i <= Math.floor(span); i++) add(norm(a0 + i));
      add(toMag(w.vto));
    } else add(toMag(w.dir));
    return mags.map((m) => { const th = norm(m - tableRwy), a = fold(th), row = Math.round(a / 10); return { mag: m, th, a, row }; });
  }
  function pickWorst(lim, cands, use, viaCellAt) {
    let worst = null;
    for (const cand of cands) {
      const cell = viaCellAt ? cellAt(lim, cand.th) : Object.assign({}, rowCell(lim, cand.row), { between: false, rows: [cand.row * 10] });
      const ratio = use / cell.v;
      if (!worst || ratio > worst.ratio + 1e-12 || (Math.abs(ratio - worst.ratio) <= 1e-12 && cell.v < worst.cell.v)) {
        worst = { th: cand.th, a: cand.a, cell, ratio, row: cand.row, mag: cand.mag };
      }
    }
    return worst;
  }

  function evaluate(lim, rwy, w, mv) {
    if (!w || w.spd == null || !Number.isFinite(w.spd)) return null;
    const use = w.gust != null && Number.isFinite(w.gust) && w.gust > w.spd ? w.gust : w.spd;
    const toMag = (d) => (w.ref === 'true' ? norm(d - mv.deg) : norm(d));
    const res = { use, usedGust: use !== w.spd, magDir: w.dir === 'VRB' ? null : toMag(w.dir) };
    if (!lim.permitted) { res.state = 'ng'; res.msg = '離着陸不可の条件'; return res; }
    if (use === 0) { res.state = 'ok'; res.msg = '静穏'; return res; }

    // 精密：AIP 真方位−偏差（1°）、行の間は厳しい方（従来どおり。表示・注意判定用）
    let thsP;
    if (w.dir === 'VRB') thsP = Array.from({ length: 181 }, (_, i) => ({ th: i, a: i, row: Math.round(i / 10) }));
    else if (w.vfrom != null) {
      const a0 = toMag(w.vfrom), span = norm(w.vto - w.vfrom);
      thsP = Array.from({ length: Math.floor(span) + 1 }, (_, i) => { const th = norm(a0 + i - rwy.mag); return { th, a: fold(th), row: Math.round(fold(th) / 10) }; });
      const thE = norm(toMag(w.vto) - rwy.mag); thsP.push({ th: thE, a: fold(thE), row: Math.round(fold(thE) / 10) });
    } else { const th = norm(res.magDir - rwy.mag); thsP = [{ th, a: fold(th), row: Math.round(fold(th) / 10) }]; }
    // AW-82：自動で入れた METAR は 10° に丸めた値で判定し、注意の判定だけ丸める前の磁方位で行う
    const thsPx = w.exactMag != null && w.dir !== 'VRB' && w.vfrom == null
      ? (() => { const th = norm(w.exactMag - rwy.mag); return [{ th, a: fold(th), row: Math.round(fold(th) / 10) }]; })()
      : thsP;
    const preciseWorst = pickWorst(lim, thsPx, use, true);
    const preciseState = use > preciseWorst.cell.v ? 'ng' : 'ok';

    // 判定：冊子と同じく滑走路番号×10°と、風向を 10° に丸めた値（ちょうど 5° は厳しい方）
    const tableRwy = rwyTableMag(rwy);
    const officialCands = tableRwy != null ? officialCandidates(w, mv, tableRwy) : thsP;
    const officialWorst = pickWorst(lim, officialCands, use, false);
    const officialState = use > officialWorst.cell.v ? 'ng' : 'ok';

    res.worst = officialWorst;
    res.precise = { state: preciseState, worst: preciseWorst };
    res.tableRwy = tableRwy;
    res.tableRows = officialWorst ? [officialWorst.row * 10] : [];
    if (res.magDir != null) { const t = (norm(res.magDir - rwy.mag) * Math.PI) / 180; res.hw = use * Math.cos(t); res.xw = use * Math.abs(Math.sin(t)); res.xwSide = Math.sin(t) >= 0 ? 'R' : 'L'; res.angle = fold(res.magDir - rwy.mag); }
    const c = officialWorst.cell;
    const aTxt = Number.isInteger(+officialWorst.a.toFixed(1)) ? officialWorst.a.toFixed(0) : officialWorst.a.toFixed(1);
    res.msg = `許容 ${c.text}kt（${w.dir === 'VRB' ? '全周で最も厳しい角度 ' : ''}${aTxt}°・${MARKS[c.mark]?.label || ''}${c.col && c.col !== 'fo' ? `・${COL_LABEL[c.col]}` : ''}）`;
    if (officialState === 'ng') res.state = 'ng';
    else if (preciseState === 'ng') {
      res.state = 'chk';
      res.caution = `滑走路番号×10°の表では OK／正確な磁方位（${Number(rwy.mag).toFixed(1)}°M）で計算すると許容 ${preciseWorst.cell.v}kt を超える`;
    } else res.state = 'ok';
    return res;
  }

  // ---------------------------------------------------------------- 図（北が上・磁方位）
  function diagram(lim, rwy, ev, w, mv) {
    const C = 160, R = 124, MAX = 50, k = R / MAX;
    const pt = (dirMag, v) => { const a = (dirMag * Math.PI) / 180; const r = Math.min(v, MAX) * k; return [C + r * Math.sin(a), C - r * Math.cos(a)]; };
    const parts = [];
    for (let v = 10; v <= MAX; v += 10) parts.push(`<circle cx="${C}" cy="${C}" r="${v * k}" class="wl-ring"/>`, `<text x="${C + 3}" y="${C - v * k + 11}" class="wl-ringlab">${v}</text>`);
    for (let d = 0; d < 360; d += 30) { const [x, y] = pt(d, MAX); parts.push(`<line x1="${C}" y1="${C}" x2="${x}" y2="${y}" class="wl-spoke"/>`); const [tx, ty] = pt(d, MAX + 7.5); parts.push(`<text x="${tx}" y="${ty + 4}" class="wl-dirlab">${d === 0 ? 'N' : d3(d)}</text>`); }
    if (lim.permitted) {
      const poly = []; for (let i = 0; i < 720; i++) { const th = i / 2; poly.push(pt(rwy.mag + th, vmax(lim, th)).map((n) => n.toFixed(1)).join(',')); }
      parts.push(`<polygon points="${poly.join(' ')}" class="wl-env"/>`);
      // エンジン制限（E）の範囲を強調
      for (const sgn of [1, -1]) for (let row = 0; row <= 18; row++) {
        const c = rowCell(lim, row); if (c.mark !== 'E') continue;
        const p = [`${C},${C}`]; for (let a = row * 10 - 5; a <= row * 10 + 5; a += 0.5) p.push(pt(rwy.mag + sgn * a, vmax(lim, a)).map((n) => n.toFixed(1)).join(','));
        parts.push(`<polygon points="${p.join(' ')}" class="wl-eng"/>`);
      }
    } else parts.push(`<text x="${C}" y="${C - 40}" class="wl-nolab">離着陸不可</text>`);
    const a = (rwy.mag * Math.PI) / 180, L = 62, W = 7, ux = Math.sin(a), uy = -Math.cos(a), px = -uy, py = ux;
    const c4 = [[-L, -W], [L, -W], [L, W], [-L, W]].map(([l, w2]) => `${(C + ux * l + px * w2).toFixed(1)},${(C + uy * l + py * w2).toFixed(1)}`).join(' ');
    parts.push(`<polygon points="${c4}" class="wl-rwy"/>`);
    parts.push(`<line x1="${C - ux * (L - 14)}" y1="${C - uy * (L - 14)}" x2="${C + ux * (L - 6)}" y2="${C + uy * (L - 6)}" class="wl-rwyc" marker-end="url(#wl-arr)"/>`);
    const [lx, ly] = [C - ux * (L + 13), C - uy * (L + 13)];
    parts.push(`<text x="${lx}" y="${ly + 4}" class="wl-rwylab">${esc(rwy.id)}</text>`);
    if (ev && w && w.dir !== 'VRB' && ev.magDir != null) {
      const cls = ev.state === 'ok' ? 'ok' : 'ng';
      if (w.vfrom != null) { const fa = (w.ref === 'true' ? norm(w.vfrom - mv.deg) : w.vfrom), span = norm(w.vto - w.vfrom); const arc = []; for (let i = 0; i <= span; i += 2) arc.push(pt(fa + i, ev.use).map((n) => n.toFixed(1)).join(',')); parts.push(`<polyline points="${arc.join(' ')}" class="wl-varc ${cls}"/>`); }
      if (ev.usedGust) { const [mx, my] = pt(ev.magDir, w.spd); parts.push(`<circle cx="${mx}" cy="${my}" r="3.5" class="wl-wmean ${cls}"/>`); }
      const [x, y] = pt(ev.magDir, ev.use); const [x2, y2] = pt(ev.magDir, Math.max(ev.use - 9, 0));
      parts.push(`<line x1="${x}" y1="${y}" x2="${x2}" y2="${y2}" class="wl-wline ${cls}" marker-end="url(#wl-arr2)"/>`, `<circle cx="${x}" cy="${y}" r="6" class="wl-wdot ${cls}"/>`);
    }
    return `<svg viewBox="0 0 320 320" class="wl-svg" role="img" aria-label="風向別の許容風速"><defs><marker id="wl-arr" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L10 5L0 10z" class="wl-arrow"/></marker><marker id="wl-arr2" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" orient="auto"><path d="M0 0L10 5L0 10z" class="wl-arrow2"/></marker></defs>${parts.join('')}</svg>`;
  }


  // ---------------------------------------------------------------- 早見表（ATIS/METAR の通報風向 ±範囲。手入力欄とは独立）
  function parseAtisWind(text) {
    const raw = String(text || '');
    if (!raw.trim()) return null;
    const identM = raw.match(/^\s*ATIS\s+[A-Z0-9]{4}(?:\s+([A-Z]))?\b/m);
    const ident = identM && identM[1] ? identM[1] : null;
    const mTime = raw.match(/\bM(\d{4})\b/);
    const z6 = raw.match(/\b(\d{2})(\d{4})Z\b/);
    const timeZ = mTime ? mTime[1] : (z6 ? z6[2] : null);
    const ddhhmm = z6 ? (z6[1] + z6[2]) : null;
    const w = parseMetarWind(raw);
    const closed = !w && /\bCLOSE\b/i.test(raw);
    if (!w && !closed && !ident && !timeZ) return null;
    return { dir: w?.dir ?? null, spd: w?.spd ?? null, gust: w?.gust ?? null, vfrom: w?.vfrom, vto: w?.vto, ident, timeZ, ddhhmm, close: closed, raw: w?.raw || (closed ? 'CLOSE' : '') };
  }
  function jstHM(d) {
    if (!d || Number.isNaN(d.getTime())) return '';
    const t = new Date(d.getTime() + 9 * 3600 * 1000);
    return `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')} JST`;
  }
  function obsDate(ddhhmm, fetchedAt) {
    if (!ddhhmm) return fetchedAt ? new Date(fetchedAt) : null;
    const base = fetchedAt ? new Date(fetchedAt) : new Date();
    if (Number.isNaN(base.getTime())) return null;
    const y = base.getUTCFullYear(), mo = base.getUTCMonth();
    const dd = Number(ddhhmm.slice(0, 2)), hh = Number(ddhhmm.slice(2, 4)), mm = Number(ddhhmm.slice(4, 6));
    let d = new Date(Date.UTC(y, mo, dd, hh, mm, 0));
    const diff = d.getTime() - base.getTime();
    if (diff > 20 * 86400000) d = new Date(Date.UTC(y, mo - 1, dd, hh, mm, 0));
    else if (diff < -20 * 86400000) d = new Date(Date.UTC(y, mo + 1, dd, hh, mm, 0));
    return d;
  }
  // 早見表の中心（磁、10°）。ちょうど 5° は上側（335→340）
  function qrCenterMag(dirMag) {
    const d = norm(dirMag);
    const n = d / 10;
    const lo = Math.floor(n + 1e-12);
    const frac = n - lo;
    return norm(frac < 0.5 - 1e-9 ? lo * 10 : (lo + 1) * 10);
  }
  function qrDirs(center, span) {
    const out = [];
    for (let a = -span; a <= span; a += 10) out.push(norm(center + a));
    return out;
  }
  function qrUse(w) {
    if (!w || w.spd == null || !Number.isFinite(w.spd)) return null;
    return w.gust != null && Number.isFinite(w.gust) && w.gust > w.spd ? w.gust : w.spd;
  }
  function qrSpdText(dir, w) {
    const d = dir === 'VRB' ? 'VRB' : d3(dir);
    const s = String(w.spd).padStart(2, '0');
    return `${d}/${s}${w.gust != null && Number.isFinite(w.gust) ? `G${w.gust}` : ''}`;
  }
  // ---------------------------------------------------------------- v1.9.135 VRB のときの早見表の真ん中
  // 龍斗さん 2026-12-15 01:11「１番最後に基準の風が出ていた時の風をベースにプラマイ30°とかにして」
  //   12:03「ATISも含む。」「…それの基準(真ん中)の風向の話だよ。」「見つからない時はランウェイの向きでいいよ」
  //   12:24「全てそのとおりです。さかのぼるのは３時間前まで。特に表の上には書かなくていい。」
  // ATIS はパックに最新の1通しかないので、この端末で見た ATIS（パック・LIVE）を localStorage に3時間分だけ覚えておく。
  // 取得はしない（SWIM への問い合わせは増えない）。
  const ATIS_HIST_KEY = 'fb.windAtisHist';
  const VRB_LOOKBACK_MS = 3 * 3600 * 1000;
  function atisHistLoad() { try { const o = JSON.parse(localStorage.getItem(ATIS_HIST_KEY) || '{}'); return o && typeof o === 'object' ? o : {}; } catch { return {}; } }
  function atisTimeMs(text, fetchedAt) {
    const p = parseAtisWind(text); if (!p) return null;
    const d = p.ddhhmm ? obsDate(p.ddhhmm, fetchedAt) : (fetchedAt ? new Date(fetchedAt) : null);
    return d && !Number.isNaN(d.getTime()) ? d.getTime() : null;
  }
  // airports: [{icao, atis, atisLive}]。見た ATIS を記録し、3時間より古いもの（と1時間以上先のもの）を捨てる
  function rememberAtis(airports, now = Date.now()) {
    const h = atisHistLoad(); let changed = false;
    for (const ap of airports || []) {
      if (!ap || !ap.icao) continue;
      for (const a of [ap.atis, ap.atisLive]) {
        if (!a || !a.text) continue;
        const t = atisTimeMs(a.text, a.fetchedAt); if (t == null) continue;
        const arr = Array.isArray(h[ap.icao]) ? h[ap.icao] : [];
        if (!arr.some((e) => e.t === t && e.text === a.text)) { arr.push({ t, text: a.text, fetchedAt: a.fetchedAt || null }); changed = true; }
        h[ap.icao] = arr;
      }
    }
    for (const k of Object.keys(h)) {
      const before = (h[k] || []).length;
      h[k] = (h[k] || []).filter((e) => e && Number.isFinite(e.t) && e.t >= now - VRB_LOOKBACK_MS - 600000 && e.t <= now + 3600000).sort((x, y) => y.t - x.t).slice(0, 24);
      if (h[k].length !== before) changed = true;
      if (!h[k].length) { delete h[k]; changed = true; }
    }
    if (changed) { try { localStorage.setItem(ATIS_HIST_KEY, JSON.stringify(h)); } catch { /* ignore */ } }
    return h;
  }
  // 真ん中（磁）：ATIS・METAR のうち、3時間前までで一番新しい「風向が出ている」報の風向。無ければ選択中の滑走路の磁方位
  function vrbCenter(ap, mv, rwy, now = Date.now()) {
    const cands = [];
    const inWin = (t) => Number.isFinite(t) && t <= now && t >= now - VRB_LOOKBACK_MS;
    const seen = new Set();
    const addAtis = (text, fetchedAt) => {
      if (!text || seen.has(text)) return; seen.add(text);
      const p = parseAtisWind(text); if (!p || p.dir == null || p.dir === 'VRB' || p.spd === 0) return; // 00000KT（静穏）は風向の出ている報として数えない
      const t = atisTimeMs(text, fetchedAt); if (!inWin(t)) return;
      cands.push({ t, mag: norm(p.dir), src: 'atis' });
    };
    addAtis(ap?.atis?.text, ap?.atis?.fetchedAt);
    addAtis(ap?.atisLive?.text, ap?.atisLive?.fetchedAt);
    const hist = atisHistLoad()[ap?.icao] || [];
    for (const e of hist) addAtis(e.text, e.fetchedAt);
    for (const m of ap?.metars || (ap?.metar ? [ap.metar] : [])) {
      const p = m?.raw ? parseMetarWind(m.raw) : null;
      if (!p || p.dir == null || p.dir === 'VRB' || p.spd === 0 || !mv) continue; // 00000KT（静穏）は風向の出ている報として数えない
      const t = m.obsTime ? new Date(m.obsTime).getTime() : NaN; if (!inWin(t)) continue;
      cands.push({ t, mag: norm(p.dir - mv.deg), src: 'metar' });
    }
    if (cands.length) {
      // 同じ時刻なら ATIS（磁方位のまま）を先に
      cands.sort((a, b) => b.t - a.t || (a.src === b.src ? 0 : a.src === 'atis' ? -1 : 1));
      return { mag: cands[0].mag, from: cands[0].src, t: cands[0].t };
    }
    return { mag: norm(rwy.mag), from: 'rwy', t: null };
  }
  // AW-82：入力欄が空欄（またはボタンで自動入力）のときは、取れている ATIS（LIVE 含む）・METAR のうち一番新しい報。同じ時刻なら ATIS
  // 龍斗さん 2026-12-15 13:13「取れている中で１番新しいもの。時間が同じならATIS」、23:08 ④「ok」（LIVE ATIS を含める）
  function newestReport(ap, mv) {
    const cands = [];
    const atisCand = (a, live) => {
      if (!a || !a.text) return null;
      const p = parseAtisWind(a.text); if (!p) return null;
      const t = atisTimeMs(a.text, a.fetchedAt);
      return { kind: 'atis', p, obj: a, t: t == null ? -Infinity : t, live, close: !!p.close, ok: p.spd != null && Number.isFinite(p.spd) && p.dir != null };
    };
    const c1 = atisCand(ap?.atis, false); if (c1) cands.push(c1);
    if (ap?.atisLive?.text && ap.atisLive.text !== ap?.atis?.text) { const c2 = atisCand(ap.atisLive, true); if (c2) cands.push(c2); }
    const metar = ap?.metar?.raw ? parseMetarWind(ap.metar.raw) : null;
    if (metar) {
      const t = ap.metar?.obsTime ? new Date(ap.metar.obsTime).getTime() : NaN;
      cands.push({ kind: 'metar', p: metar, obj: ap.metar, t: Number.isFinite(t) ? t : -Infinity, ok: metar.spd != null && Number.isFinite(metar.spd) && metar.dir != null && (metar.dir === 'VRB' || !!mv) });
    }
    const packAtis = cands.find((c) => c.kind === 'atis' && !c.live) || null;
    const usable = cands.filter((c) => c.ok);
    if (!usable.length) {
      if (packAtis?.close && !metar) return { note: 'ATIS は CLOSE で、METAR もありません。' };
      if (!cands.length) return { note: 'この空港の ATIS / METAR がありません。' };
      return { note: '通報風を読み取れませんでした。' };
    }
    usable.sort((a, b) => b.t - a.t || (a.kind === b.kind ? 0 : a.kind === 'atis' ? -1 : 1));
    const c = usable[0];
    const p = c.p;
    if (c.kind === 'atis') {
      const w = { dir: p.dir, spd: p.spd, gust: p.gust, vfrom: p.vfrom, vto: p.vto, ref: 'mag', src: 'atis' };
      return { wind: w, src: 'atis', label: qrSourceLabel('atis', w, p, c.obj, mv) };
    }
    const w = { dir: p.dir, spd: p.spd, gust: p.gust, vfrom: p.vfrom, vto: p.vto, ref: 'true', src: 'metar', obs: c.obj?.obsTime || null, raw: p.raw };
    const why = packAtis?.close ? 'ATIS CLOSE のため ' : '';
    const atisOk = packAtis ? packAtis.ok : false;
    return { wind: w, src: 'metar', fallback: !!why || !!(ap?.atis && !atisOk), label: qrSourceLabel('metar', w, p, c.obj, mv, why) };
  }
  function quickrefResolve(ap, mv) { return newestReport(ap, mv); }
  // METAR（真）→ 磁にして 10° 単位に四捨五入（335→340、334→330）。龍斗さん 23:16「それから10°単位で丸めて。」23:23「ok」
  function metarMagRounded(dirTrue, mv) {
    const exact = norm(dirTrue - mv.deg);
    const r = qrCenterMag(exact);
    return { rounded: r === 0 ? 360 : r, exact };
  }
  // 報の風を計算用（磁）にする。METAR は磁方位に直して 10° に丸め、丸める前の値を exactMag に持つ
  function reportCalcWind(src, mv) {
    const w = src?.wind; if (!w) return null;
    if (src.src === 'metar' && w.dir !== 'VRB' && mv) {
      const m = metarMagRounded(w.dir, mv);
      const o = { ...w, dir: m.rounded, ref: 'mag', exactMag: m.exact };
      if (w.vfrom != null) { o.vfrom = norm(w.vfrom - mv.deg); o.vto = norm(w.vto - mv.deg); }
      return o;
    }
    return { ...w };
  }
  function reportFieldWind(src, mv) {
    const c = reportCalcWind(src, mv); if (!c) return null;
    return { dir: c.dir, spd: c.spd, gust: c.gust ?? null };
  }
  // 入力欄の状態：'empty'（空欄・片方だけ）／'auto'（ボタンで自動入力）／'manual'（手入力）
  function inputMode() {
    const x = st.wind;
    if (!x || x.src !== 'manual') return 'empty';
    if (x.mode === 'auto' && x.icao === st.icao) return 'auto';
    if (x.mode === 'manual' && x.icao === st.icao && x.dir != null && x.spd != null && Number.isFinite(x.spd)) return 'manual';
    return 'empty';
  }
  function qrSourceLabel(kind, w, parsed, srcObj, mv, prefix = '') {
    const z = kind === 'atis' ? (parsed.timeZ || null) : (w.obs ? new Date(w.obs).toISOString().slice(11, 16).replace(':', '') : null);
    const when = kind === 'atis'
      ? jstHM(obsDate(parsed.ddhhmm, srcObj?.fetchedAt) || (z ? obsDate(null, srcObj?.fetchedAt && `${String(srcObj.fetchedAt).slice(0, 11)}${z.slice(0, 2)}:${z.slice(2)}:00Z`) : (srcObj?.fetchedAt ? new Date(srcObj.fetchedAt) : null)))
      : jstHM(w.obs ? new Date(w.obs) : (srcObj?.obsTime ? new Date(srcObj.obsTime) : null));
    const zTxt = z ? `${z.slice(0, 2)}${z.slice(2)}Z` : '';
    if (kind === 'atis') {
      const id = parsed.ident ? ` ${parsed.ident}` : '';
      // VRB のときは「磁」を付けない（龍斗さん 2026-12-15 23:03「おすすめでいいよ。」案2）
      if (w.dir === 'VRB') return `${prefix}ATIS${id}${zTxt ? ` ${zTxt}` : ''} ${qrSpdText(w.dir, w)}${when ? `（${when}）` : ''}`;
      const j = when ? `・${when}` : '';
      return `${prefix}ATIS${id}${zTxt ? ` ${zTxt}` : ''} ${qrSpdText(w.dir, w)}（磁${j}）`;
    }
    if (w.dir === 'VRB') {
      // VRB のときは「真」を付けない（龍斗さん 2026-12-15 23:03「おすすめでいいよ。」案2）
      return prefix + 'METAR' + (zTxt ? ' ' + zTxt : '') + ' ' + qrSpdText('VRB', w) + (when ? '（' + when + '）' : '');
    }
    const magDir = qrCenterMag(norm(w.dir - mv.deg));
    const trueTxt = qrSpdText(w.dir, w);
    const magTxt = qrSpdText(magDir, w);
    const j = when ? `・${when}` : '';
    return `${prefix}METAR${zTxt ? ` ${zTxt}` : ''} ${trueTxt}（真）→ ${magTxt}（磁${j}）`;
  }
  function quickrefRows(lim, rwy, w, mv, span) {
    const sp = Number(span);
    if (![20, 30, 40].includes(sp)) return { ok: false, reason: 'span' };
    if (!lim?.permitted) return { ok: false, reason: 'unpermitted' };
    if (!w || w.dir == null || w.dir === 'VRB' || w.spd == null || !Number.isFinite(w.spd)) return { ok: false, reason: 'no-dir' };
    if (!rwy || !mv) return { ok: false, reason: 'no-rwy' };
    const tableRwy = rwyTableMag(rwy);
    if (tableRwy == null) return { ok: false, reason: 'no-rwy' };
    const magDir = w.ref === 'true' ? norm(w.dir - mv.deg) : norm(w.dir);
    const center = qrCenterMag(magDir);
    const use = qrUse(w);
    const rows = qrDirs(center, sp).map((dir) => {
      const offA = fold(norm(dir - tableRwy)), offRow = Math.round(offA / 10);
      const off = rowCell(lim, offRow);
      const prec = cellAt(lim, norm(dir - rwy.mag));
      return { dir, off, prec, caut: prec.v < off.v, state: use != null && use > off.v ? 'ng' : 'ok', officialAngle: offA, officialRow: offRow };
    });
    return { ok: true, center, magDir, use, usedGust: use !== w.spd, rows };
  }
  function qrMarkCls(c) { return ({ '*': 'nl', T: 't', E: 'e', H: 'h', F: 'f', '': 'x' }[c.mark]); }
  // AW-82：used = 入力欄の状態から決めた風 { manual, wind, label }。手入力ならその風、それ以外は一番新しい報
  function renderQuickref(lim, rwy, ap, mv, used) {
    const span = Number(st.qrSpan) || 30;
    const layout = st.qrLayout === 'grid' ? 'grid' : 'list';
    const src = used && used.manual ? { wind: used.wind, src: 'manual', label: used.label } : quickrefResolve(ap, mv);
    // v1.9.134 通報が VRB のとき：真ん中だけを差し替える（行の作り方・±の幅・判定の風速は今のまま）
    let rowWind = src.wind;
    if (src.wind && src.wind.dir === 'VRB' && rwy) {
      const c = vrbCenter(ap, mv, rwy);
      rowWind = { dir: c.mag, spd: src.wind.spd, gust: src.wind.gust, ref: 'mag', src: src.wind.src };
    }
    const cond = [
      st.phase === 'TO' ? '離陸' : '着陸',
      st.pilot === 'fo' ? '副操縦士操縦' : '機長操縦',
      String(st.type || '').toUpperCase(),
      `RWYCC ${RWYCC[st.rwycc] || st.rwycc}`,
    ];
    if (st.phase === 'LDG' && st.appr === 'cat1low') cond.push('CAT I RVR/CMV<1200m');
    if (st.phase === 'LDG' && (st.appr === 'cat2' || st.autoland)) cond.push('CAT II/Autoland');
    const head = `<div class="wl-qr">
      <div class="wl-qr-h">
        <div class="wl-h2">早見表 <span class="hint">通報の ±${span}°</span></div>
        ${seg('qrSpan', [{ id: 20, label: '±20°' }, { id: 30, label: '±30°' }, { id: 40, label: '±40°' }], span)}
        ${seg('qrLayout', [{ id: 'list', label: 'リスト' }, { id: 'grid', label: 'ストリップ' }], layout)}
      </div>`;
    const footNote = lim.permitted && rwy
      ? `<p class="wl-qr-note">数字は滑走路番号×10°と風向 10° の表。⚠ は正確な磁方位（${Number(rwy.mag).toFixed(1)}°M）だと許容がより厳しい行。</p>`
      : '';
    if (!lim.permitted) {
      return `${head}<p class="wl-qr-meta">${esc(cond.join(' ／ '))}</p><p class="hint wl-small">${(lim.reasons || []).map(esc).join('<br>') || '離着陸不可の条件です。'}</p>${footNote}</div>`;
    }
    if (src.note || !src.wind) {
      return `${head}<p class="wl-qr-meta">${src.label ? `${esc(src.label)} ／ ` : ''}${esc(cond.join(' ／ '))}</p><p class="hint wl-small">${esc(src.note || '通報風がありません。')}</p>${footNote}</div>`;
    }
    const tbl = quickrefRows(lim, rwy, rowWind, mv, span);
    if (!tbl.ok) {
      return `${head}<p class="wl-qr-meta">${esc(src.label || '')} ／ ${esc(cond.join(' ／ '))}</p><p class="hint wl-small">早見表を作れませんでした。</p>${footNote}</div>`;
    }
    const meta = `<p class="wl-qr-meta">${esc(src.label)} ／ ${esc(cond.join(' ／ '))}</p>`;
    if (layout === 'list') {
      const body = tbl.rows.map((r) => {
        const cur = r.dir === tbl.center;
        const stt = cur ? `<span class="rep">通報</span><span class="st">${r.state === 'ng' ? 'NG' : 'OK'}</span>` : `<span class="st">${r.state === 'ng' ? 'NG' : 'OK'}</span>`;
        const caut = r.caut ? `<span class="wl-qr-caut">⚠ 精密 ${esc(r.prec.text)}</span>` : '';
        return `<tr class="${r.state}${cur ? ' cur' : ''}"><td>${d3(r.dir)}°</td><td class="m-${qrMarkCls(r.off)}">${esc(r.off.text)}<small>kt</small></td><td>${stt}${caut}</td></tr>`;
      }).join('');
      return `${head}${meta}<table class="wl-qr-list"><thead><tr><th>風向（磁）</th><th>許容</th><th></th></tr></thead><tbody>${body}</tbody></table>${footNote}</div>`;
    }
    const cells = tbl.rows.map((r) => {
      const cur = r.dir === tbl.center;
      const tag = cur ? `通報 ${r.state === 'ng' ? 'NG' : 'OK'}` : (r.state === 'ng' ? 'NG' : 'OK');
      const caut = r.caut ? `<span class="caut">⚠ ${esc(r.prec.text)}</span>` : '';
      return `<div class="wl-qr-cell ${r.state}${cur ? ' cur' : ''}"><span class="d">${d3(r.dir)}°</span><span class="v m-${qrMarkCls(r.off)}">${esc(r.off.text)}<small>kt</small></span><span class="tag">${tag}</span>${caut}</div>`;
    }).join('');
    return `${head}${meta}<div class="wl-qr-grid s${span}">${cells}</div>${footNote}</div>`;
  }

  // ---------------------------------------------------------------- 画面
  const seg = (name, items, cur) => `<div class="vchips wl-seg" data-k="${name}">${items.map((i) => `<button type="button" class="chip${String(i.id) === String(cur) ? ' active' : ''}" data-v="${esc(i.id)}">${esc(i.label)}${i.sub ? `<small>${esc(i.sub)}</small>` : ''}</button>`).join('')}</div>`;
  function render() {
    const root = document.getElementById('wind-root'); if (!root) return;
    const ctx = ctxFn();
    rememberAtis(ctx.airports);
    const aps = ctx.airports.filter((a) => runways(a.profile).length);
    if (!aps.length) { root.innerHTML = '<p class="hint">滑走路データのある空港がありません（SETTINGS で空港を選び、パックをダウンロードしてください）。</p>'; return; }
    if (!aps.some((a) => a.icao === st.icao)) st.icao = aps[0].icao;
    const ap = aps.find((a) => a.icao === st.icao), rws = runways(ap.profile), mv = magVar(ap.profile);
    if (!rws.some((r) => r.id === st.rwy)) st.rwy = rws[0].id;
    const rwy = rws.find((r) => r.id === st.rwy);
    const metarW = parseMetarWind(ap.metar?.raw);
    if (st.wind && st.wind.icao && st.wind.icao !== ap.icao) st.wind = null; // 空港が変わったら空欄
    if (st.phase === 'TO') { st.autoland = false; st.appr = 'none'; }
    save();
    const lim = compute(st);
    // AW-82：使う風＝手入力（風向と風速の両方があるとき）ならその風（磁）、それ以外は一番新しい ATIS/METAR
    const mode = inputMode();
    const rep_ = newestReport(ap, mv);
    let w, usedLabel;
    if (mode === 'manual') {
      w = { dir: st.wind.dir, spd: st.wind.spd, gust: st.wind.gust, ref: 'mag', src: 'manual' };
      usedLabel = '手入力 ' + qrSpdText(w.dir, w) + '（磁）';
    } else {
      w = reportCalcWind(rep_, mv);
      usedLabel = null;
    }
    const fields = mode === 'manual' ? { dir: st.wind.dir, spd: st.wind.spd, gust: st.wind.gust }
      : mode === 'auto' ? (reportFieldWind(rep_, mv) || { dir: null, spd: null, gust: null })
      : { dir: st.wind?.dir ?? null, spd: st.wind?.spd ?? null, gust: st.wind?.gust ?? null };
    const ev = w && w.dir != null && w.spd != null ? evaluate(lim, rwy, w, mv) : null;
    // 見出し「風 …」：手入力なら「手入力」、それ以外は早見表・判定と同じ一番新しい ATIS/METAR のラベル（早見表の上の行と同じ書き方）。
    // 報がなければ今までどおり（METAR があればその METAR、なければ「手入力」）
    // 龍斗さん 2026-12-18 11:42「1 見出しも実際に合わせて新しいのに変えて」、11:44「大丈夫です。お願いします。」
    const headLabel = mode !== 'manual' && rep_?.wind && rep_?.label ? rep_.label : null;
    const headSrc = mode === 'manual' ? 'manual' : (headLabel ? 'rep' : (metarW ? 'metar' : 'manual'));

    const optAp = aps.map((a) => `<option value="${esc(a.icao)}"${a.icao === st.icao ? ' selected' : ''}>${esc(a.label)}</option>`).join('');
    const optRw = rws.map((r) => `<option value="${esc(r.id)}"${r.id === st.rwy ? ' selected' : ''}>${esc(r.id)}・${d3(r.mag)}°M</option>`).join('');
    const optCc = [6, 5, 4, 3, 2, 1, 0].map((n) => `<option value="${n}"${Number(st.rwycc) === n ? ' selected' : ''}>${esc(RWYCC[n])}</option>`).join('');
    const tag = (c) => { const k = c.mark === '' && (c.col === 'cat1' || c.col === 'cat2al') ? 'om' : MARKS[c.mark]?.kind; if (k === 'om') return '<span class="wl-tag om">OM 運用制限</span>'; return k === 'afm' ? '<span class="wl-tag afm">AFM LIMITATION・超過不可</span>' : k === 'company' ? '<span class="wl-tag co">会社最大値・一時超過可</span>' : k === 'eng' ? '<span class="wl-tag eng">エンジン制限</span>' : k === 'app' ? '<span class="wl-tag om">アプリ計算</span>' : ''; };
    const markCls = (c) => ({ '*': 'nl', T: 't', E: 'e', H: 'h', F: 'f', '': 'x' }[c.mark]);

    // 早見（真横 90°・真後ろ 180°）と、角度別の表（左右の磁方位つき）
    let summary = '', table = '';
    if (lim.permitted) {
      const c90 = rowCell(lim, 9), c180 = rowCell(lim, 18), c0 = rowCell(lim, 0);
      const box = (name, c) => `<div class="wl-sum"><span class="wl-lk">${name}</span><span class="wl-lv m-${markCls(c)}">${esc(c.text)}<small>kt</small></span>${tag(c)}</div>`;
      summary = `<div class="wl-sums">${box('真横 90°', c90)}${box('真後ろ 180°', c180)}${box('正面 0°', c0)}</div>
        <div class="hint wl-small">使用列：${esc(lim.tableName)} ／ ${lim.cols.map((c) => esc(COL_LABEL[c])).join(' と ')}${lim.cols.length > 1 ? '（厳しい方）' : ''}${lim.cols.includes('cat1') ? `（${REFS.cat1}）` : ''}${lim.cols.includes('cat2al') ? `（${REFS.cat2}）` : ''}${lim.fo ? ` ／ 副操縦士操縦：横風 ${lim.fo.xw}kt（RWYCC 90° 値 ${lim.fo.xw90} の 1/2）・背風 ${lim.fo.tw}kt で計算（${esc(FO.ref)}）` : ''}</div>`;
      // 角度別の表：判定の行に、精密な値（正確な磁方位）のほうが表より厳しいときだけ、早見表と同じ「⚠ 精密 ◯kt」
      // 龍斗さん 2026-12-18 11:42「2 角度別の表にも精密だといくつまでか書いておいて」、11:44「大丈夫です。お願いします。」
      const tblPrec = ev?.precise?.worst?.cell && ev?.worst?.cell && ev.precise.worst.cell.v < ev.worst.cell.v ? ev.precise.worst.cell : null;
      const hiRows = ev?.tableRows?.length ? ev.tableRows : (ev?.worst ? ev.worst.cell.rows : (ev?.angle != null ? [Math.round(ev.angle / 10) * 10] : []));
      const rows = []; for (let r = 0; r <= 18; r++) {
        const c = rowCell(lim, r), a = r * 10;
        const dirs = tableWindDirs(rwy, a);
        const precCaut = hiRows.includes(a) && tblPrec ? `<span class="wl-qr-caut">⚠ 精密 ${esc(tblPrec.text)}</span>` : '';
        rows.push(`<tr class="${hiRows.includes(a) ? 'cur' : ''}${a > 90 ? ' tail' : ''}"><td>${a}°</td><td class="m-${markCls(c)}">${esc(c.text)}${precCaut}</td><td>${dirs}</td></tr>`);
      }
      table = `<table class="wl-tbl"><thead><tr><th>機首から</th><th>許容 kt</th><th>風向（磁）左 ／ 右</th></tr></thead><tbody>${rows.join('')}</tbody></table>
        <p class="hint wl-small">印：<b class="m-nl">*</b> 制限なし（80 と表示）・<b class="m-t">T</b> 背風制限（15kt、CAT II/Autoland は 10kt）（${REFS.tw}・${REFS.afs}）・<b class="m-e">E</b> エンジン制限・<b class="m-h">H</b> 向かい風 30kt 制限（${REFS.afs}）・印なし＝横風制限（${REFS.rcam}）${lim.fo ? '・<b class="m-f">F</b> 副操縦士操縦の条件（OM）からアプリで計算（小数切り捨て）' : ''}。許容風速は gust 含む。判定は風向を 10° に丸めて表の行を引きます。正確な角度が行の間にあり、その計算が表より厳しいときは注意を表示します。</p>`;
    }
    const evHead = ev.state === 'ok' ? 'OK' : ev.state === 'chk' ? '⚠ OK' : 'NG';
    const evBox = ev ? `<div class="wl-result ${ev.state}"><div class="wl-rhead">${evHead}</div><div class="wl-rbody"><div>${esc(ev.msg)}</div>${ev.hw != null ? `<div>${ev.hw >= 0 ? '向かい風' : '背風'} ${Math.abs(ev.hw).toFixed(1)}kt ／ 横風 ${ev.xw.toFixed(1)}kt（${ev.xwSide === 'R' ? '右' : '左'}から）</div>` : ''}${ev.caution ? `<div class="wl-caution">${esc(ev.caution)}</div>` : ''}<div class="hint wl-small">${ev.magDir != null ? `風向 ${d3(ev.magDir)}°M（機首から ${ev.angle.toFixed(1)}°）・` : '風向 VRB（全周の最悪値で判定）・'}${ev.usedGust ? `最大風速 ${ev.use}kt で判定（${REV.om} 3-7-1(2)②）` : `${ev.use}kt で判定`}${w.vfrom != null ? '・変動範囲内の最悪値' : ''}</div></div></div>` : '<div class="wl-result none"><div class="wl-rbody hint">風を入力すると判定します</div></div>';

    const qrBlock = renderQuickref(lim, rwy, ap, mv, { manual: mode === 'manual', wind: w, label: usedLabel });

    root.innerHTML = `
      <div class="wl-sel">
        <div class="wl-row2"><label>空港<select id="wl-ap">${optAp}</select></label><label>滑走路<select id="wl-rwy">${optRw}</select></label></div>
        <div class="wl-row2 eq">${seg('phase', [{ id: 'TO', label: '離陸', sub: 'TO' }, { id: 'LDG', label: '着陸', sub: 'LDG' }], st.phase)}${seg('type', TYPES, st.type)}</div>
        ${seg('pilot', PILOTS, st.pilot)}
        <label>滑走路状態（RWYCC）<select id="wl-cc">${optCc}</select></label>
        ${st.phase === 'LDG' ? `${seg('appr', [{ id: 'none', label: '通常', sub: 'CAT I 以外' }, { id: 'cat1low', label: 'CAT I', sub: 'RVR/CMV<1200m' }, { id: 'cat2', label: 'CAT II', sub: '\u3000' }], st.appr)}
        <div class="wl-checks"><label class="wl-ck"><input type="checkbox" id="wl-al"${st.autoland ? ' checked' : ''}> Autoland（CAT II/Autoland 列）</label></div>` : ''}
        <div class="wl-wind">
          <div class="wl-h2">風 ${headSrc === 'rep' ? `<span class="hint">${esc(headLabel)}</span>` : headSrc === 'metar' ? `<span class="hint">METAR ${esc(metarW?.raw || '')}${ap.metar?.obsTime ? `（${esc(ap.metar.obsTime.slice(11, 16))}Z）` : ''}</span>` : '<span class="hint">手入力</span>'}</div>
          <div class="wl-inrow">
            <label>風向<input id="wl-wd" type="text" inputmode="numeric" maxlength="3" value="${fields.dir ?? ''}" placeholder="270"></label>
            <label>風速<input id="wl-ws" type="number" inputmode="numeric" value="${fields.spd ?? ''}" placeholder="kt"></label>
            <label>最大風速<input id="wl-wg" type="number" inputmode="numeric" value="${fields.gust ?? ''}" placeholder="G"></label>
          </div>
          <div class="row"><button type="button" class="btn" id="wl-latest"${rep_?.wind ? '' : ' disabled'}>最新のATIS/METARを入れる</button></div>
        </div>
      </div>
      <div class="card wl-card">
        <div class="wl-h">RWY ${esc(rwy.id)} <span class="hint">${d3(rwy.mag)}°M（真方位 ${rwy.trueBrg.toFixed(1)}°・偏差 ${esc(mv.text)}）</span></div>
        ${qrBlock}
        ${lim.permitted ? summary : `<div class="wl-result ng"><div class="wl-rhead">不可</div><div class="wl-rbody">${lim.reasons.map(esc).join('<br>')}</div></div>`}
        <div class="wl-fig">${diagram(lim, rwy, ev, w, mv)}</div>
        <p class="hint wl-small wl-figkey">緑＝許容範囲（中心からの距離＝風速 kt・外周 50kt で打ち切り）。${lim.permitted && [...Array(19).keys()].some((r) => rowCell(lim, r).mark === 'E') ? '<span class="m-e">■</span>＝エンジン制限（E）の角度。' : ''}矢印は滑走路の進行方向。</p>
        ${table}
      </div>
      <p class="wl-ref">出典：${esc(WCT.ref)} ／ ${REV.aom} LIM-AG-OPS（RCAM）・LIM-AFS-20 ／ ${REV.om} 3-7-1(2)②③・6-4-1(6)・6-5-1(7)・8-11-1(3)② ／ ${REV.oen050} 2.①② ／ ${REV.oen104} 2.(1) ／ ${REV.aac000} Ⅰ-Q1・Ⅱ-Q8</p>`;

    landLayout(root);
    const q = (id) => document.getElementById(id);
    q('wl-ap').onchange = (e) => { st.icao = e.target.value; st.rwy = null; st.wind = null; render(); };
    q('wl-rwy').onchange = (e) => { st.rwy = e.target.value; render(); };
    q('wl-cc').onchange = (e) => { st.rwycc = Number(e.target.value); render(); };
    root.querySelectorAll('.wl-seg').forEach((g) => g.querySelectorAll('.chip').forEach((b) => { b.onclick = () => { st[g.dataset.k] = b.dataset.v; render(); }; }));
    if (q('wl-al')) q('wl-al').onchange = (e) => { st.autoland = e.target.checked; render(); };
    const readIn = () => {
      const dv = q('wl-wd').value.trim().toUpperCase(); const n = (x) => (x.trim() === '' ? null : Number(x));
      let dir = null; if (dv === 'VRB') dir = 'VRB'; else if (dv !== '' && Number.isFinite(Number(dv))) dir = norm(Number(dv)) || 360;
      const spd = n(q('wl-ws').value), gust = n(q('wl-wg').value);
      const full = dir != null && spd != null && Number.isFinite(spd);
      // 自動入力のまま値が変わっていなければ自動入力のまま。書き換えたら手入力
      if (mode === 'auto') {
        const same = String(dir ?? '') === String(fields.dir ?? '') && String(spd ?? '') === String(fields.spd ?? '') && String(gust ?? '') === String(fields.gust ?? '');
        if (same) { render(); return; }
      }
      const allBlank = dir == null && spd == null && gust == null;
      st.wind = allBlank ? null : { dir, spd, gust, ref: 'mag', src: 'manual', mode: full ? 'manual' : 'empty', icao: st.icao };
      render();
    };
    ['wl-wd', 'wl-ws', 'wl-wg'].forEach((id) => { q(id).onchange = readIn; });
    q('wl-latest').onclick = () => { st.wind = { dir: null, spd: null, gust: null, ref: 'mag', src: 'manual', mode: 'auto', icao: st.icao }; render(); };
  }
  // v1.9.94 横向きの iPad（css の横向きブロックと同じ条件）：左＝条件と風の入力・判定、右＝早見表・図・角度別の表。
  // 縦向き・スマホは何もしない（並びは今までどおり）。向きが変わったら描き直す。
  const LAND_MQ = '(orientation: landscape) and (min-width: 1000px)';
  const landMql = window.matchMedia ? window.matchMedia(LAND_MQ) : null;
  function landLayout(root) {
    if (!landMql || !landMql.matches) return;
    const sel = root.querySelector(':scope > .wl-sel'), card = root.querySelector(':scope > .wl-card');
    const wind = card && card.querySelector(':scope > .wl-wind');
    if (!sel || !card) return;
    const cols = document.createElement('div'); cols.className = 'wl-cols';
    const L = document.createElement('div'); L.className = 'wl-colL';
    const R = document.createElement('div'); R.className = 'wl-colR';
    const wcard = document.createElement('div'); wcard.className = 'card wl-card wl-wcard';
    root.insertBefore(cols, sel);
    L.appendChild(sel); if (wind) { wcard.appendChild(wind); L.appendChild(wcard); }
    R.appendChild(card);
    cols.appendChild(L); cols.appendChild(R);
  }
  if (landMql) {
    const onLand = () => { const root = document.getElementById('wind-root'); if (root && root.childElementCount && ctxFn) render(); };
    if (landMql.addEventListener) landMql.addEventListener('change', onLand); else if (landMql.addListener) landMql.addListener(onLand);
  }
  function setup(fn) { ctxFn = fn; }
  window.FBWind = { setup, render, compute, rowCell, cellAt, vmax, evaluate, runways, magVar, parseMetarWind, rwyTableMag, nearestWindTens, tableWindDirs, WCT, parseAtisWind, quickrefResolve, quickrefRows, qrCenterMag, vrbCenter, rememberAtis, newestReport, metarMagRounded, reportCalcWind };
})();
