// DUTY：日付をまたぐ便（到着時刻 < 出発時刻）の到着 TAF 時間帯を翌日にする（2026-12-06 監査）
const fs = require('fs'); const path = require('path'); const assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const m = src.match(/function arrDateOf[\s\S]*?\n  }\n/);
assert(m, 'arrDateOf not found');
const arrDateOf = new Function(`${m[0]}; return arrDateOf;`)();
assert.strictEqual(arrDateOf('2026-12-06', '22:25', '00:20'), '2026-12-07');
assert.strictEqual(arrDateOf('2026-12-31', '23:50', '01:10'), '2027-01-01');
assert.strictEqual(arrDateOf('2026-12-06', '11:45', '13:15'), '2026-12-06');
assert.strictEqual(arrDateOf('2026-12-06', '', '00:20'), '2026-12-06');
assert.strictEqual(arrDateOf('2026-12-06', '10:00', '10:00'), '2026-12-06');
console.log('test_duty_dates: ALL PASS');
