// WX > AIRPORT > 「気温の鉛直分布」サブタブ（飛行場時系列の隣）。気温と露点温度の折れ線＋逆転層。
// データはパックの空港別ファイル ap/<ICAO>.json の inv（scripts/inversion.py が Open-Meteo の予報モデル気温を4時間おきに取得）。
// 判定・描画は端末内。観測ではなくモデル値。気圧面が地面より下になる層は使わない。
(function (global) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200];
  const DEW_LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400];   // 露点を持つ気圧面（80m/180m は Open-Meteo に無い。300/250/200hPa は MSM に相対湿度が無く未取得）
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
    // 露点温度：2m と、気温と同じ条件で使える気圧面
    const dews = [];
    const addD = (h, t, label) => { if (Number.isFinite(t)) dews.push({ h, ft: h * FT, t, label }); };
    addD(2, (s.d2 || [])[idx], '2m');
    for (const p of DEW_LEVELS) {
      const z = (s[`z${p}`] || [])[idx], t = (s[`d${p}`] || [])[idx];
      if (!Number.isFinite(z) || !Number.isFinite(t) || z <= Math.max(g, gm) + ABOVE_GROUND) continue;
      const h = z - g;
      if (h <= 230) continue;
      addD(h, t, `${p}hPa`);
    }
    dews.sort((a, b) => a.h - b.h);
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
    return { pts, dews, layers: out, ground: g };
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

  // 縦軸：10,000ft までは √目盛（地面近くの逆転を広く見せる）、それより上は等間隔で約40,000ftまで。
  // グラフを高くして、10,000ft 以下が以前（上限10,000ft のとき）と同程度の高さになるようにしている。
  const LOW_FRAC = 0.58, LOW_FT = 10000;
  function yPos(ft, top, H, T, B) {
    const h = H - B - T, ft0 = Math.max(0, ft);
    if (!(top > LOW_FT)) return (H - B) - Math.sqrt(ft0 / Math.max(top, 1)) * h;
    if (ft0 <= LOW_FT) return (H - B) - LOW_FRAC * h * Math.sqrt(ft0 / LOW_FT);
    return (H - B) - LOW_FRAC * h - (1 - LOW_FRAC) * h * (ft0 - LOW_FT) / (top - LOW_FT);
  }

  // ---- SVG
  function chart(a) {
    const W = 340, H = 400, L = 54, R = 318, T = 14, B = 28;
    const pts = a.pts;
    if (!pts.length) return '';
    const dews = a.dews || [];
    const ts = pts.map((p) => p.t).concat(dews.map((p) => p.t));
    let lo = Math.floor(Math.min(...ts) - 1), hi = Math.ceil(Math.max(...ts) + 1);
    const step = hi - lo > 25 ? 10 : 5;
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const maxFt = Math.max(...pts.concat(dews).map((p) => p.ft));
    const top = maxFt > 10000 ? Math.max(40000, Math.ceil(maxFt / 1000) * 1000) : Math.max(4000, Math.ceil(maxFt / 1000) * 1000);
    const X = (t) => L + (t - lo) / (hi - lo) * (R - L);
    const Y = (ft) => yPos(ft, top, H, T, B);   // 10,000ft 以下を広く、それより上を約40,000ftまで
    let g = '';
    for (let t = lo; t <= hi; t += step) g += `<line class="inv-grid" x1="${X(t)}" y1="${T}" x2="${X(t)}" y2="${H - B}"/><text class="inv-ax" x="${X(t)}" y="${H - B + 13}" text-anchor="middle">${t}℃</text>`;
    const yt = [0, 500, 1000, 2000, 3000, 5000, 7000, 10000, 15000, 20000, 25000, 30000, 35000, 40000].filter((v) => v <= top);
    for (const v of yt) g += `<line class="inv-grid${v === 10000 && top > 10000 ? ' inv-break' : ''}" x1="${L}" y1="${Y(v)}" x2="${R}" y2="${Y(v)}"/><text class="inv-ax" x="${L - 4}" y="${Y(v) + 3}" text-anchor="end">${v.toLocaleString('en-US')}</text>`;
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
    const dline = dews.length > 1 ? `<path class="inv-dline" d="${dews.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.ft).toFixed(1)}`).join(' ')}"/>` : '';
    const ddots = dews.map((p) => `<rect class="inv-ddot" x="${(X(p.t) - 2.6).toFixed(1)}" y="${(Y(p.ft) - 2.6).toFixed(1)}" width="5.2" height="5.2"><title>露点 ${esc(p.label)}  ${p.t.toFixed(1)}℃  ${ftTxt(p.ft)}</title></rect>`).join('');
    const dots = pts.map((p) => `<circle class="inv-dot" cx="${X(p.t).toFixed(1)}" cy="${Y(p.ft).toFixed(1)}" r="3"><title>${esc(p.label)}  ${p.t.toFixed(1)}℃  ${ftTxt(p.ft)}</title></circle>`).join('');
    // 値のラベル：気温は点の右、露点は左。下層（975/900/800hPa など）が近いときは縦に少しずらして重ならないようにする
    const spreadY = (ys, minGap, yMin, yMax) => {
      const a = ys.map((y, i) => ({ i, y })).sort((p, q) => p.y - q.y);
      for (let k = 0; k < 8; k++) {
        for (let i = 1; i < a.length; i++) {
          const d = a[i].y - a[i - 1].y;
          if (d < minGap) {
            const half = (minGap - d) / 2;
            a[i - 1].y -= half;
            a[i].y += half;
          }
        }
        if (a.length && a[0].y < yMin) { const s = yMin - a[0].y; for (const p of a) p.y += s; }
        if (a.length && a[a.length - 1].y > yMax) { const s = a[a.length - 1].y - yMax; for (const p of a) p.y -= s; }
      }
      const out = Array(ys.length);
      for (const p of a) out[p.i] = p.y;
      return out;
    };
    const ty = spreadY(pts.map((p) => Y(p.ft) + 3), 11, T + 8, H - B - 2);
    const dy = spreadY(dews.map((p) => Y(p.ft) + 3), 11, T + 8, H - B - 2);
    const labs = pts.map((p, i) => {
      const x = X(p.t);
      return `<text class="inv-pt" x="${(x + 6).toFixed(1)}" y="${ty[i].toFixed(1)}" text-anchor="start">${p.t.toFixed(1)}</text>`;
    }).join('') + dews.map((p, i) => {
      const x = X(p.t);
      return `<text class="inv-dpt" x="${(x - 6).toFixed(1)}" y="${dy[i].toFixed(1)}" text-anchor="end">${p.t.toFixed(1)}</text>`;
    }).join('');
    return `<svg class="inv-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="気温の鉛直分布">${bands}${g}${dline}<path class="inv-line" d="${line}"/>${hl}${ddots}${dots}${labs}</svg>`;
  }

  // サブタブに入れる HTML（st.idx: 表示する時間の添字。省略時は現在時刻）
  function html(icao, inv, nowMs, st) {
    if (!inv || !inv.s) return `<p class="hint">この空港の気温の鉛直分布データはまだありません。</p>`;
    const now = nowMs || Date.now();
    const ni = nowIndex(inv, now);
    const expired = now - t0ms(inv) >= inv.n * 3600000;
    const idx = st && Number.isFinite(st.idx) ? Math.max(0, Math.min(inv.n - 1, st.idx)) : ni;
    const a = analyze(inv, idx);
    const fetched = inv.fetchedAt ? `取得 ${jst(new Date(inv.fetchedAt).getTime())} JST` : '';
    const stale = inv.carriedOver ? ' <span class="badge stale">STALE</span>' : '';
    const sumCls = a && a.layers.length ? ' inv-yes' : '';
    const offs = idx - ni;
    return `<div class="inv" data-icao="${esc(icao)}">`
      + `<div class="inv-head"><span class="inv-sum${sumCls}">${esc(summaryText(a))}</span>${stale}<span class="inv-dd">${esc(spreadText(a))}</span></div>`
      + (expired ? '<p class="hint">予報の期間を過ぎています（データ更新待ち）。</p>' : '')
      + `<div class="inv-time"><span class="inv-when">${jst(t0ms(inv) + idx * 3600000)} JST（${offs === 0 ? '現在' : offs > 0 ? `+${offs}h` : `${offs}h`}）</span>`
      + `<input type="range" class="inv-range" min="0" max="${inv.n - 1}" step="1" value="${idx}" aria-label="時刻"></div>`
      + `<div class="inv-chart">${chart(a)}</div>`
      + `<div class="inv-key"><span><i class="k-t"></i>気温</span><span><i class="k-d"></i>露点温度</span><span><i class="k-i"></i>逆転層（高さとともに気温が上がる層）</span></div>`
      + `<div class="legend">縦軸は空港上の高さ（ft）。10,000ft より下を広く、それより上を約40,000ft（200hPa）まで表示します。点は気温が 2m・80m・180m と各気圧面（1000〜200hPa、下層は 975・900・800hPa を含む）、露点温度が 2m と 1000〜400hPa です。空港の標高より下になる気圧面は使っていません。赤は ${MIN_RISE}℃以上、高さとともに気温が上がる層です。気温と露点が近いほど湿っています。</div>`
      + `<p class="hint">予報モデルの値で、観測ではありません。地面近くの薄い逆転（放射霧の夜など）は、実際より弱く出る・出ないことがあります。${fetched ? `${fetched}。` : ''}</p>`
      + `<p class="hint inv-credit">気温の鉛直分布：Open-Meteo（CC BY 4.0）</p>`
      + `</div>`;
  }
  // 地表（2m）の 気温−露点
  function spreadText(a) {
    const t = a && a.pts.find((p) => p.label === '2m'), d = a && a.dews && a.dews.find((p) => p.label === '2m');
    return t && d ? `地表 気温−露点 ${(t.t - d.t).toFixed(1)}℃` : '';
  }

  // 描画後に呼ぶ：スライダーを動かしたら、その空港の表示だけ描き直す（選んだ時刻は空港ごとに覚える）
  const UI = {};   // icao -> {idx}
  function wire(root, getInv) {
    for (const d of root.querySelectorAll('.inv')) {
      const icao = d.dataset.icao;
      const r = d.querySelector('.inv-range');
      if (!r) continue;
      r.addEventListener('input', () => {
        UI[icao] = { idx: Number(r.value) };
        const tmp = document.createElement('div');
        tmp.innerHTML = html(icao, getInv(icao), Date.now(), UI[icao]);
        const nd = tmp.firstElementChild;
        for (const sel of ['.inv-head', '.inv-when', '.inv-chart']) d.querySelector(sel).innerHTML = nd.querySelector(sel).innerHTML;
      });
    }
  }
  const state = (icao) => UI[icao] || {};

  global.FBInversion = { analyze, summaryText, html, wire, state, nowIndex, yPos, LOW_FT, LOW_FRAC };
  if (typeof module !== 'undefined' && module.exports) module.exports = global.FBInversion;
})(typeof window !== 'undefined' ? window : globalThis);
