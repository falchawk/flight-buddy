// 自動 SYNC の再試行と、画面が表示されてオンラインのあいだの定期確認。
// - 失敗したら少し待ってもう一度（3秒→10秒→1分、各±20%。3秒の回はゆらぎでも約2秒を下回らない）
// - 成功したあとも、表示中かつオンラインなら 10 分おきに目録だけ確認する（中身は変わっていれば取る。いままでどおり）
// - 起動・画面に戻った・オンラインに戻った時の「トリガー」は 10 秒以内の重複を束ねる（リクエストの連打を防ぐ）
// - 取得中は重ねて走らせない。オフライン中・画面が隠れている間は再試行も定期確認もしない（戻った時のトリガーで始め直す）
// - 再試行は失敗1回につき最大 3 回まで。成功すれば回数は 0 に戻る。手動 SYNC は待ち時間を飛ばして即実行し、10分の定期もやり直す
// run(opts) は 'ok' | 'fail' | 'skip'（別の取得が走っていて何もしなかった）を返す
(function (root) {
  const INTERVAL = 600000; // 10分
  function create(o) {
    const delays = o.delays || [3000, 10000, 60000];
    const minGap = o.minGap == null ? 10000 : o.minGap;
    const jitter = o.jitter == null ? 0.2 : o.jitter;
    const interval = o.interval == null ? INTERVAL : o.interval;
    const now = o.now || Date.now;
    const rnd = o.random || Math.random;
    const setT = o.setTimeout || setTimeout, clearT = o.clearTimeout || clearTimeout;
    const isOnline = o.isOnline || (() => true), isVisible = o.isVisible || (() => true);
    let timer = null, periodTimer = null, running = false, attempt = 0, lastStart = -Infinity;

    const clear = () => { if (timer) { clearT(timer); timer = null; } };
    const clearPeriod = () => { if (periodTimer) { clearT(periodTimer); periodTimer = null; } };
    function armPeriod() {
      clearPeriod();
      if (!interval) return;
      periodTimer = setT(() => {
        periodTimer = null;
        // 隠れている・オフラインの間は休止。戻った時の visible / online が始め直す
        if (!isOnline() || !isVisible()) return;
        fire('period');
      }, interval);
    }
    function schedule() {
      clear();
      if (attempt >= delays.length) return false;
      const base = delays[attempt++];
      // ±jitter しつつ、3秒の再試行が約2秒を下回らないよう、基準が2秒以上なら下限は2秒
      const d = Math.max(Math.min(base, 2000), Math.round(base * (1 + (rnd() * 2 - 1) * jitter)));
      timer = setT(() => { timer = null; fire('retry'); }, d);
      return true;
    }
    async function fire(reason, opts) {
      if (running) return 'busy';
      if ((reason === 'retry' || reason === 'period') && (!isOnline() || !isVisible())) return 'idle';
      if (reason === 'period' && now() - lastStart < minGap) return 'throttled'; // 直前の確認と束ねる
      running = true; lastStart = now();
      clearPeriod(); // 手動を含む確認の開始で 10 分タイマーをやり直す（完了後に armPeriod）
      let r;
      try { r = await o.run(opts || {}); } catch (e) { r = 'fail'; }
      running = false;
      if (r === 'ok') { attempt = 0; clear(); }
      else if (r === 'fail') { if (isOnline()) schedule(); else clear(); }
      armPeriod();
      return r;
    }
    return {
      // reason: 'start' | 'visible' | 'online' | 'manual' | 'period'
      trigger(reason, opts) {
        if (reason === 'manual') { clear(); attempt = 0; return fire('manual', opts); }
        if (running || now() - lastStart < minGap) return Promise.resolve('throttled');
        clear(); attempt = 0;
        return fire(reason, opts);
      },
      // 別経路（空港の追加取得など）で失敗した時に、待ち時間つきの再試行を予約する（すでに予約済み・実行中なら何もしない）
      noteFailure() { if (!timer && !running && isOnline()) schedule(); },
      cancel() { clear(); clearPeriod(); attempt = 0; },
      _state: () => ({ running, attempt, pending: !!timer, periodPending: !!periodTimer }),
    };
  }
  root.FBSyncRetry = { create, INTERVAL };
  if (typeof module !== 'undefined' && module.exports) module.exports = { create, INTERVAL };
})(typeof window !== 'undefined' ? window : globalThis);
