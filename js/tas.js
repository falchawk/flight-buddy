// TAS早見表（圧縮性考慮）。旧アプリ(wx-brief)の計算式を移植。完全オフライン。
// 気温差（ISA+◯℃）は任意の入力（初期値 0＝標準大気のまま）。気圧高度（FL）は標準大気の気圧で決まるので、IAS↔マッハの関係・「‐」・交差高度は気温で変わらず、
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
  const MAX_IAS_KT = 330;   // 「‐」にする IAS 相当の上限（列 IAS320 はそのまま。マッハ列でこの値を超えるマスだけ出さない）
  const MAX_MACH = 0.79;
  const XOVER_MACH = 0.78;  // 薄い線：その IAS 列がこのマッハと同じ速さになる高度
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
  // IAS 列が M0.78 になる高度（ft）。マッハは固定 CAS で高度とともに増えるので二分法
  function crossAlt(ias, mach) {
    let lo = 0, hi = 80000;
    if (iasToMach(ias, hi) < mach) return null;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (iasToMach(ias, mid) < mach) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  }
  // 線を引く行（上から数えて最初に h <= 交差高度 になる行。表の範囲外なら null）
  function crossRow(c) {
    if (c.kind !== 'ias') return null;
    const hx = crossAlt(c.v, XOVER_MACH);
    if (hx == null || hx >= ALTS[0] || hx < ALTS[ALTS.length - 1]) return null;
    return ALTS.findIndex((h) => h <= hx);
  }
  // マスをタップした時の1行説明
  function detail(c, h, dT) {
    const t = `${flName(h)}（${fmt(h, 0)} ft）`;
    const oat = isaTempK(h) + (dT || 0) - 273.15;
    const oatTxt = `外気温 ${oat >= 0 ? '' : '−'}${Math.abs(oat).toFixed(1)}℃（ISA${dT ? sgn(dT) : '+0'}）`;
    if (c.kind === 'ias') {
      const M = iasToMach(c.v, h), isOver = M > MAX_MACH;
      return `${t} ／ IAS ${c.v}kt → M${M.toFixed(3)}${isOver ? `（M${MAX_MACH} を超えるので ‐）` : ` ／ TAS ${Math.round(tas(c, h, dT))}kt`} ／ ${oatTxt}`;
    }
    const ias = machToIas(c.v, h), isOver = ias > MAX_IAS_KT;
    return `${t} ／ M${c.v.toFixed(2)} → IAS ${ias.toFixed(1)}kt${isOver ? `（IAS ${MAX_IAS_KT}kt を超えるので ‐）` : ` ／ TAS ${Math.round(tas(c, h, dT))}kt`} ／ ${oatTxt}`;
  }
  const state = { dT: 0, sel: null };
  const NOTE_ISA = '気温は標準大気固定 / Temperature: ISA fixed（完全オフライン）';
  function build(table, dT) {
    const dt = dT == null ? state.dT : dT;
    const xr = COLS.map(crossRow);
    const head = COLS.map((c) => `<th>${c.label}</th>`).join('');
    const body = ALTS.map((h, ri) => {
      const cells = COLS.map((c, ci) => {
        const sel = state.sel && state.sel[0] === ci && state.sel[1] === ri;
        const k = [];
        if (xr[ci] === ri) k.push('tas-xl');
        if (sel) k.push('tas-sel');
        if (over(c, h)) return `<td class="${['tas-cell-dash', ...k].join(' ')}" data-c="${ci}" data-r="${ri}">‐</td>`;
        const r = Math.round(tas(c, h, dt)); const cc = cls(r);
        if (cc) k.push(cc);
        return `<td${k.length ? ` class="${k.join(' ')}"` : ''} data-c="${ci}" data-r="${ri}">${r}</td>`;
      }).join('');
      return `<tr><th>${flName(h)}<span class="tas-alt-ft">${fmt(h, 0)} ft</span></th>${cells}</tr>`;
    }).join('');
    table.innerHTML = `<thead><tr><th>ALT</th>${head}</tr></thead><tbody>${body}</tbody>`;
  }
  // 画面の部品（index.html の #tas-dt など）をつなぐ
  function setup() {
    const $ = (id) => document.getElementById(id);
    const table = $('tas-table'); if (!table) return;
    const input = $('tas-dt'), detailEl = $('tas-detail'), noteEl = $('tas-temp-note');
    const redraw = () => {
      build(table);
      if (noteEl) noteEl.textContent = state.dT === 0 ? NOTE_ISA : `Temperature: ISA${sgn(state.dT)}℃（全高度一定）。「‐」と薄い線は気温で変わらず、TAS だけ変わります`;
      if (noteEl) noteEl.classList.toggle('tas-temp-on', state.dT !== 0);
      if (detailEl) detailEl.textContent = state.sel ? detail(COLS[state.sel[0]], ALTS[state.sel[1]], state.dT) : 'マスをタップすると、その高度の IAS・マッハ・TAS・外気温を表示します';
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
      const td = e.target.closest && e.target.closest('td[data-c]'); if (!td) return;
      const sel = [Number(td.dataset.c), Number(td.dataset.r)];
      state.sel = state.sel && state.sel[0] === sel[0] && state.sel[1] === sel[1] ? null : sel;   // もう一度押すと解除
      redraw();
    };
    redraw();
  }
  const api = { build, setup, detail, crossAlt, crossRow, aDt, isaTempK, iasToMach, machToIas, MAX_IAS_KT, MAX_MACH, XOVER_MACH, over, tas, COLS, ALTS, state };
  if (typeof window !== 'undefined') window.FBTas = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
