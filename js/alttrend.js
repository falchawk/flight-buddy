// ALT TREND（WX のサブタブ）。人気の巡航高度を回廊ごと・方向ごとに棒グラフで表示する。
// 画面の文言は英語のみ。データはパックの altTrend（scripts/alt_trend.py が箱で5分ごとに集計。ADS-B は adsb.fi / adsb.lol）。
(function (global) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const CORRIDORS = [
    { id: 'kanto-kyushu', label: 'KANTO-KYUSHU', wb: 'WB', eb: 'EB', note: 'RJTT/RJAA/RJAH - RJF*' },
    { id: 'kanto-kinki', label: 'KANTO-KINKI', note: 'RJTT/RJAA/RJAH - RJOO/RJBB/RJBE/RJBD' },
    { id: 'japan-sea', label: 'JAPAN SEA', note: 'domestic flights cruising over the Sea of Japan' },
  ];
  const WINDOWS = ['1h', '2h', '3h'];
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };
  const jst = (iso) => {
    if (!iso) return '--';
    const d = new Date(new Date(iso).getTime() + 9 * 3600000).toISOString();
    return `${d.slice(5, 7)}/${d.slice(8, 10)} ${d.slice(11, 16)} JST`;
  };
  const age = (iso) => {
    if (!iso) return '';
    const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (m < 1) return 'JUST NOW';
    if (m < 60) return `${m} MIN AGO`;
    return `${Math.floor(m / 60)} H ${m % 60} MIN AGO`;
  };

  function dirBlock(label, hint, slot) {
    const fl = slot ? Object.entries(slot.fl || {}).map(([k, v]) => [parseInt(k, 10), v]).sort((a, b) => b[0] - a[0]) : [];
    const flights = slot ? slot.flights || 0 : 0;
    const max = fl.reduce((m, x) => Math.max(m, x[1]), 0);
    const total = fl.reduce((m, x) => m + x[1], 0);
    let rows;
    if (!flights || !fl.length) rows = '<div class="at-empty">NO FLIGHTS</div>';
    else rows = fl.map(([f, n]) => {
      const top = n === max;
      return `<div class="at-row${top ? ' top' : ''}"><span class="at-fl">FL${f}</span><span class="at-bar"><i style="width:${Math.max(3, Math.round(n / max * 100))}%"></i></span><span class="at-n">${n}</span><span class="at-pct">${Math.round(n / total * 100)}%</span>${top ? '<span class="at-top">TOP</span>' : '<span class="at-top"></span>'}</div>`;
    }).join('');
    return `<div class="at-dir"><div class="at-dir-h"><b>${label}</b><span class="at-hint">${hint}</span><span class="at-cnt">${flights} FLIGHTS</span></div>${rows}</div>`;
  }

  // data: パックの altTrend。container に描画する
  function render(container, data) {
    container.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'alttrend';
    container.appendChild(root);
    const draw = () => {
      let win = lsGet('fb.altWin', '1h');
      if (!WINDOWS.includes(win)) win = '1h';
      const w = data && data.windows && data.windows[win];
      const head = `<div class="at-chips" role="group" aria-label="WINDOW">${WINDOWS.map((k) => `<button type="button" class="chip${k === win ? ' active' : ''}" data-w="${k}">${k.toUpperCase()}</button>`).join('')}</div>`;
      if (!w) {
        root.innerHTML = head + '<div class="at-card"><div class="at-empty big">NO DATA YET</div><div class="hint">The collector has not produced a summary in this pack yet.</div></div>';
      } else {
        const mins = w.hours * 60;
        const partial = (w.coveredMinutes || 0) < mins * 0.9;
        const nFl = CORRIDORS.reduce((s, c) => s + ['WB', 'EB'].reduce((t, d) => t + ((w.corridors[c.id] || {})[d] || {}).flights || 0, 0), 0);
        let html = head;
        html += `<div class="at-meta"><div><b>LAST ${mins} MIN</b> <span class="at-dim">${esc(jst(w.start))} - ${esc(jst(w.end).slice(6))}</span></div>`
          + `<div class="at-dim">UPDATED ${esc(jst(data.generatedAt))} (${esc(age(data.generatedAt))})</div>`
          + `<div class="at-dim">SNAPSHOTS ${w.snapshots}/${w.expectedSnapshots} / COVERED ${w.coveredMinutes} OF ${mins} MIN</div>`
          + (partial ? '<div class="at-warn">PARTIAL WINDOW - STILL COLLECTING</div>' : '')
          + `<div class="at-dim">SOURCE ADS-B (adsb.fi / adsb.lol), ROUTES adsb.lol</div></div>`;
        if (!nFl) html += '<div class="at-card"><div class="at-empty big">NO DATA YET</div><div class="hint">No level-cruise flights confirmed in this window.</div></div>';
        for (const c of CORRIDORS) {
          const cw = (w.corridors || {})[c.id] || {};
          const n = (cw.WB ? cw.WB.flights : 0) + (cw.EB ? cw.EB.flights : 0);
          html += `<section class="at-card"><h3 class="at-title">${c.label}<span class="at-sample">${n} FLIGHTS</span></h3><div class="at-note">${c.note}</div>`
            + dirBlock('WB', 'TRK 180-359 / EVEN FL', cw.WB) + dirBlock('EB', 'TRK 000-179 / ODD FL', cw.EB) + '</section>';
        }
        html += `<div class="at-foot">CRUISE = ABOVE FL200, VS WITHIN 500 FPM, LEVEL 4+ MIN. ONE FLIGHT COUNTS ONCE PER FL. SAMPLE = FLIGHTS. OTHER CRUISING TRAFFIC NOT ON THESE ROUTES: ${w.otherCruiseFlights ?? '-'}.</div>`;
        root.innerHTML = html;
      }
      root.querySelectorAll('.at-chips .chip').forEach((b) => { b.onclick = () => { lsSet('fb.altWin', b.dataset.w); draw(); }; });
    };
    draw();
  }
  global.FBAltTrend = { render };
})(window);
