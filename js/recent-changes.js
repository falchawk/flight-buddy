// MANUALS「RECENT CHANGES」：案B（「1ヶ月以内」／「1年以内」の切り替え）＋5グループ（AOM, OM, Attention All Crew, OEN, その他）。
// データは js/recent-changes-data.js。サブタブの切り替え自体は js/fpchange.js の setupSub() が行う。
(function (global) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const list = (items) => items && items.length
    ? `<ol class="rc-list">${items.map(([t, s]) => `<li><div><div class="rc-t">${esc(t)}</div><div class="rc-s">${esc(s)}</div></div></li>`).join('')}</ol>`
    : `<p class="rc-none">該当なし</p>`;

  function setupRecentChanges() {
    const root = document.getElementById('rc-root');
    if (!root) return;
    const M = global.FB_RECENT_CHANGES || [];
    root.innerHTML = `<div class="chips manual-sub rc-sw"><button class="chip active" type="button" data-p="m">1ヶ月以内</button><button class="chip" type="button" data-p="y">1年以内</button></div>`
      + M.map((g) => `<article class="manual-card"><h3 class="manual-title">${esc(g.h)}</h3><div data-k="m">${list(g.m)}</div><div data-k="y" hidden>${list(g.y)}</div></article>`).join('');
    root.addEventListener('click', (ev) => {
      const b = ev.target.closest('.rc-sw .chip');
      if (!b) return;
      const k = b.dataset.p;
      root.querySelectorAll('.rc-sw .chip').forEach((c) => c.classList.toggle('active', c === b));
      root.querySelectorAll('[data-k]').forEach((d) => { d.hidden = d.dataset.k !== k; });
    });
  }

  global.setupRecentChanges = setupRecentChanges;
})(typeof window !== 'undefined' ? window : globalThis);
