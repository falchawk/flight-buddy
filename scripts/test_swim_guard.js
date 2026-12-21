#!/usr/bin/env node
// SWIM の空港ごとの問い合わせ制御（fetchers/swim/lib/swimGuard.js と run.js）を、模擬 fetch で確かめる（実際の SWIM には出ない）。
//  - 初期の除外空港（RJBH など）には問い合わせない
//  - エラーを返した空港は6時間問い合わせない（前回の成功分を取得時刻つきで残す）
//  - 一度も成功していない空港がエラーを返したら除外リストへ
//  - 相手がエラーを返した時はセッションを作り直して全部やり直さない
//  - ATIS のバッチがエラーなら対象空港を6時間止める
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const RUN = path.join(ROOT, 'fetchers', 'swim', 'run.js');
const STUB = path.join(__dirname, 'fixtures', 'swim_fetch_stub.js');
const guard = require(path.join(ROOT, 'fetchers', 'swim', 'lib', 'swimGuard.js'));
const td = fs.mkdtempSync(path.join(os.tmpdir(), 'swimguard-'));
// 実際のメンテナンス予定（/workspace/fb-staging/swim-maintenance.json）に左右されないよう、空の予定を使う（メンテナンス中の停止は test_swim_maintenance.js で確かめる）
const maintNone = path.join(td, 'swim-maintenance.json');
fs.writeFileSync(maintNone, JSON.stringify({ windows: [] }));
process.env.FB_SWIM_MAINTENANCE_FILE = maintNone;
const out = path.join(td, 'swim');
const state = path.join(td, 'state.json');
const jar = path.join(td, 'jar', 'cookies.json');
const log = path.join(td, 'calls.log');
const cfgOn = path.join(td, 'swim-on.json');
fs.writeFileSync(cfgOn, JSON.stringify({ profileEnabled: true }));
let cfgPath = cfgOn;
let caller = 'auto_update';   // 空港詳細に問い合わせてよいのは自動更新だけ
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.dirname(jar), { recursive: true });
fs.writeFileSync(jar, JSON.stringify({ loggedIn: true, cookies: [{ name: 'S', value: 'stub', domain: 'web.swim.mlit.go.jp', hostOnly: true }] }));
const old = '2026-11-24T08:00:00Z';
fs.writeFileSync(path.join(out, 'swim.json'), JSON.stringify({
  profile: { fetchedAt: old, ok: true, airports: ['RJTT', 'RJAA'], byIcao: { RJTT: { ok: true, metarText: 'OLD' }, RJAA: { ok: true, metarText: 'METAR RJAA OLD' } }, metarByIcao: {}, tafByIcao: {} },
  notam: { fetchedAt: old, ok: true, airports: ['RJTT', 'RJAA'], notesByIcao: {}, items: [{ id: 'X', icao: 'RJAA', text: 'old notam' }], area: { ok: true, fetchedAt: old, items: [] } },
  atis: { fetchedAt: old, ok: true, airports: ['RJTT', 'RJAA'], byIcao: { RJTT: { ok: true, text: 'ATIS RJTT Z' }, RJAA: { ok: true, text: 'ATIS RJAA Z' } } },
}));
const AIRPORTS = 'RJTT,RJAA,RJBH,RJXX';
const run = (parts, plan, airports = AIRPORTS, extraEnv = {}) => {
  fs.writeFileSync(log, '');
  const env = { ...process.env, SWIM_USER: 'stub', SWIM_PASS: 'stub', SWIM_COOKIE_JAR: jar, FB_SWIM_AIRPORT_STATE: state, SWIM_STUB_LOG: log, SWIM_STUB_PLAN: JSON.stringify(plan || {}), FB_SWIM_CONFIG: cfgPath, FB_SWIM_PROFILE_GAP_MS: '0', ...(caller ? { FB_SWIM_PROFILE_CALLER: caller } : {}), ...extraEnv };
  const so = execFileSync('node', ['-r', STUB, RUN, '--out', out, '--airports', airports, '--parts', parts], { env, encoding: 'utf8' });
  return { line: so.trim().split('\n').filter((l) => l.startsWith('SWIM ')).pop(), calls: fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean), swim: JSON.parse(fs.readFileSync(path.join(out, 'swim.json'), 'utf8')), st: JSON.parse(fs.readFileSync(state, 'utf8')) };
};

// 1回目：RJAA（成功歴あり）と RJXX（成功歴なし）が空港詳細でエラー
let r = run('profile,notam', { profileErr: ['RJAA', 'RJXX'] });
const prof1 = r.calls.filter((c) => c.startsWith('profile ')).map((c) => c.split(' ')[1]).sort();
assert.deepStrictEqual(prof1, ['RJAA', 'RJTT'], 'RJBH（初期の除外）には問い合わせない／エラーでもやり直さない／RJAA のエラー1回で残りの RJXX には問い合わせない');
assert.ok(!r.calls.some((c) => c.startsWith('OTHER')), r.calls.join('\n'));
assert.ok(r.st.exclude.profile.RJBH && !r.st.exclude.profile.RJAA);
assert.ok(!r.st.profileBreaker, '2空港目以降（RJAA）のエラーでは全体は止めない（2026-12-21 21:31）');
assert.ok(r.st.backoff.profile.RJAA && !r.st.backoff.profile.RJXX, 'RJXX は問い合わせていないので記録しない');
const until = Date.parse(r.st.backoff.profile.RJAA.until) - Date.parse(r.st.backoff.profile.RJAA.at);
assert.strictEqual(until, 6 * 3600 * 1000);
assert.strictEqual(r.swim.profile.byIcao.RJAA.ok, true, 'RJAA は前回の成功分を残す');
assert.strictEqual(r.swim.profile.byIcao.RJAA.fetchedAt, old, '前回分には前回の取得時刻');
assert.strictEqual(r.swim.profile.byIcao.RJTT.metarText.includes('241000Z'), true);
assert.ok(/提供していない/.test(r.swim.profile.byIcao.RJBH.reason), r.swim.profile.byIcao.RJBH.reason);
assert.ok(!/HTTP|exception/.test(r.swim.profile.byIcao.RJAA.reason || ''), '画面向けはエラーの羅列でなく日本語の一言');
assert.strictEqual(r.calls.filter((c) => c.startsWith('notam ')).length, 4 + 2, 'NOTAM は全空港＋空域2件（空港詳細の除外は NOTAM には効かない）');
console.log('run1', r.line);

// 2回目：全体の停止中は、どの空港にも問い合わせない。NOTAM で RJTT がエラー
r = run('profile,notam', { notamErr: ['RJTT'] });
const prof2 = r.calls.filter((c) => c.startsWith('profile ')).map((c) => c.split(' ')[1]);
assert.deepStrictEqual(prof2, ['RJTT', 'RJXX'], '次の回は RJAA（6時間停止中）以外をいつも通り取る');
assert.ok(!r.st.profileBreaker);
assert.ok(r.st.backoff.notam.RJTT);
console.log('run2', r.line);

// 3回目：NOTAM の RJTT は6時間止まる
r = run('notam', {});
const n3 = r.calls.filter((c) => c.startsWith('notam ')).map((c) => c.split(' ')[1]);
assert.ok(!n3.includes('RJTT'), n3.join(','));
assert.ok(r.swim.notam.fetchedAtByIcao.RJTT, 'RJTT の NOTAM は前回分を取得時刻つきで残す');

// ATIS：バッチがエラー → 対象（ここでは ATIS 対応の RJTT・RJAA）を6時間止め、次は問い合わせない
r = run('atis', { atisErr: true });
assert.strictEqual(r.calls.filter((c) => c.startsWith('atis ')).length, 1, 'ATIS のエラーでやり直さない');
assert.ok(r.st.backoff.atis.RJTT && r.st.backoff.atis.RJAA);
assert.strictEqual(r.swim.atis.byIcao.RJTT.text, 'ATIS RJTT Z', '前回の ATIS を残す');
r = run('atis', {});
assert.strictEqual(r.calls.filter((c) => c.startsWith('atis ')).length, 0);
console.log('run5', r.line);

// 6時間後は問い合わせる
const st = JSON.parse(fs.readFileSync(state, 'utf8'));
for (const svc of Object.keys(st.backoff)) for (const k of Object.keys(st.backoff[svc])) st.backoff[svc][k].until = '2000-01-01T00:00:00Z';
if (st.profileBreaker) st.profileBreaker.until = '2000-01-01T00:00:00Z';
fs.writeFileSync(state, JSON.stringify(st));
r = run('atis,profile', {});
assert.strictEqual(r.calls.filter((c) => c.startsWith('atis ')).length, 1);
assert.deepStrictEqual(r.calls.filter((c) => c.startsWith('profile ')).map((c) => c.split(' ')[1]).sort(), ['RJAA', 'RJTT', 'RJXX'], 'RJAA は再開');
// 一度も成功していない空港がエラー → 除外リストへ（RJXX はここでは除外扱いにして、問い合わせないことを確かめる）
const stX = JSON.parse(fs.readFileSync(state, 'utf8'));
stX.exclude.profile.RJXX = { since: '2026-11-24T10:28:52Z', reason: 'テスト' };
fs.writeFileSync(state, JSON.stringify(stX));
r = run('profile', {});
assert.deepStrictEqual(r.calls.filter((c) => c.startsWith('profile ')).map((c) => c.split(' ')[1]).sort(), ['RJAA', 'RJTT'], 'RJXX は除外のまま');

// 空港詳細の停止（config/swim.json profileEnabled=false）：backoff が切れていても、エラー歴が無くても一切問い合わせない
const cfgOff = path.join(td, 'swim-off.json'); fs.writeFileSync(cfgOff, JSON.stringify({ profileEnabled: false }));
for (const cfg of [cfgOff, path.join(td, 'missing.json')]) {
  cfgPath = cfg;
  r = run('atis,profile,notam', {});
  assert.strictEqual(r.calls.filter((c) => c.startsWith('profile ')).length, 0, `profile disabled (${cfg})`);
  assert.ok(r.calls.some((c) => c.startsWith('atis ')) && r.calls.some((c) => c.startsWith('notam ')), 'ATIS・NOTAM は従来どおり');
  for (const i of ['RJTT', 'RJAA', 'RJXX', 'RJBH']) {
    assert.strictEqual(r.swim.profile.byIcao[i].ok, false);
    assert.strictEqual(r.swim.profile.byIcao[i].reason, '空港詳細（SWIM）は現在停止中です。');
  }
  assert.deepStrictEqual(r.swim.profile.metarByIcao, {});
}
assert.strictEqual(typeof JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'swim.json'), 'utf8')).profileEnabled, 'boolean');   // 2026-12-06 大橋さんの了承で再開予定（自動更新だけ。呼び出し元の印が必要）。再開テストが HTTP 403 のため現在 false
// swim.js 側の二重の止め具（run.js を通らない呼び出しでも問い合わせない）
process.env.FB_SWIM_CONFIG = path.join(ROOT, 'config', 'swim.json');   // true でも、呼び出し元の印（FB_SWIM_PROFILE_CALLER）が無いこのプロセスは問い合わせない
delete process.env.FB_SWIM_PROFILE_CALLER;
process.env.SWIM_USER = 'x'; process.env.SWIM_PASS = 'x';
let fetched = 0; const realFetch = globalThis.fetch; globalThis.fetch = async () => { fetched++; throw new Error('no'); };
const swimMod = require(path.join(ROOT, 'fetchers', 'swim', 'swim.js'));
swimMod.fetchAirportProfilesFromSwim(['RJTT', 'RJAA']).then((pr) => {
  assert.strictEqual(fetched, 0);
  assert.strictEqual(pr.disabled, true);
  globalThis.fetch = realFetch;
  console.log('profile disabled OK');
});

// ---- 2026-12-06 再開時の安全装置 ----
cfgPath = cfgOn;
const profCalls = (r) => r.calls.filter((c) => c.startsWith('profile ')).map((c) => c.split(' ')[1]);
const resetState = () => { for (const f of [state]) try { fs.unlinkSync(f); } catch (_e) { /* */ } };
const resetBackoff = () => { const s0 = JSON.parse(fs.readFileSync(state, 'utf8')); for (const svc of Object.keys(s0.backoff)) s0.backoff[svc] = {}; delete s0.profileBreaker; fs.writeFileSync(state, JSON.stringify(s0)); };
const MANY = 'RJTT,RJAA,RJFF,RJCC,RJGG,RJOO,RJBB';
// 同時に問い合わせない（1件ずつ）
r = run('profile', { profileDelayMs: 20 }, MANY);
assert.ok(r.calls.filter((c) => c.startsWith('profile ')).every((c) => /active=1$/.test(c)), '空港詳細は同時に問い合わせない\n' + r.calls.join('\n'));
assert.strictEqual(profCalls(r).length, 7);
assert.ok(/preq=7 pok=7 perr=0 pbreak=no/.test(r.line), r.line);
resetBackoff();
// 印（FB_SWIM_PROFILE_CALLER）が無い呼び出し（手動実行など）は、スイッチが true でも問い合わせない
caller = null;
r = run('atis,profile', {}, MANY);
assert.strictEqual(profCalls(r).length, 0, '呼び出し元の印が無ければ空港詳細には問い合わせない');
assert.ok(r.calls.some((c) => c.startsWith('atis ')), 'ATIS は従来どおり');
// wx_live の印があれば :05/:35 の LIVE ポラーから空港詳細に問い合わせられる（同じ安全装置が効く）
caller = 'wx_live';
r = run('profile', {}, 'RJTT');
assert.deepStrictEqual(profCalls(r), ['RJTT'], 'FB_SWIM_PROFILE_CALLER=wx_live は空港詳細に問い合わせ可能');
caller = 'auto_update';
// 回路遮断：サーバーエラー（5xx）が1回でも出たら、その回の残りの空港には問い合わせない／やり直さない／次回以降も止める
resetBackoff();
r = run('profile', { profileStatus: { RJTT: 503 } }, MANY);
assert.deepStrictEqual(profCalls(r), ['RJTT'], '5xx で全体停止（残りには問い合わせない・再試行しない）');
assert.ok(r.st.profileBreaker && Date.parse(r.st.profileBreaker.until) - Date.parse(r.st.profileBreaker.at) === 6 * 3600 * 1000, '6時間の停止');
assert.ok(!r.st.exclude.profile.RJTT, '全体の遮断は空港を除外しない');
assert.ok(/pbreak=TRIPPED/.test(r.line), r.line);
r = run('profile', {}, MANY);
assert.strictEqual(profCalls(r).length, 0, '遮断中は次の回も問い合わせない');
assert.ok(/preq=0/.test(r.line) && /pbreak=active/.test(r.line), r.line);
// 認証エラー（401）：再ログインして再試行しない（ログインのURLに出ない＝スタブが OTHER を記録する）。保存済みセッションは捨てる
resetBackoff();
r = run('profile', { profileStatus: { RJTT: 401 } }, MANY);
assert.deepStrictEqual(profCalls(r), ['RJTT']);
assert.ok(!r.calls.some((c) => c.startsWith('OTHER')), '401 でログインし直さない\n' + r.calls.join('\n'));
assert.ok(!fs.existsSync(jar), '認証エラーなら保存済みセッションを捨てる（次回は新規ログイン）');
fs.writeFileSync(jar, JSON.stringify({ loggedIn: true, cookies: [{ name: 'S', value: 'stub', domain: 'web.swim.mlit.go.jp', hostOnly: true }] }));
// エラーが重なったら止める（3回目で停止）。それまでの空港は6時間止める
resetBackoff();
r = run('profile', { profileErr: ['RJTT', 'RJAA', 'RJFF', 'RJCC'] }, MANY);
assert.deepStrictEqual(profCalls(r), ['RJTT'], '1回のエラーで停止');
assert.ok(r.st.profileBreaker && r.st.backoff.profile.RJTT, '1空港目のエラーは全体を6時間止める');
assert.ok(/perr=1/.test(r.line), r.line);
// ---- 2026-12-21 エラー時の止め方の変更（龍斗さん 21:31 JST／21:33・21:34 JST カード回答）----
// 2空港目以降の、ログイン失敗・認証・5xx 以外のエラー：その回の残りには問い合わせず、エラーの空港だけ6時間。全体は止めない。次の回は他の空港をいつも通り取る
resetBackoff();
r = run('profile', { profileErr: ['RJAA'] }, MANY);
assert.deepStrictEqual(profCalls(r), ['RJTT', 'RJAA'], 'エラーの空港より後には問い合わせない');
assert.ok(!r.st.profileBreaker, '全体は止めない');
assert.ok(r.st.backoff.profile.RJAA && Date.parse(r.st.backoff.profile.RJAA.until) - Date.parse(r.st.backoff.profile.RJAA.at) === 6 * 3600 * 1000, 'エラーの空港だけ6時間');
assert.deepStrictEqual(Object.keys(r.st.backoff.profile), ['RJAA'], '他の空港は止めない');
assert.ok(/perr=1/.test(r.line) && /pbreak=no/.test(r.line), r.line);
assert.ok(r.swim.profile.byIcao.RJAA && !/HTTP|exception/.test(r.swim.profile.byIcao.RJAA.reason || ''), 'エラーの空港には画面向けの日本語の一言');
r = run('profile', {}, MANY);
assert.strictEqual(profCalls(r).length, MANY.split(',').length - 1, '次の回は RJAA 以外の全空港を取る');
assert.ok(!profCalls(r).includes('RJAA'));
// 1空港目（この回で最初に問い合わせた空港）のエラー：全体を6時間止める
resetBackoff();
r = run('profile', { profileErr: ['RJTT'] }, MANY);
assert.deepStrictEqual(profCalls(r), ['RJTT']);
assert.ok(r.st.profileBreaker && Date.parse(r.st.profileBreaker.until) - Date.parse(r.st.profileBreaker.at) === 6 * 3600 * 1000, '1空港目のエラーは全体を6時間');
r = run('profile', {}, MANY);
assert.strictEqual(profCalls(r).length, 0, '全体の停止中は次の回も問い合わせない');
// 先頭の空港が空港ごとの停止で飛ばされている時は、実際に最初に問い合わせた空港が「1空港目」
resetBackoff();
{ const s0 = JSON.parse(fs.readFileSync(state, 'utf8')); const t = Date.now(); s0.backoff.profile.RJTT = { at: new Date(t).toISOString(), until: new Date(t + 3600e3).toISOString(), reason: 'テスト', count: 1 }; fs.writeFileSync(state, JSON.stringify(s0)); }
r = run('profile', { profileErr: ['RJAA'] }, MANY);
assert.deepStrictEqual(profCalls(r), ['RJAA'], 'RJTT は飛ばされ、RJAA が最初に問い合わせた空港');
assert.ok(r.st.profileBreaker, '最初に問い合わせた空港のエラーなので全体を止める');
// 2空港目以降の 404（その他の HTTP エラー）・通信エラーも空港だけ。5xx・403 は2空港目以降でも全体
resetBackoff();
r = run('profile', { profileStatus: { RJAA: 404 } }, MANY);
assert.deepStrictEqual(profCalls(r), ['RJTT', 'RJAA']);
assert.ok(!r.st.profileBreaker && r.st.backoff.profile.RJAA, '404 は空港だけ');
for (const code of [503, 403]) {
  resetBackoff();
  r = run('profile', { profileStatus: { RJAA: code } }, MANY);
  assert.deepStrictEqual(profCalls(r), ['RJTT', 'RJAA'], `${code}: 残りには問い合わせない`);
  assert.ok(r.st.profileBreaker, `${code}: 2空港目以降でも全体を6時間`);
  fs.writeFileSync(jar, JSON.stringify({ loggedIn: true, cookies: [{ name: 'S', value: 'stub', domain: 'web.swim.mlit.go.jp', hostOnly: true }] }));
}
resetBackoff();
// 今かかっている全体の停止（テスト用に同じ形で置く）は、空港ごとのエラーが起きない間、書き換えない・消さない
{ const s0 = JSON.parse(fs.readFileSync(state, 'utf8')); s0.profileBreaker = { at: '2026-12-21T11:43:06Z', until: new Date(Date.now() + 5 * 3600e3).toISOString().replace(/\.\d+Z$/, 'Z'), reason: 'HTTP不明 通信エラー' }; fs.writeFileSync(state, JSON.stringify(s0)); }
const brkBefore = JSON.stringify(JSON.parse(fs.readFileSync(state, 'utf8')).profileBreaker);
r = run('profile', {}, MANY);
assert.strictEqual(profCalls(r).length, 0, '全体の停止中は問い合わせない');
assert.strictEqual(JSON.stringify(r.st.profileBreaker), brkBefore, '全体の停止はそのまま');
resetBackoff();
// 認証情報はログにもスイッチの出力にも出ない
assert.ok(!JSON.stringify(r).includes('SWIM_PASS'));

// ---- 2026-12-08 ログイン失敗・認証エラーの回路遮断（模擬 fetch。実際の SWIM には出ない）----
const blockFile = path.join(td, 'swim-login-block.json');   // FB_SWIM_AIRPORT_STATE と同じフォルダ（既定の置き場所）
const loginCalls = (r) => r.calls.filter((c) => c.startsWith('login-'));
const noJar = () => { try { fs.unlinkSync(jar); } catch (_e) { /* */ } };
const putJar = () => fs.writeFileSync(jar, JSON.stringify({ loggedIn: true, cookies: [{ name: 'S', value: 'stub', domain: 'web.swim.mlit.go.jp', hostOnly: true }] }));
const clearBlock = () => { try { fs.unlinkSync(blockFile); } catch (_e) { /* */ } };
const resetSvc = () => { resetBackoff(); const s0 = JSON.parse(fs.readFileSync(state, 'utf8')); delete s0.serviceBreaker; fs.writeFileSync(state, JSON.stringify(s0)); };
const expireBlock = () => { const b = JSON.parse(fs.readFileSync(blockFile, 'utf8')); b.until = '2000-01-01T00:00:00Z'; fs.writeFileSync(blockFile, JSON.stringify(b)); };
// ① ログイン失敗（パスワード期限切れ／ログイン画面が落ちている／通信できない）→ 1回で止まり、再起動しても6時間ログインしない
for (const mode of ['badpass', 'page500', 'net']) {
  resetSvc(); clearBlock(); noJar();
  r = run('atis,notam', { login: mode }, MANY);
  assert.strictEqual(loginCalls(r).filter((c) => c === 'login-page').length, 1, `${mode}: ログイン画面への問い合わせは1回だけ（再試行・やり直しなし）\n` + r.calls.join('\n'));
  assert.strictEqual(loginCalls(r).filter((c) => c === 'login-api').length, mode === 'badpass' ? 1 : 0, `${mode}: ログイン API\n` + r.calls.join('\n'));
  assert.strictEqual(r.calls.filter((c) => !c.startsWith('login-')).length, 0, `${mode}: ログインできなければ他には何も問い合わせない`);
  const b = JSON.parse(fs.readFileSync(blockFile, 'utf8'));
  assert.strictEqual(Date.parse(b.until) - Date.parse(b.at), 6 * 3600 * 1000, '6時間');
  assert.deepStrictEqual(Object.keys(b).sort(), ['at', 'code', 'until'], '止めた印に認証情報・応答の本文は入れない');
  assert.ok(/lblock=active/.test(r.line), r.line);
  assert.ok(!Object.keys(r.st.exclude.atis).length && !Object.keys(r.st.backoff.notam).length, 'ログイン失敗は空港のせいにしない');
  for (let k = 0; k < 3; k++) {   // その後、何度（再起動）呼んでも 6 時間は SWIM に一切出ない（LIVE ポラーが2分ごとに呼ぶ想定）
    r = run(k === 1 ? 'atis' : 'atis,notam,aip', { login: 'ok' }, MANY);
    assert.strictEqual(r.calls.length, 0, `${mode}: 停止中は SWIM に何も送らない（${k}）\n` + r.calls.join('\n'));
  }
  r = run('profile', { login: 'ok' }, MANY);
  assert.strictEqual(r.calls.length, 0, '空港詳細も同じ');
  // 6時間たったら1回だけ試す（成功すれば印を消して取得を再開）
  expireBlock();
  r = run('atis', { login: 'ok' }, MANY);
  assert.deepStrictEqual(loginCalls(r), ['login-page', 'login-api', 'login-after'], '期限後は新規ログイン1回');
  assert.ok(r.calls.some((c) => c.startsWith('atis ')) && !fs.existsSync(blockFile), '成功したら印を消す');
  // 期限後にまた失敗したら、また6時間止まる
  if (mode === 'badpass') {
    noJar(); fs.writeFileSync(blockFile, JSON.stringify({ at: '2000-01-01T00:00:00Z', until: '2000-01-01T06:00:00Z', code: 'LOGIN_FAILED' }));
    r = run('atis', { login: 'badpass' }, MANY);
    assert.strictEqual(loginCalls(r).length, 2);
    assert.ok(Date.parse(JSON.parse(fs.readFileSync(blockFile, 'utf8')).until) > Date.now(), '再び6時間止まる');
    r = run('atis', { login: 'ok' }, MANY);
    assert.strictEqual(r.calls.length, 0);
  }
}
clearBlock(); putJar();
// 保存済みセッションが使える間は、ログインしないので止まらない
resetSvc(); r = run('atis', {}, MANY);
assert.ok(r.calls.some((c) => c.startsWith('atis ')) && loginCalls(r).length === 0);
// ② サービスが 401/403 → そのサービスだけ全体を6時間止める（空港ごとに再ログイン・再試行しない）
const BIG = 'RJTT,RJAA,RJFF,RJCC,RJGG,RJOO,RJBB,RJNK,RJSN,RJOA,RJOT,RJBE';
for (const code of [401, 403]) {
  resetSvc(); clearBlock(); putJar();
  r = run('atis,notam', { notamStatus: code }, BIG);
  const nc = r.calls.filter((c) => c.startsWith('notam ')).length;
  assert.ok(nc >= 1 && nc <= 4, `NOTAM ${code}: 同時リクエスト数の上限（4）を超えて送らない（${nc}件）\n` + r.calls.join('\n'));
  assert.strictEqual(loginCalls(r).length, 0, `NOTAM ${code}: 再ログインしない`);
  assert.strictEqual(r.calls.filter((c) => c.startsWith('OTHER')).length, 0);
  assert.ok(r.st.serviceBreaker && r.st.serviceBreaker.notam && !r.st.serviceBreaker.atis, 'NOTAM だけ止める');
  assert.strictEqual(Date.parse(r.st.serviceBreaker.notam.until) - Date.parse(r.st.serviceBreaker.notam.at), 6 * 3600 * 1000);
  assert.ok(r.calls.some((c) => c.startsWith('atis ')), 'ATIS は続ける');
  assert.strictEqual(Object.keys(r.st.backoff.notam).length, 0, '認証エラーは空港ごとの停止・除外に入れない');
  assert.ok(/sbrk=notam/.test(r.line), r.line);
  assert.ok(!fs.existsSync(jar), '認証エラーなら保存済みセッションを捨てる（次回は新規ログイン）');
  putJar();
  r = run('atis,notam', {}, BIG);   // 次回以降（6時間以内）は NOTAM に問い合わせない。空域も
  assert.strictEqual(r.calls.filter((c) => c.startsWith('notam ')).length, 0, 'NOTAM は6時間止まる');
  assert.ok(r.calls.some((c) => c.startsWith('atis ')));
  assert.ok(Object.keys(r.swim.notam.notesByIcao).length + Object.keys(r.swim.notam.fetchedAtByIcao).length >= BIG.split(',').length, '止めた空港にも前回分か日本語の一言が付く');
  const s1 = JSON.parse(fs.readFileSync(state, 'utf8')); s1.serviceBreaker.notam.until = '2000-01-01T00:00:00Z'; fs.writeFileSync(state, JSON.stringify(s1));
  r = run('notam', {}, BIG);   // 6時間後は再開
  assert.ok(r.calls.filter((c) => c.startsWith('notam ')).length >= BIG.split(',').length);
}
resetSvc(); putJar();
r = run('atis', { atisStatus: 403 }, BIG);
assert.strictEqual(r.calls.filter((c) => c.startsWith('atis ')).length, 1);
assert.strictEqual(loginCalls(r).length, 0);
assert.ok(r.st.serviceBreaker.atis && Object.keys(r.st.backoff.atis).length === 0 && Object.keys(r.st.exclude.atis).length === 0);
putJar(); r = run('atis', {}, BIG);
assert.strictEqual(r.calls.length, 0, 'ATIS は6時間止まる');
resetSvc(); putJar();
r = run('aip', { aipStatus: 403 }, BIG);
const ac = r.calls.filter((c) => c.startsWith('aip ')).length;
assert.ok(ac >= 1 && ac <= 4, `AIP 403: 同時リクエスト数の上限を超えない（${ac}件）\n` + r.calls.join('\n'));
assert.strictEqual(loginCalls(r).length, 0);
assert.ok(r.st.serviceBreaker.aip, 'AIP を止める');
putJar(); r = run('aip', {}, BIG);
assert.strictEqual(r.calls.length, 0, 'AIP は6時間止まる');
// 状態ファイル・止めた印に認証情報は出ない
assert.ok(!fs.readFileSync(state, 'utf8').includes('stub-pass') && !JSON.stringify(r).includes('SWIM_PASS'));
resetSvc(); clearBlock(); putJar();

// skipNote / split
const g = guard.load(path.join(td, 'none.json'));
assert.deepStrictEqual(Object.keys(g.exclude.profile).sort(), ['RJBH', 'RJNN', 'RJTD', 'RJTX', 'ROHF']);
assert.deepStrictEqual(guard.split(g, 'profile', ['RJTT', 'RJBH']).allowed, ['RJTT']);
fs.rmSync(td, { recursive: true, force: true });
console.log('test_swim_guard OK');
