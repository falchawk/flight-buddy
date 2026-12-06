// DUTY：時刻表の現地時刻 → UTC（各空港の tz・夏時間・日付をまたぐ便・日付変更線）。node scripts/test_duty_dates.js
const assert = require('assert');
const T = require('../js/duty-time.js');
const Z = require('../js/airport-tz.js');
const iso = (t) => (t == null ? null : new Date(t).toISOString().slice(0, 16) + 'Z');
const leg = (d, a, b, s, e) => { const r = T.legEpochs(d, a, b, s, e, Z.tzOf); return [iso(r.dep), iso(r.arr)]; };
// 国内：日付をまたぐ便（IJ425 NRT 22:25 → KKJ 00:20）は到着が翌日
assert.deepStrictEqual(leg('2026-12-06', 'RJAA', 'RJFR', '22:25', '00:20'), ['2026-12-06T13:25Z', '2026-12-06T15:20Z']);
assert.deepStrictEqual(leg('2026-12-31', 'RJTT', 'ROAH', '23:50', '02:40'), ['2026-12-31T14:50Z', '2026-12-31T17:40Z']);
assert.deepStrictEqual(leg('2026-12-06', 'RJTT', 'RJFF', '11:45', '13:45'), ['2026-12-06T02:45Z', '2026-12-06T04:45Z']);
// 台湾（UTC+8・夏時間なし）：MM23 KIX 07:15 → TPE 09:45、MM29 KIX 21:50 → TPE 00:20（翌日）、7G800 TPE 03:00 → KKJ 06:15
assert.deepStrictEqual(leg('2026-12-06', 'RJBB', 'RCTP', '07:15', '09:45'), ['2026-12-05T22:15Z', '2026-12-06T01:45Z']);
assert.deepStrictEqual(leg('2026-12-06', 'RJBB', 'RCTP', '21:50', '00:20'), ['2026-12-06T12:50Z', '2026-12-06T16:20Z']);
assert.deepStrictEqual(leg('2026-12-06', 'RCTP', 'RJFR', '03:00', '06:15'), ['2026-12-05T19:00Z', '2026-12-05T21:15Z']);
assert.deepStrictEqual(leg('2026-12-06', 'RCSS', 'RJTT', '08:00', '12:00'), ['2026-12-06T00:00Z', '2026-12-06T03:00Z']);
// 夏時間：ニューヨーク（冬 UTC-5 / 夏 UTC-4）、ロンドン（冬 UTC+0 / 夏 UTC+1）
assert.deepStrictEqual(leg('2026-12-06', 'KJFK', 'RJTT', '12:00', '15:30'), ['2026-12-06T17:00Z', '2026-12-07T06:30Z']);
assert.deepStrictEqual(leg('2026-07-06', 'KJFK', 'RJTT', '12:00', '15:30'), ['2026-07-06T16:00Z', '2026-07-07T06:30Z']);
assert.deepStrictEqual(leg('2026-07-06', 'RJTT', 'EGLL', '10:00', '15:00'), ['2026-07-06T01:00Z', '2026-07-06T14:00Z']);
assert.deepStrictEqual(leg('2026-12-06', 'RJTT', 'EGLL', '10:00', '15:00'), ['2026-12-06T01:00Z', '2026-12-06T15:00Z']);
// 夏時間の切り替わり当日（米国 2027-03-14 02:00 → 03:00）
assert.strictEqual(iso(T.localToEpoch('2027-03-14', '01:30', 'America/New_York')), '2027-03-14T06:30Z');
assert.strictEqual(iso(T.localToEpoch('2027-03-14', '04:00', 'America/New_York')), '2027-03-14T08:00Z');
// 日付変更線：HND 21:55 → HNL 09:40（現地は前日の日付）
assert.deepStrictEqual(leg('2026-12-06', 'RJTT', 'PHNL', '21:55', '09:40'), ['2026-12-06T12:55Z', '2026-12-06T19:40Z']);
// 到着時刻だけの行（発着案内）はその日の到着。tz の分からない空港（IATA・日本語名）は null（強調なし）
assert.deepStrictEqual(leg('2026-12-06', 'RCSS', 'RJTT', '', '13:00'), [null, '2026-12-06T04:00Z']);
assert.deepStrictEqual(leg('2026-12-06', 'RJTT', 'フランクフルト', '10:00', '15:00'), ['2026-12-06T01:00Z', null]);
assert.strictEqual(Z.tzOf('RJTT'), 'Asia/Tokyo'); assert.strictEqual(Z.tzOf('ROAH'), 'Asia/Tokyo'); assert.strictEqual(Z.tzOf('RCTP'), 'Asia/Taipei');
// パックの海外空港はすべて tz が引けること（追加した空港の漏れ検知）
const fa = require('../config/foreign_airports.json').airports;
const miss = Object.keys(fa).filter((k) => /^[A-Z]{4}$/.test(k) && !Z.tzOf(k));
assert.deepStrictEqual(miss, [], 'tz missing: ' + miss.join(','));
// app.js は R[JO] だけの判定に戻っていないこと
const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'js', 'app.js'), 'utf8');
assert(!/hhmm && date && \/\^R\[JO\]\//.test(src));
console.log('test_duty_dates: ALL PASS');
