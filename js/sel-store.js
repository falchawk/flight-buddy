// 画面の「選択」の端末保存（localStorage）に 12 時間の保存期間を付ける小さな共通処理（v1.9.117、龍斗さん 12/13）。
// - 保存は { __fbSel: 1, v: 値, t: 保存した時刻(ms) } の形。t から 12 時間を過ぎたものは「保存なし」として扱い、各画面の普通の初期値に戻る。
// - 12 時間は「その選択を最後に変えた（保存した）とき」から数える。同じ値を書き直しただけでは t を更新しない
//   （WIND は画面を描くたびに保存するので、描いただけでは延びないようにする）。
// - 旧版の時刻なしの保存は、初めて読んだときに「いま保存した」とみなして t を付ける（そこから 12 時間で期限切れ）。
// - 対象は下の KEYS だけ。DUTY・SETTINGS の空港・テーマ・パック・データなどは通さない（今までどおり）。
(function (root) {
  const TTL = 12 * 3600000;
  const KEYS = new Set([
    'fb.tab',          // 最後に開いていたタブ
    'fb.chartSel',     // WX のサブタブ・図・地域・高度などの選択（ナウキャスト等の地域を含む）
    'fb.altWin',       // ALT TREND の 1H/2H/3H
    'fb.notamMode',    // NOTAM の 空港別/空域/地上
    'fb.notamHours',   // NOTAM の期間
    'fb.areaHide',     // NOTAM 空域の種類のオン・オフ
    'fb.airportAp',    // AIRPORT タブで選んだ空港
    'fb.manualSub',    // MANUALS のサブタブ
    'fb.mapTiles',     // MAP の背景タイル オン/オフ
    'fb.tasSwapGroups',// TAS の ⇄ 左右入れ替え
    'fb.wind',         // WIND の選択（CEO/NEO・離陸/着陸・進入など）
  ]);
  const ls = () => { try { return root.localStorage; } catch (e) { return null; } };
  const wrapped = (o) => o && typeof o === 'object' && !Array.isArray(o) && o.__fbSel === 1 && 'v' in o && typeof o.t === 'number';
  const parse = (raw) => { try { return JSON.parse(raw); } catch (e) { return raw; } };   // fb.manualSub など JSON でない文字列もある
  const put = (k, v, t) => { const s = ls(); if (s) s.setItem(k, JSON.stringify({ __fbSel: 1, v, t })); };
  const eq = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; } };
  const expired = (t, now) => !(now - t < TTL) || t > now + 5 * 60000;   // 端末の時計が戻ったなどで未来の時刻になったものは期限切れ扱い

  // 保存された値を返す。無い・期限切れなら undefined
  function get(k, now = Date.now()) {
    const s = ls(); if (!s) return undefined;
    let raw; try { raw = s.getItem(k); } catch (e) { return undefined; }
    if (raw == null) return undefined;
    const o = parse(raw);
    if (wrapped(o)) {
      if (expired(o.t, now)) { drop(s, k, o); return undefined; }
      return o.v;
    }
    try { put(k, o, now); } catch (e) { /* 保存できなくても値は返す */ }   // 旧版の時刻なし → いまから 12 時間
    return o;
  }
  // 値を保存する。前の値と同じなら時刻を引き継ぐ（前の値が期限切れなら新しい保存として扱う）
  function set(k, v, now = Date.now()) {
    const s = ls(); if (!s) return;
    let t = now;
    try {
      const raw = s.getItem(k);
      if (raw != null) {
        const o = parse(raw);
        if (wrapped(o)) { if (!expired(o.t, now) && eq(o.v, v)) t = o.t; }
        else if (eq(o, v)) t = now;   // 時刻なしの同じ値：いまを起点にする
      }
      put(k, v, t);
    } catch (e) { /* 保存できない環境では今回だけ */ }
  }
  // 期限切れの保存を片付ける。WIND の手入力の風（入力したデータ）だけは期限の対象外なので、別のキーに残す
  function drop(s, k, o) {
    try {
      if (k === 'fb.wind' && o.v?.wind?.src === 'manual') s.setItem('fb.windManual', JSON.stringify(o.v.wind));
      s.removeItem(k);
    } catch (e) { /* */ }
  }
  // 期限切れの保存を片付けて、片付けた数を返す
  function purgeExpired(now = Date.now()) {
    const s = ls(); if (!s) return 0;
    let n = 0;
    for (const k of KEYS) {
      let raw; try { raw = s.getItem(k); } catch (e) { continue; }
      if (raw == null) continue;
      const o = parse(raw);
      if (wrapped(o) && expired(o.t, now)) { drop(s, k, o); n++; }
    }
    return n;
  }
  const has = (k) => KEYS.has(k);
  // 保存されている対象キーのうち、期限切れのものがあるか（アプリを開いたまま 12 時間たったときの確認用）
  function anyExpired(now = Date.now()) {
    const s = ls(); if (!s) return false;
    for (const k of KEYS) {
      let raw; try { raw = s.getItem(k); } catch (e) { continue; }
      if (raw == null) continue;
      const o = parse(raw);
      if (wrapped(o) && expired(o.t, now)) return true;
    }
    return false;
  }
  const api = { TTL, KEYS: [...KEYS], has, get, set, anyExpired, purgeExpired };
  root.FBSel = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
