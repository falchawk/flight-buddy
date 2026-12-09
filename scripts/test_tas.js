// TAS 早見表：IAS 相当 330kt を超えるマス、または M0.79 を超えるマスは「‐」。気温差（ISA+◯）・タップしたマスの吹き出し（位置の計算）もここで検証。
const assert = require('assert');
const T = require('../js/tas.js');

assert.strictEqual(T.MAX_IAS_KT, 330);
assert.strictEqual(T.MAX_MACH, 0.79);
assert.deepStrictEqual(T.COLS.map((c) => c.label), ['IAS250', 'IAS280', 'IAS310', 'IAS320', 'IAS330', 'M0.76', 'M0.78', 'M0.79']);
assert.strictEqual(T.COLS.find((c) => c.label === 'IAS320').v, 320);

// 龍斗さんの確認例：M0.79 は FL250（約 333kt）は「‐」、FL260（約 326kt）は値を出す
assert.ok(T.machToIas(0.79, 25000) > 330, T.machToIas(0.79, 25000));
assert.ok(T.over({ kind: 'mach', v: 0.79 }, 25000));
assert.ok(T.machToIas(0.79, 26000) > 320 && T.machToIas(0.79, 26000) <= 330, T.machToIas(0.79, 26000));
assert.ok(!T.over({ kind: 'mach', v: 0.79 }, 26000));

const changed = [];
for (const c of T.COLS) {
  for (const h of T.ALTS) {
    const was = c.kind === 'ias' ? T.iasToMach(c.v, h) > 0.79 : T.machToIas(c.v, h) > 320;
    const now = T.over(c, h);
    if (was && !now) changed.push(`${c.label} FL${String(h / 100).padStart(3, '0')} TAS ${Math.round(T.tas(c, h))}`);
    assert.ok(!(!was && now), 'no cell should newly become ‐');
  }
}
assert.deepStrictEqual(changed, ['M0.76 FL240 TAS 459', 'M0.78 FL260 TAS 468', 'M0.78 FL250 TAS 470', 'M0.79 FL260 TAS 474']);

// IAS 列の「‐」判定はこれまでどおりマッハ 0.79（IAS 相当 330 にしても IAS 列は変わらない）
assert.strictEqual(T.over({ kind: 'ias', v: 320 }, 28000), T.iasToMach(320, 28000) > 0.79);

console.log('test_tas: ALL PASS', changed.length, 'cells newly shown');

// IAS330 列：ほかの IAS 列と同じ式・同じ丸め・同じ「‐」判定（M0.79 超）
{
  const c = T.COLS.find((x) => x.label === 'IAS330');
  assert.ok(c && c.kind === 'ias' && c.v === 330);
  const cls = (r) => (r >= 470 ? 'red' : r >= 460 ? 'yellow' : r >= 450 ? 'green' : '');
  const got = T.ALTS.map((h) => (T.over(c, h) ? '‐' : Math.round(T.tas(c, h))));
  assert.deepStrictEqual(got, ['‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐', '‐',
    471, 465, 458, 451, 444, 438, 432, 425, 419, 413, 407, 401, 396, 390, 385, 379]);
  // FL250（M0.783）は出す・FL260（M0.798）は「‐」。M0.79 との交差 約25,450ft の下側だけ値
  assert.strictEqual(got[T.ALTS.indexOf(25000)], 471);
  assert.strictEqual(got[T.ALTS.indexOf(26000)], '‐');
  // 既存の IAS320 列は変わらない（同じ式）
  const c320 = T.COLS.find((x) => x.label === 'IAS320');
  assert.strictEqual(Math.round(T.tas(c320, 28000)), Math.round(T.iasToMach(320, 28000) * (() => { const m = 28000 * 0.3048; const th = m <= 11000 ? (288.15 - 0.0065 * m) / 288.15 : 216.65 / 288.15; return (Math.sqrt(1.4 * 287.05287 * 288.15) * 3600 / 1852) * Math.sqrt(th); })()));
  console.log('IAS330 colors', T.ALTS.map((h) => (T.over(c, h) ? '-' : cls(Math.round(T.tas(c, h))))).filter(Boolean).join(' '));
}

// ---- 気温差（ISA+◯℃）：別に書いた計算（衝撃圧・静圧・外気温から TAS を直接求める式／a=38.9678√T の式。/workspace/fb-audit-1206/tas-temp/indep.py）との照合
{
  const INDEP = [
  ['IAS250 FL100 +10', 294.03],
  ['IAS280 FL200 -10', 366.98],
  ['IAS310 FL240 +10', 447.27],
  ['IAS330 FL250 +10', 481.26],
  ['IAS330 FL200 -10', 429.05],
  ['M0.78 FL250 +10', 479.26],
  ['M0.78 FL400 -10', 436.94],
  ['M0.76 FL100 +10', 494.09],
  ['M0.79 FL260 -10', 463.45],
  ];
  for (const [k, ref] of INDEP) {
    const m = k.match(/^(IAS\d+|M[\d.]+) FL(\d+) ([+-]\d+)/);
    const c = T.COLS.find((x) => x.label === m[1]);
    const got = T.tas(c, Number(m[2]) * 100, Number(m[3]));
    assert.ok(Math.abs(got - ref) < 0.05, `${k}: ${got} vs ${ref}`);
  }
  // 気温差 0 は従来と同じ（引数なし＝ISA）
  for (const c of T.COLS) for (const h of T.ALTS) assert.strictEqual(T.tas(c, h, 0), T.tas(c, h));
  // 気温差は音速にだけ効く：TAS(dT)/TAS(0) = √((T_isa+dT)/T_isa)。マッハ・「‐」・交差高度は変わらない
  for (const dT of [-30, -10, 10, 30]) {
    for (const c of T.COLS) for (const h of T.ALTS) {
      if (T.over(c, h)) continue;
      const r = T.tas(c, h, dT) / T.tas(c, h, 0);
      assert.ok(Math.abs(r - Math.sqrt((T.isaTempK(h) + dT) / T.isaTempK(h))) < 1e-12);
    }
  }
  // 薄い線（M0.78 の交差高度）は削除済み：表の HTML に線のクラスが出ない
  const mk = () => ({ innerHTML: '' });
  const t0 = mk(), t1 = mk();
  T.build(t0, 0); T.build(t1, 15);
  assert.ok(!/tas-xl/.test(t0.innerHTML) && !/tas-xl/.test(t1.innerHTML));
  assert.strictEqual(T.crossAlt, undefined); assert.strictEqual(T.crossRow, undefined);
  // 表の HTML：温度を変えても「‐」の位置は同じ。値だけ変わる。タップ選択は枠線クラス
  const dashes = (h) => [...h.innerHTML.matchAll(/<td class="([^"]*)" data-c="(\d+)" data-r="(\d+)"/g)].filter((m) => m[1].includes('tas-cell-dash')).map((m) => m[2] + ',' + m[3]).join(' ');
  assert.strictEqual(dashes(t0), dashes(t1));
  assert.notStrictEqual(t0.innerHTML, t1.innerHTML);
  // 説明の1行
  const c330 = T.COLS.find((c) => c.label === 'IAS330'), c079 = T.COLS.find((c) => c.label === 'M0.79');
  // 吹き出し：マスに出ている TAS は入れない。「‐」のマスも理由の説明は入れず、対応する速さと外気温を出す。「外気温 …」は改行しない span
  const plain = (x) => x.replace(/<\/?span[^>]*>/g, '').replace(/<br>/g, '\n');
  assert.strictEqual(plain(T.detail(c330, 25000, 0)), 'FL250（25,000 ft） ／ IAS 330kt → M0.783\n外気温 −34.5℃（ISA+0）');
  assert.ok(T.detail(c330, 25000, 0).includes('<span class="tas-nw">外気温 −34.5℃（ISA+0）</span>'), T.detail(c330, 25000, 0));
  assert.strictEqual(plain(T.detail(c330, 26000, 0)), 'FL260（26,000 ft） ／ IAS 330kt → M' + T.iasToMach(330, 26000).toFixed(3) + '\n外気温 ' + (T.isaTempK(26000) - 273.15).toFixed(1).replace('-', '−') + '℃（ISA+0）');
  assert.ok(T.over(c330, 26000));
  assert.strictEqual(plain(T.detail(c079, 25000, 0)), 'FL250（25,000 ft） ／ M0.79 → IAS ' + T.machToIas(0.79, 25000).toFixed(1) + 'kt\n外気温 −34.5℃（ISA+0）');
  assert.ok(T.over(c079, 25000));
  for (const [c, h, d] of [[c330, 25000, 0], [c330, 26000, 0], [c079, 25000, 0], [c079, 26000, 10]]) {
    const x = T.detail(c, h, d);
    assert.ok(!x.includes('TAS ') && !x.includes('通常の運航') && !x.includes('‐'), x);
  }
  assert.ok(T.detail(c079, 26000, 10).includes('ISA+10'));
  console.log('test_tas temperature/detail: PASS');
}

// ---- 吹き出しの位置：上 → 下 → 右 → 左。bounds（ヘッダー・ステータスバーの下〜タブバーの上、画面の左右の内側）からはみ出さない
{
  const fs = require('fs');
  const bounds = { left: 6, top: 110, right: 814, bottom: 1110 };   // iPad 縦 820×1180 相当
  const size = { width: 420, height: 40 };
  const cell = (l, t, w = 80, h = 44) => ({ left: l, top: t, right: l + w, bottom: t + h });
  const inside = (p) => p.left >= bounds.left && p.top >= bounds.top && p.left + size.width <= bounds.right && p.top + size.height <= bounds.bottom;
  // 真ん中のマス：上に出る。横はマスの中央
  let p = T.placePopup(cell(360, 600), size, bounds, 10);
  assert.strictEqual(p.side, 'above'); assert.strictEqual(p.top, 600 - 10 - 40); assert.strictEqual(p.left, 400 - 210); assert.strictEqual(p.arrow, 210);
  assert.ok(inside(p));
  // 上の端のマス（固定の見出し行のすぐ下）：上に入らない → 下
  p = T.placePopup(cell(360, 120), size, bounds, 10);
  assert.strictEqual(p.side, 'below'); assert.strictEqual(p.top, 164 + 10); assert.ok(inside(p));
  // 左の端のマス：上に出るが、吹き出しは左へはみ出さないよう内側へ寄る。矢印はマスの中央を指す
  p = T.placePopup(cell(90, 600), size, bounds, 10);
  assert.strictEqual(p.side, 'above'); assert.strictEqual(p.left, bounds.left); assert.strictEqual(p.arrow, 130 - 6); assert.ok(inside(p));
  // 右の端のマス
  p = T.placePopup(cell(720, 600), size, bounds, 10);
  assert.strictEqual(p.side, 'above'); assert.strictEqual(p.left, bounds.right - size.width); assert.strictEqual(p.arrow, 760 - p.left); assert.ok(inside(p));
  // 上下とも入らない低い画面（横向きで表の見える範囲が狭い）：右 → 左
  const low = { left: 6, top: 300, right: 1174, bottom: 380 };
  p = T.placePopup(cell(100, 320), size, low, 10);
  assert.strictEqual(p.side, 'right'); assert.strictEqual(p.left, 180 + 10); assert.ok(p.top >= low.top && p.top + size.height <= low.bottom);
  p = T.placePopup(cell(1000, 320), size, low, 10);
  assert.strictEqual(p.side, 'left'); assert.strictEqual(p.left, 1000 - 10 - size.width); assert.ok(p.top >= low.top && p.top + size.height <= low.bottom);
  // 画面のソース：表の上の案内文はそのまま、凡例から薄い線の説明だけ削除
  const html = fs.readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(html.includes('<p class="hint tas-detail" id="tas-detail">マスをタップすると、その高度の IAS・マッハ・TAS・<span class="tas-nw">外気温</span>を表示します</p>'));
  assert.ok(html.includes('<p class="hint tas-legend">「‐」＝通常の運航で使う範囲（M0.79・IAS 330kt まで）の外のため表示しません。</p>'));
  assert.ok(!html.includes('薄い線'));
  const css = fs.readFileSync(require('path').join(__dirname, '..', 'css', 'app.css'), 'utf8');
  assert.ok(!css.includes('tas-xl'));
  // 表の固定の見出しに重なる「上」は選ばず、下に出す。見出しより上（表の外）に出せるならそちら
  const obst = { left: 20, top: 400, right: 800, bottom: 470 };   // 見出し 2 段
  p = T.placePopup(cell(360, 480), size, bounds, 10, obst);       // 見出しのすぐ下のマス：上に出すと見出しに重なる → 下
  assert.strictEqual(p.side, 'below'); assert.strictEqual(p.top, 524 + 10);
  p = T.placePopup(cell(360, 600), size, bounds, 10, obst);       // 真ん中のマス：上のまま
  assert.strictEqual(p.side, 'above');
  // 試作 案2：見出しの上の段にグループ名 IAS / MACH（英語）と左右を入れ替える ⇄。表の見出しにカタカナなし。M0.76 列の左に tas-div。FL100/200/300/400 の横線は通常の太さ（tas-k100 なし）
  const tg = { innerHTML: "" }; T.build(tg, 0);
  const thead = tg.innerHTML.match(/<thead>.*?<\/thead>/)[0];
  assert.ok(thead.includes('<th colspan="5">IAS</th><th colspan="3" class="tas-div">MACH</th></tr>'), thead);
  assert.ok(/<th class="tas-corner"><button type="button" class="tas-swap" data-tas-swap [^>]*>⇄<\/button><\/th>/.test(thead), thead);
  assert.ok(!/[\u30A0-\u30FF]/.test(thead), 'thead has katakana');
  assert.ok(!/tas-k100/.test(tg.innerHTML) && !css.includes('tas-k100'));
  assert.ok(/<th class="tas-div">M0\.76<\/th>/.test(thead));
  assert.ok(/\.tas-nw\{white-space:nowrap\}/.test(css));
  // ⇄ で左右を入れ替え：MACH グループが左、IAS グループが右。境の縦線は右のグループの先頭（IAS250）の左
  T.state.swap = true;
  const ts = { innerHTML: "" }; T.build(ts, 0);
  const theadS = ts.innerHTML.match(/<thead>.*?<\/thead>/)[0];
  assert.ok(theadS.includes('<th colspan="3">MACH</th><th colspan="5" class="tas-div">IAS</th></tr>'), theadS);
  assert.deepStrictEqual([...theadS.matchAll(/<th(?: class="tas-div")?>(IAS\d+|M0\.\d+)<\/th>/g)].map((m) => m[1]), ['M0.76', 'M0.78', 'M0.79', 'IAS250', 'IAS280', 'IAS310', 'IAS320', 'IAS330']);
  assert.ok(/<th class="tas-div">IAS250<\/th>/.test(theadS));
  assert.ok(!/[\u30A0-\u30FF]/.test(theadS), 'thead has katakana');
  // 入れ替えても同じ列・同じ高度のマスの値と「‐」は同じ（列の位置だけ変わる）
  const row = (h, label) => { const m = h.match(/<tbody>(.*?)<\/tbody>/)[1].match(/<tr>(.*?)<\/tr>/g); return m; };
  const cellsOf = (html, ri) => { const tr = row(html)[ri]; return [...tr.matchAll(/<td class="([^"]*)"[^>]*>([^<]*)<\/td>|<td[^>]*>([^<]*)<\/td>/g)].map((m) => (m[2] != null ? m[2] : m[3]) + (m[1] && m[1].includes('dash') ? '*' : '')); };
  const a0 = cellsOf(tg.innerHTML, 10), a1 = cellsOf(ts.innerHTML, 10);
  assert.deepStrictEqual(a1, a0.slice(5).concat(a0.slice(0, 5)), a0.join(' ') + ' / ' + a1.join(' '));
  T.state.swap = false;

  console.log('test_tas popup placement: PASS');
}
