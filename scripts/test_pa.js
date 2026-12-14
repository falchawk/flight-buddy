#!/usr/bin/env node
// PA タブ：遅れの組み合わせごとの台本（日本語・英語）、天候の文の出し分け、理由の選択肢、高度の換算
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(store) {
  const sandbox = {
    document: { getElementById: () => null, createElement: () => ({ set innerHTML(v) { this._v = v; }, get textContent() { return String(this._v || '').replace(/<[^>]+>/g, ''); } }) },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
    console, Math, JSON, Number, String, Array, Object, parseFloat,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/pa.js'), 'utf8'), sandbox);
  return sandbox.FBPA;
}
const plain = (html) => html.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '');
const get = (list, id) => { const p = list.find((x) => x.id === id); return p ? plain(p.html) : null; };

const F = load({});
const st = F._state();
const set = (o) => Object.assign(st, o);

// 理由：8つ、「その他」なし
assert.strictEqual(JSON.stringify(F.REASONS.map((r) => r.en)), JSON.stringify(['the late arrival of our aircraft', 'congestion at our departure airport', 'congestion at our arrival airport', 'strong headwinds', 'a weather detour', 'deicing', 'an air traffic control hold', 'a longer-than-expected boarding process']));
assert.ok(!F.REASONS.some((r) => /その他|other/i.test(r.jp + r.en)));

// 高度：39,000ft → 約11,900m、富士山3つ分ほど
assert.strictEqual(JSON.stringify(F._altInfo('39000')), JSON.stringify({ ft: '39,000', m: '11,900', fuji: '3つ分ほど' }));

// ① 日本語
set({ dep: 'ontime', arr: 'ontime' });
assert.strictEqual(F._combo(), 1);
assert.strictEqual(get(F._jp(), 'arrival'), 'また、皆さまの〔◯◯〕空港へのご案内予定ですが、現在のところ〔◯〕時〔◯〕分頃の着陸を予定しており、定刻にて駐機場へご案内できる見込みでございます。');
set({ arrStyle: 'near' });
assert.strictEqual(get(F._jp(), 'arrival'), 'また、皆さまの〔◯◯〕空港へのご案内予定ですが、現在のところ、定刻の〔◯〕時〔◯〕分頃の着陸を予定しております。');
assert.strictEqual(get(F._en(), 'arrival'), null, "EN ①' は未確定なので何も出さない");
set({ arrStyle: 'normal' });
assert.strictEqual(get(F._en(), 'arrival'), null, 'EN ① 到着予定は未確定なので出さない');
assert.strictEqual(get(F._en(), 'wx'), "Weather looks good for most of the route, and we're expected to land right on schedule. We might have a couple of bumps along the way, so please keep your seat belt fastened anytime you're seated.");

// ② 定刻出発・到着遅れ
set({ dep: 'ontime', arr: 'delayed', arrReason: 'arrcong' });
assert.strictEqual(F._combo(), 2);
assert.strictEqual(get(F._jp(), 'arrival'), 'また、皆さまの〔◯◯〕空港へのご案内予定ですが、本日は到着空港の混雑により、現在のところ定刻より約〔◯〕分遅れの、〔◯〕時〔◯〕分頃の到着を予定しております。お急ぎのところ、皆さまにはご不便、ご迷惑をおかけいたしますことをお詫び申し上げます。');
assert.strictEqual(get(F._en(), 'arrival'), "As for our arrival into 〔◯◯〕, due to congestion at our arrival airport, we're running about 〔◯〕 minutes behind schedule, and we're now looking at getting in around 〔◯〕:〔◯〕. Sorry for the delay, and thanks for your patience.");
assert.strictEqual(get(F._en(), 'wx'), 'Weather looks good for most of the route. We might have a couple of bumps along the way, so please keep your seat belt fastened anytime you\'re seated.');

// ③ 出発遅れ・定刻到着（日本語は速く飛ぶ文あり、英語はなし）
set({ dep: 'delayed', arr: 'ontime', depReason: 'acft', fast: true });
assert.strictEqual(F._combo(), 3);
assert.strictEqual(get(F._jp(), 'arrival'), '本日は使用機到着遅れにより出発が遅れましたことを、お詫び申し上げます。当機は少しでも速く飛ぶことのできる高度を選定し、安全の範囲内で最大限の速度にて飛行を続けております。その結果、空港周辺の混雑状況にもよりますが、現在のところ〔◯◯〕空港へは〔◯〕時〔◯〕分頃の到着を予定しており、定刻どおり駐機場へご案内できる見込みでございます。');
set({ fast: false });
assert.strictEqual(get(F._jp(), 'arrival'), '本日は使用機到着遅れにより出発が遅れましたことを、お詫び申し上げます。しかしながら、現在のところ〔◯◯〕空港へは〔◯〕時〔◯〕分頃の到着を予定しており、空港周辺の混雑状況にもよりますが、定刻どおり駐機場へご案内できる見込みでございます。');
set({ fast: true });
assert.strictEqual(get(F._en(), 'arrival'), "We got off to a late start today because of the late arrival of our aircraft, but depending on traffic around the airport, we're looking at landing in 〔◯◯〕 around 〔◯〕:〔◯〕, and we should still have you at the gate on schedule.");
assert.ok(!/faster|make up/i.test(F._en().map((p) => p.html).join(' ')));
assert.ok(get(F._en(), 'wx').startsWith("Weather looks good for most of the route, and we're expected to land right on schedule."));

// ④ 出発遅れ・到着遅れ：日本語は両方の理由、挿入「〔到着が遅れる理由〕により、」
set({ dep: 'delayed', arr: 'delayed', depReason: 'acft', arrReason: 'detour', fast: true });
assert.strictEqual(F._combo(), 4);
assert.strictEqual(get(F._jp(), 'arrival'), '本日は使用機到着遅れにより出発が遅れましたことを、お詫び申し上げます。当機は少しでも速く飛ぶことのできる高度を選定し、安全の範囲内で最大限の速度にて飛行を続けておりますが、天候回避の迂回により、現在のところ〔◯◯〕空港への到着は〔◯〕時〔◯〕分頃を予定しております。お急ぎのところ、皆さまにはご不便、ご迷惑をおかけいたしますことを、重ねてお詫び申し上げます。');
set({ fast: false });
assert.strictEqual(get(F._jp(), 'arrival'), '本日は使用機到着遅れにより出発が遅れましたことを、お詫び申し上げます。天候回避の迂回により、現在のところ〔◯◯〕空港への到着は〔◯〕時〔◯〕分頃を予定しております。お急ぎのところ、皆さまにはご不便、ご迷惑をおかけいたしますことを、重ねてお詫び申し上げます。');
set({ fast: true });
// 英語は1つの理由（既定は出発側）
assert.strictEqual(get(F._en(), 'arrival'), "We got off to a late start today because of the late arrival of our aircraft, and as of right now, we're looking at getting into 〔◯◯〕 around 〔◯〕:〔◯〕. Sorry for the delay, and thanks for your patience.");
// 英語で到着側の理由（天候回避の迂回）を選ぶと、天候の文は外れる。②④なので定刻の句も外れる
set({ enReasonFrom: 'arr' });
assert.strictEqual(get(F._en(), 'arrival'), "We got off to a late start today because of a weather detour, and as of right now, we're looking at getting into 〔◯◯〕 around 〔◯〕:〔◯〕. Sorry for the delay, and thanks for your patience.");
assert.strictEqual(get(F._en(), 'wx'), "We might have a couple of bumps along the way, so please keep your seat belt fastened anytime you're seated.");

// 除氷は「Weather looks good…」を残す（②なら定刻の句だけ外す）
set({ dep: 'ontime', arr: 'delayed', arrReason: 'deice' });
assert.strictEqual(get(F._en(), 'wx'), 'Weather looks good for most of the route. We might have a couple of bumps along the way, so please keep your seat belt fastened anytime you\'re seated.');
// ③で強い西風 → 天候の文を外す
set({ dep: 'delayed', arr: 'ontime', depReason: 'head' });
assert.strictEqual(get(F._en(), 'wx'), "We might have a couple of bumps along the way, so please keep your seat belt fastened anytime you're seated.");

// 英語の謝罪は ②④ の締めの1文だけ
for (const c of [['ontime', 'ontime'], ['delayed', 'ontime']]) {
  set({ dep: c[0], arr: c[1] });
  assert.ok(!/sorry/i.test(F._en().map((p) => plain(p.html)).join(' ')));
}
set({ dep: 'ontime', arr: 'ontime' });
assert.strictEqual(get(F._en(), 'greeting'), 'Good afternoon, folks. This is your First Officer, 〔◯◯〕, speaking from the flight deck. Thank you for joining us today on our flight to 〔◯◯〕.');
assert.strictEqual(get(F._en(), 'closing'), "For now, I'll leave you in the excellent hands of our cabin crew. Once again, thank you for joining us, and enjoy our hospitality. Welcome on board.");

// 12/6 22:00 確定版：天候・降下・景色・結び
set({ dep: 'ontime', arr: 'ontime' });
assert.strictEqual(get(F._jp(), 'wx'), 'この先は天候に恵まれ、おおむね安定した飛行が続く見込みでございます。しかしながら、予期せぬ揺れが突然発生することもございます。席にお座りの際は、シートベルトサインが消えておりましても、シートベルトを腰の低い位置で、緩みやねじれのないよう、しっかりとお締めいただきますよう重ねてお願い申し上げます。また、万が一大きく揺れましても、飛行の安全性には全く影響ございませんので、どうぞご安心ください。');
assert.strictEqual(get(F._jp(), 'descent'), 'この飛行機は、今から約〔◯〕分後の〔◯〕時〔◯〕分頃になりますと、〔◯◯〕空港へ向けて徐々に高度を下げて参ります。その後、今から約〔◯〕分後の〔◯〕時〔◯〕分頃になりますと、着陸に備えまして再度シートベルトサインを点灯させていただく予定でございます。なお、このお時間はあくまで目安でございます。空港周辺の状況によりましては早めに点灯することもございますので、化粧室をご利用予定のお客様はどうぞお早めにご利用ください。');
assert.strictEqual(get(F._jp(), 'scenery'), '現在、皆さまの〔右手／左手〕には冠雪した富士山がご覧いただけます。空から眺める富士山を、ぜひお楽しみください。');
set({ fujiMode: 'soon' });
assert.strictEqual(get(F._jp(), 'scenery'), 'もうあと約〔◯〕分ほどいたしますと、皆さまの〔右手／左手〕に冠雪した富士山が見えて参ります。空から眺める富士山を、ぜひお楽しみください。');
set({ fujiMin: '5' });
assert.strictEqual(get(F._jp(), 'scenery'), 'もうあと約5分ほどいたしますと、皆さまの〔右手／左手〕に冠雪した富士山が見えて参ります。空から眺める富士山を、ぜひお楽しみください。');
set({ fujiMode: 'now' });
assert.strictEqual(get(F._jp(), 'closing'), 'それでは到着までどうぞごゆっくりお過ごしください。\n重ねまして本日はスターフライヤーをご利用いただきまして、誠にありがとうございます。\n\n失礼いたします。');
assert.ok(!/暑い日|season/.test(JSON.stringify(F._jp().map((x) => x.html)) + JSON.stringify(st)), '季節のひとことは無い');
// つなぎ言葉：先頭に来た部品の「また、」は外す。他の部品が先にあれば残す
assert.ok(F._jp().find((x) => x.id === 'arrival').html.startsWith('また、'));
set({ parts: Object.assign({}, st.parts, { greeting: false, altitude: false, position: false, wx: false, descent: false, scenery: false }) });
set({ parts: Object.assign({}, st.parts, { arrival: true }) });
const F2 = load({}); // 画面描画は DOM が無いので plainText は使えない。shownParts 相当を直接確認
assert.ok(F2._shown, '_shown がある');
assert.ok(plain(F._shown()[0].html).startsWith('皆さまの〔◯◯〕空港へのご案内予定ですが、'), '先頭の「また、」は外れる');
set({ parts: Object.assign({}, st.parts, { closing: true }) });
assert.strictEqual(F._shown().length, 2);
set({ parts: Object.assign({}, st.parts, { wx: true }) });
assert.ok(plain(F._shown().find((x) => x.id === 'arrival').html).startsWith('また、'), '前に部品があれば「また、」は残る');
console.log('test_pa: OK');
