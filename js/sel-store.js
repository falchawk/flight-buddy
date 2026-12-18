// 画面の「選択」の端末保存（localStorage）に 12 時間の保存期間を付ける小さな共通処理（v1.9.117、龍斗さん 12/13）。
// - 保存は { __fbSel: 1, v: 値, t: 保存した時刻(ms) } の形。t から 12 時間を過ぎたものは「保存なし」として扱い、各画面の普通の初期値に戻る。
// - 12 時間は「その選択を最後に変えた（保存した）とき」から数える。同じ値を書き直しただけでは t を更新しない
//   （WIND は画面を描くたびに保存するので、描いただけでは延びないようにする）。
// - 旧版の時刻なしの保存は、初めて読んだときに「いま保存した」とみなして t を付ける（そこから 12 時間で期限切れ）。
// - 対象は下の KEYS だけ。DUTY・SETTINGS の空港・パック・データなどは通さない（今までどおり）。
// - v1.9.123（龍斗さん 12/14）：表示テーマ（fb.theme）も対象に追加。期限切れなら AUTO に戻る。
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
    'fb.theme',        // 表示テーマ（自動/ライト/ダーク）
    'fb.briefingKind', // MANUALS「BRIEFING」の DEPARTURE/ARRIVAL（30 分）
  ]);
  // キーごとの保存期間。書いていないキーは 12 時間（MANUALS「BRIEFING」の DEPARTURE/ARRIVAL だけ 30 分）
  const KEY_TTL = { 'fb.briefingKind': 30 * 60000 };
  const ttlOf = (k) => KEY_TTL[k] || TTL;
  const ls = () => { try { return root.localStorage; } catch (e) { return null; } };
  const wrapped = (o) => o && typeof o === 'object' && !Array.isArray(o) && o.__fbSel === 1 && 'v' in o && typeof o.t === 'number';
  const parse = (raw) => { try { return JSON.parse(raw); } catch (e) { return raw; } };   // fb.manualSub など JSON でない文字列もある
  const put = (k, v, t) => { const s = ls(); if (s) s.setItem(k, JSON.stringify({ __fbSel: 1, v, t })); };
  const eq = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; } };
  const expired = (t, now, k) => !(now - t < ttlOf(k)) || t > now + 5 * 60000;   // 端末の時計が戻ったなどで未来の時刻になったものは期限切れ扱い

  // 保存された値を返す。無い・期限切れなら undefined
  function get(k, now = Date.now()) {
    const s = ls(); if (!s) return undefined;
    let raw; try { raw = s.getItem(k); } catch (e) { return undefined; }
    if (raw == null) return undefined;
    const o = parse(raw);
    if (wrapped(o)) {
      if (expired(o.t, now, k)) { drop(s, k, o); return undefined; }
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
        if (wrapped(o)) { if (!expired(o.t, now, k) && eq(o.v, v)) t = o.t; }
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
      if (wrapped(o) && expired(o.t, now, k)) { drop(s, k, o); n++; }
    }
    if (paExpired(now)) { paLoad(now); n++; }
    return n;
  }
  // ---- PA（fb.pa）は選択と入力した文章が1つの保存にまとまっているので、選択の部分だけに期限を付ける。
  // 選択：出発/到着の定刻・遅れ、遅れた理由、英語で言う理由、言語、時間帯、定刻到着の言い方（①/①'）、富士山の今/もう少し、速く飛ぶ文、入れる部分、場面、入力欄の開閉。
  // 入力：航空会社・副操縦士の名前・到着空港・巡航高度・上空・時刻・遅れ（分）・富士山までの分は残す。
  const PA_KEY = 'fb.pa', PA_T = 'fb.paSelT';
  const PA_SEL = ['dep', 'arr', 'depReason', 'arrReason', 'enReasonFrom', 'lang', 'scene', 'greet', 'arrStyle', 'fujiMode', 'fast', 'parts', 'open', 'wxIcao', 'wxGust'];
  const PA_TEXT = ['airline', 'fo', 'dest', 'alt', 'pos1', 'pos2', 'descIn1', 'descH1', 'descM1', 'descIn2', 'descH2', 'descM2', 'arrH', 'arrM', 'lateMin', 'fujiMin', 'wxDir', 'wxMph', 'wxC', 'wxShift'];
  const readJson = (k) => { const s = ls(); try { const r = s && s.getItem(k); return r == null ? undefined : JSON.parse(r); } catch (e) { return undefined; } };
  const selOf = (o) => { const r = {}; for (const k of PA_SEL) if (o && k in o) r[k] = o[k]; return r; };
  // 保存されている PA の状態を返す（期限切れなら選択だけ外して入力だけ残す）。保存が無ければ undefined
  function paLoad(now = Date.now()) {
    const s = ls(); if (!s) return undefined;
    const saved = readJson(PA_KEY);
    if (!saved || typeof saved !== 'object') return undefined;
    let t = Number(readJson(PA_T));
    if (!Number.isFinite(t) || t <= 0) { t = now; try { s.setItem(PA_T, JSON.stringify(t)); } catch (e) { /* */ } }   // 旧版の時刻なし → いまから 12 時間
    if (!expired(t, now)) return saved;
    const keep = {}; for (const k of PA_TEXT) if (k in saved) keep[k] = saved[k];
    try { s.setItem(PA_KEY, JSON.stringify(keep)); s.setItem(PA_T, JSON.stringify(now)); } catch (e) { /* */ }
    return keep;
  }
  // PA の状態を保存する。選択の部分が変わったときだけ時刻を更新する（文章を入力しただけでは延ばさない）
  function paSave(st, now = Date.now()) {
    const s = ls(); if (!s) return;
    try {
      const prev = readJson(PA_KEY);
      const t0 = Number(readJson(PA_T));
      let t = now;
      if (prev && typeof prev === 'object' && Number.isFinite(t0) && t0 > 0 && !expired(t0, now) && eq(selOf(prev), selOf(st))) t = t0;
      s.setItem(PA_KEY, JSON.stringify(st));
      s.setItem(PA_T, JSON.stringify(t));
    } catch (e) { /* 保存できない環境では今回だけ */ }
  }
  function paExpired(now = Date.now()) {
    const saved = readJson(PA_KEY); if (!saved || typeof saved !== 'object') return false;
    const t = Number(readJson(PA_T)); if (!Number.isFinite(t) || t <= 0) return false;
    return expired(t, now) && PA_SEL.some((k) => k in saved);
  }
  const has = (k) => KEYS.has(k);
  // 保存されている対象キーのうち、期限切れのものがあるか（アプリを開いたまま 12 時間たったときの確認用）
  function anyExpired(now = Date.now()) {
    const s = ls(); if (!s) return false;
    for (const k of KEYS) {
      let raw; try { raw = s.getItem(k); } catch (e) { continue; }
      if (raw == null) continue;
      const o = parse(raw);
      if (wrapped(o) && expired(o.t, now, k)) return true;
    }
    return false;
  }
  const api = { TTL, KEYS: [...KEYS], has, get, set, anyExpired, purgeExpired, paLoad, paSave, PA_SEL, PA_TEXT };
  root.FBSel = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
