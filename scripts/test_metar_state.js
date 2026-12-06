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
