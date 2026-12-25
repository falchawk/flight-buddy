#!/usr/bin/env node
// Client merge + persist rules: never go backwards; LIVE only when strictly newer.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const code = fs.readFileSync(path.join(__dirname, '../js/wx-live.js'), 'utf8');
const store = {};
const sandbox = {
  module: { exports: {} },
  exports: {},
  window: undefined,
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  },
  Date, Math, JSON, Number, Boolean, String, Array, Object, RegExp, Error,
  parseInt, isNaN, Number: Number,
  setTimeout, clearTimeout, setInterval, clearInterval,
  console,
};
sandbox.globalThis = sandbox;
vm.runInNewContext(code, sandbox);
const L = sandbox.module.exports;

assert.strictEqual(L.isNewer(L.parseIso('2026-11-23T03:00:00Z'), L.parseIso('2026-11-23T02:30:00Z')), true);
assert.strictEqual(L.isNewer(L.parseIso('2026-11-23T02:30:00Z'), L.parseIso('2026-11-23T03:00:00Z')), false);
assert.strictEqual(L.isNewer(L.parseIso('2026-11-23T03:00:00Z'), L.parseIso('2026-11-23T03:00:00Z')), false, 'equal stays pack');
assert.strictEqual(L.isNewer(NaN, L.parseIso('2026-11-23T03:00:00Z')), false);
assert.strictEqual(L.isNewer(L.parseIso('2026-11-23T03:00:00Z'), NaN), true);

const packWx = {
  metar: [{ raw: 'METAR RJTT 230230Z 06003KT 9999', obsTime: '2026-11-23T02:30:00Z', source: 'SWIM' }],
  taf: { raw: 'TAF RJTT 222305Z 2300/2406 03006KT', issueTime: '2026-11-22T23:05:00Z', source: 'SWIM' },
  metarSource: 'SWIM', tafSource: 'SWIM',
};
const packAtis = { text: 'ATIS RJTT W\nM0230\n230230Z=', time: '2026-11-23T02:30:00Z' };
const liveNewer = {
  metar: [{ raw: 'SPECI RJTT 230317Z 08020G35KT 2000 TSRA', obsTime: '2026-11-23T03:17:00Z', source: 'SWIM', type: 'SPECI' }],
  taf: { raw: 'TAF RJTT 230305Z 2306/2406 08008KT', issueTime: '2026-11-23T03:05:00Z', source: 'SWIM' },
  atis: { text: 'ATIS RJTT X\nM0300\n230300Z=', time: '2026-11-23T03:00:00Z', ident: 'X' },
  metarSource: 'SWIM', tafSource: 'SWIM', atisSource: 'SWIM', atisFetchedAt: new Date().toISOString(),
};
const liveOlder = {
  metar: [{ raw: 'METAR RJTT 230200Z 04003KT', obsTime: '2026-11-23T02:00:00Z', source: 'SWIM' }],
  taf: { raw: 'TAF RJTT 221705Z', issueTime: '2026-11-22T17:05:00Z', source: 'SWIM' },
  atis: { text: 'ATIS RJTT V\nM0200\n', time: '2026-11-23T02:00:00Z' },
  metarSource: 'SWIM', tafSource: 'SWIM', atisSource: 'SWIM',
};

let m = L.mergeAirport(packWx, packAtis, liveNewer);
assert.strictEqual(m.live.metar, true);
assert.strictEqual(m.live.taf, true);
assert.strictEqual(m.live.atis, true);
assert.strictEqual(m.speci, true);
assert.ok(m.metar[0].raw.startsWith('SPECI'));

m = L.mergeAirport(packWx, packAtis, liveOlder);
assert.strictEqual(m.live.metar, false, 'older live must not replace pack METAR');
assert.strictEqual(m.live.taf, false);
assert.strictEqual(m.live.atis, false);
assert.ok(m.metar[0].raw.includes('230230Z'));

m = L.mergeAirport(packWx, packAtis, { metar: [{ raw: 'METAR RJTT 230230Z', obsTime: '2026-11-23T02:30:00Z' }], taf: packWx.taf, atis: packAtis, metarSource: 'SWIM' });
assert.strictEqual(m.live.metar, false, 'equal time & same source stays PACK');

// Equal time: LIVE SWIM or MetAir beats PACK AWC; PACK SWIM beats LIVE AWC
const packAwc = {
  metar: [{ raw: 'METAR RJTT 230230Z 05005KT', obsTime: '2026-11-23T02:30:00Z', source: 'AWC' }],
  taf: { raw: 'TAF RJTT 222300Z 2300/2406', issueTime: '2026-11-22T23:00:00Z', source: 'AWC' },
  metarSource: 'AWC', tafSource: 'AWC',
};
const liveSwimEq = {
  metar: [{ raw: 'METAR RJTT 230230Z 05006KT', obsTime: '2026-11-23T02:30:00Z', source: 'SWIM' }],
  taf: { raw: 'TAF RJTT 222300Z 2300/2406 SWIM', issueTime: '2026-11-22T23:00:00Z', source: 'SWIM' },
  metarSource: 'SWIM', tafSource: 'SWIM',
};
m = L.mergeAirport(packAwc, packAtis, liveSwimEq);
assert.strictEqual(m.live.metar, true, 'equal time: LIVE SWIM beats PACK AWC');
assert.strictEqual(m.metarSource, 'SWIM');
assert.strictEqual(m.live.taf, true, 'equal time: LIVE SWIM TAF beats PACK AWC TAF');
assert.strictEqual(m.tafSource, 'SWIM');
m = L.mergeAirport(packWx, packAtis, { metar: packAwc.metar, taf: packAwc.taf, metarSource: 'AWC', tafSource: 'AWC' });
assert.strictEqual(m.live.metar, false, 'equal time: PACK SWIM beats LIVE AWC');
assert.strictEqual(m.live.taf, false, 'equal time: PACK SWIM TAF beats LIVE AWC TAF');

// Pack ATIS CLOSE (no Z time) fetched later must beat an older timestamped LIVE ATIS
const packClose = { text: 'ATIS RJSS\nCLOSE', fetchedAt: '2026-11-29T14:03:27Z' };
const liveStaleAtis = {
  metar: [],
  atis: { text: 'ATIS RJSS H\nS0319\n250319Z 29017G28KT=', time: '2026-11-25T03:19:00Z', ident: 'H' },
  atisSource: 'SWIM',
  atisFetchedAt: '2026-11-25T03:40:59Z',
};
m = L.mergeAirport(packWx, packClose, liveStaleAtis);
assert.strictEqual(m.atis.text, 'ATIS RJSS\nCLOSE', 'newer pack CLOSE must win over stale live ATIS');
assert.strictEqual(m.live.atis, false);
assert.strictEqual(m.atisFetchedAt, '2026-11-29T14:03:27Z');
assert.ok(L.atisTime(packClose) === L.parseIso('2026-11-29T14:03:27Z'), 'CLOSE uses fetchedAt');

// No pack ATIS, only a 4-day-old live ATIS → 取得から1時間を超えた LIVE の ATIS は出さない
// （龍斗さん 2026-12-25 14:01 JST「パックと同じく1時間を超えたら出さない」）
m = L.mergeAirport(packWx, null, liveStaleAtis);
assert.strictEqual(m.atis, null);
assert.strictEqual(m.live.atis, false);

// 1時間の境目：ちょうど1時間は出す、1時間を超えたら出さない（パックの MAX_AGE_H["atis"] = 1.0 と同じ）
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const liveAt = (fetchedAt) => ({ metar: [], atis: { text: 'ATIS RJTT B 0100Z', time: null }, atisSource: 'SWIM', atisFetchedAt: fetchedAt });
m = L.mergeAirport(packWx, null, liveAt(ago(59 * 60 * 1000)));
assert.ok(m.atis && m.atis.text.includes('ATIS RJTT B'), '59分前に取得した LIVE ATIS は出す');
m = L.mergeAirport(packWx, null, liveAt(ago(61 * 60 * 1000)));
assert.strictEqual(m.atis, null, '61分前に取得した LIVE ATIS は出さない');
m = L.mergeAirport(packWx, null, liveAt(null));
assert.strictEqual(m.atis, null, '取得時刻が読めない LIVE ATIS は出さない（パックと同じ）');
// 古い LIVE ATIS でもパックの ATIS があればパックを出す
m = L.mergeAirport(packWx, { text: 'ATIS RJTT A 0000Z', fetchedAt: ago(10 * 60 * 1000) }, liveAt(ago(3 * 3600 * 1000)));
assert.strictEqual(m.atis.text, 'ATIS RJTT A 0000Z');
assert.strictEqual(m.live.atis, false);
assert.strictEqual(L.STALE_MS, 90 * 60 * 1000, 'ATIS LIVE/STALE is 90 minutes');
assert.ok(L.tag('stale').includes('STALE'));
assert.ok(![L.tag('stale'), L.tag(true), L.tag(false)].some((t) => t.includes('title=')), 'no title tooltips');
assert.ok(L.tag(true).includes('LIVE'));
assert.ok(L.tag(false).includes('PACK'));

// Fresh live ATIS still wins over an older pack CLOSE
const packCloseOlder = { text: 'ATIS RJSS\nCLOSE', fetchedAt: '2026-11-29T13:00:00Z' };
const liveFreshAtis = {
  metar: [],
  atis: { text: 'ATIS RJSS A\nS1400\n291400Z=', time: '2026-11-29T14:00:00Z', ident: 'A' },
  atisSource: 'SWIM',
  atisFetchedAt: new Date().toISOString().replace(/\.\d{3}/, ''),
};
m = L.mergeAirport(packWx, packCloseOlder, liveFreshAtis);
assert.strictEqual(m.live.atis, true, 'fresh live ATIS still wins');
assert.ok(m.atis.text.includes('291400Z'));

// persist
const saved = L.savePersisted({ schema: L.SCHEMA, generatedAt: '2026-11-23T03:18:00Z', airports: { RJTT: liveNewer } }, 'https://example.workers.dev/wx');
assert.strictEqual(saved.data.schema, L.SCHEMA);
const loaded = L.loadPersisted();
assert.strictEqual(loaded.receivedAt, saved.receivedAt);
assert.deepStrictEqual(loaded.data.airports.RJTT.atis.ident, 'X');


// 2026-12-25 14:38 JST「:01〜:04と:31〜:34だ、15秒ごと、ほかは60秒（おすすめ）」
function jstMs(h, m, s) { return Date.UTC(2026, 11, 25, h - 9, m, s || 0); }
assert.strictEqual(L.POLL_FAST_MS, 15000);
assert.strictEqual(L.POLL_MS, 60000);
for (const m of [1, 2, 3, 4, 31, 32, 33, 34]) {
  assert.strictEqual(L.pollIntervalMs(jstMs(14, m, 0)), 15000, 'fast at :' + m);
  assert.strictEqual(L.pollIntervalMs(jstMs(14, m, 59)), 15000, 'fast until end of :' + m);
}
for (const m of [0, 5, 10, 30, 35, 59]) {
  assert.strictEqual(L.pollIntervalMs(jstMs(14, m, 0)), 60000, 'normal at :' + m);
}
assert.strictEqual(L.pollIntervalMs(jstMs(0, 1, 0)), 15000);
assert.strictEqual(L.pollIntervalMs(jstMs(23, 34, 30)), 15000);

console.log('OK test_wx_live.js');
