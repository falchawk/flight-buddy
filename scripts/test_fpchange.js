#!/usr/bin/env node
// MANUALS「飛行中のFP変更」：木の整合、画面に出典・条文番号を出さない、計算、保存と選び直し
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(store) {
  const sandbox = {
    document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    console, Math, JSON, Number, Boolean, String, Array, Object, RegExp, Error, Date, Set, Map,
    parseInt, isNaN, parseFloat, Infinity, NaN,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  for (const f of ['../js/fpchange-data.js', '../js/fpchange.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), sandbox);
  }
  return sandbox;
}

const store = {};
const S = load(store);
const { NODES, BLOCKS } = S.FB_FPC_DATA;
const F = S.FB_FPC;
assert.ok(NODES.ROOT, 'ROOT');
assert.ok(F && typeof F.noAltFuel === 'function');

// ---- 木：next がすべて存在し、孤立ノードがない。終わりか問いのどちらか
const reach = new Set();
(function walk(id) {
  if (reach.has(id)) return;
  reach.add(id);
  const n = NODES[id];
  assert.ok(n, `node ${id} exists`);
  if (n.end) assert.ok(!n.opts || !n.opts.length, `${id}: end has no opts`);
  else {
    assert.ok(n.q && n.opts && n.opts.length >= 2, `${id}: question with >=2 options`);
    const ids = new Set();
    for (const o of n.opts) {
      assert.ok(o.id && o.label && o.next, `${id}: option fields`);
      assert.ok(!ids.has(o.id), `${id}: option id unique`);
      ids.add(o.id);
      walk(o.next);
    }
  }
  for (const b of n.blocks || []) assert.ok(BLOCKS[b], `${id}: block ${b} exists`);
})('ROOT');
for (const id of Object.keys(NODES)) assert.ok(reach.has(id), `node ${id} reachable`);
const usedBlocks = new Set(Object.values(NODES).flatMap((n) => n.blocks || []));
for (const b of Object.keys(BLOCKS)) assert.ok(usedBlocks.has(b), `block ${b} used`);
// 経路は有限（循環なし）
(function noCycle(id, stack) {
  assert.ok(!stack.includes(id), `cycle at ${id}`);
  for (const o of NODES[id].opts || []) noCycle(o.next, stack.concat(id));
})('ROOT', []);

// ---- 各行：ui / orig / ref がそろう
const allLines = [];
for (const [id, n] of Object.entries(NODES)) for (const x of [...(n.lines || []), ...(n.qOrig || []).map((q) => ({ ...q, ui: q.ui || n.q, qOrig: true }))]) allLines.push([id, x]);
for (const [id, b] of Object.entries(BLOCKS)) for (const x of b.lines || []) allLines.push([id, x]);
for (const [id, x] of allLines) {
  assert.ok(typeof x.ui === 'string' && x.ui.length, `${id}: ui`);
  assert.ok(typeof x.orig === 'string' && x.orig.length, `${id}: orig (${x.ui.slice(0, 20)})`);
  assert.ok(typeof x.ref === 'string' && x.ref.length, `${id}: ref (${x.ui.slice(0, 20)})`);
}
// 少なくとも 1 本は「運航管理者へ通報する」
assert.ok(Object.values(BLOCKS).some((b) => (b.lines || []).some((x) => x.ui.includes('運航管理者へ通報する'))));

// ---- チェックリスト本体の文に出典・条文番号がない。「規程の文を見る」の中だけ出典を出す（2026-12-08 t421u）
const stripOrig = (html) => html.replace(/<details class="fpc-orig">[\s\S]*?<\/details>/g, ' ');
const origParts = (html) => [...html.matchAll(/<details class="fpc-orig">([\s\S]*?)<\/details>/g)].map((m) => m[1]);
const BAD_SRC = /\d\s*[－\-‐]\s*\d+\s*[－\-‐]\s*\d|\bOMS?\s?\d|\bOM\b|運航規程|AAC|Attention All Crew|\bAOM\b|FCTM|\bOEN\b|OPERATION GUIDELINE|\bA0\d\d\b|\bS\d{1,2}\s*[－\-]\s*\d|規程第|Route Manual|別表|別記第/;
// Q6（2026-12-08）: 「Route Manual」は龍斗さんの指定で画面の本文に出す。それ以外の出典名は引き続き不可。
const BAD = new RegExp(BAD_SRC.source.replace('|Route Manual|', '|'));
const shown = [];
for (const [id, n] of Object.entries(NODES)) {
  if (n.q) shown.push([id, n.q]);
  for (const o of n.opts || []) shown.push([id, o.label]);
}
for (const [id, b] of Object.entries(BLOCKS)) shown.push([id, b.title]);
for (const [id, x] of allLines) { shown.push([id, x.ui]); shown.push([id, x.orig]); }
for (const [id, t] of shown) assert.ok(!BAD.test(t), `${id}: source/section in UI text: ${t.match(BAD)} … ${t.slice(0, 60)}`);
for (const [id, x] of allLines) assert.ok(!/〔/.test(x.ui), `${id}: placeholder only in orig`);
// 描画結果：全ノードの HTML に ref が出ない／BAD がない
const fullSt = { path: [], inp: {} };
for (const [id, n] of Object.entries(NODES)) {
  const raw = F.stepHtml({ id, node: n, opt: null }, 0, fullSt);
  const html = stripOrig(raw).replace(/<[^>]+>/g, ' ');
  assert.ok(!BAD.test(html), `${id}: rendered HTML clean (${html.match(BAD)})`);
  for (const b of n.blocks || []) for (const x of BLOCKS[b].lines || []) assert.ok(!html.includes(x.ref), `${id}: ref leaked`);
  for (const x of n.lines || []) assert.ok(!html.includes(x.ref), `${id}: ref leaked`);
  assert.ok(n.end || html.includes(n.q), `${id}: question rendered`);
}
for (const k of ['wx', 'noalt', 'altfuel', 'fuelmgmt']) {
  const html = F.calcHtml(k, fullSt).replace(/<[^>]+>/g, ' ');
  assert.ok(html.trim().length > 10 && !BAD.test(html), `calc ${k} rendered clean`);
}

// ---- 計算
let r = F.wxMinima(200, 550);
assert.equal(r.ceil, 2000); assert.equal(r.vis, 5000);
r = F.wxMinima('700', '2400');
assert.equal(r.ceil, 2200); assert.equal(r.vis, 5600);
r = F.wxMinima('', 'x');
assert.equal(r.ceil, null); assert.equal(r.vis, null);

r = F.noAltFuel(10000, 400, 1300, 13000); // 5% = 500 > 400
assert.equal(r.cont, 500); assert.equal(r.req, 11800); assert.equal(r.margin, 1200);
r = F.noAltFuel('4,000', '450', '1300', '5500'); // 5% = 200 < 450
assert.equal(r.cont, 450); assert.equal(r.req, 5750); assert.equal(r.margin, -250);
r = F.noAltFuel(4000, null, 1300, 5000);
assert.equal(r.req, null);
r = F.noAltFuel(4000, 450, 1300, '');
assert.equal(r.req, 5750); assert.equal(r.margin, null);

r = F.altFuelCheck(4000, 1800, 1000);
assert.equal(r.thr, 2800); assert.equal(r.marginDest, 1200); assert.equal(r.altLanding, 2200); assert.equal(r.marginAlt, 1200);
r = F.altFuelCheck(2500, 1600, 1000);
assert.equal(r.marginDest, -100); assert.equal(r.altLanding, 900); assert.equal(r.marginAlt, -100);

r = F.fuelMgmt(3000, 'alt', 1000, 1800, null, 1000);
assert.equal(r.thr, 2800); assert.equal(r.marginThr, 200); assert.equal(r.margin30, 2000);
r = F.fuelMgmt(1200, 'noalt', 999, 999, 1300, 1000);
assert.equal(r.thr, 1300); assert.equal(r.marginThr, -100); assert.equal(r.margin30, 200);
// 判定表示：30 分 Hold 量ちょうどは「以下」
let h = F.calcHtml('fuelmgmt', { path: [], inp: { 'fm.efob': '1000', 'fm.h30': '1000' } });
assert.ok(h.includes('30 分 Hold 量以下'));
// Q7（2026-12-08）: EFOB を 2 欄に分けた。第 1 欄＝目的地（ATC 遅延情報）、第 2 欄＝実際に降りる飛行場（MAYDAY）
r = F.fuelMgmt(3000, 'alt', 1000, 1800, null, 1000, 1200);
assert.equal(r.marginThr, 200); assert.equal(r.margin30, 200); assert.equal(r.landUsedFallback, false);
r = F.fuelMgmt(3000, 'alt', 1000, 1800, null, 1000, '');
assert.equal(r.margin30, 2000); assert.equal(r.landUsedFallback, true);
r = F.fuelMgmt(1500, 'alt', 1000, 1800, null, 1000, 900);
assert.equal(r.marginThr, -1300); assert.equal(r.margin30, -100);
r = F.fuelMgmt('', 'alt', 1000, 1800, null, 1000, 1200);
assert.equal(r.marginThr, null); assert.equal(r.margin30, 200);
// 旧保存値 fm.efob はそのまま第 1 欄に入る（キーを変えていない）／2 欄とも表示
h = F.calcHtml('fuelmgmt', { path: [], inp: { 'fm.efob': '1000', 'fm.h30': '1000' } });
assert.ok(h.includes('data-key="efob" value="1000"'));
assert.ok(h.includes('目的地に降りたときの予想残燃料'));
assert.ok(h.includes('実際に降りる飛行場での予想残燃料（目的地に降りるなら同じ数字）'));
assert.ok(h.includes('30 分 Hold 量以下'));
h = F.calcHtml('fuelmgmt', { path: [], inp: { 'fm.efob': '3000', 'fm.efobLand': '900', 'fm.h30': '1000', 'fm.res': '1000', 'fm.alt': '1800' } });
assert.ok(h.includes('data-key="efobLand" value="900"'));
assert.ok(h.includes('30 分 Hold 量以下（差 -100 lb）→ MAYDAY FUEL を通報する基準'));
assert.ok(h.includes('Reserve＋Alternate 以上（差 200 lb）'));
h = F.calcHtml('altfuel', { path: [], inp: { 'altfuel.efob': '4000', 'altfuel.alt': '1800', 'altfuel.h30': '1000' } });
assert.ok(h.includes('数字の決まりはありません'));

// ---- 道筋：resolve / 選び直し（打ち切り）/ 不正な保存値
const firstOpt = NODES.ROOT.opts.find((o) => !NODES[o.next].end);
const n1 = NODES[firstOpt.next];
let chain = F.resolve([firstOpt.id, n1.opts[0].id]);
assert.equal(chain[0].id, 'ROOT'); assert.equal(chain[1].id, firstOpt.next); assert.equal(chain[2].id, n1.opts[0].next);
chain = F.resolve([firstOpt.id, 'nope', 'x']);
assert.equal(chain.length, 2); assert.equal(chain[1].opt, null);
chain = F.resolve(['nope']);
assert.equal(chain.length, 1);
// 全経路を辿れる
let leaves = 0;
(function all(id, p) {
  const n = NODES[id];
  if (n.end) { const c = F.resolve(p); assert.equal(c[c.length - 1].id, id); leaves++; return; }
  for (const o of n.opts) all(o.next, p.concat(o.id));
})('ROOT', []);
assert.ok(leaves >= 10, `leaves ${leaves}`);

// 保存と再起動
F.saveState({ path: [firstOpt.id], inp: { 'wx.dh': '200' } });
const S2 = load(store);
const st2 = S2.FB_FPC.loadState();
assert.deepEqual(JSON.parse(JSON.stringify(st2)), { path: [firstOpt.id], inp: { 'wx.dh': '200' } });
// Q7: 旧版の保存（fm.efob のみ）→ 第 1 欄にそのまま入り、第 2 欄は空 → MAYDAY の確認は第 1 欄の値を使う
store[F.LS_KEY] = JSON.stringify({ path: ['fuel'], inp: { 'fm.efob': '900', 'fm.h30': '1000' } });
const stOld = load(store).FB_FPC.loadState();
assert.equal(stOld.inp['fm.efob'], '900'); assert.equal(stOld.inp['fm.efobLand'], undefined);
let ho = F.calcHtml('fuelmgmt', stOld);
assert.ok(ho.includes('data-key="efob" value="900"'));
assert.ok(ho.includes('data-key="efobLand" value=""'));
assert.ok(ho.includes('30 分 Hold 量以下（差 -100 lb）→ MAYDAY FUEL を通報する基準'));
// 2 欄とも保存 → 再起動後も両方残る
F.saveState({ path: ['fuel'], inp: { 'fm.efob': '3000', 'fm.efobLand': '900' } });
const stBoth = load(store).FB_FPC.loadState();
assert.equal(stBoth.inp['fm.efob'], '3000'); assert.equal(stBoth.inp['fm.efobLand'], '900');
store[F.LS_KEY] = '{broken';
assert.deepEqual(JSON.parse(JSON.stringify(load(store).FB_FPC.loadState())), { path: [], inp: {} });

// 既存の MANUALS（manuals.js）は手を入れない前提：index.html に一覧とサブタブが両方ある
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
assert.ok(/<div id="manuals-list"( hidden)?><\/div>/.test(html) && html.includes('id="fpc-root"') && html.includes('id="manual-sub"'));
assert.ok(/data-sub="list">揺れの強度<\/button>/.test(html), 'sub-tab renamed');
// ---- 出典：表示される規程の文にはすべて出典があり、内部メモの文言は出さない
let cited = 0;
for (const [id, n] of Object.entries(NODES)) {
  const raw = F.stepHtml({ id, node: n, opt: null }, 0, fullSt);
  const shownLines = [...(n.lines || []), ...(n.qOrig || []), ...(n.blocks || []).flatMap((b) => BLOCKS[b].lines || [])].filter((x) => x.orig && !/^（[^（）]*）$/.test(x.orig));
  const parts = origParts(raw);
  const cites = [...raw.matchAll(/<span class="fpc-cite">（([^<]*)）<\/span>/g)].map((m) => m[1]);
  if (shownLines.length) assert.ok(cites.length >= shownLines.length, `${id}: every shown orig has a citation (${cites.length}/${shownLines.length})`);
  for (const c of cites) { assert.ok(c.trim().length > 3, `${id}: cite non-empty`); assert.ok(!/alt-change-rules|user Q|調査結果|PDF p|で確認/.test(c), `${id}: internal note in cite: ${c}`); cited++; }
  for (const x of shownLines) assert.ok(typeof x.cite === 'string' && x.cite.length, `${id}: cite missing for ${x.orig.slice(0, 20)}`);
}
const sw = fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8');
assert.ok(sw.includes("'js/fpchange-data.js'") && sw.includes("'js/fpchange.js'"), 'sw SHELL');

console.log(`cites ${cited}`);
console.log(`fpchange OK (${Object.keys(NODES).length} nodes, ${Object.keys(BLOCKS).length} blocks, ${allLines.length} lines, ${leaves} end paths)`);
