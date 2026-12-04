#!/usr/bin/env node
// 自動 SYNC の再試行（js/sync-retry.js）：間隔・上限・連打防止・オフライン/非表示・手動の扱い
const assert = require('assert');
const { create } = require('../js/sync-retry.js');

function harness(results, extra = {}) {
  let t = 0, seq = 0; const timers = new Map(); const runs = [];
  const env = { online: true, visible: true };
  const h = create({
    run: async (o) => { runs.push({ at: t, o }); const r = results.shift() || 'ok'; return r; },
    delays: [3000, 10000, 60000], jitter: 0, minGap: 10000,
    now: () => t, random: () => 0.5,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: t + ms }); return id; },
    clearTimeout: (id) => timers.delete(id),
    isOnline: () => env.online, isVisible: () => env.visible, ...extra,
  });
  // 時間を進めて、期限の来たタイマーを順に実行
  async function advance(ms) {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); t = Math.max(t, due[1].at); due[1].fn();
      await new Promise((r) => setImmediate(r));
    }
    t = end;
  }
  const flush = () => new Promise((r) => setImmediate(r));
  return { h, runs, env, advance, flush, timers, now: () => t };
}

(async () => {
  // 1) 失敗 → 3秒・10秒・1分で再試行し、その後は止まる（連打しない）
  {
    const x = harness(['fail', 'fail', 'fail', 'fail']);
    await x.h.trigger('start');
    assert.strictEqual(x.runs.length, 1);
    await x.advance(2500); assert.strictEqual(x.runs.length, 1, '3秒前は走らない');
    await x.advance(800); await x.flush(); assert.strictEqual(x.runs.length, 2);
    await x.advance(10000); await x.flush(); assert.strictEqual(x.runs.length, 3);
    await x.advance(60000); await x.flush(); assert.strictEqual(x.runs.length, 4);
    await x.advance(3600000); await x.flush(); assert.strictEqual(x.runs.length, 4, '上限後は次のトリガーまで走らない');
    assert.strictEqual(x.timers.size, 0);
  }
  // 2) 途中で成功したら止まり、回数も戻る
  {
    const x = harness(['fail', 'ok', 'fail']);
    await x.h.trigger('start');
    await x.advance(3500); await x.flush();
    assert.strictEqual(x.runs.length, 2);
    await x.advance(600000); await x.flush(); assert.strictEqual(x.runs.length, 2, '成功後は再試行しない');
    assert.strictEqual(x.h._state().attempt, 0);
    await x.h.trigger('visible'); assert.strictEqual(x.runs.length, 3, '次のトリガーは通常どおり1回走る');
    await x.advance(3500); await x.flush(); assert.strictEqual(x.runs.length, 4, '失敗後の最初の再試行は 3 秒に戻る');
  }
  // 3) 10秒以内の重複トリガー（visible と online が同時に来る等）は1回にまとまる
  {
    const x = harness(['ok', 'ok', 'ok']);
    await x.h.trigger('visible'); await x.h.trigger('online'); await x.h.trigger('visible');
    assert.strictEqual(x.runs.length, 1);
    await x.advance(11000);
    await x.h.trigger('visible'); assert.strictEqual(x.runs.length, 2);
  }
  // 4) 実行中は重ねない
  {
    let release; const gate = new Promise((r) => { release = r; });
    const runs = [];
    const h = create({ run: async () => { runs.push(1); await gate; return 'ok'; }, minGap: 0, isOnline: () => true, isVisible: () => true });
    const p1 = h.trigger('start'); const p2 = h.trigger('manual');
    assert.strictEqual(await p2, 'busy'); release(); await p1;
    assert.strictEqual(runs.length, 1);
  }
  // 5) オフラインの失敗は再試行を予約しない／オンライン復帰のトリガーで再開
  {
    const x = harness(['fail', 'ok']);
    x.env.online = false;
    await x.h.trigger('start');
    assert.strictEqual(x.timers.size, 0);
    x.env.online = true; await x.advance(20000);
    await x.h.trigger('online'); assert.strictEqual(x.runs.length, 2);
  }
  // 6) 画面が隠れている間のタイマーは走らない。戻った時のトリガーが始め直す
  {
    const x = harness(['fail', 'ok']);
    await x.h.trigger('start');
    x.env.visible = false; await x.advance(20000); await x.flush();
    assert.strictEqual(x.runs.length, 1);
    x.env.visible = true; await x.h.trigger('visible'); assert.strictEqual(x.runs.length, 2);
  }
  // 7) 手動 SYNC は待たずに即実行し、予約済みの再試行を置き換える
  {
    const x = harness(['fail', 'ok']);
    await x.h.trigger('start');
    await x.advance(2000);
    await x.h.trigger('manual'); assert.strictEqual(x.runs.length, 2);
    await x.advance(600000); await x.flush(); assert.strictEqual(x.runs.length, 2);
  }
  // 8) 'skip'（別の取得が走っていた）は再試行を予約しない。noteFailure は未予約の時だけ予約
  {
    const x = harness(['skip']);
    await x.h.trigger('start'); assert.strictEqual(x.timers.size, 0);
    x.h.noteFailure(); assert.strictEqual(x.timers.size, 1);
    x.h.noteFailure(); assert.strictEqual(x.timers.size, 1, '二重に予約しない');
  }
  // 9) run が例外でも落ちず、失敗扱いで再試行
  {
    let n = 0;
    const x = harness([], { run: async () => { n++; if (n === 1) throw new Error('boom'); return 'ok'; } });
    await x.h.trigger('start'); assert.strictEqual(x.timers.size, 1);
  }
  // 10) ゆらぎ：±20% の範囲（3秒×1.2＝3.6秒）
  {
    const x = harness(['fail'], { jitter: 0.2, random: () => 1 });
    await x.h.trigger('start');
    const at = [...x.timers.values()][0].at; assert.strictEqual(at, 3600);
  }
  // 11) ゆらぎが大きくても、3秒の再試行は約2秒を下回らない
  {
    const x = harness(['fail'], { jitter: 1, random: () => 0 });
    await x.h.trigger('start');
    const at = [...x.timers.values()][0].at; assert.strictEqual(at, 2000);
  }
  // 12) 既定の ±20% では 3秒×0.8＝2.4秒（下限には達しない）
  {
    const x = harness(['fail'], { jitter: 0.2, random: () => 0 });
    await x.h.trigger('start');
    const at = [...x.timers.values()][0].at; assert.strictEqual(at, 2400);
  }
  console.log('OK test_sync_retry.js');
})().catch((e) => { console.error(e); process.exit(1); });
