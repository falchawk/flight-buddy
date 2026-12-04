// WX > AIRPORT の各空港カードに出す「気温の鉛直分布（逆転層）」。
// データはパックの空港別ファイル ap/<ICAO>.json の inv（scripts/inversion.py が Open-Meteo の予報モデル気温を3時間おきに取得）。
// 判定・描画は端末内。観測ではなくモデル値。気圧面が地面より下になる層は使わない。
(function (global) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LEVELS = [1000, 950, 925, 850, 700];
  const FT = 3.28084;
  const MIN_RISE = 0.2;      // この値以上、高さとともに気温が上がる区間を逆転層とみなす（℃）
  const ABOVE_GROUND = 50;   // 気圧面は地面よりこれ以上（m）上にあるものだけ使う
  const parse = (str) => String(str || '').split(',').map((x) => (x === '' ? null : Number(x)));
  const cache = new WeakMap();
  function series(inv) {
    if (!inv || !inv.s) return null;
    if (cache.has(inv)) return cache.get(inv);
    const o = {};
    for (const k of Object.keys(inv.s)) o[k] = parse(inv.s[k]);
    cache.set(inv, o);
    return o;
  }
  const t0ms = (inv) => new Date(inv.t0).getTime();
  // 空港標高（m）。無ければモデルの標高
  const groundOf = (inv) => (Number.isFinite(inv.elev) ? inv.elev : (Number.isFinite(inv.modelElev) ? inv.modelElev : 0));

  // idx 時間目のプロファイル（高さの低い順）と逆転層
  function analyze(inv, idx) {
    const s = series(inv);
    if (!s) return null;
    const g = groundOf(inv), gm = Number.isFinite(inv.modelElev) ? inv.modelElev : g;
    const pts = [];
    const add = (h, t, label) => { if (Number.isFinite(t)) pts.push({ h, ft: h * FT, t, label }); };
    add(2, (s.t2 || [])[idx], '2m');
    add(80, (s.t80 || [])[idx], '80m');
    add(180, (s.t180 || [])[idx], '180m');
    for (const p of LEVELS) {
      const z = (s[`z${p}`] || [])[idx], t = (s[`p${p}`] || [])[idx];
      if (!Number.isFinite(z) || !Number.isFinite(t)) continue;
      if (z <= Math.max(g, gm) + ABOVE_GROUND) continue;   // 地面より下（または地面すれすれ）の層は使わない
      const h = z - g;
      if (h <= 230) continue;                               // 230m（180m の少し上）より下は 2m/80m/180m を使う
      add(h, t, `${p}hPa`);
    }
    pts.sort((a, b) => a.h - b.h);
    const layers = [];
    let cur = null;
    for (let i = 0; i + 1 < pts.length; i++) {
      const rise = pts[i + 1].t - pts[i].t;
      if (rise >= MIN_RISE - 1e-9) {
        if (!cur) cur = { i0: i, i1: i + 1 };
        else cur.i1 = i + 1;
      } else if (cur) { layers.push(cur); cur = null; }
    }
    if (cur) layers.push(cur);
    const out = layers.map((l) => ({ i0: l.i0, i1: l.i1, baseM: pts[l.i0].h, topM: pts[l.i1].h, baseFt: pts[l.i0].ft, topFt: pts[l.i1].ft,
      rise: pts[l.i1].t - pts[l.i0].t, surface: l.i0 === 0 && pts[0].label === '2m' }));
    return { pts, layers: out, ground: g };
  }

  const ftTxt = (ft) => `${(Math.round(ft / (ft < 1000 ? 50 : 100)) * (ft < 1000 ? 50 : 100)).toLocaleString('en-US')}ft`;
  function summaryText(a) {
    if (!a || !a.pts.length) return 'データなし';
    if (!a.layers.length) return '逆転層なし';
    const f = (l) => `${l.surface ? '地表' : ftTxt(l.baseFt)}〜${ftTxt(l.topFt)} +${l.rise.toFixed(1)}℃`;
    return `逆転層あり（${f(a.layers[0])}${a.layers.length > 1 ? ` ほか${a.layers.length - 1}層` : ''}）`;
  }

  const jst = (ms) => {
    const d = new Date(ms + 9 * 3600000).toISOString();
    return `${d.slice(5, 7)}/${d.slice(8, 10)} ${d.slice(11, 16)}`;
  };
  function nowIndex(inv, nowMs) {
    const i = Math.floor((nowMs - t0ms(inv)) / 3600000);
    return Math.max(0, Math.min(inv.n - 1, i));
  }

  // ---- SVG
  function chart(a) {
    const W = 340, H = 262, L = 50, R = 318, T = 12, B = 30;
    const pts = a.pts;
    if (!pts.length) return '';
    const ts = pts.map((p) => p.t);
    let lo = Math.floor(Math.min(...ts) - 1), hi = Math.ceil(Math.max(...ts) + 1);
    const step = hi - lo > 30 ? 10 : 5;
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const maxFt = Math.max(...pts.map((p) => p.ft));
    const top = Math.max(4000, Math.ceil(maxFt / 1000) * 1000);
    const X = (t) => L + (t - lo) / (hi - lo) * (R - L);
    const Y = (ft) => (H - B) - Math.sqrt(Math.max(0, ft) / top) * (H - B - T);   // √目盛：地面近くを広く見せる
    let g = '';
    for (let t = lo; t <= hi; t += step) g += `<line class="inv-grid" x1="${X(t)}" y1="${T}" x2="${X(t)}" y2="${H - B}"/><text class="inv-ax" x="${X(t)}" y="${H - B + 13}" text-anchor="middle">${t}℃</text>`;
    const yt = [0, 500, 1000, 2000, 3000, 5000, 7000, 10000].filter((v) => v <= top);
    for (const v of yt) g += `<line class="inv-grid" x1="${L}" y1="${Y(v)}" x2="${R}" y2="${Y(v)}"/><text class="inv-ax" x="${L - 4}" y="${Y(v) + 3}" text-anchor="end">${v.toLocaleString('en-US')}</text>`;
    g += `<text class="inv-ax" x="${L - 4}" y="${T - 2}" text-anchor="end">ft</text>`;
    let bands = '', hl = '';
    for (const l of a.layers) {
      const y0 = Y(l.baseFt), y1 = Y(l.topFt);
      bands += `<rect class="inv-band" x="${L}" y="${y1}" width="${R - L}" height="${Math.max(2, y0 - y1)}"/>`;
      let d = '';
      for (let i = l.i0; i <= l.i1; i++) d += `${i === l.i0 ? 'M' : 'L'}${X(pts[i].t).toFixed(1)},${Y(pts[i].ft).toFixed(1)} `;
      hl += `<path class="inv-hl" d="${d}"/>`;
      hl += `<text class="inv-lbl" x="${R - 3}" y="${(y1 + y0) / 2 + 3}" text-anchor="end">+${l.rise.toFixed(1)}℃</text>`;
    }
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.ft).toFixed(1)}`).join(' ');
    const dots = pts.map((p) => `<circle class="inv-dot" cx="${X(p.t).toFixed(1)}" cy="${Y(p.ft).toFixed(1)}" r="3"><title>${esc(p.label)}  ${p.t.toFixed(1)}℃  ${ftTxt(p.ft)}</title></circle>`).join('');
    const labs = pts.map((p) => {
      const x = X(p.t), right = x < (L + R) / 2;
      return `<text class="inv-pt" x="${(right ? x + 6 : x - 6).toFixed(1)}" y="${(Y(p.ft) + 3).toFixed(1)}" text-anchor="${right ? 'start' : 'end'}">${p.t.toFixed(1)}</text>`;
    }).join('');
    return `<svg class="inv-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="気温の鉛直分布">${bands}${g}<path class="inv-line" d="${line}"/>${hl}${dots}${labs}</svg>`;
  }

  // 空港カードに入れる HTML（open: 開いているか、idx: 表示する時間の添字。省略時は現在時刻）
  function html(icao, inv, nowMs, st) {
    if (!inv || !inv.s) return `<div class="sub-label">気温の鉛直分布</div><p class="hint">この空港の気温の鉛直分布データはまだありません。</p>`;
    const now = nowMs || Date.now();
    const ni = nowIndex(inv, now);
    const expired = now - t0ms(inv) >= inv.n * 3600000;
    const idx = st && Number.isFinite(st.idx) ? Math.max(0, Math.min(inv.n - 1, st.idx)) : ni;
    const a = analyze(inv, idx);
    const open = st && st.open ? ' open' : '';
    const fetched = inv.fetchedAt ? `取得 ${jst(new Date(inv.fetchedAt).getTime())} JST` : '';
    const stale = inv.carriedOver ? ' <span class="badge stale">STALE</span>' : '';
    const sumCls = a && a.layers.length ? ' inv-yes' : '';
    const offs = idx - ni;
    return `<details class="inv" data-icao="${esc(icao)}"${open}><summary>気温の鉛直分布 <span class="inv-sum${sumCls}">${esc(summaryText(a))}</span>${stale}</summary>`
      + `<div class="inv-body">`
      + (expired ? '<p class="hint">予報の期間を過ぎています（データ更新待ち）。</p>' : '')
      + `<div class="inv-time"><span class="inv-when">${jst(t0ms(inv) + idx * 3600000)} JST（${offs === 0 ? '現在' : offs > 0 ? `+${offs}h` : `${offs}h`}）</span>`
      + `<input type="range" class="inv-range" min="0" max="${inv.n - 1}" step="1" value="${idx}" aria-label="時刻"></div>`
      + `<div class="inv-chart">${chart(a)}</div>`
      + `<div class="legend">赤＝高さとともに気温が上がる層（逆転層。${MIN_RISE}℃以上の上昇）。縦軸は空港上の高さ（ft、地面近くを広く見せる目盛り）。点は 2m・80m・180m と各気圧面（1000/950/925/850/700hPa）で、空港の標高より下になる気圧面は使っていません。</div>`
      + `<p class="hint">予報モデルの値で、観測ではありません。地面近くの薄い逆転（放射霧の夜など）は、実際より弱く出る・出ないことがあります。${fetched ? `${fetched}。` : ''}</p>`
      + `<p class="hint inv-credit">気温の鉛直分布：Open-Meteo（CC BY 4.0）</p>`
      + `</div></details>`;
  }

  // 描画後に呼ぶ：スライダーと開閉の状態を保持して、その空港の部分だけ描き直す
  const UI = {};   // icao -> {open, idx}
  function wire(root, getInv) {
    for (const d of root.querySelectorAll('details.inv')) {
      const icao = d.dataset.icao;
      d.addEventListener('toggle', () => { UI[icao] = Object.assign(UI[icao] || {}, { open: d.open }); });
      const r = d.querySelector('.inv-range');
      if (!r) continue;
      r.addEventListener('input', () => {
        UI[icao] = Object.assign(UI[icao] || {}, { idx: Number(r.value), open: true });
        const inv = getInv(icao);
        const tmp = document.createElement('div');
        tmp.innerHTML = html(icao, inv, Date.now(), UI[icao]);
        const nd = tmp.firstElementChild;
        d.querySelector('.inv-sum').outerHTML = nd.querySelector('.inv-sum').outerHTML;
        d.querySelector('.inv-when').textContent = nd.querySelector('.inv-when').textContent;
        d.querySelector('.inv-chart').innerHTML = nd.querySelector('.inv-chart').innerHTML;
      });
    }
  }
  const state = (icao) => UI[icao] || {};

  global.FBInversion = { analyze, summaryText, html, wire, state, nowIndex };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.FBInversion;
})(typeof window !== 'undefined' ? window : globalThis);
