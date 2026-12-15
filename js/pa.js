// PA タブ（巡航のアナウンス）。日本語／英語の台本を、出発・到着の遅れの組み合わせで切り替える。
// 文面は龍斗さんと決めたもの。日本語の巡航 PA は 12/6 22:00「おけ！」の確定版、遅れの文は 12/4・12/6・12/8 に確定したもの。ここに無い文は足さない。
(function () {
  'use strict';

  const LS_KEY = 'fb.pa';
  const FUJI_M = 3776;
  const FT_M = 0.3048;

  // 遅れの理由（出発・到着で別々に選ぶ。「その他（自由入力）」は 12/8 に削除）
  const REASONS = [
    { id: 'acft', jp: '使用機到着遅れ', en: 'the late arrival of our aircraft' },
    { id: 'depcong', jp: '出発空港の混雑', en: 'congestion at our departure airport' },
    { id: 'arrcong', jp: '到着空港の混雑', en: 'congestion at our arrival airport' },
    { id: 'head', jp: '上空の強い向かい風', en: 'strong headwinds' },
    { id: 'detour', jp: '悪天候を避けるための迂回', en: 'a weather detour' },
    { id: 'deice', jp: '機体の除氷作業', en: 'deicing' },
    { id: 'atc', jp: '航空管制上の理由', en: 'an air traffic control hold' },
    { id: 'board', jp: 'ご搭乗に時間を要したこと', en: 'a longer-than-expected boarding process' },
  ];
  // v1.9.127 出発側・到着側で選べる理由を分ける（12/15 00:58「おけ！」＝12/14 の 7「分けます」）。並びは決めた順
  const DEP_IDS = ['acft', 'depcong', 'arrcong', 'deice', 'atc', 'board'];
  const ARR_IDS = ['arrcong', 'head', 'detour', 'atc'];
  // 出発側の「到着空港の混雑」は選ぶときだけ補足を添える（台本の文は「到着空港の混雑」のまま）
  const DEP_NOTE = { arrcong: '（到着地の混雑で地上で待つとき）' };
  const BAD_WX_REASONS = new Set(['head', 'detour']); // 英語の「Weather looks good…」の文を外す理由

  const DEFAULTS = {
    dep: 'ontime', arr: 'ontime', depReason: '', arrReason: '', enReasonFrom: 'dep', lang: 'jp', scene: 'cruise',
    greet: 'afternoon', airline: 'スターフライヤー', fo: '', dest: '', alt: '', pos1: '', pos2: '',
    descIn1: '', descH1: '', descM1: '', descIn2: '', descH2: '', descM2: '',
    arrH: '', arrM: '', lateMin: '',
    arrStyle: 'normal', fujiMode: 'now', fujiMin: '',
    fast: true,
    // 英語の目的地の天気（v1.9.127）：空港を選ぶと METAR から自動、選ばないときは手入力
    wxIcao: '', wxDir: '', wxMph: '', wxC: '', wxGust: 'no', wxShift: '',
    parts: { greeting: true, altitude: true, position: true, wx: true, destwx: false, descent: true, scenery: true, arrival: true, closing: true },
    open: { input: false, parts: false },
  };

  let st = load();

  function load() {
    let saved = {};
    try { const v = window.FBSel?.paLoad ? window.FBSel.paLoad() : JSON.parse(localStorage.getItem(LS_KEY) || '{}'); saved = v || {}; } catch (e) { saved = {}; }
    const s = Object.assign({}, DEFAULTS, saved);
    delete s.season;   // v1.9.126：季節のひとこと（12/6 に消すと決定）を削除。旧保存の値も捨てる
    s.parts = Object.assign({}, DEFAULTS.parts, saved.parts || {});
    s.open = Object.assign({}, DEFAULTS.open, saved.open || {});
    // v1.9.127 理由を出発側・到着側で分けたので、その側で選べなくなった保存済みの理由は捨てる（空に戻す）
    if (!DEP_IDS.includes(s.depReason)) s.depReason = '';
    if (!ARR_IDS.includes(s.arrReason)) s.arrReason = '';
    return s;
  }
  // v1.9.123 選択の部分は 12 時間で期限切れ（入力した文章は残す）。js/sel-store.js
  function save() { try { if (window.FBSel?.paSave) window.FBSel.paSave(st); else localStorage.setItem(LS_KEY, JSON.stringify(st)); } catch (e) { /* ignore */ } }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reasonById = (id) => REASONS.find((r) => r.id === id) || null;

  // 空欄は 〔◯◯〕 のまま表示
  function blank(v, ph) {
    const t = String(v == null ? '' : v).trim();
    if (t) return `<span class="pa-fill">${esc(t)}</span>`;
    return `<span class="pa-ph">${esc(ph || '〔◯◯〕')}</span>`;
  }

  // 高度：m は 100m 単位に四捨五入。富士山（3,776m）の何個分かは 0.5 単位
  function altInfo(ftStr) {
    const ft = parseFloat(String(ftStr || '').replace(/[,，]/g, ''));
    if (!isFinite(ft) || ft <= 0) return null;
    const m = Math.round((ft * FT_M) / 100) * 100;
    const halves = Math.round((m / FUJI_M) * 2);
    let fuji;
    if (halves % 2 === 0) fuji = `${halves / 2}つ分ほど`;
    else if (halves === 1) fuji = '半分ほど';
    else fuji = `${Math.floor(halves / 2)}つ半ほど`;
    return { ft: Math.round(ft).toLocaleString('en-US'), m: m.toLocaleString('en-US'), fuji };
  }

  // 組み合わせ：1 = 定刻出発・定刻到着、2 = 定刻出発・到着遅れ、3 = 出発遅れ・定刻到着、4 = 出発遅れ・到着遅れ
  function combo() {
    const d = st.dep === 'delayed', a = st.arr === 'delayed';
    if (!d && !a) return 1;
    if (!d && a) return 2;
    if (d && !a) return 3;
    return 4;
  }
  // 英語で言う理由（1つだけ）
  function enReasonId() {
    const c = combo();
    if (c === 2) return st.arrReason;
    if (c === 3) return st.depReason;
    if (c === 4) {
      if (st.depReason && st.arrReason && st.depReason !== st.arrReason) return st.enReasonFrom === 'arr' ? st.arrReason : st.depReason;
      return st.depReason || st.arrReason;
    }
    return '';
  }

  const GREET_JP = { morning: 'おはようございます', afternoon: 'こんにちは', evening: 'こんばんわ' };
  const GREET_EN = { morning: 'morning', afternoon: 'afternoon', evening: 'evening' };

  function hm(h, m) {
    return `${blank(h, '〔◯〕')}<span class="pa-fix">時</span>${blank(m, '〔◯〕')}<span class="pa-fix">分</span>`;
  }

  // ---------------- 英語：目的地の天気（v1.9.127。12/15 00:56「4. それでお願いします！」）
  // 空港を選ぶと、その空港の最新 METAR（なければ ATIS）から風向・風速・ガスト・気温を自動で入れる。TAF で2時間以内に風向が大きく変わるなら変化の文も足す。
  let ctxFn = null;
  function setup(fn) { ctxFn = fn; }
  const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  const compass = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
  const MPH = 1.15; // kt → mph（12/8 に決めた換算。四捨五入）
  const SHIFT_DEG = 135; // 「クルッと反対方向に回る」とみなす風向の差（仮の基準）
  function parseWindTxt(raw) {
    const m = String(raw || '').match(/\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)\b/);
    if (!m) return null;
    const k = m[4] === 'MPS' ? 1.94384 : 1;
    return { dir: m[1] === 'VRB' ? null : parseInt(m[1], 10), kt: Math.round(parseInt(m[2], 10) * k), gust: m[3] != null };
  }
  function parseTempTxt(raw) {
    const m = String(raw || '').match(/\s(M?\d{2})\/(?:M?\d{2})?(?=\s|$)/);
    if (!m) return null;
    return (m[1][0] === 'M' ? -1 : 1) * parseInt(m[1].replace('M', ''), 10);
  }
  // TAF：いまから2時間以内に始まる BECMG／TEMPO／FM の風向が、いまの風向と 135° 以上違うとき、その方角（英語）を返す
  function tafShift(raw, curDir, now) {
    if (!raw || curDir == null) return null;
    const txt = String(raw).replace(/\s+/g, ' ');
    const d0 = new Date(now);
    const at = (dd, hh, mm) => {
      let best = null;
      for (let dm = -1; dm <= 1; dm++) {
        const t = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + dm, dd, hh, mm || 0);
        if (best == null || Math.abs(t - now) < Math.abs(best - now)) best = t;
      }
      return best;
    };
    const re = /(PROB\d{2} )?(?:(BECMG|TEMPO) (\d{2})(\d{2})\/(\d{2})(\d{2})|FM(\d{2})(\d{2})(\d{2}))((?: (?!PROB\d{2}|BECMG|TEMPO|FM\d{6})[^ ]+)*)/g;
    let m;
    const found = [];
    while ((m = re.exec(txt))) {
      if (m[1]) continue; // PROB30/40 は「予報」として言い切れないので見ない
      const start = m[2] ? at(+m[3], +m[4]) : at(+m[7], +m[8], +m[9]);
      const end = m[2] ? at(+m[5], +m[6]) : Infinity;
      if (start > now + 2 * 3600e3 || end <= now) continue;
      const w = parseWindTxt(m[10]);
      if (!w || w.dir == null) continue;
      const diff = Math.abs(((w.dir - curDir + 540) % 360) - 180);
      if (diff >= SHIFT_DEG) found.push({ start, dir: w.dir });
    }
    found.sort((a, b) => a.start - b.start);
    return found.length ? compass(found[0].dir) : null;
  }
  function airportList() { try { return (ctxFn && ctxFn()) || []; } catch (e) { return []; } }
  // 選んだ空港から自動で取れる値。空港を選んでいなければ null
  function destWxAuto(now) {
    if (!st.wxIcao) return null;
    const ap = airportList().find((a) => a.icao === st.wxIcao);
    if (!ap) return { icao: st.wxIcao, none: true };
    const mRaw = ap.metar && ap.metar.raw || '', aTxt = ap.atis && ap.atis.text || '';
    let src = 'METAR', w = parseWindTxt(mRaw);
    if (!w && aTxt) { w = parseWindTxt(aTxt); if (w) src = 'ATIS'; }
    let c = parseTempTxt(mRaw);
    if (c == null && aTxt) c = parseTempTxt(aTxt);
    const shift = w ? tafShift(ap.taf && ap.taf.raw, w.dir, now == null ? Date.now() : now) : null;
    return { icao: ap.icao, none: !w, src, dir: w && w.dir != null ? compass(w.dir) : '', deg: w ? w.dir : null, kt: w ? w.kt : null, mph: w ? String(Math.round(w.kt * MPH)) : '', gust: !!(w && w.gust), c, shift: shift || '' };
  }
  function destWxValues(now) {
    const a = destWxAuto(now);
    if (a) return { dir: a.dir, mph: a.mph, c: a.c, gust: a.gust, shift: a.shift, auto: a };
    const cv = parseFloat(String(st.wxC).replace('−', '-'));
    return { dir: st.wxDir, mph: st.wxMph, c: isFinite(cv) ? cv : null, gust: st.wxGust === 'yes', shift: st.wxShift, auto: null };
  }
  // マイナスは「minus ◯」と読む
  const spoken = (n) => (n < 0 ? 'minus ' + Math.abs(n) : String(n));
  function destWxHtml() {
    const v = destWxValues();
    const f = v.c == null ? null : Math.round(v.c * 9 / 5 + 32);
    const num = (n) => (n == null ? blank('') : blank(spoken(n)));
    let h = `The weather in ${blank(st.dest)} right now ${v.gust ? 'is a little bit gusty, with' : 'has'} winds coming from the ${blank(v.dir, '〔west〕')} at ${blank(v.mph)} miles per hour and a few clouds. The temperature is ${num(v.c)} degrees Celsius, or about ${num(f)} degrees Fahrenheit.`;
    if (v.shift) h += ` The wind's expected to shift around to the ${blank(v.shift, '〔east〕')} by the time we get there.`;
    return h;
  }
  // 自動で入れた値の説明（空欄の入力に出す）
  function destWxInfo() {
    const a = destWxAuto();
    if (!a) return '';
    if (a.none) return a.icao + '：この端末にデータがありません（手入力に切り替えるときは空港を「手入力」にしてください）';
    const gust = a.gust ? 'ガストあり' : 'ガストなし';
    return `${a.src}：風 ${a.deg == null ? '不定' : String(a.deg).padStart(3, '0') + '°'} ${a.kt}kt（約 ${a.mph} mph）・${a.c == null ? '気温なし' : '気温 ' + a.c + '℃'}・${gust}・TAF 2時間以内の風向変化：${a.shift ? '→ ' + a.shift : 'なし'}`;
  }

  // ---------------- 日本語
  function jpParts() {
    const c = combo();
    const P = [];
    P.push({ id: 'greeting', label: '挨拶', html:
      `ご搭乗の皆さま、${blank(GREET_JP[st.greet] || 'こんにちは')}。本日は${blank(st.airline)}にご搭乗いただきまして、誠にありがとうございます。当便副操縦士の${blank(st.fo)}と申します。機長に代わりまして、操縦室よりご案内ご挨拶申し上げます。` });

    const ai = altInfo(st.alt);
    P.push({ id: 'altitude', label: '高度', html:
      `当機はただいま、巡航高度${ai ? `<span class="pa-fill">${ai.ft}</span>` : '<span class="pa-ph">〔◯◯〕</span>'}フィート、メートルに換算いたしまして約${ai ? `<span class="pa-fill">${ai.m}</span>` : '<span class="pa-ph">〔◯◯〕</span>'}メートル、富士山${ai ? `<span class="pa-fill">${esc(ai.fuji)}</span>` : '<span class="pa-ph">〔◯つ分ほど〕</span>'}の高さを順調に飛行しております。` });

    P.push({ id: 'position', label: '現在位置', html:
      `先ほど${blank(st.pos1)}の上空を抜けまして、まもなく${blank(st.pos2)}の上空に差し掛かるところでございます。` });

    // v1.9.127 F8（12/15 00:58「おけ！」）：到着の理由が向かい風・迂回のときは、天候が良い前提の文（と「しかしながら、」）を外す
    const jpBadWx = (c === 2 || c === 4) && BAD_WX_REASONS.has(st.arrReason);
    P.push({ id: 'wx', label: '天候・シートベルト', html:
      `${jpBadWx ? '' : 'この先は天候に恵まれ、おおむね安定した飛行が続く見込みでございます。しかしながら、'}予期せぬ揺れが突然発生することもございます。席にお座りの際は、シートベルトサインが消えておりましても、シートベルトを腰の低い位置で、緩みやねじれのないよう、しっかりとお締めいただきますよう重ねてお願い申し上げます。また、万が一大きく揺れましても、飛行の安全性には全く影響ございませんので、どうぞご安心ください。` });

    P.push({ id: 'descent', label: '降下・シートベルトサイン点灯の予定', html:
      `この飛行機は、今から約${blank(st.descIn1, '〔◯〕')}<span class="pa-fix">分後</span>の${hm(st.descH1, st.descM1)}頃になりますと、${blank(st.dest)}空港へ向けて徐々に高度を下げて参ります。その後、今から約${blank(st.descIn2, '〔◯〕')}<span class="pa-fix">分後</span>の${hm(st.descH2, st.descM2)}頃になりますと、着陸に備えまして再度シートベルトサインを点灯させていただく予定でございます。なお、このお時間はあくまで目安でございます。空港周辺の状況によりましては早めに点灯することもございますので、化粧室をご利用予定のお客様はどうぞお早めにご利用ください。` });

    P.push({ id: 'scenery', label: '景色', html:
      st.fujiMode === 'soon'
        ? `もうあと約${blank(st.fujiMin, '〔◯〕')}<span class="pa-fix">分</span>ほどいたしますと、皆さまの<span class="pa-ph">〔右手／左手〕</span>に冠雪した富士山が見えて参ります。空から眺める富士山を、ぜひお楽しみください。`
        : `現在、皆さまの<span class="pa-ph">〔右手／左手〕</span>には冠雪した富士山がご覧いただけます。空から眺める富士山を、ぜひお楽しみください。` });

    const dest = `${blank(st.dest)}<span class="pa-fix">空港</span>`;
    const arrT = `${hm(st.arrH, st.arrM)}<span class="pa-fix">頃</span>`;
    const depR = reasonById(st.depReason), arrR = reasonById(st.arrReason);
    const depRJ = depR ? `<span class="pa-fill">${esc(depR.jp)}</span>` : '<span class="pa-ph">〔出発が遅れた理由〕</span>';
    const arrRJ = arrR ? `<span class="pa-fill">${esc(arrR.jp)}</span>` : '<span class="pa-ph">〔到着が遅れる理由〕</span>';
    let arr = '';
    if (c === 1) {
      arr = st.arrStyle === 'near'
        ? `また、皆さまの${dest}へのご案内予定ですが、現在のところ、定刻の${arrT}の着陸を予定しております。`
        : `また、皆さまの${dest}へのご案内予定ですが、現在のところ${arrT}の着陸を予定しており、定刻にて駐機場へご案内できる見込みでございます。`;
    } else if (c === 2) {
      arr = `また、皆さまの${dest}へのご案内予定ですが、本日は${arrRJ}により、現在のところ定刻より約${blank(st.lateMin, '〔◯〕')}<span class="pa-fix">分</span>遅れの、${arrT}の到着を予定しております。お急ぎのところ、皆さまにはご不便、ご迷惑をおかけいたしますことをお詫び申し上げます。`;
    } else if (c === 3) {
      arr = `本日は${depRJ}により出発が遅れましたことを、お詫び申し上げます。`
        + (st.fast
          ? `当機は少しでも速く飛ぶことのできる高度を選定し、安全の範囲内で最大限の速度にて飛行を続けております。その結果、空港周辺の混雑状況にもよりますが、現在のところ${dest}へは${arrT}の到着を予定しており、定刻どおり駐機場へご案内できる見込みでございます。`
          : `しかしながら、現在のところ${dest}へは${arrT}の到着を予定しており、空港周辺の混雑状況にもよりますが、定刻どおり駐機場へご案内できる見込みでございます。`);
    } else {
      // v1.9.121 日本語④：12/8 に確定した文（v1.9.108 では 12/1 の原文を入れてしまっていた）
      arr = `本日は${depRJ}により出発が遅れましたことを、お詫び申し上げます。`
        + (st.fast ? `当機は少しでも速く飛ぶことのできる高度を選定し、安全の範囲内で最大限の速度にて飛行を続けておりますが、` : '')
        + `${arrRJ}により、現在のところ${dest}への到着は${arrT}を予定しております。お急ぎのところ、皆さまにはご不便、ご迷惑をおかけいたしますことを、重ねてお詫び申し上げます。`;
    }
    P.push({ id: 'arrival', label: '到着予定', html: arr });

    let close = `それでは到着までどうぞごゆっくりお過ごしください。\n重ねまして本日は${blank(st.airline)}をご利用いただきまして、誠にありがとうございます。`;
    close += `\n\n失礼いたします。`;
    P.push({ id: 'closing', label: '結び', html: close });
    return P;
  }

  // ---------------- 英語
  function enParts() {
    const c = combo();
    const P = [];
    P.push({ id: 'greeting', label: 'Greeting', html:
      `Good ${blank(GREET_EN[st.greet] || 'afternoon', '〔morning/afternoon/evening〕')}, folks. This is your First Officer, ${blank(st.fo)}, speaking from the flight deck. Thank you for joining us today on our flight to ${blank(st.dest)}.` });

    const ai = altInfo(st.alt);
    P.push({ id: 'altitude', label: 'Altitude', html:
      `We've reached our cruising altitude of ${ai ? `<span class="pa-fill">${ai.ft}</span>` : '<span class="pa-ph">〔◯◯〕</span>'}ft.` });

    const rid = enReasonId();
    const dropWxSentence = (c === 2 || c === 3 || c === 4) && BAD_WX_REASONS.has(rid);
    const lateArr = c === 2 || c === 4;
    let wx = '';
    // v1.9.131 英語①'（12/15 12:08「A」）：①'のときだけ「, and we're expected to land right on schedule」を外す
    const enNear = c === 1 && st.arrStyle === 'near';
    if (!dropWxSentence) wx += (lateArr || enNear) ? `Weather looks good for most of the route.` : `Weather looks good for most of the route, and we're expected to land right on schedule.`;
    wx += `${wx ? ' ' : ''}We might have a couple of bumps along the way, so please keep your seat belt fastened anytime you're seated.`;
    P.push({ id: 'wx', label: 'Weather & seat belt', html: wx });
    // v1.9.127 目的地の天気（12/15 00:56「4. それでお願いします！」）。初期はオフ
    P.push({ id: 'destwx', label: 'Destination weather', html: destWxHtml() });

    const r = reasonById(rid);
    const rE = r ? `<span class="pa-fill">${esc(r.en)}</span>` : '<span class="pa-ph">〔理由〕</span>';
    const dest = blank(st.dest);
    const t = `${blank(st.arrH, '〔◯〕')}<span class="pa-fix">:</span>${blank(st.arrM, '〔◯〕')}`;
    const closer = ` Sorry for the delay, and thanks for your patience.`;
    let arr = '';
    if (c === 1) {
      // v1.9.131 英語①'（12/15 01:16「英語の①'は提案してくれた文でいいよ！」）。①は今までどおり何も出さない
      arr = enNear ? `As for our arrival into ${dest}, we're looking at landing right around our scheduled time.` : '';
    } else if (c === 2) {
      arr = `As for our arrival into ${dest}, due to ${rE}, we're running about ${blank(st.lateMin, '〔◯〕')} minutes behind schedule, and we're now looking at getting in around ${t}.${closer}`;
    } else if (c === 3) {
      arr = `We got off to a late start today because of ${rE}, but depending on traffic around the airport, we're looking at landing in ${dest} around ${t}, and we should still have you at the gate on schedule.`;
    } else {
      arr = `We got off to a late start today because of ${rE}, and as of right now, we're looking at getting into ${dest} around ${t}.${closer}`;
    }
    if (arr) P.push({ id: 'arrival', label: 'Arrival', html: arr });

    P.push({ id: 'closing', label: 'Closing', html:
      `For now, I'll leave you in the excellent hands of our cabin crew. Once again, thank you for joining us, and enjoy our hospitality. Welcome on board.` });
    return P;
  }

  function parts() { return st.lang === 'en' ? enParts() : jpParts(); }
  // 入れる部分だけを並べる。つなぎ言葉の自動調整（12/4 t326u）：先頭に来た部品が「また、」で始まるときは「また、」を外す
  function shownParts() {
    const L = parts().filter((p) => st.parts[p.id] !== false).map((p) => Object.assign({}, p));
    if (L.length && L[0].html.startsWith('また、')) L[0].html = L[0].html.slice('また、'.length);
    return L;
  }

  function plainText() {
    const box = document.createElement('div');
    return shownParts().map((p) => {
      box.innerHTML = p.html.replace(/<br\s*\/?>/g, '\n');
      return box.textContent;
    }).join('\n\n');
  }

  // ---------------- 画面
  function seg(name, value, opts) {
    return `<div class="chips-sub pa-seg" data-seg="${name}">${opts.map((o) => `<button type="button" class="chip${o[0] === value ? ' active' : ''}" data-v="${o[0]}">${esc(o[1])}</button>`).join('')}</div>`;
  }

  function reasonSelect(name, value, label, ids, notes) {
    notes = notes || {};
    return `<label class="pa-field"><span>${esc(label)}</span><select data-k="${name}"><option value="">（選ぶ）</option>${ids.map((id) => { const r = reasonById(id); return `<option value="${r.id}"${r.id === value ? ' selected' : ''}>${esc(r.jp + (notes[id] || ''))}</option>`; }).join('')}</select></label>`;
  }
  function textField(k, label, ph, mode) {
    return `<label class="pa-field"><span>${esc(label)}</span><input type="text" data-k="${k}" value="${esc(st[k])}" placeholder="${esc(ph || '')}"${mode ? ` inputmode="${mode}"` : ''} autocomplete="off" /></label>`;
  }

  // 英語の目的地の天気の入力（「入れる部分」で Destination weather がオンのときだけ）
  function destWxFields() {
    if (st.lang !== 'en' || st.parts.destwx === false) return '';
    const aps = airportList();
    const sel = `<label class="pa-field"><span>目的地の天気（空港）</span><select data-k="wxIcao"><option value="">手入力</option>${aps.map((a) => `<option value="${esc(a.icao)}"${a.icao === st.wxIcao ? ' selected' : ''}>${esc(a.label || a.icao)}</option>`).join('')}${st.wxIcao && !aps.some((a) => a.icao === st.wxIcao) ? `<option value="${esc(st.wxIcao)}" selected>${esc(st.wxIcao)}</option>` : ''}</select></label>`;
    if (st.wxIcao) return sel + `<div class="pa-combo pa-wxauto">${esc(destWxInfo())}</div>`;
    return sel + textField('wxDir', 'Wind from (e.g. west)', 'west') + textField('wxMph', 'Wind speed (mph)', '', 'numeric') + textField('wxC', 'Temperature (℃)', '', 'numeric')
      + `<div class="pa-row"><span class="pa-lab">Gusty</span>${seg('wxGust', st.wxGust, [['no', 'なし'], ['yes', 'あり']])}</div>`
      + textField('wxShift', 'Wind shift to (e.g. east)', 'なければ空欄');
  }

  function render(root) {
    const c = combo();
    const depD = st.dep === 'delayed', arrD = st.arr === 'delayed';
    const bothDiff = c === 4 && st.depReason && st.arrReason && st.depReason !== st.arrReason;
    const P = parts();
    const comboLabel = { 1: (st.arrStyle === 'near') ? "①' 定刻出発・着陸がほぼ定刻" : '① 定刻出発・定刻到着', 2: '② 定刻出発・到着遅れ', 3: '③ 出発遅れ・定刻到着', 4: '④ 出発遅れ・到着遅れ' }[c];

    let controls = `<div class="card pa-ctrl">
      <div class="pa-row"><span class="pa-lab">出発</span>${seg('dep', st.dep, [['ontime', '定刻'], ['delayed', '遅れ']])}</div>
      <div class="pa-row"><span class="pa-lab">到着</span>${seg('arr', st.arr, [['ontime', '定刻'], ['delayed', '遅れ']])}</div>`;
    if (depD) controls += reasonSelect('depReason', st.depReason, '出発が遅れた理由', DEP_IDS, DEP_NOTE);
    if (arrD) controls += reasonSelect('arrReason', st.arrReason, '到着が遅れる理由', ARR_IDS);
    if (bothDiff && st.lang === 'en') {
      controls += `<div class="pa-row"><span class="pa-lab">英語で言う理由</span>${seg('enReasonFrom', st.enReasonFrom, [['dep', '出発側'], ['arr', '到着側']])}</div>`;
    }
    if (c === 1) {
      controls += `<div class="pa-row"><span class="pa-lab">言い方</span>${seg('arrStyle', st.arrStyle, [['normal', '定刻にて駐機場へ'], ['near', '着陸がほぼ定刻']])}</div>`;
    }
    controls += `<div class="pa-row"><span class="pa-lab">言語</span>${seg('lang', st.lang, [['jp', '日本語'], ['en', 'English']])}</div>
      <div class="pa-combo">${esc(comboLabel)}</div>
    </div>`;

    const scenes = `<div class="pa-scenes">
      <details class="card pa-scene" open>
        <summary>巡航のアナウンス</summary>
        <div class="pa-script" lang="${st.lang === 'en' ? 'en' : 'ja'}">${shownParts().map((p) => `<p class="pa-part" data-part="${p.id}">${p.html.replace(/\n/g, '<br>')}</p>`).join('')}</div>
        <div class="pa-actions"><button type="button" class="btn" data-act="copy">コピー</button><button type="button" class="btn" data-act="reset">リセット</button><span class="pa-copied" hidden>コピーしました</span></div>
      </details>
    </div>`;

    const inputs = `<details class="card pa-inputs"${st.open.input ? ' open' : ''} data-det="input"><summary>空欄の入力</summary>
      <div class="pa-fields">
        <div class="pa-row"><span class="pa-lab">時間帯</span>${seg('greet', st.greet, [['morning', st.lang === 'en' ? 'morning' : 'おはようございます'], ['afternoon', st.lang === 'en' ? 'afternoon' : 'こんにちは'], ['evening', st.lang === 'en' ? 'evening' : 'こんばんわ']])}</div>
        ${st.lang === 'jp' ? textField('airline', '航空会社', 'スターフライヤー') : ''}
        ${textField('fo', st.lang === 'en' ? 'First Officer' : '副操縦士の名前')}
        ${textField('dest', st.lang === 'en' ? 'Destination' : '到着空港')}
        ${textField('alt', st.lang === 'en' ? 'Cruising altitude (ft)' : '巡航高度（ft）', '39000', 'numeric')}
        ${st.lang === 'jp' ? textField('pos1', '先ほど抜けた上空') + textField('pos2', 'まもなく差し掛かる上空') : ''}
        ${st.lang === 'jp' ? `<div class="pa-row pa-times"><span class="pa-lab">降下開始</span><span class="pa-grp">${textField('descIn1', '今から（分後）', '', 'numeric')}</span><span class="pa-grp">${textField('descH1', '時', '', 'numeric')}${textField('descM1', '分', '', 'numeric')}</span></div>
        <div class="pa-row pa-times"><span class="pa-lab">サイン点灯</span><span class="pa-grp">${textField('descIn2', '今から（分後）', '', 'numeric')}</span><span class="pa-grp">${textField('descH2', '時', '', 'numeric')}${textField('descM2', '分', '', 'numeric')}</span></div>` : ''}
        ${st.lang === 'jp' ? `<div class="pa-row"><span class="pa-lab">富士山</span>${seg('fujiMode', st.fujiMode, [['now', '今見える'], ['soon', 'もう少しで見える']])}</div>` : ''}
        ${st.lang === 'jp' && st.fujiMode === 'soon' ? textField('fujiMin', 'もうあと約（分）', '', 'numeric') : ''}
        <div class="pa-row pa-times"><span class="pa-lab">到着予定</span>${textField('arrH', '時', '', 'numeric')}${textField('arrM', '分', '', 'numeric')}</div>
        ${destWxFields()}
        ${c === 2 ? textField('lateMin', st.lang === 'en' ? 'Minutes behind' : '遅れ（分）', '', 'numeric') : ''}
      </div>
    </details>`;

    const toggles = `<details class="card pa-toggles"${st.open.parts ? ' open' : ''} data-det="parts"><summary>入れる部分</summary>
      <div class="pa-checks">${P.map((p) => `<label class="pa-check"><input type="checkbox" data-part-toggle="${p.id}"${st.parts[p.id] !== false ? ' checked' : ''} /> ${esc(p.label)}</label>`).join('')}
      ${st.lang === 'jp' && (c === 3 || c === 4) ? `<label class="pa-check"><input type="checkbox" data-k-check="fast"${st.fast ? ' checked' : ''} /> 速く飛ぶ文</label>` : ''}
      </div>
    </details>`;

    root.innerHTML = `<h2>PA</h2>${controls}${scenes}${inputs}${toggles}`;
  }

  function bind(root) {
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-seg] .chip');
      if (b) {
        const name = b.closest('[data-seg]').dataset.seg;
        st[name] = b.dataset.v;
        save(); render(root); return;
      }
      const act = e.target.closest('[data-act]');
      if (!act) return;
      if (act.dataset.act === 'copy') {
        const txt = plainText();
        const done = () => { const m = root.querySelector('.pa-copied'); if (m) { m.hidden = false; setTimeout(() => { m.hidden = true; }, 1500); } };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, () => fallbackCopy(txt, done));
        else fallbackCopy(txt, done);
      } else if (act.dataset.act === 'reset') {
        const keep = { lang: st.lang, open: st.open };
        st = Object.assign({}, DEFAULTS, keep, { parts: Object.assign({}, DEFAULTS.parts) });
        save(); render(root);
      }
    });
    root.addEventListener('input', (e) => {
      const el = e.target;
      if (el.matches('input[type=text][data-k], select[data-k]')) {
        st[el.dataset.k] = el.value;
        save();
        // 入力中は台本だけ描き直す（入力欄のフォーカスを保つ）
        refreshScript(root);
      }
    });
    root.addEventListener('change', (e) => {
      const el = e.target;
      if (el.matches('select[data-k]')) { st[el.dataset.k] = el.value; save(); render(root); return; }
      if (el.matches('[data-part-toggle]')) { st.parts[el.dataset.partToggle] = el.checked; save(); if (el.dataset.partToggle === 'destwx') render(root); else refreshScript(root); return; }
      if (el.matches('[data-k-check]')) { st[el.dataset.kCheck] = el.checked; save(); refreshScript(root); }
    });
    root.addEventListener('toggle', (e) => {
      const d = e.target;
      if (d.matches && d.matches('details[data-det]')) { st.open[d.dataset.det] = d.open; save(); }
    }, true);
  }
  function fallbackCopy(txt, done) {
    const ta = document.createElement('textarea');
    ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { /* ignore */ }
    ta.remove();
  }
  function refreshScript(root) {
    const sc = root.querySelector('.pa-script');
    if (!sc) return;
    sc.innerHTML = shownParts().map((p) => `<p class="pa-part" data-part="${p.id}">${p.html.replace(/\n/g, '<br>')}</p>`).join('');
  }

  // データ更新やタブ表示のとき：台本と自動入力の説明だけ描き直す（入力欄は触らない）
  function refresh() {
    const root = document.getElementById('pa-root');
    if (!root) return;
    refreshScript(root);
    const info = root.querySelector('.pa-wxauto');
    if (info) info.textContent = destWxInfo();
  }

  function init() {
    const root = document.getElementById('pa-root');
    if (!root) return;
    render(root);
    bind(root);
  }

  window.FBPA = { init, setup, refresh, _destWx: destWxValues, _tafShift: tafShift, _state: () => st, _jp: jpParts, _en: enParts, _shown: shownParts, _combo: combo, _enReasonId: enReasonId, _altInfo: altInfo, REASONS, DEP_IDS, ARR_IDS, DEP_NOTE };
})();
