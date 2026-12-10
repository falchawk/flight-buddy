// MAP のグレー（いまの METAR が無い空港）の判定 FBWx.metarState のテスト。node scripts/test_metar_state.js
global.window = {};
const W = require('../js/wx.js');
const assert = require('assert');
const NOW = Date.parse('2026-12-06T12:00:00Z');
const ago = (h) => new Date(NOW - h * 3600e3).toISOString();
const m = (h, raw = 'RJTT 061100Z 18010KT 9999 FEW030 18/10 Q1010') => ({ raw, obsTime: ago(h), fltCat: 'VFR' });
// 選んだ空港（wx あり）
assert.deepStrictEqual(W.metarState({ ok: true, metar: [m(1)] }, null, 'RJTT', NOW).state, 'ok');
assert.strictEqual(W.metarState({ ok: true, metar: [m(1)] }, null, 'RJTT', NOW).cat, 'VFR');
assert.strictEqual(W.metarState({ ok: true, carriedOver: true, metar: [m(1)] }, null, 'RJTT', NOW).state, 'stale');   // WX の STALE と同じ
assert.strictEqual(W.metarState({ ok: true, metar: [m(13)] }, null, 'RJTT', NOW).state, 'stale');                       // 観測から12時間超（古いパックをオフラインで開いた時など）
assert.strictEqual(W.metarState({ ok: true, metar: [m(11.9)] }, null, 'RJTT', NOW).state, 'ok');
const none = W.metarState({ ok: false, metar: [], lastMetarObs: '2026-11-24T03:19:00Z' }, null, 'RJTA', NOW);
assert.strictEqual(none.state, 'none'); assert.strictEqual(none.lastObs, '2026-11-24T03:19:00Z');
assert.strictEqual(W.metarState({ ok: true, metar: [], taf: { raw: 'TAF' } }, null, 'RJTT', NOW).state, 'none');
// 選んでいない空港（index.json だけ）
assert.strictEqual(W.metarState(null, { fltCat: 'IFR', metarObs: ago(1) }, 'RJFF', NOW).cat, 'IFR');
assert.strictEqual(W.metarState(null, { wxStale: true, metarObs: ago(1) }, 'RJFF', NOW).state, 'stale');
assert.strictEqual(W.metarState(null, { fltCat: 'VFR', metarObs: ago(14) }, 'RJFF', NOW).state, 'stale');
assert.strictEqual(W.metarState(null, { fltCat: 'VFR' }, 'RJFF', NOW).state, 'ok');        // 古いパック（metarObs 無し）はそのまま
assert.strictEqual(W.metarState(null, {}, 'RJFF', NOW).state, 'none');
assert.strictEqual(W.metarState(null, null, 'RJFF', NOW).state, 'none');
assert.strictEqual(W.METAR_MAX_AGE_MS, 12 * 3600 * 1000);
console.log('metar_state tests OK');
// 判定できない METAR（視程も雲高も読めない）は VFR にせず 'undetermined'（MAP は同じグレー）。AWC の fltCat には頼らない
const und = W.metarState({ ok: true, metar: [{ raw: 'RJTT 061100Z 18010KT //// ///////// 18/10 Q1010', obsTime: ago(1), fltCat: 'VFR' }] }, null, 'RJTT', NOW);
assert.strictEqual(und.state, 'undetermined'); assert.strictEqual(und.cat, null);
assert.strictEqual(W.flightCategory('RJXX 061200Z 270105G130KT 3000 RA FEW020 10/05 Q0990', 'RJXX'), 'IFR');   // 3桁の風速でも視程を読む
assert.strictEqual(W.flightCategory('RJTA 240319Z 20016G26KT 9999 SCT030 BKN/// 18/10 Q1007', 'RJTA'), 'VFR');  // BKN/// は雲高を無視
console.log('metar_state undetermined OK');
// v1.9.115 選んでいない空港に古い LIVE（リレー）の報だけがあるとき、index.json の新しい天候区分で判定する（MAP のグレーだらけ対策 2026-12-11）
const ix1 = { fltCat: 'MVFR', metarObs: ago(0.5) };
const liveOld = { metar: [m(16)], live: { metar: true } };
const r1 = W.metarState(liveOld, ix1, 'RJAA', NOW);
assert.strictEqual(r1.state, 'ok'); assert.strictEqual(r1.cat, 'MVFR'); assert.strictEqual(r1.fromIndex, true);
const r2 = W.metarState({ metar: [], ok: false }, ix1, 'RJAA', NOW);                        // METAR の無い LIVE の空港
assert.strictEqual(r2.state, 'ok'); assert.strictEqual(r2.cat, 'MVFR');
assert.strictEqual(W.metarState({ metar: [m(0.2, 'RJAA 061148Z 18010KT 1200 BR OVC003 10/09 Q1010')] }, ix1, 'RJAA', NOW).cat, 'LIFR');   // LIVE の方が新しければ LIVE
assert.strictEqual(W.metarState({ metar: [m(0.5)] }, { fltCat: 'IFR', metarObs: ago(0.5) }, 'RJAA', NOW).fromIndex, undefined);           // 同じ観測（パック）は e のまま
assert.strictEqual(W.metarState({ metar: [m(16)] }, { wxStale: true, metarObs: ago(0.5) }, 'RJAA', NOW).state, 'stale');                 // index も STALE なら STALE のまま
assert.strictEqual(W.metarState({ metar: [m(16)] }, {}, 'RJEB', NOW).state, 'stale');                                                     // index に METAR が無ければ LIVE の古い報で STALE
assert.strictEqual(W.metarState({ metar: [], ok: false }, {}, 'RJTA', NOW).state, 'none');
assert.strictEqual(W.metarState({ carriedOver: true, metar: [m(1)] }, { wxStale: true, metarObs: ago(1) }, 'RJTT', NOW).state, 'stale');
console.log('metar_state live-vs-index OK');
assert.strictEqual(W.metarState(null, { metarObs: ago(1) }, 'ROTM', NOW).state, 'undetermined');                 // index に観測はあるが天候区分なし＝判定不可
assert.strictEqual(W.metarState({ metar: [m(16)] }, { metarObs: ago(1) }, 'ROTM', NOW).state, 'undetermined');
console.log('metar_state index undetermined OK');
