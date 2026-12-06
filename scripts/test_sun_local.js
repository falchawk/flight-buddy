// 海外空港の日の出・日没を現地時間（夏時間込み）で。node scripts/test_sun_local.js
global.window = {};
const assert = require('assert');
const S = require('../js/sun.js');
const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const near = (got, want, tol = 6) => assert(Math.abs(toMin(got) - toMin(want)) <= tol, `${got} vs ${want}`);
// ニューヨーク JFK：冬（EST, UTC-5）日の出 07:0x 日没 16:2x、夏（EDT, UTC-4）日の出 05:3x 日没 20:2x
let r = S.sunTimesLocal(40.6399, -73.7787, '2026-12-06', 'America/New_York');
assert.strictEqual(r.offset, 'UTC-5'); near(r.sunrise, '07:04'); near(r.sunset, '16:28');
r = S.sunTimesLocal(40.6399, -73.7787, '2026-07-06', 'America/New_York');
assert.strictEqual(r.offset, 'UTC-4'); near(r.sunrise, '05:31'); near(r.sunset, '20:29');
// ロンドン：冬 UTC+0（日の出 07:5x 日没 15:5x）、夏 UTC+1
r = S.sunTimesLocal(51.47, -0.4543, '2026-12-06', 'Europe/London');
assert.strictEqual(r.offset, 'UTC+0'); near(r.sunrise, '07:52'); near(r.sunset, '15:54');
r = S.sunTimesLocal(51.47, -0.4543, '2026-06-21', 'Europe/London');
assert.strictEqual(r.offset, 'UTC+1'); near(r.sunrise, '04:44'); near(r.sunset, '21:23');
// 台北桃園（UTC+8）
r = S.sunTimesLocal(25.0777, 121.233, '2026-12-06', 'Asia/Taipei');
assert.strictEqual(r.offset, 'UTC+8'); near(r.sunrise, '06:30'); near(r.sunset, '17:06');
// ホノルル（日付変更線の東）
r = S.sunTimesLocal(21.3187, -157.9225, '2026-12-06', 'Pacific/Honolulu');
assert.strictEqual(r.offset, 'UTC-10'); near(r.sunrise, '06:58'); near(r.sunset, '17:50');
// 国内は従来どおり JST
r = S.sunTimesJst(35.5523, 139.78, '2026-12-06'); near(r.sunrise, '06:36'); near(r.sunset, '16:28');
console.log('test_sun_local: ALL PASS');
