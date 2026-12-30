// NOTAM タブ「地上図」：OSM の滑走路・誘導路に、パックで照合済みの NOTAM を重ねる。
(function () {
  const PIN_CAT = {
    rwy_closed: 1, twy_closed: 1, twy_restr: 1, spot_closed: 1, spot_reloc: 1,
    obst_lgt: 1, obst: 1, uas: 1, balloon: 1, fireworks: 1, pg: 1, acro: 1, coord: 1,
  };
  const CAT_COLOR = {
    rwy_closed: 'var(--red)', twy_closed: 'var(--red)', spot_closed: 'var(--red)',
    twy_restr: 'var(--gc-orange)', spot_reloc: 'var(--gc-orange)',
    light: 'var(--yellow)', ils: 'var(--cyan)', marking: 'var(--gc-orange)', other: 'var(--yellow)',
    obst_lgt: '#e0b422', obst: '#c46b2a', uas: '#8b6cff', balloon: '#e86b8a',
    fireworks: '#e23d5b', pg: '#2fb57a', acro: '#1aadbf', coord: '#7a8ba1',
  };
  const FILTER = {
    closed: ['rwy_closed', 'twy_closed', 'spot_closed'],
    restr: ['twy_restr', 'spot_reloc'],
    other: ['light', 'ils', 'marking', 'other'],
    obst: ['obst_lgt', 'obst'],
    activity: ['uas', 'balloon', 'fireworks', 'pg', 'acro', 'coord'],
  };
  const ui = {
    icao: null, picked: false, pickRef: null, on: true,
    filter: { closed: true, restr: true, other: true, obst: true, activity: true },
    time: 'now', at: '', sel: null, hi: [],
    scope: 'airport', photo: true,
    viewA: { x: 0, y: 0, s: 1 },
    viewW: { x: 0, y: 0, s: 1 },
  };
  let lastPack = null, lastEl = null, lastCtx = null;

  function esc(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function viewOf() { return ui.scope === 'wide' ? ui.viewW : ui.viewA; }
  function setView(v) { if (ui.scope === 'wide') ui.viewW = v; else ui.viewA = v; }
  function whenMs() {
    if (ui.time === 'plus3') return Date.now() + 3 * 3600000;
    if (ui.time === 'at' && ui.at) {
      const t = Date.parse(ui.at + ':00+09:00');
      if (Number.isFinite(t)) return t;
    }
    return Date.now();
  }
  function isActive(n, t) {
    if (n.from && t < Date.parse(n.from)) return false;
    if (n.to) {
      const et = Date.parse(n.to);
      if (Number.isFinite(et) && t > et) return false;
    }
    const s = n.sched;
    if (!s) return true;
    const d = new Date(t);
    if (s.days && s.days.length && !s.days.includes(d.getUTCDate())) return false;
    if (s.start != null && s.end != null) {
      const hm = d.getUTCHours() * 100 + d.getUTCMinutes();
      return s.start <= s.end ? (s.start <= hm && hm <= s.end) : (hm >= s.start || hm <= s.end);
    }
    return true;
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function fmtJst(iso) {
    if (!iso) return '—';
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return iso;
    const d = new Date(t + 9 * 3600000);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }
  function hmmToJst(hmm) {
    const h = Math.floor(hmm / 100), m = hmm % 100;
    let tot = h * 60 + m + 9 * 60;
    tot = ((tot % 1440) + 1440) % 1440;
    return `${pad(Math.floor(tot / 60))}:${pad(tot % 60)}`;
  }
  function periodText(n) {
    const a = `${fmtJst(n.from)} – ${n.to ? fmtJst(n.to) : 'PER'} JST`;
    if (n.sched && n.sched.start != null) {
      const js = hmmToJst(n.sched.start), je = hmmToJst(n.sched.end);
      const night = n.sched.start >= 1400 && n.sched.end <= 2200;
      return `${a} ・ ${js}–${je}${night ? ' ・ 夜間のみ' : ''}${n.sched.days ? ' ・ 指定日' : ''}`;
    }
    return a;
  }
  function timeLabel() {
    const t = new Date(whenMs() + 9 * 3600000);
    return `${t.getUTCMonth() + 1}/${t.getUTCDate()} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())} JST`;
  }
  function decPt(p, o, sc) { return [o[0] + p[0] / sc, o[1] + p[1] / sc]; }
  function decLine(pts, o, sc) {
    const out = [];
    for (let i = 0; i < (pts || []).length; i += 2) out.push(decPt([pts[i], pts[i + 1]], o, sc));
    return out;
  }
  function distM(a, b) {
    return Math.hypot((a[0] - b[0]) * 110950, (a[1] - b[1]) * 111320 * Math.cos((a[0] + b[0]) / 2 * Math.PI / 180));
  }
  function mid(pts) {
    let L = 0;
    for (let i = 0; i < pts.length - 1; i++) L += distM(pts[i], pts[i + 1]);
    let acc = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const d = distM(pts[i], pts[i + 1]);
      if (acc + d >= L / 2) {
        const f = d ? (L / 2 - acc) / d : 0;
        return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f];
      }
      acc += d;
    }
    return pts[0];
  }
  function inFilter(cat) {
    for (const k of Object.keys(FILTER)) {
      if (FILTER[k].includes(cat)) return !!ui.filter[k];
    }
    return !!ui.filter.other;
  }
  function allActive(g) {
    const t = whenMs();
    return (g.notams || []).filter((n) => isActive(n, t));
  }
  function hasGeom(n) { return (n.geoms || []).length > 0; }

  function numbers(list) {
    const order = ['rwy_closed', 'twy_closed', 'twy_restr', 'spot_closed', 'spot_reloc',
      'obst_lgt', 'obst', 'uas', 'balloon', 'fireworks', 'pg', 'acro', 'coord'];
    const num = {}, rest = [];
    let i = 1;
    for (const c of order) for (const n of list) if (n.cat === c && hasGeom(n)) num[n.id] = i++;
    for (const n of list) if (hasGeom(n) && num[n.id] == null) rest.push(n);
    return { num, rest, pinCount: i - 1 };
  }

  function View(lat, lon, mpp, W, H) {
    this.lat = lat; this.lon = lon; this.mpp = mpp; this.W = W; this.H = H;
  }
  View.prototype.xy = function (p) {
    const xx = (p[1] - this.lon) * 111320 * Math.cos(this.lat * Math.PI / 180) / this.mpp + this.W / 2;
    const y = -(p[0] - this.lat) * 110950 / this.mpp + this.H / 2;
    return [xx, y];
  };
  View.prototype.inside = function (p, m) {
    m = m == null ? 16 : m;
    const [x, y] = this.xy(p);
    return x >= -m && x <= this.W + m && y >= -m && y <= this.H + m;
  };
  function polyD(V, P, close) {
    let d = '';
    for (let i = 0; i < P.length; i++) {
      const [x, y] = V.xy(P[i]);
      d += (i ? 'L' : 'M') + x.toFixed(1) + ',' + y.toFixed(1);
    }
    return close ? d + 'Z' : d;
  }
  function pathD(V, pts) { return polyD(V, pts, false); }
  function circlePts(c, rM, n) {
    n = n || 64;
    const pts = [];
    const clat = Math.cos(c[0] * Math.PI / 180);
    for (let i = 0; i <= n; i++) {
      const a = i / n * 2 * Math.PI;
      pts.push([c[0] + rM * Math.cos(a) / 110950, c[1] + rM * Math.sin(a) / (111320 * clat)]);
    }
    return pts;
  }
  function fit(layout, W, H, pad) {
    pad = pad || 18;
    const b = layout.bbox;
    const midLat = (b[0] + b[2]) / 2, midLon = (b[1] + b[3]) / 2;
    const hM = (b[2] - b[0]) * 110950, wM = (b[3] - b[1]) * 111320 * Math.cos(midLat * Math.PI / 180);
    const mpp = Math.max(wM / Math.max(1, W - pad * 2), hM / Math.max(1, H - pad * 2));
    return new View(midLat, midLon, mpp, W, H);
  }
  function fitWide(g, layout, list, W, H) {
    const b = layout.bbox;
    let s = b[0], w = b[1], n = b[2], e = b[3];
    const arp = g.arp || [(s + n) / 2, (w + e) / 2];
    const o = layout.origin, sc = layout.scale;
    const expandP = (p, extraM) => {
      extraM = extraM || 0;
      const dlat = extraM / 110950, dlon = extraM / (111320 * Math.cos(((p[0] + arp[0]) / 2) * Math.PI / 180));
      s = Math.min(s, p[0] - dlat); n = Math.max(n, p[0] + dlat);
      w = Math.min(w, p[1] - dlon); e = Math.max(e, p[1] + dlon);
    };
    // 最低 8 NM
    expandP(arp, 8 * 1852);
    for (const item of list || []) {
      for (const gm of item.geoms || []) {
        if (gm.t === 'pt' || gm.t === 'circle') expandP(decPt(gm.p, o, sc), gm.t === 'circle' ? (gm.r || 0) : 0);
        else if (gm.pts) decLine(gm.pts, o, sc).forEach((p) => expandP(p, 0));
      }
    }
    const midLat = (s + n) / 2, midLon = (w + e) / 2;
    const hM = (n - s) * 110950, wM = (e - w) * 111320 * Math.cos(midLat * Math.PI / 180);
    const mpp = Math.max(wM / Math.max(1, W - 28), hM / Math.max(1, H - 28), 25);
    return new View(midLat, midLon, mpp, W, H);
  }

  function ns(x, y, inner, ids, cls) {
    return `<g class="gc-ns ${cls || ''}" data-x="${x.toFixed(1)}" data-y="${y.toFixed(1)}"${ids ? ` data-ids="${esc(ids)}"` : ''} transform="translate(${x.toFixed(1)},${y.toFixed(1)})">${inner}</g>`;
  }
  function hitPath(d, ids, fill) {
    if (fill) return `<path class="gc-hit" d="${d}" fill="#000" fill-opacity="0.01" stroke="#000" stroke-width="18" stroke-linejoin="round" opacity="0" data-ids="${esc(ids)}" pointer-events="all"/>`;
    return `<path class="gc-hit gc-nss" d="${d}" fill="none" stroke="#000" stroke-width="22" stroke-linecap="round" stroke-linejoin="round" opacity="0" data-ids="${esc(ids)}" pointer-events="stroke"/>`;
  }

  function drawPhoto(V, g) {
    if (!ui.photo || ui.scope === 'wide' || !g.photoUrl || !g.photo || !g.photo.bbox) return '';
    const b = g.photo.bbox;
    const [x0, y0] = V.xy([b[2], b[1]]);
    const [x1, y1] = V.xy([b[0], b[3]]);
    const w = x1 - x0, h = y1 - y0;
    if (w < 8 || h < 8) return '';
    return `<image href="${esc(g.photoUrl)}" x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" preserveAspectRatio="none" opacity=".92"/>`;
  }
  function drawCoast(V, coast) {
    if (!coast || !coast.rings) return '';
    let d = '';
    const m = Math.max(V.W, V.H) * 2;
    for (const ring of coast.rings) {
      if (!ring.length) continue;
      if (!ring.some((p) => V.inside(p, m))) continue;
      d += polyD(V, ring, true);
    }
    if (!d) return '';
    return `<path class="gc-nss" d="${d}" fill="var(--gc-land)" fill-rule="evenodd" stroke="var(--gc-coast)" stroke-width="1.2"/>`;
  }
  function drawRings(V, arp) {
    if (!arp) return '';
    const parts = [];
    const maxR = Math.hypot(V.W, V.H) * V.mpp * 0.85;
    for (const nmi of [2, 5, 10, 15, 20, 30, 40, 50]) {
      const r = nmi * 1852;
      if (r > maxR * 1.2) continue;
      const pts = circlePts(arp, r, 80);
      parts.push(`<path class="gc-nss" data-dash="5 5" d="${pathD(V, pts)}" fill="none" stroke="var(--gc-ring)" stroke-width="1" stroke-dasharray="5 5" opacity=".5"/>`);
      const [x, y] = V.xy([arp[0], arp[1] + nmi * 1852 / (111320 * Math.cos(arp[0] * Math.PI / 180))]);
      parts.push(ns(x, y, `<text y="3" text-anchor="middle" font-size="9" font-weight="700" fill="var(--gc-ring)" stroke="var(--gc-halo)" stroke-width="2.4" paint-order="stroke">${nmi} NM</text>`));
    }
    return parts.join('');
  }
  function drawApOutline(V, layout) {
    const b = layout.bbox;
    const pts = [[b[0], b[1]], [b[0], b[3]], [b[2], b[3]], [b[2], b[1]], [b[0], b[1]]];
    return `<path class="gc-nss" data-dash="4 3" d="${pathD(V, pts)}" fill="none" stroke="var(--gc-apout)" stroke-width="1.4" stroke-dasharray="4 3" opacity=".85"/>`;
  }

  function drawLayout(V, layout, o) {
    o = o || {};
    const parts = [];
    const decO = layout.origin, sc = layout.scale;
    const faded = o.photo ? ' opacity=".48"' : '';
    const poly = (arr, fill, stroke, sw) => {
      for (const raw of arr || []) {
        const p = decLine(raw, decO, sc);
        if (p.length < 2 || !p.some((q) => V.inside(q, 200))) continue;
        parts.push(`<path d="${polyD(V, p, true)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${faded}/>`);
      }
    };
    poly(layout.aprons, 'var(--gc-apron)', 'var(--gc-apron-s)', 0.6);
    poly(layout.terminals, 'var(--gc-term)', 'var(--gc-apron-s)', 0.6);
    const tw = Math.max(2.0, 22 / V.mpp);
    const addWays = (ways, stroke, width, cap, opac) => {
      const op = opac != null ? ` opacity="${opac}"` : faded;
      for (const raw of ways || []) {
        const p = decLine(raw, decO, sc);
        if (p.length < 2 || !p.some((q) => V.inside(q))) continue;
        parts.push(`<path d="${pathD(V, p)}" fill="none" stroke="${stroke}" stroke-width="${width.toFixed(1)}" stroke-linecap="${cap}" stroke-linejoin="round"${op}/>`);
      }
    };
    addWays(layout.unnamed, 'var(--gc-twy)', tw * 0.85, 'round');
    addWays(layout.parking, 'var(--gc-park)', Math.max(1.1, tw * 0.42), 'butt', o.photo ? '.4' : '.75');
    for (const t of layout.taxiways || []) addWays(t.ways, 'var(--gc-twy)', tw, 'round');
    const rw = Math.max(5, 58 / V.mpp);
    for (const r of layout.runways || []) {
      const p = decLine(r.pts, decO, sc);
      if (p.length < 2) continue;
      parts.push(`<path d="${pathD(V, p)}" fill="none" stroke="var(--gc-rwy)" stroke-width="${rw.toFixed(1)}" stroke-linecap="butt"${faded}/>`);
      parts.push(`<path class="gc-nss" data-dash="6 5" d="${pathD(V, p)}" fill="none" stroke="var(--gc-rwycl)" stroke-width="0.9" stroke-dasharray="6 5" opacity=".75"/>`);
    }
    addWays(layout.stopways, 'var(--gc-rwy)', rw * 0.7, 'butt', o.photo ? '.4' : '.7');
    return { svg: parts.join(''), tw, rw };
  }

  function rwyEnds(layout, id) {
    const r = (layout.runways || []).find((x) => x.id === id);
    if (!r) return [];
    const p = decLine(r.pts, layout.origin, layout.scale);
    return p.length ? [p[0], p[p.length - 1]] : [];
  }
  function rwyPts(layout, id) {
    const r = (layout.runways || []).find((x) => x.id === id);
    return r ? decLine(r.pts, layout.origin, layout.scale) : [];
  }
  function thrOf(layout, id, num) {
    const p = rwyPts(layout, id);
    if (p.length < 2) return null;
    const h = parseInt(String(num).replace(/[LRC]/, ''), 10) * 10;
    const hi = p[0][0] > p[p.length - 1][0] ? p[0] : p[p.length - 1];
    const lo = hi === p[0] ? p[p.length - 1] : p[0];
    return (h >= 90 && h < 270) ? hi : lo;
  }

  function geomPts(n, layout) {
    const o = layout.origin, sc = layout.scale;
    const out = [];
    for (const gm of n.geoms || []) {
      if (gm.t === 'line') out.push({ t: 'line', pts: decLine(gm.pts, o, sc) });
      else if (gm.t === 'poly') out.push({ t: 'poly', pts: decLine(gm.pts, o, sc) });
      else if (gm.t === 'pt') out.push({ t: 'pt', p: decPt(gm.p, o, sc) });
      else if (gm.t === 'circle') out.push({ t: 'circle', p: decPt(gm.p, o, sc), r: gm.r || 0 });
      else if (gm.t === 'rwy') out.push({ t: 'rwy', id: gm.id, label: gm.label, pts: rwyPts(layout, gm.id) });
    }
    return out;
  }

  function overlay(V, g, layout, list, num, sel, tw) {
    const over = [], hits = [], icons = [], pins = [];
    const vs = viewOf().s || 1;
    for (const n of list) {
      if (!ui.on) break;
      const c = CAT_COLOR[n.cat] || 'var(--yellow)';
      const selected = n.id === sel || (ui.hi || []).includes(n.id);
      const ids = n.id;
      for (const gm of geomPts(n, layout)) {
        if (gm.t === 'line' && gm.pts.length > 1) {
          if (!gm.pts.some((p) => V.inside(p))) continue;
          const d = pathD(V, gm.pts);
          if (n.cat === 'twy_closed' || n.cat === 'twy_restr' || n.cat === 'rwy_closed') {
            const w = tw + 2.4;
            if (selected) over.push(`<path class="gc-nss" d="${d}" fill="none" stroke="#fff" stroke-width="${w + 5}" stroke-linecap="round" opacity=".55"/>`);
            over.push(`<path class="gc-nss gc-feat" data-ids="${esc(ids)}" d="${d}" fill="none" stroke="${c}" stroke-width="${w.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`);
            if (n.cat === 'twy_closed' || n.cat === 'rwy_closed') {
              over.push(`<path class="gc-nss gc-feat" data-dash="1.6 3.4" data-ids="${esc(ids)}" d="${d}" fill="none" stroke="var(--gc-hatch)" stroke-width="${(w - 1).toFixed(1)}" stroke-dasharray="${(1.6 / vs).toFixed(2)} ${(3.4 / vs).toFixed(2)}" opacity=".85"/>`);
            } else {
              over.push(`<path class="gc-nss gc-feat" data-dash="4 4" data-ids="${esc(ids)}" d="${d}" fill="none" stroke="var(--gc-hatch)" stroke-width="${(w - 1.4).toFixed(1)}" stroke-dasharray="${(4 / vs).toFixed(2)} ${(4 / vs).toFixed(2)}" opacity=".7"/>`);
            }
          } else if (n.cat === 'light' || n.cat === 'marking' || n.cat === 'ils') {
            over.push(`<path class="gc-nss gc-feat" data-dash=".1 3.6" data-ids="${esc(ids)}" d="${d}" fill="none" stroke="${c}" stroke-width="2" stroke-dasharray="${(0.1 / vs).toFixed(2)} ${(3.6 / vs).toFixed(2)}" stroke-linecap="round"/>`);
          } else {
            over.push(`<path class="gc-nss gc-feat" data-ids="${esc(ids)}" d="${d}" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"/>`);
          }
          hits.push(hitPath(d, ids));
        } else if (gm.t === 'poly' && gm.pts.length > 2) {
          if (!gm.pts.some((p) => V.inside(p, 40))) continue;
          const d = polyD(V, gm.pts, true);
          if (selected) over.push(`<path class="gc-nss" d="${d}" fill="#fff" fill-opacity=".12" stroke="#fff" stroke-width="3"/>`);
          over.push(`<path class="gc-nss gc-feat" data-ids="${esc(ids)}" d="${d}" fill="${c}" fill-opacity=".28" stroke="${c}" stroke-width="1.6"/>`);
          hits.push(hitPath(d, ids, true));
        } else if (gm.t === 'circle') {
          if (!V.inside(gm.p, 80)) continue;
          const rPix = (gm.r || 0) / V.mpp;
          const pts = circlePts(gm.p, Math.max(gm.r || 0, 8 * V.mpp), 64);
          const d = polyD(V, circlePts(gm.p, gm.r || 8 * V.mpp, 64), true);
          if (selected) over.push(`<path class="gc-nss" d="${d}" fill="#fff" fill-opacity=".1" stroke="#fff" stroke-width="3"/>`);
          over.push(`<path class="gc-nss gc-feat" data-ids="${esc(ids)}" d="${d}" fill="${c}" fill-opacity=".22" stroke="${c}" stroke-width="1.5"/>`);
          hits.push(hitPath(d, ids, true));
          if (rPix < 18) {
            const [x, y] = V.xy(gm.p);
            hits.push(ns(x, y, `<circle r="16" fill="#000" opacity="0"/>`, ids, 'gc-hit'));
          }
        } else if (gm.t === 'pt') {
          if (!V.inside(gm.p)) continue;
          const [x, y] = V.xy(gm.p);
          if (n.cat === 'spot_closed') {
            over.push(ns(x, y, `<rect x="-6" y="-6" width="12" height="12" rx="2" fill="var(--gc-map)" fill-opacity=".5" stroke="${c}" stroke-width="2"/><path d="M-4,-4 L4,4 M4,-4 L-4,4" stroke="${c}" stroke-width="2"/><circle r="16" fill="#000" opacity="0"/>`, ids, 'gc-feat'));
          } else if (n.cat === 'spot_reloc') {
            over.push(ns(x, y, `<rect x="-6" y="-6" width="12" height="12" rx="2" fill="none" stroke="${c}" stroke-width="2" stroke-dasharray="3 2"/><circle r="16" fill="#000" opacity="0"/>`, ids, 'gc-feat'));
          } else if (n.cat === 'twy_closed' || n.cat === 'twy_restr') {
            over.push(ns(x, y, `<circle r="${(tw + 2).toFixed(1)}" fill="none" stroke="${c}" stroke-width="2"/><circle r="16" fill="#000" opacity="0"/>`, ids, 'gc-feat'));
          } else if (PIN_CAT[n.cat] && num[n.id] == null) {
            icons.push(typeIcon(x, y, c, n.cat, ids));
          }
        } else if (gm.t === 'rwy' && gm.pts && gm.pts.length) {
          const d = pathD(V, gm.pts);
          const w = Math.max(6, 58 / V.mpp) + 3;
          over.push(`<path class="gc-nss gc-feat" data-ids="${esc(ids)}" d="${d}" fill="none" stroke="${c}" stroke-width="${w.toFixed(1)}" stroke-linecap="butt" opacity=".55"/>`);
          if (n.cat === 'rwy_closed') over.push(`<path class="gc-nss gc-feat" data-dash="1.6 3.4" data-ids="${esc(ids)}" d="${d}" fill="none" stroke="var(--gc-hatch)" stroke-width="${(w - 2).toFixed(1)}" stroke-dasharray="${(1.6 / vs).toFixed(2)} ${(3.4 / vs).toFixed(2)}"/>`);
          hits.push(hitPath(d, ids));
        }
      }
    }
    // 灯火・ILS などのアイコン
    for (const n of list) {
      if (!ui.on) break;
      if (!['light', 'marking', 'ils'].includes(n.cat)) continue;
      const c = CAT_COLOR[n.cat] || 'var(--yellow)';
      const gps = geomPts(n, layout);
      let pt = null;
      for (const gm of gps) {
        if (gm.t === 'line' && gm.pts.some((p) => V.inside(p))) { pt = mid(gm.pts); break; }
        if (gm.t === 'pt' && V.inside(gm.p)) { pt = gm.p; break; }
        if (gm.t === 'rwy' && gm.pts && gm.pts.some((p) => V.inside(p))) { pt = gm.pts[0]; break; }
      }
      if (pt) {
        const [x, y] = V.xy(pt);
        icons.push(bulb(x, y, c, n.cat === 'marking' ? 'wrench' : n.cat === 'ils' ? 'slash' : 'bolt', n.id));
      }
    }
    // 座標系でピン番号が無いもの（広域の点）にもアイコン
    for (const n of list) {
      if (!ui.on || !PIN_CAT[n.cat] || num[n.id] != null) continue;
      const gps = geomPts(n, layout);
      let pt = null;
      for (const gm of gps) {
        if (gm.t === 'pt' && V.inside(gm.p)) { pt = gm.p; break; }
        if (gm.t === 'circle' && V.inside(gm.p, 40)) { pt = gm.p; break; }
        if ((gm.t === 'poly' || gm.t === 'line') && gm.pts && gm.pts.some((p) => V.inside(p))) { pt = mid(gm.pts); break; }
      }
      if (pt) {
        const [x, y] = V.xy(pt);
        icons.push(typeIcon(x, y, CAT_COLOR[n.cat], n.cat, n.id));
      }
    }
    // ラベル（誘導路名は全 named ref。拡大時は衝突が減る）
    const labs = labelsOf(V, layout, viewOf());
    // pins
    const placed = [];
    for (const n of list) {
      if (!ui.on || num[n.id] == null) continue;
      const gps = geomPts(n, layout);
      let pt = null;
      for (const gm of gps) {
        if (gm.t === 'rwy' && gm.pts && gm.pts.length) { pt = gm.pts[0]; break; }
        if (gm.t === 'pt' && V.inside(gm.p, 0)) { pt = gm.p; break; }
        if (gm.t === 'circle' && V.inside(gm.p, 40)) { pt = gm.p; break; }
        if ((gm.t === 'poly' || gm.t === 'line') && gm.pts && gm.pts.some((p) => V.inside(p, 0))) { pt = mid(gm.pts); break; }
      }
      if (!pt) continue;
      let [x, y] = V.xy(pt);
      for (let k = 0; k < 24; k++) {
        let mv = false;
        for (const [px, py] of placed) {
          if (Math.hypot(px - x, py - y) < 16) {
            const ang = (x === px && y === py) ? 0.7 : Math.atan2(y - py, x - px);
            x += Math.cos(ang) * 5; y += Math.sin(ang) * 5; mv = true;
          }
        }
        if (!mv) break;
      }
      placed.push([x, y]);
      const c = CAT_COLOR[n.cat] || 'var(--red)';
      const r = (n.id === sel || (ui.hi || []).includes(n.id)) ? 9.5 : 8;
      const ring = (n.id === sel || (ui.hi || []).includes(n.id)) ? `<circle r="${r + 4}" fill="none" stroke="#fff" stroke-width="1.6" opacity=".9"/>` : '';
      pins.push(ns(x, y, `${ring}<circle r="${r}" fill="${c}" stroke="var(--gc-halo)" stroke-width="2"/><text y="3.2" text-anchor="middle" font-size="${num[n.id] < 10 ? 9.5 : 8.6}" font-weight="800" fill="#fff">${num[n.id]}</text><circle r="16" fill="#000" opacity="0"/>`, n.id, 'gc-pin'));
    }
    return { over: over.join('') + hits.join(''), marks: labs.join('') + icons.join('') + pins.join('') };
  }

  function wayLength(p) {
    let L = 0;
    for (let i = 0; i < p.length - 1; i++) L += distM(p[i], p[i + 1]);
    return L;
  }
  function alongPts(p, n) {
    const out = [];
    if (!p || p.length < 2) return out;
    const seg = [];
    let L = 0;
    for (let i = 0; i < p.length - 1; i++) { const d = distM(p[i], p[i + 1]); seg.push(d); L += d; }
    if (L < 0.5) { out.push(p[0]); return out; }
    const count = Math.max(1, n | 0);
    for (let k = 0; k < count; k++) {
      const target = ((k + 0.5) / count) * L;
      let acc = 0;
      for (let i = 0; i < p.length - 1; i++) {
        if (acc + seg[i] >= target || i === p.length - 2) {
          const u = seg[i] ? Math.max(0, Math.min(1, (target - acc) / seg[i])) : 0;
          out.push([p[i][0] + (p[i + 1][0] - p[i][0]) * u, p[i][1] + (p[i + 1][1] - p[i][1]) * u]);
          break;
        }
        acc += seg[i];
      }
    }
    return out;
  }
  function taxiCandidates(layout) {
    const o = layout.origin, sc = layout.scale;
    const out = [];
    for (const t of layout.taxiways || []) {
      if (!t.ref) continue;
      // 地図データ（OpenStreetMap）で名前が「(closed)」になっている誘導路は、名前を出さない（線はそのまま描く）
      if (/\(closed\)/i.test(t.ref)) continue;
      const ways = [];
      let totalL = 0, best = null, bestL = 0;
      for (const raw of t.ways || []) {
        const p = decLine(raw, o, sc);
        if (p.length < 2) continue;
        const L = wayLength(p);
        if (!L) continue;
        ways.push(p);
        totalL += L;
        if (L > bestL) { bestL = L; best = p; }
      }
      if (!ways.length) continue;
      out.push({ ref: t.ref, ways, best, L: totalL, bestL });
    }
    return out;
  }
  function isBaseRef(ref) {
    return !!ref && !/\d/.test(ref);
  }
  function distToSeg(p, a, b) {
    if (a[0] === b[0] && a[1] === b[1]) return distM(p, a);
    const lat = (a[0] + b[0]) / 2;
    const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110950;
    const ax = a[1] * kx, ay = a[0] * ky, bx = b[1] * kx, by = b[0] * ky, px = p[1] * kx, py = p[0] * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const u = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    return Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
  }
  function distToWay(p, way) {
    let m = Infinity;
    for (let i = 0; i < (way || []).length - 1; i++) m = Math.min(m, distToSeg(p, way[i], way[i + 1]));
    return m;
  }
  function jxIndex(layout, jx) {
    if (layout._jxIndex && layout._jxIndex.src === jx) return layout._jxIndex;
    const origin = jx[0] || [0, 0];
    const cos = Math.cos((origin[0] || 0) * Math.PI / 180);
    const toXY = (p) => [(p[1] - origin[1]) * 111320 * cos, (p[0] - origin[0]) * 110950];
    const CELL = 30;
    const grid = new Map();
    for (const q of jx) {
      const xy = toXY(q);
      const k = Math.floor(xy[0] / CELL) + ',' + Math.floor(xy[1] / CELL);
      let a = grid.get(k);
      if (!a) { a = []; grid.set(k, a); }
      a.push(q);
    }
    const idx = { src: jx, origin, cos, toXY, CELL, grid };
    layout._jxIndex = idx;
    return idx;
  }
  function minJxDist(p, jx, layout) {
    if (!jx.length) return Infinity;
    if (layout) {
      const idx = jxIndex(layout, jx);
      const xy = idx.toXY(p);
      const ix = Math.floor(xy[0] / idx.CELL), iy = Math.floor(xy[1] / idx.CELL);
      let m = Infinity, found = false;
      for (let r = 0; r <= 6 && !found; r++) {
        for (let dx = -r; dx <= r; dx++) {
          for (let dy = -r; dy <= r; dy++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
            const a = idx.grid.get((ix + dx) + ',' + (iy + dy));
            if (!a) continue;
            found = true;
            for (const q of a) m = Math.min(m, distM(p, q));
          }
        }
      }
      if (found) return m;
    }
    let m = Infinity;
    for (const q of jx) m = Math.min(m, distM(p, q));
    return m;
  }
  function tangentAt(way, pt) {
    let bestI = 0, best = Infinity;
    for (let i = 0; i < way.length - 1; i++) {
      const d = distToSeg(pt, way[i], way[i + 1]);
      if (d < best) { best = d; bestI = i; }
    }
    return [way[bestI], way[bestI + 1]];
  }
  function screenDeg(toScreen, way, pt) {
    const [a, b] = tangentAt(way, pt);
    const [x0, y0] = toScreen(a), [x1, y1] = toScreen(b);
    let dx = x1 - x0, dy = y1 - y0;
    if (dx * dx + dy * dy < 1e-8) return 0;
    if (dx < 0) { dx = -dx; dy = -dy; }
    let deg = Math.atan2(dy, dx) * 180 / Math.PI;
    if (deg > 90) deg -= 180;
    if (deg < -90) deg += 180;
    return deg;
  }
  function junctionsOf(layout) {
    if (layout._jx) return layout._jx;
    const cands = taxiCandidates(layout);
    const origin = (cands[0] && cands[0].ways[0] && cands[0].ways[0][0]) || [0, 0];
    const cos = Math.cos(origin[0] * Math.PI / 180);
    const toXY = (p) => [(p[1] - origin[1]) * 111320 * cos, (p[0] - origin[0]) * 110950];
    const distXY = (p, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      const u = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
      return Math.hypot(p[0] - (a[0] + u * dx), p[1] - (a[1] + u * dy));
    };
    const CELL = 40;
    const grid = new Map();
    const put = (ix, iy, seg) => {
      const k = ix + ',' + iy;
      let a = grid.get(k);
      if (!a) { a = []; grid.set(k, a); }
      a.push(seg);
    };
    for (const t of cands) {
      for (const way of t.ways) {
        for (let i = 0; i < way.length - 1; i++) {
          const a = toXY(way[i]), b = toXY(way[i + 1]);
          const seg = { ref: t.ref, a, b };
          const minx = Math.min(a[0], b[0]), maxx = Math.max(a[0], b[0]);
          const miny = Math.min(a[1], b[1]), maxy = Math.max(a[1], b[1]);
          for (let ix = Math.floor(minx / CELL); ix <= Math.floor(maxx / CELL); ix++) {
            for (let iy = Math.floor(miny / CELL); iy <= Math.floor(maxy / CELL); iy++) put(ix, iy, seg);
          }
        }
      }
    }
    const near = (xy) => {
      const ix = Math.floor(xy[0] / CELL), iy = Math.floor(xy[1] / CELL);
      const out = [];
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const a = grid.get((ix + dx) + ',' + (iy + dy));
          if (a) for (const s of a) out.push(s);
        }
      }
      return out;
    };
    const jx = [];
    const markIfNear = (p, selfRef, lim) => {
      const xy = toXY(p);
      for (const seg of near(xy)) {
        if (seg.ref === selfRef) continue;
        if (distXY(xy, seg.a, seg.b) < lim) { jx.push(p); return; }
      }
    };
    for (const t of cands) {
      for (const way of t.ways) {
        if (way.length < 2) continue;
        markIfNear(way[0], t.ref, 16);
        markIfNear(way[way.length - 1], t.ref, 16);
      }
    }
    for (const t of cands) {
      for (const way of t.ways) {
        const n = Math.max(3, Math.round(wayLength(way) / 28));
        for (const p of alongPts(way, n)) markIfNear(p, t.ref, 12);
      }
    }
    layout._jx = jx;
    return jx;
  }
  function lodKeep(t, showAll) {
    if (showAll) return true;
    // 広域：数字の付かない幹線名（H, G, R など）だけ
    return isBaseRef(t.ref);
  }
  function zoomParts(zoomView) {
    if (zoomView && typeof zoomView === 'object') return { x: zoomView.x || 0, y: zoomView.y || 0, s: zoomView.s || 1 };
    return { x: 0, y: 0, s: zoomView || 1 };
  }
  // 配置計画（検証用にも使う）。拡大時は画面内の OSM named ref を落とさない。交差点には置かない。
  // 基本は誘導路ごとに1つ（画面中央に最も近い位置）。画面の長い辺の約60%を超えるときだけ最大2つ、同一名は約200px以上離す。
  function taxiLabelPlan(V, layout, zoomView) {
    const zv = zoomParts(zoomView);
    const s = zv.s, tx = zv.x, ty = zv.y;
    const mpp = V.mpp / s;
    const showAll = s >= 1.8 || mpp <= 11.5;
    const toScreen = (p) => {
      const [x, y] = V.xy(p);
      return [tx + x * s, ty + y * s];
    };
    const visible = (p, m) => {
      m = m == null ? 20 : m;
      const [x, y] = toScreen(p);
      return x >= -m && x <= V.W + m && y >= -m && y <= V.H + m;
    };
    const viewCx = V.W / 2, viewCy = V.H / 2;
    const distC = (sx, sy) => Math.hypot(sx - viewCx, sy - viewCy);
    const jx = junctionsOf(layout);
    const occupied = [];
    const collide = (x, y, bw, bh) => {
      for (const b of occupied) {
        if (Math.abs(b[0] - x) < (b[2] + bw) / 2 && Math.abs(b[1] - y) < (b[3] + bh) / 2) return true;
      }
      return false;
    };
    const boxOf = (w, h, deg) => {
      const rad = deg * Math.PI / 180;
      const c = Math.abs(Math.cos(rad)), sn = Math.abs(Math.sin(rad));
      return [w * c + h * sn, w * sn + h * c];
    };
    const pillSize = (ref, fs) => {
      const h = fs + 5;
      const w = Math.max(h, ref.length * fs * 0.72 + 7);
      return { w, h };
    };
    const cands = taxiCandidates(layout).filter((t) => lodKeep(t, showAll));
    cands.sort((a, b) => {
      const ma = isBaseRef(a.ref) ? 0 : 1, mb = isBaseRef(b.ref) ? 0 : 1;
      if (ma !== mb) return ma - mb;
      return b.L - a.L || a.ref.localeCompare(b.ref);
    });
    const placed = [];
    const minClear = 22;
    const fonts = showAll ? [10, 8.5, 7.5] : [10.5, 9];
    const collectFor = (t) => {
      const samples = [];
      let visM = 0;
      for (const way of t.ways) {
        const L = wayLength(way);
        const visPts = (way || []).filter((p) => visible(p, 40));
        if (!visPts.length && !way.some((p) => visible(p, 80))) continue;
        const n = Math.min(24, Math.max(8, Math.round(L / 35)));
        for (const pt of alongPts(way, n)) {
          if (!visible(pt, showAll ? 36 : 12)) continue;
          const dJx = minJxDist(pt, jx, layout);
          const dEnd = Math.min(distM(pt, way[0]), distM(pt, way[way.length - 1]));
          const clear = Math.min(dJx, dEnd);
          const [sx, sy] = toScreen(pt);
          samples.push({ pt, way, clear, sx, sy, dC: distC(sx, sy) });
        }
        if (visPts.length) visM += L;
      }
      if (!samples.length && (showAll || isBaseRef(t.ref))) {
        for (const way of t.ways) {
          const midPt = mid(way);
          if (!visible(midPt, 80)) continue;
          const [sx, sy] = toScreen(midPt);
          samples.push({ pt: midPt, way, clear: minJxDist(midPt, jx, layout), sx, sy, dC: distC(sx, sy) });
        }
      }
      if (!samples.length) return null;
      // 画面上の見える長さ（頂点が枠内の辺）
      let visPx = 0;
      for (const way of t.ways) {
        for (let i = 0; i < way.length - 1; i++) {
          const a = toScreen(way[i]), b = toScreen(way[i + 1]);
          const inA = a[0] >= -20 && a[0] <= V.W + 20 && a[1] >= -20 && a[1] <= V.H + 20;
          const inB = b[0] >= -20 && b[0] <= V.W + 20 && b[1] >= -20 && b[1] <= V.H + 20;
          if (inA || inB) visPx += Math.hypot(b[0] - a[0], b[1] - a[1]);
        }
      }
      const span = Math.max(V.W, V.H);
      const wantN = visPx > span * 0.6 ? 2 : 1;
      const preferred = samples.filter((sm) => sm.clear >= minClear);
      const pool = (preferred.length ? preferred : samples).slice();
      return { t, samples, pool, wantN, visM, visPx };
    };
    // 案C（龍斗さん 2026-12-25 15:35 JST「案C：線に沿ってずらし、滑走路も避ける（おすすめ）」）
    // 重なりを避けるときは線から直角にずらさず、自分の誘導路の線に沿って前後にずらす（文字の中心は常に自分の線の上）。
    // 文字の範囲が滑走路や滑走路番号の黒い四角にかかる場所には置かない。
    const oLL = layout.origin, scLL = layout.scale;
    const rwHalf = Math.max(5, 58 / V.mpp) / 2 * s;
    const rwyPolys = [];
    const rwyNumBoxes = [];
    for (const r of layout.runways || []) {
      const p = decLine(r.pts, oLL, scLL);
      if (p.length < 2) continue;
      for (let i = 0; i < p.length - 1; i++) {
        const a = toScreen(p[i]), b = toScreen(p[i + 1]);
        const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
        const nx = -dy / L * rwHalf, ny = dx / L * rwHalf;
        rwyPolys.push([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]);
      }
      const parts = r.id.split('/');
      for (const num of parts) {
        const thr = thrOf(layout, r.id, num) || (num === parts[0] ? p[0] : p[p.length - 1]);
        // labelsOf と同じ：thrOf は別の配列を返すので thr === p[0] は常に偽、other は常に p[0]。番号の位置は地図と一緒に拡大されるので 13×s
        const other = p[0];
        const [x, y] = toScreen(thr), [ox, oy] = toScreen(other);
        const dx = x - ox, dy = y - oy, L = Math.hypot(dx, dy) || 1;
        const lx = x + dx / L * 13 * s, ly = y + dy / L * 13 * s;
        const w = Math.max(20, num.length * 8.2 + 8), h = 16;
        rwyNumBoxes.push([lx - w / 2, ly - h / 2, lx + w / 2, ly + h / 2]);
      }
    }
    const inPoly = (pt, poly) => {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
        if (((yi > pt[1]) !== (yj > pt[1])) && (pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi)) inside = !inside;
      }
      return inside;
    };
    const segCross = (a, b, c, d) => {
      const cr = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
      const d1 = cr(c, d, a), d2 = cr(c, d, b), d3 = cr(a, b, c), d4 = cr(a, b, d);
      return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
    };
    const rectHitsPoly = (R, P) => {
      if (R.some((q) => inPoly(q, P)) || P.some((q) => inPoly(q, R))) return true;
      for (let i = 0; i < 4; i++) for (let j = 0; j < P.length; j++) if (segCross(R[i], R[(i + 1) % 4], P[j], P[(j + 1) % P.length])) return true;
      return false;
    };
    // 水平の文字＋白い縁取り（幅3）の範囲
    const textRect = (ref, sx, sy, fs) => {
      const hw = ref.length * fs * 0.36 + 2, hh = fs * 0.5 + 2;
      return [[sx - hw, sy - hh], [sx + hw, sy - hh], [sx + hw, sy + hh], [sx - hw, sy + hh]];
    };
    const onRunwayArea = (ref, sx, sy, fs) => {
      const R = textRect(ref, sx, sy, fs);
      if (rwyPolys.some((P) => rectHitsPoly(R, P))) return true;
      return rwyNumBoxes.some((b) => !(R[2][0] < b[0] || R[0][0] > b[2] || R[2][1] < b[1] || R[0][1] > b[3]));
    };
    // 同じ名前の線のうち、端どうしがつながっているものを1本の線としてたどれるようにする
    const chainsOf = (t) => {
      if (t._chains) return t._chains;
      const ways = t.ways.map((w) => w.slice());
      const used = new Array(ways.length).fill(false);
      const chains = [];
      const nearEnd = (a, b) => distM(a, b) < 1.5;
      for (let i = 0; i < ways.length; i++) {
        if (used[i]) continue;
        used[i] = true;
        let chain = ways[i].slice();
        let grew = true;
        while (grew) {
          grew = false;
          for (let j = 0; j < ways.length; j++) {
            if (used[j]) continue;
            const w = ways[j];
            if (nearEnd(chain[chain.length - 1], w[0])) chain = chain.concat(w.slice(1));
            else if (nearEnd(chain[chain.length - 1], w[w.length - 1])) chain = chain.concat(w.slice(0, -1).reverse());
            else if (nearEnd(chain[0], w[w.length - 1])) chain = w.slice(0, -1).concat(chain);
            else if (nearEnd(chain[0], w[0])) chain = w.slice(1).reverse().concat(chain);
            else continue;
            used[j] = true;
            grew = true;
          }
        }
        chains.push(chain);
      }
      t._chains = chains;
      return chains;
    };
    const chainOf = (t, way, pt) => {
      const chains = chainsOf(t);
      let best = null, bd = Infinity;
      for (const c of chains) {
        const d = distToWay(pt, c);
        if (d < bd) { bd = d; best = c; }
      }
      return best || way;
    };
    // 線を画面上でたどり、標本点から distPx（画面px、符号つき）進んだ点。線の端を越えたら null
    const alongShift = (way, pt, distPx) => {
      if (!distPx) return pt;
      const sp = way.map(toScreen);
      const segL = [];
      for (let i = 0; i < sp.length - 1; i++) segL.push(Math.hypot(sp[i + 1][0] - sp[i][0], sp[i + 1][1] - sp[i][1]));
      const ps = toScreen(pt);
      let best = Infinity, bestArc = 0, acc0 = 0;
      for (let i = 0; i < sp.length - 1; i++) {
        const a = sp[i], b = sp[i + 1];
        const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy;
        const u = l2 ? Math.max(0, Math.min(1, ((ps[0] - a[0]) * vx + (ps[1] - a[1]) * vy) / l2)) : 0;
        const d = Math.hypot(ps[0] - (a[0] + u * vx), ps[1] - (a[1] + u * vy));
        if (d < best) { best = d; bestArc = acc0 + u * segL[i]; }
        acc0 += segL[i];
      }
      const target = bestArc + distPx;
      if (target < 0 || target > acc0) return null;
      let acc = 0;
      for (let i = 0; i < way.length - 1; i++) {
        if (acc + segL[i] >= target || i === way.length - 2) {
          const u = segL[i] ? Math.max(0, Math.min(1, (target - acc) / segL[i])) : 0;
          return [way[i][0] + (way[i + 1][0] - way[i][0]) * u, way[i][1] + (way[i + 1][1] - way[i][1]) * u];
        }
        acc += segL[i];
      }
      return null;
    };
    const tryAt = (ref, sx, sy, fs, deg, clear) => {
      const h = fs + 5;
      const w = Math.max(h, ref.length * fs * 0.72 + 7);
      const [bw, bh] = boxOf(w, h, deg);
      if (collide(sx, sy, bw + 2, bh + 2)) return null;
      return { sx, sy, fs, w, h, bw, bh, deg, clear };
    };
    const spotAt = (t, sm, q, needClear) => {
      if (!q || !visible(q, showAll ? 36 : 12)) return null;
      const dJx = minJxDist(q, jx, layout);
      const dEnd = Math.min(distM(q, sm.way[0]), distM(q, sm.way[sm.way.length - 1]));
      const clear = Math.min(dJx, dEnd);
      if (needClear && clear < minClear) return null;
      const [sx, sy] = toScreen(q);
      return { pt: q, sx, sy, clear };
    };
    // 候補点：標本点そのものと、線に沿って前後 6/11/16px ずらした点
    const spotsOf = (t, sm, needClear) => {
      const chain = chainOf(t, sm.way, sm.pt);
      const out = [{ pt: sm.pt, sx: sm.sx, sy: sm.sy, clear: sm.clear }];
      for (const off of [6, 11, 16]) {
        for (const sg of [1, -1]) {
          const sp = spotAt(t, sm, alongShift(chain, sm.pt, sg * off), needClear);
          if (sp) out.push(sp);
        }
      }
      return out;
    };
    // 滑走路を避けるため、標本点から線に沿ってさらに先（20px から 3px きざみ）も探す。近い順。
    const farSpotsOf = (t, sm, needClear) => {
      const chain = chainOf(t, sm.way, sm.pt);
      const out = [];
      for (let off = 20; off <= 6000; off += 3) {
        let any = false;
        for (const sg of [1, -1]) {
          const q = alongShift(chain, sm.pt, sg * off);
          if (!q) continue;
          any = true;
          const sp = spotAt(t, sm, q, needClear);
          if (sp) out.push(sp);
        }
        if (!any) break;
      }
      return out;
    };
    const attempt = (t, sm, fontsTry, allowForce, needClear, allowRunway, far) => {
      const ref = t.ref;
      const deg = screenDeg(toScreen, sm.way, sm.pt);
      const spots = far ? farSpotsOf(t, sm, needClear) : spotsOf(t, sm, needClear);
      for (const fs of fontsTry) {
        for (const sp of spots) {
          if (!allowRunway && onRunwayArea(ref, sp.sx, sp.sy, fs)) continue;
          const hit = tryAt(ref, sp.sx, sp.sy, fs, deg, sp.clear);
          if (hit) { hit.onRwy = onRunwayArea(ref, sp.sx, sp.sy, fs); return hit; }
        }
      }
      if (!allowForce) return null;
      const fs = fontsTry[fontsTry.length - 1];
      for (const sp of spots) {
        if (!allowRunway && onRunwayArea(ref, sp.sx, sp.sy, fs)) continue;
        const h = fs + 5, w = Math.max(h, ref.length * fs * 0.72 + 7);
        const [bw, bh] = boxOf(w, h, deg);
        return { sx: sp.sx, sy: sp.sy, fs, w, h, bw, bh, deg, clear: sp.clear, forced: true, onRwy: onRunwayArea(ref, sp.sx, sp.sy, fs) };
      }
      return null;
    };
    const commit = (t, hit) => {
      if (!hit) return null;
      const wx = (hit.sx - tx) / s, wy = (hit.sy - ty) / s;
      occupied.push([hit.sx, hit.sy, hit.bw, hit.bh]);
      const rec = { x: wx, y: wy, fs: hit.fs, deg: hit.deg, ref: t.ref, w: hit.w, h: hit.h, clear: hit.clear, forced: !!hit.forced, onRwy: !!hit.onRwy, sx: hit.sx, sy: hit.sy };
      placed.push(rec);
      return rec;
    };
    const jobs = [];
    for (const t of cands) {
      const job = collectFor(t);
      if (job) jobs.push(job);
    }
    // 1本目：各誘導路を画面中央寄りに必ず置く（拡大時は欠落禁止。広域の幹線も落とさない）
    // 案C：まず滑走路・滑走路番号の四角を避けて置く。避けられる場所が無ければ、消さずに線の上の同じ順の位置に残す。
    for (const job of jobs) {
      const { t, pool, samples } = job;
      const needClear = samples.some((sm) => sm.clear >= minClear);
      const byCenter = pool.slice().sort((a, b) => {
        const ca = a.clear >= minClear ? 0 : 1, cb = b.clear >= minClear ? 0 : 1;
        if (ca !== cb) return ca - cb;
        return a.dC - b.dC;
      });
      let hit = null;
      for (const sm of byCenter) {
        hit = attempt(t, sm, fonts, false, needClear, false);
        if (hit) break;
      }
      // 近くで滑走路を避けられないときは、同じ線の上でさらに先の滑走路の外の点を探す
      if (!hit) {
        for (const sm of byCenter) {
          hit = attempt(t, sm, fonts, false, needClear, false, true);
          if (hit) break;
        }
      }
      // 滑走路の外でも、ほかの名前と重なってよいなら置ける場合（消さない）
      if (!hit) {
        for (const sm of byCenter) {
          hit = attempt(t, sm, fonts, true, needClear, false);
          if (hit) break;
        }
      }
      if (!hit) {
        for (const sm of byCenter) {
          hit = attempt(t, sm, fonts, true, needClear, false, true);
          if (hit) break;
        }
      }
      // どうしても滑走路の外に置けない名前は消さず、線の上の同じ順の位置に残す
      if (!hit) {
        for (const sm of byCenter) {
          hit = attempt(t, sm, fonts, false, needClear, true);
          if (hit) break;
        }
        if (!hit && byCenter[0]) hit = attempt(t, byCenter[0], fonts, true, needClear, true);
      }
      if (hit) commit(t, hit);
    }
    // 2本目：画面の長い辺の約60%を超える誘導路のみ。同一名は約200px以上離す。衝突するなら増やさない。
    const minSep = 200;
    for (const job of jobs) {
      const { t, pool, wantN, samples } = job;
      if (wantN <= 1) continue;
      const needClear = samples.some((sm) => sm.clear >= minClear);
      const mine = placed.filter((p) => p.ref === t.ref);
      if (!mine.length) continue;
      const farEnough = (sm) => mine.every((q) => Math.hypot(sm.sx - q.sx, sm.sy - q.sy) >= minSep);
      const rest = pool.filter(farEnough).sort((a, b) => {
        const ca = a.clear >= minClear ? 0 : 1, cb = b.clear >= minClear ? 0 : 1;
        if (ca !== cb) return ca - cb;
        const da = Math.min(...mine.map((q) => Math.hypot(a.sx - q.sx, a.sy - q.sy)));
        const db = Math.min(...mine.map((q) => Math.hypot(b.sx - q.sx, b.sy - q.sy)));
        return db - da;
      });
      for (const sm of rest) {
        if (mine.length >= 2) break;
        if (!farEnough(sm)) continue;
        let hit = attempt(t, sm, fonts, false, needClear, false);
        if (!hit) hit = attempt(t, sm, fonts, false, needClear, false, true);
        if (hit) {
          const rec = commit(t, hit);
          if (rec) mine.push(rec);
        }
      }
    }
    // sx/sy は検証・配置用。出力から除く
    return placed.map(({ sx, sy, ...rest }) => rest);
  }
  function labelsOf(V, layout, zoomView) {
    const labs = [];
    const o = layout.origin, sc = layout.scale;
    for (const t of taxiLabelPlan(V, layout, zoomView)) {
      const rot = '0';
      const fs = t.fs;
      const h = t.h || (fs + 5);
      const w = t.w || Math.max(h, t.ref.length * fs * 0.72 + 7);
      const rx = Math.min(4, h / 2);
      labs.push(ns(t.x, t.y, `<g transform="rotate(${rot})"><text text-anchor="middle" dominant-baseline="central" y="0.3" font-size="${fs}" font-weight="800" fill="#111" stroke="#fff" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${esc(t.ref)}</text></g>`));
    }
    for (const r of layout.runways || []) {
      const parts = r.id.split('/');
      const p = decLine(r.pts, o, sc);
      if (p.length < 2) continue;
      for (const num of parts) {
        const thr = thrOf(layout, r.id, num) || (num === parts[0] ? p[0] : p[p.length - 1]);
        const other = thr === p[0] ? p[p.length - 1] : p[0];
        const [x, y] = V.xy(thr), [ox, oy] = V.xy(other);
        const dx = x - ox, dy = y - oy, L = Math.hypot(dx, dy) || 1;
        const lx = x + dx / L * 13, ly = y + dy / L * 13;
        const fs = 11, h = 16, w = Math.max(20, num.length * 8.2 + 8);
        labs.push(ns(lx, ly, `<g><rect x="${(-w / 2).toFixed(1)}" y="${(-h / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="3.5" fill="#121820" fill-opacity="0.92" stroke="#fff" stroke-width="0.95"/><text text-anchor="middle" dominant-baseline="central" y="0.3" font-size="${fs}" font-weight="800" fill="#fff">${esc(num)}</text></g>`));
      }
    }
    return labs;
  }

  function bulb(x, y, c, glyph, ids) {
    let g = `<circle r="8" fill="${c}" stroke="var(--gc-halo)" stroke-width="1.6"/>`;
    if (glyph === 'bolt') g += `<path d="M1.5,-5 L-3,1 L0,1 L-1.5,5 L3,-1 L0,-1 Z" fill="var(--gc-halo)"/>`;
    else if (glyph === 'slash') g += `<path d="M-4,4 L4,-4" stroke="var(--gc-halo)" stroke-width="2"/><circle r="3.6" fill="none" stroke="var(--gc-halo)" stroke-width="1.6"/>`;
    else g += `<path d="M-4,4 L2,-2" stroke="var(--gc-halo)" stroke-width="2.2" stroke-linecap="round"/><circle cx="2.5" cy="-2.5" r="2.6" fill="none" stroke="var(--gc-halo)" stroke-width="1.6"/>`;
    g += `<circle r="16" fill="#000" opacity="0"/>`;
    return ns(x, y, g, ids, 'gc-feat gc-icon');
  }
  function typeIcon(x, y, c, cat, ids) {
    let g = `<circle r="8" fill="${c}" stroke="var(--gc-halo)" stroke-width="1.6"/>`;
    if (cat === 'obst_lgt') g += `<path d="M1.4,-4.8 L-2.8,1 L0.2,1 L-1.2,4.8 L3,-1 L0.4,-1 Z" fill="var(--gc-halo)"/>`;
    else if (cat === 'obst') g += `<path d="M0,-5 L5,4 L-5,4 Z" fill="none" stroke="var(--gc-halo)" stroke-width="1.6" stroke-linejoin="round"/>`;
    else if (cat === 'uas') g += `<circle cx="-3" cy="-3" r="1.4" fill="var(--gc-halo)"/><circle cx="3" cy="-3" r="1.4" fill="var(--gc-halo)"/><circle cx="-3" cy="3" r="1.4" fill="var(--gc-halo)"/><circle cx="3" cy="3" r="1.4" fill="var(--gc-halo)"/><rect x="-1.4" y="-1.4" width="2.8" height="2.8" fill="var(--gc-halo)"/>`;
    else if (cat === 'balloon') g += `<circle cy="-1.2" r="3.2" fill="none" stroke="var(--gc-halo)" stroke-width="1.5"/><path d="M0,2 L0,5" stroke="var(--gc-halo)" stroke-width="1.4"/>`;
    else if (cat === 'fireworks') g += `<path d="M0,-5 L0,5 M-5,0 L5,0 M-3.5,-3.5 L3.5,3.5 M3.5,-3.5 L-3.5,3.5" stroke="var(--gc-halo)" stroke-width="1.3"/>`;
    else if (cat === 'pg') g += `<path d="M-5,2 Q0,-6 5,2" fill="none" stroke="var(--gc-halo)" stroke-width="1.5"/><path d="M0,-2 L0,4" stroke="var(--gc-halo)" stroke-width="1.3"/>`;
    else if (cat === 'acro') g += `<path d="M-4,2 C-4,-5 4,-5 4,2" fill="none" stroke="var(--gc-halo)" stroke-width="1.5"/><path d="M-2,2 L4,4" stroke="var(--gc-halo)" stroke-width="1.3"/>`;
    else g += `<rect x="-3.2" y="-3.2" width="6.4" height="6.4" transform="rotate(45)" fill="none" stroke="var(--gc-halo)" stroke-width="1.5"/>`;
    g += `<circle r="16" fill="#000" opacity="0"/>`;
    return ns(x, y, g, ids, 'gc-feat gc-icon');
  }

  function idsFromEvent(e) {
    const ids = [];
    const seen = new Set();
    const stack = (typeof document.elementsFromPoint === 'function')
      ? document.elementsFromPoint(e.clientX, e.clientY)
      : [e.target];
    for (const el of stack) {
      if (!el || !el.closest) break;
      if (!el.closest('.gc-map')) break;
      if (el.closest('.gc-tools, .gc-legend, .gc-scale, .gc-attr')) continue;
      const a = el.closest('[data-ids], [data-id]');
      if (!a) continue;
      const raw = a.getAttribute('data-ids') || a.getAttribute('data-id') || '';
      raw.split(',').forEach((id) => {
        if (id && !seen.has(id)) { seen.add(id); ids.push(id); }
      });
    }
    return ids;
  }
  function applyHighlight(root) {
    const hi = ui.hi || [];
    root.querySelectorAll('.gc-row').forEach((r) => r.classList.toggle('hi', hi.includes(r.dataset.id)));
    root.querySelectorAll('.gc-ns, .gc-feat, .gc-pin, .gc-hit, [data-ids]').forEach((n) => {
      const raw = n.getAttribute('data-ids') || n.getAttribute('data-id') || '';
      const hit = raw.split(',').some((id) => hi.includes(id));
      n.classList.toggle('hi', hit);
    });
  }
  function scrollToHi(root) {
    if (!ui.hi || !ui.hi.length) return;
    for (const id of ui.hi) {
      const row = root.querySelector(`.gc-row[data-id="${CSS.escape(id)}"]`);
      if (row) { row.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return; }
    }
  }

  function bindMap(wrap, V0) {
    const svg = wrap.querySelector('.gc-svg');
    const stage = wrap.querySelector('.gc-map');
    const world = svg.querySelector('.gc-world');
    let vx = viewOf().x, vy = viewOf().y, vs = viewOf().s;
    const scaleEl = wrap.querySelector('.gc-scale');
    const apply = () => {
      if (world) world.setAttribute('transform', `translate(${vx} ${vy}) scale(${vs})`);
      const inv = 1 / vs;
      svg.querySelectorAll('.gc-ns').forEach((gEl) => {
        const x = gEl.getAttribute('data-x'), y = gEl.getAttribute('data-y');
        gEl.setAttribute('transform', `translate(${x},${y}) scale(${inv})`);
      });
      svg.querySelectorAll('[data-dash]').forEach((pEl) => {
        const parts = (pEl.dataset.dash || '').split(/\s+/).map(Number).filter((n) => Number.isFinite(n));
        if (parts.length) pEl.setAttribute('stroke-dasharray', parts.map((v) => (v / vs).toFixed(2)).join(' '));
      });
      if (scaleEl) {
        const mpp = V0.mpp / vs;
        let meters = 500, label = '500 m';
        if (mpp > 40) { meters = 1852; label = '1 NM'; }
        if (mpp > 90) { meters = 1852 * 2; label = '2 NM'; }
        if (mpp > 180) { meters = 1852 * 5; label = '5 NM'; }
        if (mpp < 6) { meters = 200; label = '200 m'; }
        const px = Math.max(18, meters / mpp);
        const i = scaleEl.querySelector('i');
        if (i) i.style.width = `${px.toFixed(0)}px`;
        const txt = scaleEl.querySelector('span');
        if (txt) txt.textContent = label;
        else scaleEl.appendChild(Object.assign(document.createElement('span'), { textContent: label }));
      }
      setView({ x: vx, y: vy, s: vs });
    };
    apply();
    const set = (x, y, s) => {
      vs = Math.max(0.55, Math.min(12, s));
      vx = x; vy = y;
      apply();
    };
    const zoomAt = (cx, cy, s2) => set(cx - (cx - vx) * (s2 / vs), cy - (cy - vy) * (s2 / vs), s2);
    wrap.querySelector('[data-a=in]').onclick = () => {
      const r = stage.getBoundingClientRect();
      zoomAt(r.width / 2, r.height / 2, vs * 1.35);
      rerender();
    };
    wrap.querySelector('[data-a=out]').onclick = () => {
      const r = stage.getBoundingClientRect();
      zoomAt(r.width / 2, r.height / 2, vs / 1.35);
      rerender();
    };
    wrap.querySelector('[data-a=fit]').onclick = () => { set(0, 0, 1); rerender(); };
    let drag = null, pointers = new Map(), pinch = null, moved = false, downAt = null;
    let wheelTimer = 0;
    stage.addEventListener('pointerdown', (e) => {
      if (e.target.closest && e.target.closest('.gc-tools, .gc-legend, .gc-scale, .gc-attr')) return;
      stage.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved = false;
      downAt = { x: e.clientX, y: e.clientY };
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: vs, x: vx, y: vy };
        drag = null;
      } else drag = { x: e.clientX - vx, y: e.clientY - vy };
    });
    stage.addEventListener('pointermove', (e) => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 8) moved = true;
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const r = stage.getBoundingClientRect();
        const cx = (a.x + b.x) / 2 - r.left, cy = (a.y + b.y) / 2 - r.top;
        const s2 = pinch.s * (d / (pinch.d || 1));
        set(cx - (cx - pinch.x) * (s2 / pinch.s), cy - (cy - pinch.y) * (s2 / pinch.s), s2);
        return;
      }
      if (drag) set(e.clientX - drag.x, e.clientY - drag.y, vs);
    });
    const up = (e) => {
      const wasPinch = !!pinch;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinch = null;
      if (!pointers.size) {
        drag = null;
        if (wasPinch) { rerender(); return; }
        if (moved) {
          clearTimeout(wheelTimer);
          wheelTimer = setTimeout(() => rerender(), 160);
          return;
        }
        if (!moved) {
          const ids = idsFromEvent(e);
          if (ids.length) {
            ui.hi = ids;
            if (ids.length === 1) ui.sel = ids[0];
            applyHighlight(lastEl || wrap);
            scrollToHi(lastEl || wrap);
          } else {
            ui.hi = [];
            ui.sel = null;
            applyHighlight(lastEl || wrap);
            lastEl && lastEl.querySelectorAll('.gc-raw').forEach((n) => n.remove());
          }
        }
      }
    };
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      const cx = e.clientX - r.left, cy = e.clientY - r.top;
      zoomAt(cx, cy, vs * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => rerender(), 180);
    }, { passive: false });
  }

  function render(el, pack, ctx) {
    lastPack = pack; lastEl = el; lastCtx = ctx;
    // 地上図から外した空港（OSM に誘導路名が無く、ユーザーが削除を指定）。SETTINGS / WX には残す。
    const GROUND_SKIP = new Set(['RJDC', 'RJOA']);
    const airports = ((ctx && ctx.airports) || []).filter((i) => !GROUND_SKIP.has(i));
    const names = (ctx && ctx.names) || {};
    // 初期空港：app.js の groundInitialAirport（DUTY の一番早い出発空港、なければ地上図がある空港のうち東京駅に一番近い空港）。
    // 手で選んだ空港はアプリを開いているあいだ覚える。DUTY の一番早い出発空港が変わったら初期空港に戻す（ほかの画面の initialAirport と同じ）。
    const init = ctx && ctx.initial;
    if (init) {
      const keep = ui.picked && ui.icao && airports.includes(ui.icao) && ui.pickRef === init.ref;
      if (!keep) { ui.picked = false; ui.icao = (init.id && airports.includes(init.id)) ? init.id : (airports[0] || ui.icao); }
    } else if (!ui.icao || !airports.includes(ui.icao)) ui.icao = airports[0] || ui.icao;
    const icao = ui.icao;
    const g = pack?.ground?.[icao];
    const chips = airports.map((i) => `<button type="button" class="chip${i === icao ? ' active' : ''}" data-icao="${esc(i)}">${esc(i)}</button>`).join('');
    const filt = (k, label, color, n) =>
      `<button type="button" class="gc-chip${ui.filter[k] ? ' on' : ''}" data-f="${k}"><b style="background:${color}"></b>${label} ${n}</button>`;

    if (!g) {
      el.innerHTML = head(chips) + `<div class="gc-msg">この空港の地上図は、このパックに入っていません。対応空港は主要国内空港（羽田・成田・福岡・北九州・関西・伊丹・中部・新千歳・那覇・仙台など）と台北桃園・台北松山・高雄です。次のパック更新後に表示されます。</div>`;
      bindChrome(el);
      return;
    }
    if (!g.ok) {
      el.innerHTML = head(chips) + `<div class="gc-msg">${esc(g.error || '地上図を表示できません。次の更新で再試行します。')}</div>`;
      bindChrome(el);
      return;
    }
    if (!g.layout) {
      el.innerHTML = head(chips) + `<div class="gc-msg">${esc(g.loadError || '地図データを読み込めませんでした。SETTINGS からパックを再ダウンロードしてください。')}</div>`;
      bindChrome(el);
      return;
    }

    const active = allActive(g);
    const mapped = active.filter(hasGeom);
    const unmapped = active.filter((n) => !hasGeom(n));
    const mapList = ui.on ? mapped.filter((n) => inFilter(n.cat)) : [];
    const { num, rest } = numbers(mapped);
    const counts = {
      closed: active.filter((n) => FILTER.closed.includes(n.cat)).length,
      restr: active.filter((n) => FILTER.restr.includes(n.cat)).length,
      other: active.filter((n) => FILTER.other.includes(n.cat)).length,
      obst: active.filter((n) => FILTER.obst.includes(n.cat)).length,
      activity: active.filter((n) => FILTER.activity.includes(n.cat)).length,
    };

    const W = Math.max(320, el.clientWidth || 390);
    const H = Math.min(360, Math.max(280, Math.round(W * 0.72)));
    const V0 = ui.scope === 'wide' ? fitWide(g, g.layout, mapped, W, H) : fit(g.layout, W, H);
    const photoOn = ui.photo && ui.scope === 'airport' && !!g.photoUrl;
    const layoutSvg = drawLayout(V0, g.layout, { photo: photoOn });
    const ov = overlay(V0, g, g.layout, mapList, num, ui.sel, layoutSvg.tw);
    const coast = ui.scope === 'wide' ? drawCoast(V0, g.coast) : '';
    const rings = ui.scope === 'wide' ? drawRings(V0, g.arp) + drawApOutline(V0, g.layout) : '';
    const photo = drawPhoto(V0, g);
    const vs0 = viewOf().s || 1;
    const scaleMpp = V0.mpp / vs0;
    const scalePx = (500 / scaleMpp).toFixed(0);

    const pinList = mapped.filter((n) => num[n.id] != null).sort((a, b) => num[a.id] - num[b.id]);
    const rows = pinList.map((n) => rowHtml(n, num[n.id], n.id === ui.sel || (ui.hi || []).includes(n.id))).join('');
    const otherRows = rest.map((n) => rowHtml(n, '・', n.id === ui.sel || (ui.hi || []).includes(n.id), true)).join('');
    const unRows = unmapped.map((n) => rowHtml(n, '・', n.id === ui.sel || (ui.hi || []).includes(n.id), true)).join('');

    const approxNote = mapList.some((n) => n.approx) ? '<div class="gc-note">一部の区間は誘導路名の地図データが足りないため、<strong>位置は概略</strong>です（誘導路全体の表示）。</div>' : '';
    const qNote = g.note ? `<div class="gc-note">${esc(g.note)}</div>` : '';
    const stale = g.stale ? '<div class="gc-note">地図データは前回取得分です（OpenStreetMap に一時接続できませんでした）。</div>' : '';
    const hasPhoto = !!(g.photoUrl && g.photo);
    const attr = ui.scope === 'wide'
      ? ((g.coast && g.coast.attribution) ? `${g.attribution || '© OpenStreetMap contributors'} ／ ${g.coast.attribution}` : (g.attribution || '© OpenStreetMap contributors ／ Natural Earth（海岸線）'))
      : (g.attribution || '© OpenStreetMap contributors');

    el.innerHTML = `
      ${head(chips)}
      <div class="gc-ctl">
        <nav class="chips-sub gc-scope">
          <button type="button" class="chip${ui.scope === 'airport' ? ' active' : ''}" data-scope="airport">空港</button>
          <button type="button" class="chip${ui.scope === 'wide' ? ' active' : ''}" data-scope="wide">広域</button>
        </nav>
        ${hasPhoto && ui.scope === 'airport' ? `<label class="gc-sw"><input type="checkbox" data-a="photo"${ui.photo ? ' checked' : ''}/><span>写真</span></label>` : ''}
        <label class="gc-sw"><input type="checkbox" data-a="on"${ui.on ? ' checked' : ''}/><span>NOTAM</span></label>
      </div>
      <div class="gc-ctl">
        ${filt('closed', '閉鎖', 'var(--red)', counts.closed)}
        ${filt('restr', '制限', 'var(--gc-orange)', counts.restr)}
        ${filt('other', '他', 'var(--yellow)', counts.other)}
        ${filt('obst', '障害', '#c46b2a', counts.obst)}
        ${filt('activity', '飛行', '#8b6cff', counts.activity)}
      </div>
      <div class="gc-ctl gc-time">
        <nav class="chips-sub" id="gc-time">
          <button type="button" class="chip${ui.time === 'now' ? ' active' : ''}" data-t="now">いま</button>
          <button type="button" class="chip${ui.time === 'plus3' ? ' active' : ''}" data-t="plus3">+3h</button>
          <button type="button" class="chip${ui.time === 'at' ? ' active' : ''}" data-t="at">時刻指定</button>
        </nav>
        ${ui.time === 'at' ? `<input type="datetime-local" id="gc-at" value="${esc(ui.at)}"/>` : `<span class="hint">${esc(timeLabel())}</span>`}
      </div>
      <div class="gc-map${ui.scope === 'wide' ? ' wide' : ''}${photoOn ? ' photo' : ''}" style="height:${H}px">
        <div class="gc-svg-wrap">
          <svg class="gc-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
            <g class="gc-world" transform="translate(${viewOf().x} ${viewOf().y}) scale(${viewOf().s})">
              <g class="gc-geom">${photo}${coast}${rings}${layoutSvg.svg}</g>
              <g class="gc-over">${ov.over}</g>
              <g class="gc-marks">${ov.marks}</g>
            </g>
          </svg>
        </div>
        <div class="gc-tools"><button type="button" class="gc-tb" disabled>N↑</button><button type="button" class="gc-tb" data-a="in">＋</button><button type="button" class="gc-tb" data-a="out">－</button><button type="button" class="gc-tb" data-a="fit">全体</button></div>
        <div class="gc-legend">
          <span><i class="gc-hat"></i>閉鎖</span>
          <span><i class="gc-dash"></i>制限</span>
          <span><i class="gc-ic y">⚡</i>灯火</span>
          <span><i class="gc-ic obst">▲</i>障害</span>
          <span><i class="gc-ic act">✦</i>飛行</span>
        </div>
        <div class="gc-scale"><i style="width:${scalePx}px"></i><span>500 m</span></div>
      </div>
      <div class="gc-attr gc-attr-out">${esc(attr)}</div>
      ${qNote}${stale}${approxNote}
      <div class="gc-sheet">
        <div class="gc-sh">地上NOTAM　${pinList.length}件 <span>${esc(timeLabel())} に有効（地図に置けるもの）</span></div>
        ${rows || '<div class="hint">この時刻に、地図に置ける閉鎖・制限・座標付きNOTAMはありません。</div>'}
        ${otherRows ? `<div class="gc-sh gc-sub">灯火・表示等　${rest.length}件</div>${otherRows}` : ''}
        <div class="gc-unmapped">
          <div class="gc-sh gc-sub">地図に置けないNOTAM　${unmapped.length}件</div>
          ${unRows || '<div class="hint">この時刻に、地図に置けないNOTAMはありません。</div>'}
        </div>
      </div>`;
    bindChrome(el);
    bindMap(el, V0);
    function inAirportView(item) {
      const b = g.layout.bbox;
      const pad = 0.01;
      for (const gm of geomPts(item, g.layout)) {
        const pts = gm.pts || (gm.p ? [gm.p] : []);
        if (pts.some((q) => q[0] >= b[0] - pad && q[0] <= b[2] + pad && q[1] >= b[1] - pad && q[1] <= b[3] + pad)) return true;
      }
      return false;
    }
    el.querySelectorAll('.gc-row').forEach((n) => {
      n.addEventListener('click', () => {
        const id = n.dataset.id;
        ui.sel = ui.sel === id ? null : id;
        ui.hi = [id];
        const item = (g.notams || []).find((x) => x.id === id);
        if (item && hasGeom(item) && ui.scope === 'airport' && !inAirportView(item)) {
          ui.scope = 'wide';
          ui.viewW = { x: 0, y: 0, s: 1 };
        }
        render(el, pack, ctx);
        const row = el.querySelector(`.gc-row[data-id="${CSS.escape(id)}"]`);
        if (row) row.scrollIntoView({ block: 'nearest' });
      });
    });
    applyHighlight(el);
  }

  function head(chips) {
    return `<nav class="chips-sub gc-airports">${chips}</nav>`;
  }

  function rowHtml(n, label, sel, icon) {
    const raw = (sel && ui.sel === n.id) ? `<pre class="gc-raw">${esc(n.e)}</pre>` : '';
    const approx = n.approx ? '<span class="gc-badge">位置は概略</span>' : '';
    const unres = (n.unres || []).length ? `<span class="gc-badge">一部未照合 ${esc(n.unres.join(', '))}</span>` : '';
    const title = n.summary;
    const enNote = n.ja ? '' : '<span class="gc-badge">原文のまま</span>';
    const col = CAT_COLOR[n.cat] || 'var(--text-dim)';
    const hi = (ui.hi || []).includes(n.id);
    return `<div class="gc-row${sel || hi ? ' hi' : ''}${ui.sel === n.id ? ' sel' : ''}" data-id="${esc(n.id)}">
      <div class="gc-pn" style="background:${icon ? 'transparent' : col};color:${icon ? 'var(--text-dim)' : '#fff'}">${icon ? '·' : label}</div>
      <div class="gc-rb">
        <div class="gc-rt">${esc(title)}</div>
        <div class="gc-rs"><span class="gc-id">${esc(n.id)}</span>${approx}${unres}${enNote}</div>
        <div class="gc-rw">${esc(periodText(n))}</div>
        ${raw}
      </div>
    </div>`;
  }

  function bindChrome(el) {
    el.querySelectorAll('.gc-airports .chip').forEach((b) => {
      b.onclick = () => {
        ui.icao = b.dataset.icao; ui.picked = true; ui.pickRef = (lastCtx && lastCtx.initial) ? lastCtx.initial.ref : null; ui.sel = null; ui.hi = [];
        ui.viewA = { x: 0, y: 0, s: 1 }; ui.viewW = { x: 0, y: 0, s: 1 };
        rerender();
      };
    });
    el.querySelectorAll('.gc-scope .chip').forEach((b) => {
      b.onclick = () => { ui.scope = b.dataset.scope; rerender(); };
    });
    el.querySelectorAll('.gc-chip[data-f]').forEach((b) => {
      b.onclick = () => { ui.filter[b.dataset.f] = !ui.filter[b.dataset.f]; rerender(); };
    });
    const on = el.querySelector('[data-a=on]');
    if (on) on.onchange = (e) => { ui.on = e.target.checked; rerender(); };
    const ph = el.querySelector('[data-a=photo]');
    if (ph) ph.onchange = (e) => { ui.photo = e.target.checked; rerender(); };
    el.querySelectorAll('#gc-time .chip').forEach((b) => {
      b.onclick = () => {
        ui.time = b.dataset.t;
        if (ui.time === 'at' && !ui.at) {
          const d = new Date(Date.now() + 9 * 3600000);
          ui.at = `${d.toISOString().slice(0, 16)}`;
        }
        rerender();
      };
    });
    const at = el.querySelector('#gc-at');
    if (at) at.onchange = (e) => { ui.at = e.target.value; rerender(); };
  }
  function rerender() { if (lastEl) render(lastEl, lastPack, lastCtx); }

  function labelCoverage(layout, mpp, zoomView) {
    const b = layout.bbox;
    const midLat = (b[0] + b[2]) / 2, midLon = (b[1] + b[3]) / 2;
    const hM = (b[2] - b[0]) * 110950, wM = (b[3] - b[1]) * 111320 * Math.cos(midLat * Math.PI / 180);
    const W = Math.max(240, wM / mpp + 80), H = Math.max(240, hM / mpp + 80);
    const V = new View(midLat, midLon, mpp, W, H);
    const all = taxiCandidates(layout).map((x) => x.ref);
    const plan = taxiLabelPlan(V, layout, zoomView == null ? 1 : zoomView);
    const placed = plan.map((x) => x.ref);
    const set = new Set(placed);
    const zv = zoomParts(zoomView == null ? 1 : zoomView);
    return { all, placed, plan, missing: all.filter((r) => !set.has(r)), mpp, zoomS: zv.s, W, H };
  }
  window.FBGround = {
    render,
    setIcao(icao) { ui.icao = icao; },
    icao() { return ui.icao; },
    taxiLabelPlan,
    taxiCandidates,
    labelCoverage,
    isBaseRef,
    junctionsOf,
    lodKeep,
  };
})();
