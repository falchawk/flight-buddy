// TAS早見表（圧縮性考慮）。旧アプリ(wx-brief)の計算式を移植。完全オフライン。
// 気温差（ISA+◯℃）は任意の入力（初期値 0＝標準大気のまま）。気圧高度（FL）は標準大気の気圧で決まるので、IAS↔マッハの関係・「‐」は気温で変わらず、
// 音速（＝TAS）だけが √(外気温/標準の気温) で変わる。
(function () {
  const G0 = 9.80665, R = 287.05287, GAMMA = 1.4, T0 = 288.15, LAPSE = 0.0065, M_PER_FT = 0.3048, TROPO_M = 11000;
  const T_TROPO = T0 - LAPSE * TROPO_M;
  const A0_KT = (Math.sqrt(GAMMA * R * T0) * 3600) / 1852;
  const DELTA_EXP = G0 / (LAPSE * R);
  const THETA_TROPO = T_TROPO / T0;
  const DELTA_TROPO = Math.pow(THETA_TROPO, DELTA_EXP);
  const STRATO = G0 / (R * T_TROPO);
  const theta = (h) => { const m = h * M_PER_FT; return m <= TROPO_M ? (T0 - LAPSE * m) / T0 : THETA_TROPO; };
  const delta = (h) => { const m = h * M_PER_FT; return m <= TROPO_M ? Math.pow(1 - (LAPSE * m) / T0, DELTA_EXP) : DELTA_TROPO * Math.exp(-STRATO * (m - TROPO_M)); };
  const a = (h) => A0_KT * Math.sqrt(theta(h));
  function iasToMach(ias, h) { const qc = Math.pow(1 + 0.2 * Math.pow(ias / A0_KT, 2), 3.5) - 1; return Math.sqrt(5 * (Math.pow(qc / delta(h) + 1, 1 / 3.5) - 1)); }
  function machToIas(M, h) { const qc = delta(h) * (Math.pow(1 + 0.2 * M * M, 3.5) - 1); return A0_KT * Math.sqrt(5 * (Math.pow(qc + 1, 1 / 3.5) - 1)); }
  const ALTS = Array.from({ length: 31 }, (_, i) => 40000 - i * 1000);
  const COLS = [
    { label: 'IAS250', kind: 'ias', v: 250 }, { label: 'IAS280', kind: 'ias', v: 280 }, { label: 'IAS310', kind: 'ias', v: 310 },
    { label: 'IAS320', kind: 'ias', v: 320 }, { label: 'IAS330', kind: 'ias', v: 330 }, { label: 'M0.76', kind: 'mach', v: 0.76 }, { label: 'M0.78', kind: 'mach', v: 0.78 },
    { label: 'M0.79', kind: 'mach', v: 0.79 },
  ];
  // 「‐」にする基準値＝通常の運航で使う範囲の端（運用限界ではない。AOM の MMO は M0.82・VMO は 350kt）
  const MAX_IAS_KT = 330;   // マッハ列：IAS 相当がこの値を超えるマスは「‐」（列 IAS320 はそのまま）
  const MAX_MACH = 0.79;    // IAS 列：マッハがこの値を超えるマスは「‐」
  const DT_MAX = 60;
  const isaTempK = (h) => theta(h) * T0;
  // 気温差 dT（℃）。TAS = マッハ × 音速。マッハは気圧（＝気圧高度）と CAS だけで決まり、気温差は音速にだけ効く
  const aDt = (h, dT) => A0_KT * Math.sqrt((isaTempK(h) + (dT || 0)) / T0);
  const over = (c, h) => (c.kind === 'ias' ? iasToMach(c.v, h) > MAX_MACH : machToIas(c.v, h) > MAX_IAS_KT);
  const tas = (c, h, dT) => (c.kind === 'ias' ? iasToMach(c.v, h) * aDt(h, dT) : c.v * aDt(h, dT));
  const cls = (r) => (r >= 470 ? 'tas-cell-red' : r >= 460 ? 'tas-cell-yellow' : r >= 450 ? 'tas-cell-green' : '');
  const fmt = (n, d) => n.toFixed(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const clampDt = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(-DT_MAX, Math.min(DT_MAX, n)) : 0; };
  const flName = (h) => `FL${String(h / 100).padStart(3, '0')}`;
  const sgn = (n) => (n >= 0 ? `+${n}` : `−${Math.abs(n)}`);
  // マスをタップした時の吹き出し。マスに出ている TAS の値は入れない（龍斗さん 12/8）。「‐」のマスも理由の説明は入れず、
  // その高度での IAS→マッハ（マッハ列はマッハ→IAS）と外気温を出す（マスには「‐」しか出ていないので、対応する速さが分かる）
  function detail(c, h, dT) {
    const t = `${flName(h)}（${fmt(h, 0)} ft）`;
    const oat = isaTempK(h) + (dT || 0) - 273.15;
    // 「外気温」は必ず次の行（<br>）。「外気温 …℃（ISA±◯）」は途中で改行しない
    const oatTxt = `<span class="tas-nw">外気温 ${oat >= 0 ? '' : '−'}${Math.abs(oat).toFixed(1)}℃（ISA${dT ? sgn(dT) : '+0'}）</span>`;
    if (c.kind === 'ias') {
      const M = iasToMach(c.v, h);
      return `${t} ／ IAS ${c.v}kt → M${M.toFixed(3)}<br>${oatTxt}`;
    }
    const ias = machToIas(c.v, h);
    return `${t} ／ M${c.v.toFixed(2)} → IAS ${ias.toFixed(1)}kt<br>${oatTxt}`;
  }
  // IAS グループと MACH グループの左右の入れ替え（⇄）。選んだ並びは localStorage に保存する
  const SWAP_KEY = 'fb.tasSwapGroups';
  function readSwap() {
    try { if (typeof window !== 'undefined' && window.FBSel) return window.FBSel.get(SWAP_KEY) === '1'; return typeof localStorage !== 'undefined' && localStorage.getItem(SWAP_KEY) === '1'; } catch (e) { return false; }
  }
  function saveSwap(v) {
    try { if (typeof window !== 'undefined' && window.FBSel) window.FBSel.set(SWAP_KEY, v ? '1' : '0'); else if (typeof localStorage !== 'undefined') localStorage.setItem(SWAP_KEY, v ? '1' : '0'); } catch (e) { /* 保存できない環境では今回だけ */ }
  }
  const state = { dT: 0, sel: null, swap: readSwap() };
  const NOTE_ISA = '気温は標準大気固定 / Temperature: ISA fixed（完全オフライン）';
  // 表示する列の並び。swap のときは MACH グループが左、IAS グループが右
  function orderedCols() {
    const ias = COLS.filter((c) => c.kind === 'ias'), mach = COLS.filter((c) => c.kind === 'mach');
    return state.swap ? mach.concat(ias) : ias.concat(mach);
  }
  function build(table, dT) {
    const dt = dT == null ? state.dT : dT;
    const cols = orderedCols();
    const nIas = COLS.filter((c) => c.kind === 'ias').length, nMach = COLS.length - nIas;
    // 右のグループの先頭の列（この列の左に IAS グループと MACH グループの境の太めの縦線）
    const divAt = state.swap ? nMach : nIas;
    // 見出し：上の段にグループ名（IAS / MACH、英語）と左端に左右を入れ替える ⇄、下の段に各列の名前
    const swapBtn = '<button type="button" class="tas-swap" data-tas-swap aria-label="IAS と MACH の左右を入れ替える" title="IAS と MACH の左右を入れ替える">⇄</button>';
    const gL = state.swap ? ['MACH', nMach] : ['IAS', nIas], gR = state.swap ? ['IAS', nIas] : ['MACH', nMach];
    const grp = `<tr class="tas-grp"><th class="tas-corner">${swapBtn}</th><th colspan="${gL[1]}">${gL[0]}</th><th colspan="${gR[1]}" class="tas-div">${gR[0]}</th></tr>`;
    const head = cols.map((c, ci) => `<th${ci === divAt ? ' class="tas-div"' : ''}>${c.label}</th>`).join('');
    const body = ALTS.map((h, ri) => {
      const cells = cols.map((c, ci) => {
        const sel = state.sel && state.sel[0] === ci && state.sel[1] === ri;
        const k = [];
        if (ci === divAt) k.push('tas-div');
        if (sel) k.push('tas-sel');
        if (over(c, h)) return `<td class="${['tas-cell-dash', ...k].join(' ')}" data-c="${ci}" data-r="${ri}">‐</td>`;
        const r = Math.round(tas(c, h, dt)); const cc = cls(r);
        if (cc) k.push(cc);
        return `<td${k.length ? ` class="${k.join(' ')}"` : ''} data-c="${ci}" data-r="${ri}">${r}</td>`;
      }).join('');
      return `<tr><th>${flName(h)}<span class="tas-alt-ft">${fmt(h, 0)} ft</span></th>${cells}</tr>`;
    }).join('');
    table.innerHTML = `<thead>${grp}<tr class="tas-cols"><th>ALT</th>${head}</tr></thead><tbody>${body}</tbody>`;
    // 下の段の見出し（ALT・IAS250…）を上の段のすぐ下に固定する
    syncGroupHeaderOffset(table);
  }
  // 下の段の見出しを上の段のすぐ下に固定するための位置。TAS タブが非表示のときに描くと高さ 0 になるので、タブを開いたときにも測り直す
  function syncGroupHeaderOffset(table) {
    const g = table && table.tHead && table.tHead.rows[0];
    const gh = g ? g.getBoundingClientRect().height : 0;
    if (gh) table.style.setProperty('--tas-grp-h', `${gh}px`);
  }
  // 吹き出し（タップしたマスの説明）の位置。cell・bounds は画面（viewport）座標の矩形 {left, top, right, bottom}。
  // 優先順：マスの上 → 下 → 右 → 左。上下のときは横をマスの中央に合わせ、左右のときは縦をマスの中央に合わせ、bounds からはみ出す分は内側へ寄せる。
  // どこにも入らないとき（画面が極端に低いとき）は bounds の中に収まる位置へ寄せる。arrow は吹き出しの左上から矢印の中心までの距離。
  // obst：表の固定の見出し（2段）の矩形。吹き出しがここに重なる位置は選ばない（見出しの上に出すのは可）
  function placePopup(cell, size, bounds, gap, obst) {
    const g = gap == null ? 10 : gap;
    const cx = (cell.left + cell.right) / 2, cy = (cell.top + cell.bottom) / 2;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
    const cxLeft = clamp(cx - size.width / 2, bounds.left, bounds.right - size.width);
    const cyTop = clamp(cy - size.height / 2, bounds.top, bounds.bottom - size.height);
    let side, left, top;
    const hitsObst = (l, t) => !!obst && l < obst.right && l + size.width > obst.left && t < obst.bottom && t + size.height > obst.top;
    const aboveTop = cell.top - g - size.height, belowTop = cell.bottom + g;
    if (aboveTop >= bounds.top && !hitsObst(cxLeft, aboveTop)) { side = 'above'; top = aboveTop; left = cxLeft; }
    else if (belowTop + size.height <= bounds.bottom && !hitsObst(cxLeft, belowTop)) { side = 'below'; top = belowTop; left = cxLeft; }
    else if (cell.right + g + size.width <= bounds.right && !hitsObst(cell.right + g, cyTop)) { side = 'right'; left = cell.right + g; top = cyTop; }
    else if (cell.left - g - size.width >= bounds.left && !hitsObst(cell.left - g - size.width, cyTop)) { side = 'left'; left = cell.left - g - size.width; top = cyTop; }
    else if (aboveTop >= bounds.top) { side = 'above'; top = aboveTop; left = cxLeft; }   // 固定の見出しに少し重なっても、マスのすぐ上に出す（吹き出しは見出しより前面）
    else if (belowTop + size.height <= bounds.bottom) { side = 'below'; top = belowTop; left = cxLeft; }
    else { side = 'above'; top = clamp(aboveTop, bounds.top, bounds.bottom - size.height); left = cxLeft; }
    const ARROW_INSET = 14;
    const arrow = (side === 'above' || side === 'below')
      ? clamp(cx - left, ARROW_INSET, size.width - ARROW_INSET)
      : clamp(cy - top, ARROW_INSET, size.height - ARROW_INSET);
    return { left, top, side, arrow };
  }
  // 吹き出しを出してよい範囲：上はステータスバーの下（＝#pages の上端）、下は下のタブバーの上端、左右は画面の端から少し内側
  function popupBounds() {
    const vv = typeof window !== 'undefined' && window.visualViewport;
    const vw = vv ? vv.width : window.innerWidth, vh = vv ? vv.height : window.innerHeight;
    const ox = vv ? vv.offsetLeft : 0, oy = vv ? vv.offsetTop : 0;
    const pad = 6;
    let top = oy + pad, bottom = oy + vh - pad;
    const pages = document.getElementById('pages'); if (pages) top = Math.max(top, pages.getBoundingClientRect().top + 4);
    let left = ox + pad;
    // 下のタブバー：画面の下にあるとき（縦向き・スマホ）は下端、左のレールにあるとき（横向き iPad）は左端として範囲を決める
    const tabbar = document.querySelector('.tabbar');
    if (tabbar) {
      const tb = tabbar.getBoundingClientRect();
      if (tb.width && tb.height) {
        if (tb.width < tb.height && tb.left < vw / 2) left = Math.max(left, tb.right + 4);
        else bottom = Math.min(bottom, tb.top - 4);
      }
    }
    return { left, top, right: ox + vw - pad, bottom };
  }
  // マスのうち実際に見えている部分（表の枠の中で、固定の見出し行・固定の ALT 列に隠れていない部分）。全部隠れていれば null
  function visibleCellRect(td) {
    const r = td.getBoundingClientRect();
    const wrap = td.closest('.tas-table-wrap'); if (!wrap) return r;
    const w = wrap.getBoundingClientRect();
    const rowHead = td.parentElement && td.parentElement.querySelector('th');
    // 固定の見出し（2段）の下端＝下の段の見出しセルの下端（thead 自体は中のスクロールと一緒に動くので使わない）
    const hb = stickyHeadBottom(wrap);
    const top = Math.max(r.top, w.top, hb == null ? -Infinity : hb);
    const left = Math.max(r.left, w.left, rowHead ? rowHead.getBoundingClientRect().right : -Infinity);
    const pb = popupBounds();
    const bottom = Math.min(r.bottom, w.bottom, pb.bottom), right = Math.min(r.right, w.right, pb.right);
    if (bottom - top < 4 || right - left < 4) return null;
    return { left, top, right, bottom };
  }
  function stickyHeadBottom(wrap) {
    const th = wrap.querySelector('thead tr.tas-cols th') || wrap.querySelector('thead th');
    return th ? th.getBoundingClientRect().bottom : null;
  }
  let pop = null;
  function popupEl() {
    if (pop && pop.isConnected) return pop;
    pop = document.createElement('div');
    pop.className = 'tas-pop'; pop.id = 'tas-pop';
    pop.setAttribute('role', 'tooltip'); pop.hidden = true;
    document.body.appendChild(pop);
    return pop;
  }
  function hidePopup() {
    if (pop) pop.hidden = true;
    state.sel = null;
    document.querySelectorAll('#tas-table td.tas-sel').forEach((td) => td.classList.remove('tas-sel'));
  }
  function showPopup() {
    const td = state.sel && document.querySelector(`#tas-table td[data-c="${state.sel[0]}"][data-r="${state.sel[1]}"]`);
    const panel = document.getElementById('tab-tas');
    if (!td || (panel && !panel.classList.contains('active'))) { if (pop) pop.hidden = true; return; }
    const cell = visibleCellRect(td);
    if (!cell) { hidePopup(); return; }
    const el = popupEl();
    el.innerHTML = detail(orderedCols()[state.sel[0]], ALTS[state.sel[1]], state.dT);
    el.hidden = false;
    el.style.left = '0px'; el.style.top = '0px';
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    const wrap = td.closest('.tas-table-wrap');
    const hb = wrap ? stickyHeadBottom(wrap) : null;
    const wr = wrap ? wrap.getBoundingClientRect() : null;
    const obst = hb == null ? null : { left: wr.left, right: wr.right, top: Math.min(wr.top, hb), bottom: hb };
    const p = placePopup(cell, size, popupBounds(), 10, obst);
    el.style.left = `${Math.round(p.left)}px`; el.style.top = `${Math.round(p.top)}px`;
    el.dataset.side = p.side;
    el.style.setProperty('--tas-pop-arrow', `${Math.round(p.arrow)}px`);
  }
  // 画面の部品（index.html の #tas-dt など）をつなぐ
  function setup() {
    const $ = (id) => document.getElementById(id);
    const table = $('tas-table'); if (!table) return;
    const input = $('tas-dt'), noteEl = $('tas-temp-note');
    const redraw = () => {
      build(table);
      if (noteEl) noteEl.textContent = state.dT === 0 ? NOTE_ISA : `Temperature: ISA${sgn(state.dT)}℃（全高度一定）。「‐」は気温で変わらず、TAS だけ変わります`;
      if (noteEl) noteEl.classList.toggle('tas-temp-on', state.dT !== 0);
      if (state.sel) showPopup(); else if (pop) pop.hidden = true;
    };
    const setDt = (v) => { state.dT = clampDt(Math.round(Number(v) || 0)); if (input) input.value = String(state.dT); redraw(); };
    if (input) {
      input.value = '0';
      input.oninput = () => { const n = parseFloat(input.value); state.dT = Number.isFinite(n) ? clampDt(n) : 0; redraw(); };
      input.onchange = () => setDt(input.value);
    }
    const bind = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
    bind('tas-dt-minus', () => setDt(state.dT - 1));
    bind('tas-dt-plus', () => setDt(state.dT + 1));
    bind('tas-dt-reset', () => setDt(0));
    table.onclick = (e) => {
      if (e.target.closest && e.target.closest('[data-tas-swap]')) {   // ⇄：IAS グループと MACH グループの左右を入れ替える
        state.swap = !state.swap; saveSwap(state.swap);
        state.sel = null;   // 列の位置が変わるので選択と吹き出しは閉じる
        redraw();
        return;
      }
      const td = e.target.closest && e.target.closest('td[data-c]');
      if (!td) { if (state.sel) hidePopup(); return; }   // 見出し（ALT・列名）を押したら閉じる
      const sel = [Number(td.dataset.c), Number(td.dataset.r)];
      const same = state.sel && state.sel[0] === sel[0] && state.sel[1] === sel[1];
      state.sel = same ? null : sel;   // 同じマスをもう一度押すと閉じる。別のマスならそこへ移る
      redraw();
    };
    // マス以外を押したら閉じる（マスの上は click で処理）
    document.addEventListener('pointerdown', (e) => {
      if (!state.sel) return;
      const t = e.target;
      if (t && t.closest && (t.closest('#tas-table td[data-c]') || t.closest('#tas-pop'))) return;
      hidePopup();
    }, true);
    // スクロール（表の中・ページ・タブバー）や画面の大きさ・向きの変化で閉じる
    document.addEventListener('scroll', () => { if (state.sel) hidePopup(); }, true);
    window.addEventListener('resize', () => { if (state.sel) hidePopup(); });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => { if (state.sel) hidePopup(); });
    // ほかのタブへ移ったら閉じる
    const panel = $('tab-tas');
    if (typeof ResizeObserver !== 'undefined') { const g = table.tHead && table.tHead.rows[0]; if (g) new ResizeObserver(() => syncGroupHeaderOffset(table)).observe(g); }
    if (panel && typeof MutationObserver !== 'undefined') new MutationObserver(() => { if (panel.classList.contains('active')) syncGroupHeaderOffset(table); else if (state.sel) hidePopup(); }).observe(panel, { attributes: true, attributeFilter: ['class'] });
    redraw();
  }
  const api = { build, setup, detail, orderedCols, placePopup, aDt, isaTempK, iasToMach, machToIas, MAX_IAS_KT, MAX_MACH, over, tas, COLS, ALTS, state };
  if (typeof window !== 'undefined') window.FBTas = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
