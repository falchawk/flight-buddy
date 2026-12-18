// MANUALS「飛行中のFP変更」：選ぶと次の問いが下に出る電子チェックリスト（データは fpchange-data.js）
// 画面には出典・条文番号を出さない（各行の ref は内部メモ）。選んだ道筋と入力値は端末に保存。
(function (global) {
  const DATA = global.FB_FPC_DATA || { NODES: {}, BLOCKS: {} };
  const { NODES, BLOCKS } = DATA;
  const LS_KEY = 'fb.fpc.v1';
  const LS_SUB = 'fb.manualSub';
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // ---------------------------------------------------------------- 計算（純関数）
  const num = (v) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim().replace(/,/g, '');
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const fmt = (n) => {
    if (n === null || n === undefined || !Number.isFinite(n)) return '—';
    const r = Math.round(n * 10) / 10;
    return (Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  };

  // 代替なしで続ける条件：雲高 ≥ max(2000, DH/MDH+1500), 視程 ≥ max(5000, RVR/VIS+3200)
  function wxMinima(dh, rv) {
    const d = num(dh), r = num(rv);
    return {
      ceil: d === null ? null : Math.max(2000, d + 1500),
      vis: r === null ? null : Math.max(5000, r + 3200),
    };
  }
  // 代替なしで続けるときの最少必要搭載燃料（変更時点）＝ Burn off ＋ Contingency ＋ Reserve 45分Hold
  function noAltFuel(bo, h15, h45, fob) {
    const b = num(bo), q = num(h15), r = num(h45), f = num(fob);
    if (b === null || q === null || r === null) return { cont: null, req: null, margin: null };
    const cont = Math.max(b * 0.05, q);
    const req = b + cont + r;
    return { cont, req, margin: f === null ? null : f - req };
  }
  // 代替を変える・足すとき：数値の決まりはない。決まりにある量との比較だけ。
  function altFuelCheck(efobDest, alt, hold30) {
    const e = num(efobDest), a = num(alt), h = num(hold30);
    const out = { thr: null, marginDest: null, altLanding: null, marginAlt: null };
    if (a !== null && h !== null) out.thr = h + a;
    if (e !== null && out.thr !== null) out.marginDest = e - out.thr;
    if (e !== null && a !== null) out.altLanding = e - a;
    if (out.altLanding !== null && h !== null) out.marginAlt = out.altLanding - h;
    return out;
  }
  // 燃料の管理：目的地着陸時の残燃料と「Reserve＋Alternate（代替なしは Reserve 45分）」、着陸時の残燃料と 30 分 Hold 量
  // efob＝目的地に降りたときの予想残燃料（ATC 遅延情報の確認）、efobLand＝実際に降りる飛行場での予想残燃料（MAYDAY の確認）。
  // efobLand が空なら efob を使う。
  function fuelMgmt(efob, mode, reserve, alt, res45, hold30, efobLand) {
    const e = num(efob), h = num(hold30);
    const el = num(efobLand) === null ? e : num(efobLand);
    let thr = null;
    if (mode === 'noalt') thr = num(res45);
    else { const r = num(reserve), a = num(alt); if (r !== null && a !== null) thr = r + a; }
    return {
      thr,
      marginThr: e !== null && thr !== null ? e - thr : null,
      margin30: el !== null && h !== null ? el - h : null,
      landUsedFallback: num(efobLand) === null && e !== null,
    };
  }

  // ---------------------------------------------------------------- 状態
  function loadState() {
    try {
      const s = JSON.parse(global.localStorage.getItem(LS_KEY) || 'null');
      if (s && Array.isArray(s.path)) return { path: s.path.filter((x) => typeof x === 'string'), inp: s.inp && typeof s.inp === 'object' ? s.inp : {} };
    } catch (e) { /* ignore */ }
    return { path: [], inp: {} };
  }
  function saveState(st) {
    try { global.localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (e) { /* ignore */ }
  }
  // 道筋 → 表示するノード列（不正な選択はそこで打ち切り）
  function resolve(path) {
    const chain = [];
    let id = 'ROOT';
    const seen = new Set();
    for (let i = 0; ; i++) {
      const node = NODES[id];
      if (!node || seen.has(id)) break;
      seen.add(id);
      const optId = path[i];
      const opt = node.opts && optId ? node.opts.find((o) => o.id === optId) : null;
      chain.push({ id, node, opt: opt || null });
      if (!opt) break;
      id = opt.next;
    }
    return chain;
  }

  // ---------------------------------------------------------------- 描画
  function linesHtml(lines) {
    if (!lines || !lines.length) return '';
    return `<ul class="fpc-lines">${lines.map((x) => `<li>${esc(x.ui)}</li>`).join('')}</ul>`;
  }
  function origHtml(lines) {
    const o = (lines || []).filter((x) => x.orig && !/^（[^（）]*）$/.test(x.orig)); // 「見当たらない」等の注記だけの行は規程の文として出さない
    if (!o.length) return '';
    // 出典・条文番号は「規程の文を見る」の中だけに出す（チェックリスト本体の文には出さない）
    return `<details class="fpc-orig"><summary>規程の文を見る</summary>${o.map((x) => `<p>${esc(x.orig)}${x.cite ? `<span class="fpc-cite">（${esc(x.cite)}）</span>` : ''}</p>`).join('')}</details>`;
  }
  function field(calc, key, label, st, unit) {
    const v = st.inp[`${calc}.${key}`] ?? '';
    return `<label class="fpc-in"><span>${esc(label)}</span><span class="fpc-in-row"><input type="text" inputmode="decimal" data-calc="${calc}" data-key="${key}" value="${esc(v)}" autocomplete="off"><em>${esc(unit)}</em></span></label>`;
  }
  const g = (st, calc, key) => st.inp[`${calc}.${key}`];

  function calcHtml(kind, st) {
    if (kind === 'wx') {
      const r = wxMinima(g(st, 'wx', 'dh'), g(st, 'wx', 'rv'));
      return `<div class="fpc-calc" data-kind="wx"><div class="fpc-calc-t">計算</div>
        ${field('wx', 'dh', 'Landing Minima の DH/MDH', st, 'ft')}
        ${field('wx', 'rv', 'Landing Minima の RVR/VIS', st, 'm')}
        <div class="fpc-res"><div>必要な雲高：<b>${r.ceil === null ? '—' : `${fmt(r.ceil)} ft 以上`}</b></div>
        <div>必要な視程：<b>${r.vis === null ? '—' : `${fmt(r.vis)} m 以上`}</b></div>
        <div class="fpc-note">ETA の前後それぞれ 1 時間、両方を満たすこと。</div></div></div>`;
    }
    if (kind === 'noalt') {
      const r = noAltFuel(g(st, 'noalt', 'bo'), g(st, 'noalt', 'h15'), g(st, 'noalt', 'h45'), g(st, 'noalt', 'fob'));
      const judge = r.margin === null ? '' : (r.margin >= 0
        ? `<div class="fpc-ok">残燃料は最少必要搭載燃料以上（差 ${fmt(r.margin)} lb）</div>`
        : `<div class="fpc-ng">残燃料が最少必要搭載燃料に ${fmt(-r.margin)} lb 足りない</div>`);
      return `<div class="fpc-calc" data-kind="noalt"><div class="fpc-calc-t">計算</div>
        ${field('noalt', 'fob', '今の残燃料（FOB）', st, 'lb')}
        ${field('noalt', 'bo', 'Burn off Fuel（目的地に着陸するまで）', st, 'lb')}
        ${field('noalt', 'h15', '目的地上空 1,500ft で 15 分 Hold できる量', st, 'lb')}
        ${field('noalt', 'h45', '目的地上空 1,500ft で 45 分 Hold できる量', st, 'lb')}
        <div class="fpc-res"><div>Contingency（5% と 15 分 Hold の多い方）：<b>${fmt(r.cont)} lb</b></div>
        <div>最少必要搭載燃料：<b>${fmt(r.req)} lb</b></div>${judge}</div></div>`;
    }
    if (kind === 'altfuel') {
      const r = altFuelCheck(g(st, 'altfuel', 'efob'), g(st, 'altfuel', 'alt'), g(st, 'altfuel', 'h30'));
      const a = r.marginDest === null ? '' : (r.marginDest >= 0
        ? `<div class="fpc-ok">Reserve＋Alternate 以上（差 ${fmt(r.marginDest)} lb）</div>`
        : `<div class="fpc-ng">Reserve＋Alternate を ${fmt(-r.marginDest)} lb 下回る → 必要に応じて ATC に遅れの情報を確認</div>`);
      const b = r.marginAlt === null ? '' : (r.marginAlt > 0
        ? `<div class="fpc-ok">30 分 Hold 量より ${fmt(r.marginAlt)} lb 多い</div>`
        : `<div class="fpc-ng">30 分 Hold 量以下（差 ${fmt(r.marginAlt)} lb）</div>`);
      return `<div class="fpc-calc" data-kind="altfuel"><div class="fpc-calc-t">比べる（代替を変えてよいかを決める数字の決まりはありません）</div>
        ${field('altfuel', 'efob', '目的地に着陸した時点の予想残燃料', st, 'lb')}
        ${field('altfuel', 'alt', 'Alternate Fuel（最も遠い代替飛行場まで）', st, 'lb')}
        ${field('altfuel', 'h30', 'Reserve Fuel（代替上空 1,500ft で 30 分 Hold）', st, 'lb')}
        <div class="fpc-res"><div>Reserve＋Alternate：<b>${fmt(r.thr)} lb</b></div>${a}
        <div>代替飛行場に着陸したときの予想残燃料：<b>${fmt(r.altLanding)} lb</b></div>${b}</div></div>`;
    }
    if (kind === 'fuelmgmt') {
      const mode = g(st, 'fm', 'mode') === 'noalt' ? 'noalt' : 'alt';
      const r = fuelMgmt(g(st, 'fm', 'efob'), mode, g(st, 'fm', 'res'), g(st, 'fm', 'alt'), g(st, 'fm', 'res45'), g(st, 'fm', 'h30'), g(st, 'fm', 'efobLand'));
      const thrLabel = mode === 'noalt' ? 'Reserve Fuel（45 分）' : 'Reserve＋Alternate';
      const a = r.marginThr === null ? '' : (r.marginThr >= 0
        ? `<div class="fpc-ok">${thrLabel} 以上（差 ${fmt(r.marginThr)} lb）</div>`
        : `<div class="fpc-ng">${thrLabel} を ${fmt(-r.marginThr)} lb 下回る → 必要に応じて ATC に遅れの情報を確認</div>`);
      const b = r.margin30 === null ? '' : (r.margin30 > 0
        ? `<div class="fpc-ok">30 分 Hold 量より ${fmt(r.margin30)} lb 多い</div>`
        : `<div class="fpc-ng">30 分 Hold 量以下（差 ${fmt(r.margin30)} lb）→ MAYDAY FUEL を通報する基準</div>`);
      const modeBtns = `<div class="chips fpc-mode"><button class="chip${mode === 'alt' ? ' active' : ''}" data-calc="fm" data-key="mode" data-val="alt">代替飛行場あり</button><button class="chip${mode === 'noalt' ? ' active' : ''}" data-calc="fm" data-key="mode" data-val="noalt">代替飛行場なし</button></div>`;
      const thrFields = mode === 'noalt'
        ? field('fm', 'res45', 'Reserve Fuel（目的地上空 1,500ft で 45 分 Hold）', st, 'lb')
        : `${field('fm', 'res', 'Reserve Fuel', st, 'lb')}${field('fm', 'alt', 'Alternate Fuel', st, 'lb')}`;
      return `<div class="fpc-calc" data-kind="fuelmgmt"><div class="fpc-calc-t">比べる</div>${modeBtns}
        ${field('fm', 'efob', '目的地に降りたときの予想残燃料', st, 'lb')}
        ${field('fm', 'efobLand', '実際に降りる飛行場での予想残燃料（目的地に降りるなら同じ数字）', st, 'lb')}
        ${thrFields}
        ${field('fm', 'h30', '30 分 Hold 量', st, 'lb')}
        <div class="fpc-res">${mode === 'noalt' ? '' : `<div>Reserve＋Alternate：<b>${fmt(r.thr)} lb</b></div>`}${a}${b}
        <div class="fpc-note">Minimum Fuel は数字ではなく状況で判断する（着陸できる飛行場が 1 つに限られ、遅延を受け入れられないとき）。</div></div></div>`;
    }
    return '';
  }

  function blockHtml(bid, st) {
    const b = BLOCKS[bid];
    if (!b) return '';
    return `<section class="fpc-block" data-block="${esc(bid)}"><h4>${esc(b.title)}</h4>${linesHtml(b.lines)}${b.calc ? calcHtml(b.calc, st) : ''}${origHtml(b.lines)}</section>`;
  }

  function stepHtml(c, depth, st) {
    const n = c.node;
    let h = `<article class="fpc-step${n.end ? ' fpc-end' : ''}" data-depth="${depth}">`;
    if (n.lines && n.lines.length) h += `<div class="fpc-main">${linesHtml(n.lines)}</div>${origHtml(n.lines)}`;
    if (n.blocks) h += n.blocks.map((b) => blockHtml(b, st)).join('');
    if (n.q) {
      h += `<div class="fpc-q">${esc(n.q)}</div>${origHtml(n.qOrig)}<div class="fpc-opts">`;
      h += n.opts.map((o) => `<button class="fpc-opt${c.opt && c.opt.id === o.id ? ' active' : ''}${c.opt && c.opt.id !== o.id ? ' dim' : ''}" data-depth="${depth}" data-opt="${esc(o.id)}">${esc(o.label)}</button>`).join('');
      h += '</div>';
    }
    if (n.end) h += '<div class="fpc-fin">ここまで</div>';
    return h + '</article>';
  }

  function render(root, st, scrollDepth) {
    const chain = resolve(st.path);
    st.path = chain.filter((c) => c.opt).map((c) => c.opt.id);
    root.innerHTML = `<div class="fpc-head"><div class="fpc-title">飛行中のフライトプラン変更</div>
      <p class="hint">選ぶと、その下に次が出ます。上の答えを押すと選び直せます。</p>
      <button class="btn fpc-reset" type="button">最初から</button></div>
      <div class="fpc-chain">${chain.map((c, i) => stepHtml(c, i, st)).join('')}</div>`;
    if (scrollDepth !== undefined) {
      const el = root.querySelector(`.fpc-step[data-depth="${scrollDepth}"]`);
      if (el && el.scrollIntoView) try { el.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { /* ignore */ }
    }
  }

  function setupFpc() {
    const root = document.getElementById('fpc-root');
    if (!root) return;
    const st = loadState();
    render(root, st);
    root.addEventListener('click', (ev) => {
      const opt = ev.target.closest('.fpc-opt');
      if (opt) {
        const d = Number(opt.dataset.depth);
        st.path = st.path.slice(0, d).concat(opt.dataset.opt);
        saveState(st);
        render(root, st, d + 1);
        return;
      }
      const mode = ev.target.closest('[data-val]');
      if (mode) {
        st.inp[`${mode.dataset.calc}.${mode.dataset.key}`] = mode.dataset.val;
        saveState(st);
        const y = global.scrollY; render(root, st); try { global.scrollTo(0, y); } catch (e) { /* ignore */ }
        return;
      }
      if (ev.target.closest('.fpc-reset')) {
        st.path = []; st.inp = {};
        saveState(st);
        render(root, st);
        try { root.scrollIntoView({ block: 'start' }); } catch (e) { /* ignore */ }
      }
    });
    // 入力：その計算欄の結果だけ描き直す（入力中のフォーカスを保つ）
    root.addEventListener('input', (ev) => {
      const t = ev.target;
      if (!t.dataset || !t.dataset.calc) return;
      st.inp[`${t.dataset.calc}.${t.dataset.key}`] = t.value;
      saveState(st);
      const box = t.closest('.fpc-calc');
      if (!box) return;
      const fresh = document.createElement('div');
      fresh.innerHTML = calcHtml(box.dataset.kind, st);
      const res = box.querySelector('.fpc-res'), res2 = fresh.querySelector('.fpc-res');
      if (res && res2) res.replaceWith(res2);
    });
    setupSub();
  }

  // MANUALS のサブタブ（一覧／飛行中のFP変更）。既存の一覧はそのまま。
  function setupSub() {
    const nav = document.getElementById('manual-sub');
    if (!nav) return;
    const panes = { list: document.getElementById('manuals-list'), fpc: document.getElementById('fpc-root'), rc: document.getElementById('rc-root'), briefing: document.getElementById('briefing-root') };
    const go = (k) => {
      if (!panes[k]) k = 'briefing';
      nav.querySelectorAll('.chip').forEach((b) => b.classList.toggle('active', b.dataset.sub === k));
      Object.entries(panes).forEach(([key, el]) => { if (el) el.hidden = key !== k; });
      try { if (global.FBSel) global.FBSel.set(LS_SUB, k); else global.localStorage.setItem(LS_SUB, k); } catch (e) { /* ignore */ }
    };
    nav.addEventListener('click', (ev) => { const b = ev.target.closest('.chip'); if (b) go(b.dataset.sub); });
    let k0 = 'briefing';
    try { k0 = (global.FBSel ? global.FBSel.get(LS_SUB) : global.localStorage.getItem(LS_SUB)) || 'briefing'; } catch (e) { /* ignore */ }
    go(k0);
  }

  global.FB_FPC = { wxMinima, noAltFuel, altFuelCheck, fuelMgmt, resolve, loadState, saveState, calcHtml, stepHtml, LS_KEY };
  global.setupFpc = setupFpc;
})(typeof window !== 'undefined' ? window : globalThis);
