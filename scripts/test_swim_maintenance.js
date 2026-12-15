#!/usr/bin/env node
// SWIM メンテナンス時間帯（fetchers/swim/lib/swimMaintenance.js・run.js・lib/swimSession.js）を、模擬 fetch と偽の時計（FB_SWIM_NOW）で確かめる。
// 実際の SWIM には出ない。
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const RUN = path.join(ROOT, 'fetchers', 'swim', 'run.js');
const STUB = path.join(__dirname, 'fixtures', 'swim_fetch_stub.js');
const td = fs.mkdtempSync(path.join(os.tmpdir(), 'swimmaint-'));
const out = path.join(td, 'swim');
const state = path.join(td, 'state.json');
const jar = path.join(td, 'jar', 'cookies.json');
const log = path.join(td, 'calls.log');
const maint = path.join(td, 'swim-maintenance.json');
const loginBlock = path.join(td, 'login-block.json');
const cfgOn = path.join(td, 'swim-on.json');
fs.writeFileSync(cfgOn, JSON.stringify({ profileEnabled: true }));
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.dirname(jar), { recursive: true });
const putJar = () => fs.writeFileSync(jar, JSON.stringify({ loggedIn: true, cookies: [{ name: 'S', value: 'stub', domain: 'web.swim.mlit.go.jp', hostOnly: true }] }));
fs.writeFileSync(maint, JSON.stringify({ windows: [
  { start_utc: '2026-12-16T13:00:00Z', end_utc: '2026-12-16T18:00:00Z', source: 'test' },
] }));
const prevText = JSON.stringify({
  atis: { fetchedAt: '2026-12-16T12:47:00Z', ok: true, airports: ['RJTT', 'RJAA'], byIcao: { RJTT: { ok: true, text: 'ATIS RJTT Z' }, RJAA: { ok: true, text: 'ATIS RJAA Z' } } },
  notam: { fetchedAt: '2026-12-16T09:00:00Z', ok: true, airports: ['RJTT', 'RJAA'], notesByIcao: {}, items: [{ id: 'X', icao: 'RJAA', text: 'old notam' }], area: { ok: true, fetchedAt: '2026-12-16T09:00:00Z', items: [] } },
  profile: { fetchedAt: '2026-12-16T12:47:00Z', ok: true, airports: ['RJTT', 'RJAA'], byIcao: { RJTT: { ok: true }, RJAA: { ok: true } }, metarByIcao: {}, tafByIcao: {} },
});
const swimFile = path.join(out, 'swim.json');
const reset = () => { fs.writeFileSync(swimFile, prevText); putJar(); fs.writeFileSync(state, JSON.stringify({})); try { fs.unlinkSync(loginBlock); } catch (_e) {} };
const run = (nowIso, parts = 'atis,profile,notam,aip', extraEnv = {}, jarLoggedIn = true) => {
  fs.writeFileSync(log, '');
  if (!jarLoggedIn) fs.writeFileSync(jar, JSON.stringify({ loggedIn: false, cookies: [] }));
  const env = { ...process.env, SWIM_USER: 'stub', SWIM_PASS: 'stub', SWIM_COOKIE_JAR: jar, FB_SWIM_AIRPORT_STATE: state, FB_SWIM_LOGIN_BLOCK: loginBlock,
    SWIM_STUB_LOG: log, SWIM_STUB_PLAN: '{}', FB_SWIM_CONFIG: cfgOn, FB_SWIM_PROFILE_GAP_MS: '0', FB_SWIM_PROFILE_CALLER: 'auto_update',
    FB_SWIM_MAINTENANCE_FILE: maint, FB_SWIM_NOW: nowIso, ...extraEnv };
  delete env.SWIM_DISABLED;
  const so = execFileSync('node', ['-r', STUB, RUN, '--out', out, '--airports', 'RJTT,RJAA', '--parts', parts], { env, encoding: 'utf8' });
  return { out: so.trim(), line: so.trim().split('\n').filter((l) => l.startsWith('SWIM ')).pop(), calls: fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean),
    swimText: fs.readFileSync(swimFile, 'utf8'), stateText: fs.readFileSync(state, 'utf8'), loginBlock: fs.existsSync(loginBlock) };
};

const results = [];
const check = (label, nowIso, expectSkip) => {
  reset();
  const before = fs.readFileSync(swimFile, 'utf8');
  const r = run(nowIso);
  if (expectSkip) {
    assert.deepStrictEqual(r.calls, [], `${label}: SWIM への通信があってはいけない: ${r.calls}`);
    assert.ok(r.line && r.line.startsWith('SWIM SKIP maintenance'), `${label}: ${r.line}`);
    assert.strictEqual(r.swimText, before, `${label}: 前回の swim.json をそのまま残す`);
    assert.strictEqual(r.stateText, '{}', `${label}: 安全装置の状態を変えない`);
    assert.ok(!r.loginBlock, `${label}: ログイン停止を記録しない`);
  } else {
    assert.ok(r.calls.length > 0, `${label}: 通常どおり問い合わせる`);
    assert.ok(r.line && r.line.startsWith('SWIM OK'), `${label}: ${r.line}`);
  }
  results.push(`${label}  now=${nowIso}  ${expectSkip ? 'SKIP' : 'FETCH'}  calls=${r.calls.length}  ${r.line}`);
};

check('前（前日）        ', '2026-12-15T14:00:00Z', false);
check('開始1秒前        ', '2026-12-16T12:59:59Z', false);
check('開始ちょうど      ', '2026-12-16T13:00:00Z', true);
check('時間帯の中        ', '2026-12-16T15:30:00Z', true);
check('NOTAM 00JST の頃  ', '2026-12-16T15:02:00Z', true);
check('終了1秒前        ', '2026-12-16T17:59:59Z', true);
check('終了ちょうど      ', '2026-12-16T18:00:00Z', false);
check('終了後（自動再開）', '2026-12-17T03:00:00Z', false);

// ログインしていない状態でも、時間帯の中ではログインもしない
reset();
let r = run('2026-12-16T14:00:00Z', 'atis', {}, false);
assert.deepStrictEqual(r.calls, []);
results.push(`未ログインでも時間帯の中は SKIP  calls=${r.calls.length}  ${r.line}`);

// 最後の関門（swimSession.js）：run.js を通さず swimFetch を直接呼んでも、時間帯の中では送らない・ログイン停止も記録しない
const direct = (nowIso) => {
  fs.writeFileSync(log, '');
  putJar();
  try { fs.unlinkSync(loginBlock); } catch (_e) {}
  const env = { ...process.env, SWIM_USER: 'stub', SWIM_PASS: 'stub', SWIM_COOKIE_JAR: jar, FB_SWIM_AIRPORT_STATE: state, FB_SWIM_LOGIN_BLOCK: loginBlock,
    SWIM_STUB_LOG: log, SWIM_STUB_PLAN: '{}', FB_SWIM_MAINTENANCE_FILE: maint, FB_SWIM_NOW: nowIso };
  const code = `const s=require(${JSON.stringify(path.join(ROOT, 'fetchers', 'swim', 'lib', 'swimSession.js'))});`
    + `s.swimFetch('https://web.swim.mlit.go.jp/f2atrq/web/FLV402/LGV062',{method:'POST',body:JSON.stringify({searchConditionsDTO:{locationList:['RJTT']}})}).then(r=>console.log('sent',r.status),e=>console.log('blocked',e.code));`;
  const so = execFileSync('node', ['-r', STUB, '-e', code], { env, encoding: 'utf8' }).trim();
  return { so, calls: fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean), loginBlock: fs.existsSync(loginBlock) };
};
let d = direct('2026-12-16T14:00:00Z');
assert.deepStrictEqual(d.calls, []); assert.ok(!d.loginBlock);
results.push(`直接 swimFetch（時間帯の中）  ${d.so}  calls=${d.calls.length}  loginBlock=${d.loginBlock}`);
// 未ログインで直接呼ぶ → ログインの段階で止まる
fs.writeFileSync(jar, JSON.stringify({ loggedIn: false, cookies: [] }));
d = direct('2026-12-16T14:00:00Z');
assert.deepStrictEqual(d.calls, []); assert.ok(!d.loginBlock);
results.push(`直接 swimFetch・未ログイン（時間帯の中）  ${d.so}  calls=${d.calls.length}  loginBlock=${d.loginBlock}`);
d = direct('2026-12-16T18:00:00Z');
assert.ok(d.calls.length > 0);
results.push(`直接 swimFetch（終了後）  ${d.so}  calls=${d.calls.length}`);

// ファイルが無い＝時間帯なし／壊れたファイル＝安全側で止める
reset();
r = run('2026-12-16T14:00:00Z', 'atis', { FB_SWIM_MAINTENANCE_FILE: path.join(td, 'none.json') });
assert.ok(r.calls.length > 0);
results.push(`ファイル無し  FETCH  calls=${r.calls.length}  ${r.line}`);
reset();
const bad = path.join(td, 'bad.json'); fs.writeFileSync(bad, '{ broken');
r = run('2026-12-10T00:00:00Z', 'atis', { FB_SWIM_MAINTENANCE_FILE: bad });
assert.deepStrictEqual(r.calls, []); assert.strictEqual(r.line, 'SWIM SKIP maintenance-file-invalid');
results.push(`壊れたファイル  SKIP  calls=${r.calls.length}  ${r.line}`);

// 実際の設定ファイル /workspace/fb-staging/swim-maintenance.json
const real = '/workspace/fb-staging/swim-maintenance.json';
for (const [t, skip] of [['2026-12-16T12:59:59Z', false], ['2026-12-16T13:00:00Z', true], ['2026-12-16T17:59:59Z', true], ['2026-12-16T18:00:00Z', false]]) {
  reset();
  r = run(t, 'atis,profile,notam,aip', { FB_SWIM_MAINTENANCE_FILE: real });
  if (skip) { assert.deepStrictEqual(r.calls, []); assert.ok(r.line.startsWith('SWIM SKIP maintenance')); } else { assert.ok(r.calls.length > 0); }
  results.push(`本番の設定ファイル  now=${t}  ${skip ? 'SKIP' : 'FETCH'}  calls=${r.calls.length}  ${r.line}`);
}
console.log(results.join('\n'));
console.log('OK test_swim_maintenance');
