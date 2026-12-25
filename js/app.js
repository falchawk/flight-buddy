// Flight Buddy main
(function () {
  const APP_VERSION = '1.9.167';
  const $ = (id) => document.getElementById(id);
  const esc = window.FBWx.esc;
  const SUN_SRC = 'NOAA Solar Calculator（Meeus『Astronomical Algorithms』）';   // js/sun.js の式の出典
  const LS = { areaHide: 'fb.areaHide', notamMode: 'fb.notamMode', airports: 'fb.airports', duty: 'fb.duty', tab: 'fb.tab', notamH: 'fb.notamHours', viewPack: 'fb.viewPack', chartSel: 'fb.chartSel', theme: 'fb.theme', notamAp: 'fb.notamAp', airportAp: 'fb.airportAp' };
  const lsGet = (k, d) => { try { if (window.FBSel?.has(k)) { const v = window.FBSel.get(k); return v === undefined ? d : v; } const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
  const lsSet = (k, v) => { if (window.FBSel?.has(k)) return window.FBSel.set(k, v); return localStorage.setItem(k, JSON.stringify(v)); };
  // v1.9.94 横向きの iPad で左右2列にする画面（WX の図・WIND・NOTAM 空域・WX AIRPORT は常に2列）。
  // 以下はまだ決めていないので false（レールだけ）。true にすると css の .l2-<名前> の2列が効く
  const LAND_2COL = { airport: true, alttrend: false, duty: true, flights: true };
  Object.keys(LAND_2COL).forEach((k) => document.documentElement.classList.toggle(`l2-${k}`, LAND_2COL[k]));
  const AIRLINES = ['SFJ', 'ANA', 'JAL', 'SNJ', 'ADO', 'SKY', 'APJ', 'JJP', 'FDA', 'IBX', 'JTA', 'RAC', 'ORC', 'AMX', 'TOK', 'AJX', 'TZP', 'SJO', 'NCA', 'CUK'];

  // 新しい端末で最初に選ばれている空港（端末だけの初期値。ボットは全空港を取得し、端末は選んだ空港の分だけダウンロード）。
  // 保存が無ければこの初期値、1空港以下に減っていてユーザーが一度も編集していなければ初期値に戻す（旧版の自己修復と同じ）。
  const DEFAULT_MAIN_AIRPORTS = ['RJTT', 'RJBB', 'RJGG', 'RJSS', 'RJFF', 'RJDC', 'RJFR'];
  function resolveInitialAirports() {
    const saved = lsGet('fb.airports', null);
    if (saved === null) return DEFAULT_MAIN_AIRPORTS.slice();
    const list0 = saved.map((i) => (i === 'YPAS' ? 'YBAS' : i)); // YPAS→YBAS 訂正（2026-11-18）
    // アプリから外した空港（METAR が取れない国内15＋海外4）が保存済みの選択に残っていたら外して保存し直す（以後ダウンロードも表示もしない）
    const list = window.FBPack?.dropRemovedAirports ? window.FBPack.dropRemovedAirports(list0) : list0;
    if (Array.isArray(list0) && list.length !== list0.length) lsSet('fb.airports', list);
    if (Array.isArray(list) && list.length <= 1 && !lsGet('fb.airportsUserModified', false)) {
      lsSet('fb.airports', DEFAULT_MAIN_AIRPORTS);
      return DEFAULT_MAIN_AIRPORTS.slice();
    }
    return list;
  }
  // 選択を変えたら、増えた空港の分だけ（オンライン時）すぐダウンロードする
  const setAirports = (l) => { state.airports = l; lsSet(LS.airports, l); lsSet('fb.airportsUserModified', true); setTimeout(() => window.FBApp?.ensureAirports(), 0); };
  const state = {
    pack: null, // {manifest, wx, notam, airports, brief, charts, imageUrl}
    packSource: '', // 'latest' | 'cached' | 'previous'
    remoteError: null,
    downloading: null,
    imgJob: null,      // 図の画像の裏取得 { packId, running, text, error, abort }
    airports: resolveInitialAirports(),
    duty: (() => {
      const dd = lsGet(LS.duty, { date: todayJst(), buffer: 0, airline: 'SFJ', flights: [], source: null, manualOn: null });
      // BUFFER の初期値を 0 にする一度きりの移行（龍斗さん 2026-12-21 22:40 JST「全部の端末で一度 0 にする」）。保存済みの DUTY があれば buffer を一度だけ 0 にし、印を残す。以後に選んだ値はそのまま保存・使用する
      try {
        if (!localStorage.getItem('fb.dutyBufferZero')) {
          if (dd && typeof dd === 'object' && localStorage.getItem(LS.duty) != null) { dd.buffer = 0; lsSet(LS.duty, dd); }
          localStorage.setItem('fb.dutyBufferZero', '1');
        }
      } catch {}
      return dd;
    })(),
    notamHours: lsGet(LS.notamH, 24),
    notamMode: lsGet(LS.notamMode, 'ap'),
  };

  function todayJst() { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); }
  function fmtJst(iso, withDate = true) {
    if (!iso) return '--';
    const d = new Date(new Date(iso).getTime() + 9 * 3600000).toISOString();
    return withDate ? `${d.slice(5, 7)}/${d.slice(8, 10)} ${d.slice(11, 16)} JST` : `${d.slice(11, 16)} JST`;
  }
  function fmtUtc(iso) { if (!iso) return '--'; const d = new Date(iso).toISOString(); return `${d.slice(8, 10)}日 ${d.slice(11, 16)}Z`; }
  // NOTAM：最新の取得が失敗して前回分を表示しているときの表示（龍斗さん 2026-12-15 22:53「1つ目はそれでいいよ」）。
  // 前回分の取得時刻が今日（JST）なら時刻だけ、別の日なら日付も付ける。
  function notamPrevText(iso) {
    if (!iso) return null;
    const d = new Date(new Date(iso).getTime() + 9 * 3600000);
    if (Number.isNaN(d.getTime())) return null;
    const hm = `${d.getUTCHours()}:${d.toISOString().slice(14, 16)}`;
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const day = d.toISOString().slice(0, 10);
    const when = day === today ? `${hm} JST` : `${d.toISOString().slice(5, 7)}/${d.toISOString().slice(8, 10)} ${hm} JST`;
    return `前回 ${when} の分を表示中（最新の取得は失敗）`;
  }
  // 空域 NOTAM の注記に残っている UTC の機械書式（例 2026-12-14T09:10:32Z）を JST 表記にする（龍斗さん 2026-12-15 23:01「問題その１ それで直していいよ。」）。
  const areaNoteJst = (note) => String(note || '').replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z/g, (iso) => fmtJst(iso));
  function ageText(iso) {
    if (!iso) return '';
    const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (m < 1) return 'たった今'; if (m < 60) return `${m}分前`; if (m < 48 * 60) return `${Math.floor(m / 60)}時間${m % 60 ? (m % 60) + '分' : ''}前`;
    return `${Math.floor(m / 1440)}日前`;
  }
  const fmtBytes = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.round((b || 0) / 1024)}KB`);
  const airportInfo = (icao) => (window.FB_AIRPORTS || []).find((a) => a.icao === icao) || null;
  // 全空港の一覧（index.json：名称・位置・国・天候区分だけ）。旧形式のパックは airports.json から
  const apIdx = (icao) => state.pack?.index?.airports?.[icao] || state.pack?.airports?.airports?.[icao] || null;
  const apName = (icao) => { const a = airportInfo(icao); const p = apIdx(icao); return a ? a.name : (state.pack?.manifest?.airportNames?.[icao] || p?.name || icao); };
  const apCodes = (icao) => { const a = airportInfo(icao); const p = apIdx(icao); const iata = a?.iata || p?.iata; return iata ? `${icao} / ${iata}` : icao; };
  const apProf = (icao) => state.pack?.airports?.airports?.[icao] || apIdx(icao) || null;
  const COUNTRY_JA = { Japan: '日本', Taiwan: '台湾', 'South Korea': '韓国', Korea: '韓国', China: '中国', 'Hong Kong': '香港', Macau: 'マカオ', Philippines: 'フィリピン', Thailand: 'タイ', Vietnam: 'ベトナム', Singapore: 'シンガポール', Malaysia: 'マレーシア', Indonesia: 'インドネシア', India: 'インド', Australia: 'オーストラリア', 'United States': 'アメリカ', USA: 'アメリカ', Guam: 'グアム', 'Northern Mariana Islands': '北マリアナ諸島', France: 'フランス', Germany: 'ドイツ', Spain: 'スペイン', Sweden: 'スウェーデン', Austria: 'オーストリア', Greece: 'ギリシャ', Bulgaria: 'ブルガリア', 'United Arab Emirates': 'アラブ首長国連邦', Canada: 'カナダ', 'United Kingdom': 'イギリス', Russia: 'ロシア', Mongolia: 'モンゴル', Cambodia: 'カンボジア', Myanmar: 'ミャンマー', 'New Zealand': 'ニュージーランド', Ireland: 'アイルランド', Netherlands: 'オランダ', Italy: 'イタリア', Azerbaijan: 'アゼルバイジャン', Brazil: 'ブラジル', 'Cabo Verde': 'カーボベルデ', Cyprus: 'キプロス', 'Guam (US)': 'グアム（米）', Kazakhstan: 'カザフスタン', 'Northern Mariana Islands (US)': '北マリアナ諸島（米）', Palau: 'パラオ', Portugal: 'ポルトガル', Pakistan: 'パキスタン', Switzerland: 'スイス', 'New Caledonia': 'ニューカレドニア', Belgium: 'ベルギー', Finland: 'フィンランド', Oman: 'オマーン', Fiji: 'フィジー', Bahrain: 'バーレーン', Denmark: 'デンマーク', Iceland: 'アイスランド', Turkey: 'トルコ', Croatia: 'クロアチア', Iran: 'イラン', Egypt: 'エジプト', 'Saudi Arabia': 'サウジアラビア', Qatar: 'カタール', Venezuela: 'ベネズエラ', Latvia: 'ラトビア', Kuwait: 'クウェート', Mexico: 'メキシコ', Lebanon: 'レバノン', 'United States Minor Outlying Islands': 'アメリカ領小離島' };
  const countryJa = (c) => COUNTRY_JA[c] || c || '不明';
  // 画面に出す順は旧版と同じ北→南（緯度が高い方が先、同じなら経度が大きい＝東が先）。手動の並べ替えはしない
  const apPos = (icao) => { const a = airportInfo(icao), p = apIdx(icao); return { lat: a?.lat ?? p?.lat ?? -999, lon: a?.lon ?? p?.lon ?? -999 }; };
  // 空港の表示順（SETTINGS も同じ）：北→南、同緯度は東→西、それでも同じなら ICAO。座標が無い空港は末尾。
  function airportOrder(x, y) {
    const a = apPos(x), b = apPos(y);
    return (b.lat - a.lat) || (b.lon - a.lon) || x.localeCompare(y);
  }
  function mainAirports() {
    const l = (state.airports && state.airports.length) ? state.airports : DEFAULT_MAIN_AIRPORTS;
    return [...l].sort(airportOrder);
  }
  const packHas = (icao) => !state.pack || (state.pack.manifest.airports || []).includes(icao);
  const loaded = (icao) => !!state.pack?.loadedAirports?.has(icao);
  // 選んだ空港の中身が無い理由（パックに無い／まだこの端末にダウンロードしていない）
  const missText = (icao) => (!packHas(icao) ? 'このパックに未収録の空港です' : (navigator.onLine ? 'この空港のデータをダウンロード中…' : 'この端末にまだダウンロードしていません（オンラインになると自動で取得）'));
  // DUTY の各区間（時刻表で引ける出発・到着）。見つからない便は出さない（旧版と同じ）。
  function dutyLegs() {
    const d = state.pack?.flights; if (!d?.rows || !window.FBFlights) return [];
    const date = state.duty.date || todayJst();
    const legs = [];
    for (const f of state.duty.flights || []) {
      try {
        const r = window.FBFlights.search(d, f, { exact: true, date }).results.filter((x) => window.FBFlights.operatesOn(x, date));
        r.slice(0, 2).forEach((x) => { if (x[1] && x[2]) legs.push({ flight: f, dep: x[1], arr: x[2], std: x[3] || null, sta: x[4] || null }); });
      } catch { /* ignore */ }
    }
    return legs;
  }
  // DUTY の便の出発・到着空港（DUTY の TAF 表示用に、選んだ空港と一緒にダウンロードする）
  function dutyAirports() {
    return [...new Set(dutyLegs().flatMap((l) => [l.dep, l.arr]))].filter((i) => /^[A-Z]{4}$/.test(i));
  }
  // この端末がダウンロードする空港＝SETTINGS で選んだ空港＋DUTY の区間の空港
  const wantedAirports = () => [...new Set([...mainAirports(), ...dutyAirports()])];
  // 画面に出す空港＝SETTINGS ＋ DUTY の発着空港（重複なし）。並びは SETTINGS と同じ airportOrder。ダウンロード対象は wantedAirports のまま。
  function displayAirports() {
    return [...new Set([...mainAirports(), ...dutyAirports()])].sort(airportOrder);
  }
  const naBox = (text) => `<span class="na-text">${esc(text || '未取得')}</span>`;

  // ---------------------------------------------------------------- header / status
  function renderClock() {
    const now = new Date();
    const zs = now.toISOString();
    const js = new Date(now.getTime() + 9 * 3600000).toISOString();
    const md = (s) => `${s.slice(5, 7)}/${s.slice(8, 10)}`;
    const hm = (s) => s.slice(11, 16);
    const sec = (s) => s.slice(16, 19);
    const hms = (s) => s.slice(11, 19);
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    set('ck-j-date', md(js)); set('ck-j-time', hm(js)); set('ck-j-sec', sec(js));
    set('ck-z-date', md(zs)); set('ck-z-time', hm(zs)); set('ck-z-sec', sec(zs));
    const el = $('clock');
    if (el) el.setAttribute('aria-label', `JST ${md(js)} ${hms(js)} / Z ${md(zs)} ${hms(zs)}`);
  }
  function startClock() {
    renderClock();
    if (startClock.t) clearTimeout(startClock.t);
    if (startClock.i) clearInterval(startClock.i);
    const toNext = 1000 - (Date.now() % 1000);
    startClock.t = setTimeout(() => {
      renderClock();
      startClock.i = setInterval(renderClock, 1000);
    }, toNext);
  }
  function setupBrandLightbox() {
    const btn = $('brand-emb-btn'), lb = $('brand-lightbox');
    if (!btn || !lb) return;
    const open = () => { lb.hidden = false; try { lb.focus(); } catch (e) { /* ignore */ } };
    const close = () => { if (lb.hidden) return; lb.hidden = true; try { btn.focus(); } catch (e) { /* ignore */ } };
    btn.addEventListener('click', open);
    lb.addEventListener('click', close);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !lb.hidden) { e.preventDefault(); close(); } });
  }

  function liveOn() { return !!(window.FBWxLive && window.FBWxLive.enabled()); }
  function wxOf(icao) {
    if (liveOn()) return window.FBWxLive.mergedWx(state.pack, icao);
    return state.pack?.wx?.airports?.[icao] || null;
  }
  function liveTag(isLive) { return liveOn() ? window.FBWxLive.tag(isLive) : ''; }

  function renderStatus() {
    const online = navigator.onLine;
    const net = $('net-pill');
    net.textContent = online ? 'ONLINE' : 'OFFLINE';
    net.className = `pill ${online ? 'ok' : 'off'}`;
    const m = state.pack?.manifest;
    const pp = $('pack-pill');
    const banner = $('stale-banner');
    if (!m) {
      pp.textContent = 'PACK なし'; pp.className = 'pill bad';
      $('status-text').textContent = state.downloading ? `保存中 ${state.downloading}` : (state.remoteError ? `パック未保存（${state.remoteError}）` : 'パック未保存');
      banner.classList.add('hidden');
      const lp0 = $('wx-live-pill');
      if (lp0) {
        if (!liveOn()) lp0.hidden = true;
        else { const info = window.FBWxLive.pill(); lp0.hidden = !!info.hidden; lp0.textContent = info.text; lp0.className = info.cls; }
      }
      return;
    }
    const ageH = (Date.now() - new Date(m.generatedAt).getTime()) / 3600000;
    pp.textContent = `PACK ${ageText(m.generatedAt)}`;
    pp.className = `pill ${ageH > 12 ? 'bad' : ageH > 3 ? 'warn' : 'ok'}`;
    let src;
    const im = state.pack?.imageState;
    const imgRun = state.imgJob && state.imgJob.running && state.imgJob.packId === m.packId ? state.imgJob : null;
    const imgPending = !!im && !im.complete;
    if (state.packSource === 'previous') src = '1つ前のパック';
    else if (state.packSource === 'latest') src = imgPending ? (imgRun ? '最新' : '最新・図の一部が古いコマ') : '最新・保存済み✓';
    else src = online ? `保存済み${state.remoteError ? '（最新確認失敗）' : ''}` : 'オフライン：保存済み';
    if (state.downloading) src += ` ／ データ保存中 ${state.downloading}`;
    else if (imgRun) src += ` ／ 図 取得中 ${imgRun.text || '準備中'}`;
    else if (imgPending && !online) src += ' ／ 図の画像はオンラインで続き';
    if (m.sample) src += ' ／ SAMPLE含む';
    $('status-text').textContent = `パック ${fmtJst(m.generatedAt)} ・ ${src}`;
    const lp = $('wx-live-pill');
    if (lp) {
      if (!liveOn()) { lp.hidden = true; }
      else {
        const info = window.FBWxLive.pill();
        lp.hidden = !!info.hidden;
        lp.textContent = info.text;
        lp.className = info.cls;
      }
    }
    if (ageH > 3) {
      banner.textContent = ageH > 12 ? `⚠ パックが ${ageText(m.generatedAt)} のものです。` : `パックは ${ageText(m.generatedAt)} に作成されました。`;
      banner.className = `stale-banner${ageH > 12 ? ' bad' : ''}`;
    } else banner.className = 'stale-banner hidden';
  }

  // Safari（特に iPad）で上のバーに隠れて画面の下が切れる対策：実際に見えている高さ（visualViewport）を --app-vvh にして、
  // #app（html/body の高さ）を見える範囲に収める。バーが出たり消えたり、向きが変わったりしたときに測り直す
  (function fitVisibleViewport() {
    const root = document.documentElement;
    const vv = window.visualViewport;
    // ホーム画面アプリ（standalone）は v1.9.109 の --root-h（100vh）のまま触らない
    let standalone = false;
    try { standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches; } catch (e) { /* ignore */ }
    if (standalone) return;
    const upd = () => {
      const h = vv ? vv.height : window.innerHeight;
      if (h > 0) root.style.setProperty('--app-vvh', `${Math.round(h)}px`);
      root.style.setProperty('--app-vvtop', `${vv ? Math.max(0, Math.round(vv.offsetTop)) : 0}px`);
    };
    upd();
    window.addEventListener('resize', upd);
    window.addEventListener('orientationchange', () => setTimeout(upd, 300));
    if (vv) { vv.addEventListener('resize', upd); vv.addEventListener('scroll', upd); }
  })();

  // ---------------------------------------------------------------- tabs
  // v1.9.117 選択の保存が 12 時間を過ぎていたら、読み込み直して各画面の初期値に戻す（DUTY・SETTINGS の空港などは保存されたまま）。
  // 確認するのは、アプリを前面に戻したとき・タブを切り替えたとき・NOTAM の表示を切り替えたとき。入力中の画面を途中で読み込み直さないよう、それ以外では確認しない。
  function checkSelExpiry() {
    try { if (window.FBSel?.purgeExpired()) { location.reload(); return true; } } catch (e) { /* ignore */ }
    return false;
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkSelExpiry(); });
  window.addEventListener('pageshow', () => checkSelExpiry());

  function setupTabs() {
    const btns = document.querySelectorAll('.tab-btn');
    const go = (tab) => {
      btns.forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
      const on = document.querySelector(`.tab-btn[data-tab="${tab}"]`);
      if (on) try { on.scrollIntoView({ inline: 'nearest', block: 'nearest' }); } catch (e) { /* ignore */ }
      lsSet(LS.tab, tab);
      if (tab === 'notam') setTimeout(() => { try { applyNotamMode(); } catch (e) { console.warn(e); } }, 0);
      if (tab === 'map') setTimeout(() => { try { renderMap(); } catch (e) { console.warn(e); } }, 0);
      if (tab === 'flights') setTimeout(() => { try { syncFlightsDate(); } catch (e) { console.warn(e); } }, 0);
      if (tab === 'pa') setTimeout(() => { try { renderPa(); } catch (e) { console.warn(e); } }, 0);
      if (tab === 'wx') setTimeout(() => { try { layoutBriefCols(); } catch (e) { console.warn(e); } }, 0);
      if (tab === 'airport') setTimeout(() => { try { const c = document.querySelector('#airport-list > .card'); if (c) splitAirportCard(c); } catch (e) { console.warn(e); } }, 0);
    };
    btns.forEach((b) => b.addEventListener('click', () => { if (!checkSelExpiry()) go(b.dataset.tab); }));
    let t0 = lsGet(LS.tab, 'map');
    if (t0 === 'charts') t0 = 'wx'; // 旧版（v1.2）のCHARTSタブは WX に統合
    if (t0 === 'brief') { t0 = 'wx'; chartSel.cat = 'brief'; saveSel(); } // BRIEF は WX の最初のサブタブに移動（保存済みのタブが BRIEF なら WX → BRIEF を開く）
    if (!document.getElementById(`tab-${t0}`)) t0 = 'map';
    go(t0);
    go.current = () => lsGet(LS.tab, 'map');
    setupTabs.go = go;
  }

  // ---------------------------------------------------------------- BRIEF
  // BRIEF の読みやすさ 案C（v1.9.151）：一文ごとに改行、見出しに線、「事実」「推測」などのラベルを本文から離す、数字・揺れの強さを太字、「結論」を枠で囲む。
  // 表示だけを変える。本文の文字は変えない。案の mock（propC.html）と同じ組み立て。
  function mdToHtml(md) {
    const lines = String(md || '').split(/\r?\n/);
    const out = [];
    let inList = false;
    const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>');
    const cells = (l) => { let t = l.trim(); if (t.startsWith('|')) t = t.slice(1); if (t.endsWith('|')) t = t.slice(0, -1); return t.replace(/\\\|/g, '\u0000').split('|').map((c) => c.replace(/\u0000/g, '|').trim()); };
    const isSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('-');
    const isRow = (l) => /^\s*\|.*\|\s*$/.test(l) || (l.includes('|') && l.trim().length > 2 && !/^\s*[-*・]\s/.test(l) && !/^#/.test(l));
    const closeList = () => { if (inList) { out.push('</ul>'); inList = false; } };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      // 表（Markdown）：ヘッダ行＋区切り行（|---|）＋本文行
      if (isRow(l) && i + 1 < lines.length && isSep(lines[i + 1]) && cells(l).length > 1) {
        closeList();
        const head = cells(l), al = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''));
        const td = (t, c, k) => `<${t}${al[k] ? ` style="text-align:${al[k]}"` : ''}>${inline(c)}</${t}>`;
        let t = `<div class="md-table"><table><thead><tr>${head.map((c, k) => td('th', c, k)).join('')}</tr></thead><tbody>`;
        i += 2;
        for (; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) {
          const r = cells(lines[i]);
          t += `<tr>${head.map((_, k) => td('td', r[k] ?? '', k)).join('')}</tr>`;
        }
        i--;
        out.push(t + '</tbody></table></div>');
        continue;
      }
      // 画像：![説明](brief-img/NAME.png)
      const im = l.match(/^\s*!\[([^\]]*)\]\(\s*brief-img\/([A-Za-z0-9._-]+)\s*\)\s*$/);
      if (im) {
        closeList();
        out.push(`<figure class="brief-fig"><img data-bimg="${esc(im[2])}" alt="${esc(im[1])}" loading="lazy" /><span class="zoom-hint">タップで拡大</span>${im[1] ? `<figcaption>${inline(im[1])}</figcaption>` : ''}</figure>`);
        continue;
      }
      const h = l.match(/^(#{1,3})\s+(.*)$/), li = l.match(/^\s*[-*・]\s+(.*)$/);
      if (li) { if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${briefItemC(li[1], inline)}</li>`); continue; }
      closeList();
      if (h) out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
      else if (/^\s*-{3,}\s*$/.test(l)) out.push('<hr>');
      else if (l.trim()) out.push(briefParaC(l, inline));
    }
    closeList();
    return boxBriefConclusionsC(boldBriefKeysC(out.join('\n')));
  }
  // 案C：文の区切り（（）の中と ** ** の中の「。」では切らない）
  function briefSplitSentencesC(t) {
    const res = []; let buf = '', depth = 0, bold = false; let i = 0;
    while (i < t.length) {
      if (t.startsWith('**', i)) { bold = !bold; buf += '**'; i += 2; continue; }
      const ch = t[i];
      if (ch === '（' || ch === '(') depth++;
      else if (ch === '）' || ch === ')') depth = Math.max(0, depth - 1);
      buf += ch;
      if (ch === '。' && depth === 0 && !bold) { res.push(buf); buf = ''; i++; continue; }
      if (t.startsWith('**', i + 1) && bold && depth === 0 && buf.endsWith('。')) { res.push(buf + '**'); buf = ''; bold = false; i += 3; continue; }
      i++;
    }
    if (buf.trim()) res.push(buf);
    return res.filter((x) => x.trim());
  }
  const BRIEF_LAB_C = /^\*\*(事実（実況）|事実（予想）|事実（外部参考）|事実|推測|結論（全国）|結論|理由)[：:]?\*\*[：:]?\s*([\s\S]*)$/;
  const BRIEF_LAB2_C = /^(事実（外部参考）|事実|推測|今後|やさしく言うと|専門的な根拠（推測）)：(.*)$/;
  const BRIEF_REGION_C = /^(関東|中部・近畿|中国・四国・九州|北陸〜東北|沖縄)：/;
  function briefSentencesC(t) { const ss = briefSplitSentencesC(t).map((x) => x.trim()).filter(Boolean); return ss.length ? ss : [t.trim()]; }
  function briefIsBoldSentenceC(x) { return x.startsWith('**') && x.endsWith('**') && x.split('**').length - 1 === 2; }
  function briefLinesHtmlC(sents, brk, inline) {
    const hs = sents.map((x) => inline(x));
    if (hs.length === 1 && !brk) return hs[0];
    return `<span class="sl${brk ? ' brk' : ''}">` + hs.join('</span><span class="sl">') + '</span>';
  }
  function briefBodyLinesC(t, brk, inline) {
    const segs = t.split(/(?<=；)/).filter((x) => x.trim());
    if (segs.length > 1) return segs.map((seg, k) => briefLinesHtmlC(briefSentencesC(seg), k === 0 ? brk : true, inline)).join('');
    return briefLinesHtmlC(briefSentencesC(t), brk, inline);
  }
  function briefLabelHtmlC(lab) {
    let cls = 'lb';
    if (lab.startsWith('事実')) cls += ' lb-fact';
    else if (lab.startsWith('推測') || lab.startsWith('専門')) cls += ' lb-guess';
    else if (lab.startsWith('結論')) cls += ' lb-concl';
    return `<span class="${cls}">${esc(lab)}</span>`;
  }
  function briefItemC(t, inline) {
    let lab = null, rest = t;
    let m = t.match(/^\*\*([^*]+?)([：:])\*\*\s*([\s\S]*)$/);
    if (m) { lab = m[1]; rest = m[3]; }
    else { const m2 = t.match(BRIEF_LAB2_C); if (m2) { lab = m2[1]; rest = m2[2].trim(); } }
    if (!lab) { const rm = rest.match(BRIEF_REGION_C); if (rm) { lab = rm[1]; rest = rest.slice(rm[0].length).trim(); } }
    if (lab) return briefLabelHtmlC(lab) + briefBodyLinesC(rest, true, inline).replace(/^\s+/, '');
    const ss = briefSentencesC(rest);
    const brk = ss.length > 1 && briefIsBoldSentenceC(ss[0]);
    return briefBodyLinesC(rest, brk, inline);
  }
  function briefParaC(l, inline) {
    const t = l.trim();
    if (t === '**結論**' || t === '**理由**' || t === '**結論（全国）**') return `<p class="subh">${inline(t)}</p>`;
    const m = t.match(BRIEF_LAB_C);
    if (m) return `<p class="labp">${briefLabelHtmlC(m[1])}${briefBodyLinesC(m[2].trim(), true, inline).replace(/^\s+/, '')}</p>`;
    return `<p>${briefBodyLinesC(t, false, inline)}</p>`;
  }
  const BRIEF_KEY_C = /(?<![A-Za-z0-9])(?:FL\d{2,3}(?:\s?[〜～-]\s?(?:FL)?\d{2,3})?|\d{3}(?:V\d{3})?\/\d{2,3}(?:G\d{2,3})?(?:KT|kt)?|\d{3}\d{2}(?:G\d{2,3})?KT|\d[\d,]*(?:\s?[〜～-]\s?\d[\d,]*)?\s?(?:kt|KT|ft|m\/h|mm\/h|hPa|m)(?![A-Za-z])|(?:LGTM|LGTP|LGT|MOD|SEV)(?:\s?〜\s?(?:LGTM|LGTP|LGT|MOD|SEV))?)/g;
  function boldBriefKeysC(h) {
    let depth = 0;
    return h.split(/(<[^>]+>)/).map((p) => {
      if (p.startsWith('<')) {
        if (p.startsWith('<strong')) depth++;
        else if (p.startsWith('</strong')) depth = Math.max(0, depth - 1);
        return p;
      }
      return depth === 0 ? p.replace(BRIEF_KEY_C, (m0) => `<b class="k">${m0}</b>`) : p;
    }).join('');
  }
  function boxBriefConclusionsC(h) {
    const res = []; let inbox = false;
    for (const l of h.split('\n')) {
      if (l.startsWith('<p class="subh"><strong>結論')) {
        if (inbox) res.push('</div>');
        res.push('<div class="concl">'); inbox = true; res.push(l); continue;
      }
      if (inbox && (l.startsWith('<p class="subh"><strong>理由') || l.startsWith('<h') || l.startsWith('<figure') || l.startsWith('<p><strong>'))) { res.push('</div>'); inbox = false; }
      res.push(l);
    }
    if (inbox) res.push('</div>');
    return res.join('\n');
  }
  // 本文中の画像（パックの blob。オフラインでも出る）。タップで全画面ビューア
  function hydrateBriefImages(root, b) {
    root.querySelectorAll('img[data-bimg]').forEach((img) => {
      const ent = b?.images?.[img.dataset.bimg];
      if (!ent?.file) { img.closest('figure').innerHTML = `<span class="hint">（画像がありません：${esc(img.dataset.bimg)}）</span>`; return; }
      state.pack.imageUrl(ent.file).then((u) => { img.src = u; img.addEventListener('load', () => layoutBriefCols(), { once: true }); });
      const alt = img.alt || 'BRIEF 図';
      img.closest('figure').onclick = () => window.FBViewer.open([{ label: alt, images: [{ file: ent.file }] }], 0, state.pack.imageUrl, alt, () => {});
    });
  }
  const briefKindLabel = (b) => b?.kind === 'auto' ? '自動' : b?.kind === 'manual' ? '手動' : '作成方法不明';
  function renderBrief() {
    const b = state.pack?.brief, m = state.pack?.manifest;
    if (!m) { $('brief-meta').textContent = ''; $('brief-body').innerHTML = '<p class="hint">まだパックがありません。オンラインで一度開くと自動で保存されます。</p>'; return; }
    $('brief-meta').innerHTML = b?.ok && b?.writtenAt ? `${esc(fmtJst(b.writtenAt))}（${esc(briefKindLabel(b))}）` : '';
    const carried = b?.ok && b.carriedOver ? `<p class="hint"><span class="badge stale">前回のブリーフ</span> 本文は ${esc(fmtJst(b.writtenAt))} 作成（${esc(ageText(b.writtenAt))}）。METAR/TAF・図は最新パックの内容です。</p>` : '';
    $('brief-body').innerHTML = carried + `<div class="brief-text">${b?.ok && b.text ? mdToHtml(b.text) : '<p class="hint">いまのブリーフ本文はまだありません。</p>'}</div>`;
    hydrateBriefImages($('brief-body'), b);
    layoutBriefCols();
  }

  // 横向き iPad（左メニュー＋右2列）：BRIEF 本文を「見出し＋その中身」のまとまりに分け、順番のまま前半を左の段、後半を右の段へ（高さの合計がいちばん半分に近い所で分ける）。
  // まとまりの途中（見出しと中身の間、箇条書きや図の途中）では切らない。縦向き・スマホでは包むだけで見た目は変わらない（display:contents）
  const BRIEF_LAND_MQ = '(orientation:landscape) and (min-width:1000px)';
  function layoutBriefCols() {
    const t = document.querySelector('#brief-body > .brief-text');
    if (!t) return;
    if (!t.querySelector(':scope > .brief-col')) {
      const kids = [...t.children];
      const secs = [];
      for (const k of kids) {
        if (!secs.length || /^H[1-3]$/.test(k.tagName)) { const d = document.createElement('div'); d.className = 'brief-sec'; secs.push(d); }
        secs[secs.length - 1].appendChild(k);
      }
      const L = document.createElement('div'); L.className = 'brief-col brief-colL';
      const R = document.createElement('div'); R.className = 'brief-col brief-colR';
      secs.forEach((d) => L.appendChild(d));
      t.appendChild(L); t.appendChild(R);
    }
    const L = t.querySelector(':scope > .brief-colL'), R = t.querySelector(':scope > .brief-colR');
    [...R.children].forEach((d) => L.appendChild(d));
    if (!window.matchMedia(BRIEF_LAND_MQ).matches || $('brief-pane').hidden || !$('tab-wx').classList.contains('active')) return;
    const secs = [...L.children];
    if (secs.length < 2) return;
    const hs = secs.map((d) => d.getBoundingClientRect().height);
    const total = hs.reduce((a, b) => a + b, 0);
    let best = secs.length, bestDiff = Infinity, acc = 0;
    for (let i = 0; i < secs.length - 1; i++) { acc += hs[i]; const d = Math.abs(total - 2 * acc); if (d < bestDiff) { bestDiff = d; best = i + 1; } }
    secs.slice(best).forEach((d) => R.appendChild(d));
  }
  window.matchMedia(BRIEF_LAND_MQ).addEventListener?.('change', () => setTimeout(layoutBriefCols, 0));

  // ---------------------------------------------------------------- WX
  // WX > AIRPORT > METAR TAF ATIS（旧版と同じ場所）。空港ごとに1つの箱に METAR・デコード・TAF・ATIS
  // 旧版と同じ「使わなかった出典の理由」（SWIM: … / AWC: …）
  function srcNotes(e, kind) {
    const sw = kind === 'metar' ? e.swimFailReason : e.swimTafFailReason;
    const src = kind === 'metar' ? e.metarSource : e.tafSource;
    const out = [];
    if (sw && src !== 'SWIM') out.push(`SWIM: ${sw}`);
    if (kind === 'metar' && e.ogimetFailReason && !src) out.push(`Ogimet: ${e.ogimetFailReason}`);
    if (!src && e.error) out.push(`AWC: ${e.error}`);
    return out.map((t) => `<div class="doc-note">${esc(t)}</div>`).join('');
  }
  // WX 空港カード上の説明：TAF の色と赤の意味だけを常に出し、「天候区分：」のボタン（MAP の凡例ボタンと同じ作り）を押すと判定基準を下に表示（もう一度押すと閉じる）。文は分けただけで変えていない
  let wxCritOpen = false;
  function setupWxCritToggle() {
    if (setupWxCritToggle.done) return; setupWxCritToggle.done = true;
    document.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('[data-wx-crit]'); if (!b) return;
      wxCritOpen = !wxCritOpen;
      document.querySelectorAll('[data-wx-crit]').forEach((x) => x.setAttribute('aria-expanded', String(wxCritOpen)));
      document.querySelectorAll('.wx-crit').forEach((x) => x.classList.toggle('hidden', !wxCritOpen));
    });
  }
  function renderWxCards(list, icaos = displayAirports()) {
    const wx = state.pack?.wx, atis = state.pack?.atis;
    if (wx) {
      let liveHint = '';
      if (liveOn() && window.FBWxLive.receivedAt) {
        const rec = window.FBWxLive.receivedAt;
        liveHint = ` ／ LIVE ${navigator.onLine ? '更新' : '受信'} ${esc(fmtJst(rec))}（${esc(ageText(rec))}）`;
      }
      list.insertAdjacentHTML('beforeend', `<p class="hint" style="margin:0 14px">取得 ${esc(fmtJst(wx.fetchedAt))}${liveHint}</p><div class="legend" style="margin:4px 14px"><div class="wx-legend-main">TAF：<span class="taf-token-becmg">BECMG</span> <span class="taf-token-tempo">TEMPO</span> <span class="taf-token-fm">FM</span> <span class="taf-token-prob">PROB30/40</span>。METAR の TEMPO/BECMG も同じ色。<span class="hl-ifr">赤</span>＝IFR/LIFR の要因（視程 5000m 未満・シーリング 1000ft 未満）。MVFR は強調しません。<button type="button" class="badge wx-crit-btn" data-wx-crit aria-expanded="false" aria-controls="wx-crit">天候区分：</button></div><div id="wx-crit" class="wx-crit hidden">IFR/VFR の境界は日本の航空法（施行規則第5条第4号）＝視程 5000m・雲高 300m(1000ft)。国土交通大臣が告示で指定した空港（管制圏内で 8km/450m。<b>告示空港: 8km/1500ft</b>）だけは 視程 8000m・雲高 1500ft(450m) が境界で、MVFR は 8000m〜5SM・1500〜3000ft（<b>現在、指定されている空港は 0 件</b>。AIP Japan ENR 1.2 で確認。指定されると各空港のカードに「告示空港: 8km/1500ft」と出ます）。日本に無い MVFR/LIFR は FAA 基準。VFR 視程 &gt;5SM かつ シーリング &gt;3000ft ／ MVFR 視程 5000m〜5SM または 1000〜3000ft ／ IFR 視程 &lt;5000m または &lt;1000ft ／ LIFR 視程 &lt;1SM または &lt;500ft。</div></div>`); setupWxCritToggle(); if (wxCritOpen) { list.querySelectorAll('[data-wx-crit]').forEach((x) => x.setAttribute('aria-expanded', 'true')); list.querySelectorAll('.wx-crit').forEach((x) => x.classList.remove('hidden')); } }
    for (const icao of icaos) {
      const e = wxOf(icao);
      const card = document.createElement('div'); card.className = 'card';
      let body;
      if (!e) body = `<p class="hint"><span class="badge na">${packHas(icao) ? '未ダウンロード' : 'パック未収録'}</span> ${esc(missText(icao))}</p>`;
      else if (!e.ok) body = `<div class="sub-label">METAR</div>${e.lastMetarObs ? `<p class="hint"><span class="badge stale">STALE</span> いま使える METAR がありません。最後の観測 ${esc(fmtUtc(e.lastMetarObs))}（${esc(fmtJst(e.lastMetarObs, false))}・${esc(ageText(e.lastMetarObs))}）は12時間以上前のため表示しません。</p>` : ''}${naBox('METAR なし（aviationweather.gov にこの局の配信がありません）')}<div class="sub-label">TAF</div>${naBox('TAF なし（この局は TAF を出していないか配信がありません）')}`;
      else {
        const latest = e.metar?.[0];
        const cat = latest ? window.FBWx.flightCategory(latest.raw, icao) : null;
        const speci = !!(e.speci || (latest && window.FBWxLive && window.FBWxLive.isSpeci(latest)));
        const ms = window.FBWx.metarState(e, null, icao);
        body = `<div class="wxc-m">${e.carriedOver ? `<p class="hint"><span class="badge stale">STALE</span> 今回の取得に失敗したため前回の値です（${esc(fmtJst(e.fetchedAt))}取得）</p>` : ms.state === 'stale' ? `<p class="hint"><span class="badge stale">STALE</span> METAR の観測から12時間以上たっています（${esc(ageText(latest.obsTime))}）</p>` : (apProf(icao)?.foreign && e.fetchedAt ? `<p class="hint">METAR/TAF 取得 ${esc(fmtJst(e.fetchedAt))}（${esc(ageText(e.fetchedAt))}）</p>` : '')}
          <div class="sub-label${speci ? ' speci-now' : ''}">${speci ? 'SPECI' : 'METAR'} ${latest ? `${esc(fmtUtc(latest.obsTime))}（${esc(fmtJst(latest.obsTime, false))}）` : ''} ${speci ? '<span class="badge speci">SPECI</span>' : ''} ${liveTag(e.live && e.live.metar)} ${cat ? `<span class="badge ${cat}">${cat}</span>` : latest ? '<span class="badge NODATA">判定不可</span>' : ''} <span class="vmc-basis${window.FBWx.limitsFor(icao).strict ? ' strict' : ''}">${esc(window.FBWx.limitsFor(icao).text)}</span> <span class="doc-status ${latest ? 'ok' : 'fail'}">${esc(e.metarSource || 'NONE')}</span></div>
          ${latest ? `<div class="raw${speci ? ' speci-now' : ''}">${window.FBWx.highlight(latest.raw, icao)}</div>` : naBox('METAR 未取得')}
          ${srcNotes(e, 'metar')}
          ${e.metar?.length > 1 ? `<details><summary>過去のMETAR（直近3時間・${e.metar.length - 1}件）</summary>${e.metar.slice(1).map((x) => `<div class="raw" style="margin-top:4px">${window.FBWx.highlight(x.raw, icao)}</div>`).join('')}</details>` : ''}
          </div><div class="wxc-t"><div class="sub-label">TAF ${e.taf && e.taf.issueTime ? `発表 ${esc(fmtUtc(e.taf.issueTime))} ／ 有効 ${esc(fmtUtc(e.taf.validFrom))}〜${esc(fmtUtc(e.taf.validTo))}` : ''} ${liveTag(e.live && e.live.taf)} <span class="doc-status ${e.taf ? 'ok' : 'fail'}">${esc(e.tafSource || 'NONE')}</span></div>
          ${e.taf ? `<div class="raw">${window.FBWx.tafLines(e.taf.raw, icao)}</div>` : naBox('TAF 未取得')}
          ${srcNotes(e, 'taf')}</div>`;
      }
      const aLive = liveOn() ? window.FBWxLive.mergedAtis(state.pack, icao) : null;
      const a = aLive ? (aLive.text ? { text: aLive.text } : null) : atis?.airports?.[icao];
      const atisFetched = aLive ? aLive.fetchedAt : atis?.fetchedAt;
      const atisLive = !!(aLive && aLive.live);
      const atisReason = aLive ? aLive.reason : (atis?.reasons?.[icao]);
      if (!e && state.pack?.manifest?.airportFiles && !loaded(icao)) { /* 未ダウンロード：ATIS 欄も出さない */ } else
      if (apProf(icao)?.foreign) body += `<div class="wxc-a"><div class="sub-label">ATIS</div>${naBox('海外空港の ATIS は対象外（国内 SWIM のみ）')}</div>`; else
      body += `<div class="wxc-a"><div class="sub-label">ATIS ${a && atisFetched ? `<span class="hint">${esc(fmtJst(atisFetched))}取得</span>` : ''} ${liveTag(atisLive)} <span class="doc-status ${a ? 'ok' : 'fail'}">${a ? (aLive && aLive.source ? esc(aLive.source) : 'SWIM') : '未取得'}</span></div>${a ? `<pre class="raw">${esc(a.text)}</pre>` : naBox(`未取得${atisReason ? `（${atisReason}）` : (atis?.note ? `（${atis.note}）` : '')}`)}</div>`;
      const fp = apProf(icao);
      card.innerHTML = `<div class="card-title"><span>${esc(apName(icao))} <span class="codes hint">${esc(apCodes(icao))}</span></span>${fp?.foreign ? `<span class="badge">${esc(countryJa(fp.country))}</span>` : ''}</div>${body}`;
      list.appendChild(card);
    }
  }

  // ---------------------------------------------------------------- CHARTS（旧 Flight Buddy の8分類）
  let chartSel = lsGet(LS.chartSel, { cat: null, item: {}, variant: {}, group: {} });
  const frameIdx = {}; // `${cat}/${item}/${variant}` -> index（パック切替でリセット）
  const radarSelTime = {}; // nowcast/thunder: 地域を切り替えても同じ有効時刻を保つ
  let chartsPackId = null;
  const saveSel = () => lsSet(LS.chartSel, chartSel);
  // v1.9.114 空港の「前回の選択」は使わなくなった（初期表示は DUTY の最初の出発空港／都心に近い空港）。端末に残っていた古い保存分を片付ける
  { let dirty = false; for (const k of ['airport/metartafatis', 'airport/apseries', 'airport/inversion']) if (k in chartSel.variant) { delete chartSel.variant[k]; dirty = true; } if (dirty) saveSel(); try { localStorage.removeItem(LS.notamAp); } catch (e) { /* ignore */ } }
  function chip(label, active, onclick, extra = '') {
    const b = document.createElement('button'); b.className = `chip${active ? ' active' : ''}${extra}`; b.textContent = label; b.onclick = onclick; return b;
  }
  // v1.9.94 空港を1つ選んで表示（WX > AIRPORT と NOTAM > 空港別）。選び方は「飛行場時系列」と同じ：10空港までチップ、それより多ければセレクト。
  // 候補は今までその画面に並んでいた空港すべて（displayAirports＝SETTINGS で選んだ空港＋DUTY の発着空港）。絞らない。
  // 初期値：前回選んだ空港（端末に保存）→ 無ければ今日の DUTY の最初の便の出発空港 → それも無ければ一覧の先頭。
  function pickAirport(list, saved) {
    if (saved && list.includes(saved)) return saved;
    const leg = dutyLegs()[0];
    if (leg && list.includes(leg.dep)) return leg.dep;
    return list[0];
  }
  // v1.9.114 初期表示の空港（METAR TAF ATIS・NOTAM 空港別・飛行場時系列・気温の鉛直分布）。端末には保存しない（起動のたびに下の決め方に戻る）。
  //   1) DUTY に入力された便のうち、出発が一番早い便の出発空港（候補の中にあるもの）。出発時刻は各空港の現地時刻を UTC に直して比べる。
  //   2) DUTY に便が無い（または出発空港が候補に無い）ときは、候補のうち都心に最も近い空港（v1.9.129〜：東京の都心＝東京駅までの距離）。座標が無い空港は最後、同じなら北→南。
  // 手で選んだ空港は、アプリを開いているあいだだけ覚える。DUTY の「一番早い出発空港」が変わったら（DUTY を入れ替えたとき）初期表示に戻す。
  const apPicks = {};
  function dutyFirstDep(list) {
    const legs = dutyLegs().filter((l) => list.includes(l.dep));
    if (!legs.length) return null;
    const date = state.duty.date || todayJst();
    const ep = (l) => { try { const t = window.FBDutyTime?.localToEpoch(date, l.std, window.FBAirportTz?.tzOf(l.dep)); return Number.isFinite(t) ? t : null; } catch { return null; } };
    const keyed = legs.map((l, i) => ({ l, i, t: l.std ? ep(l) : null }));
    keyed.sort((a, b) => (a.t == null) - (b.t == null) || (a.t ?? 0) - (b.t ?? 0) || a.i - b.i);
    return keyed[0].l.dep;
  }
  function nearestCenterAirport(list) {
    const cc = window.FBCityCenter;
    // v1.9.129 「都心」は東京の都心（東京駅）。旧：各空港が属する都市の中心までの距離（龍斗さん 2026-12-15 01:00「東京の都心って意味！それぞれの街の中心じゃない！」）
    const dist = (i) => { const p = apPos(i); return cc?.distToTokyo ? cc.distToTokyo(p.lat, p.lon) : null; };
    return [...list].sort((x, y) => { const a = dist(x), b = dist(y); return (a == null) - (b == null) || (a ?? 0) - (b ?? 0) || airportOrder(x, y); })[0];
  }
  function defaultAirport(list) { const d = dutyFirstDep(list); return { id: d || nearestCenterAirport(list), ref: d }; }
  function initialAirport(name, list) {
    if (!list.length) return undefined;
    const def = defaultAirport(list), p = apPicks[name];
    return p && list.includes(p.id) && p.ref === def.ref ? p.id : def.id;
  }
  function setApPick(name, list, id) { apPicks[name] = { id, ref: defaultAirport(list).ref }; }
  function apPicker(box, list, cur, onPick) {
    if (list.length > 10) {
      const s = document.createElement('select');
      s.innerHTML = list.map((i) => `<option value="${esc(i)}"${i === cur ? ' selected' : ''}>${esc(i)} ${esc(apName(i))}</option>`).join('');
      s.onchange = () => onPick(s.value);
      box.appendChild(s);
    } else if (list.length > 1) {
      const w = document.createElement('div'); w.className = 'vchips ap-pick';
      list.forEach((i) => w.appendChild(chip(i, i === cur, () => onPick(i))));
      box.appendChild(w);
    }
  }
  function frameAge(fr) {
    if (!fr.time) return '';
    const t = new Date(fr.time).getTime();
    if (t > Date.now()) return '';
    return ageText(fr.time);
  }
  function isAnalysisFrame(fr) {
    return String(fr?.kind || '') === 'ANALYSIS' || String(fr?.label || '').startsWith('ANALYSIS');
  }
  function latestAnalysisIndex(frames) {
    let idx = -1;
    for (let i = 0; i < frames.length; i++) if (isAnalysisFrame(frames[i])) idx = i;
    return idx;
  }
  function legacyCategory(extra) {
    return { id: 'extra', label: 'その他', defaultItem: 0, items: extra.map((c, i) => ({ id: `x${i}`, label: c.title || c.id,
      product: { type: 'series', title: c.title, source: c.source, variants: [{ id: 'main', label: c.title, defaultFrame: 0,
        frames: [{ label: [c.kind, c.level, c.validTime ? fmtUtc(c.validTime) : ''].filter(Boolean).join(' ・ '), images: [{ file: c.file }] }] }] } })) };
  }
  function isDustItem(it) {
    return it && (it.id === 'kosa' || it.id === 'pm25' || it.label === '黄砂' || it.label === 'PM2.5');
  }
  function chartCats() {
    const ch = state.pack?.charts;
    if (!ch) return [];
    // 黄砂・PM2.5 はレーダーエコーのサブタブへ（既にそこにあるパックはそのまま。旧パックは衛星画像などから移す）
    const cats = (ch.categories || []).map((c) => ({ ...c, items: (c.items || []).slice() }));
    const moved = [];
    for (const c of cats) {
      if (c.id === 'radar' || c.label === 'レーダーエコー') continue;
      const keep = [];
      for (const it of c.items) {
        if (isDustItem(it)) moved.push(it);
        else keep.push(it);
      }
      c.items = keep;
    }
    const radar = cats.find((c) => c.id === 'radar' || c.label === 'レーダーエコー');
    if (radar && moved.length) {
      const have = new Set((radar.items || []).map((it) => it.id));
      for (const it of moved) {
        if (!have.has(it.id)) { radar.items.push(it); have.add(it.id); }
      }
      let changed = false;
      for (const it of moved) {
        for (const from of [...cats.map((c) => c.id), 'satellite', 'kosa', 'pm25', 'dust']) {
          if (!from || from === radar.id) continue;
          const oldKey = `${from}/${it.id}`;
          const newKey = `${radar.id}/${it.id}`;
          if (chartSel.variant[oldKey] != null && chartSel.variant[newKey] == null) {
            chartSel.variant[newKey] = chartSel.variant[oldKey]; changed = true;
          }
          if (chartSel.item[from] === it.id) {
            if (chartSel.cat === from) { chartSel.cat = radar.id; changed = true; }
            if (!chartSel.item[radar.id]) { chartSel.item[radar.id] = it.id; changed = true; }
          }
        }
        if (chartSel.cat === it.id) { chartSel.cat = radar.id; chartSel.item[radar.id] = it.id; changed = true; }
      }
      if (changed) saveSel();
    }
    regroupSigwx(cats);
    const out = cats.filter((c) => (c.items && c.items.length) || c.id === 'radar' || c.label === 'レーダーエコー');
    if (ch.extra?.length) out.push(legacyCategory(ch.extra));
    return out;
  }
  // v1.9.103 WX の分け方 案A（v1.9.107 で並びと既定の図を変更）：「下層悪天」→「悪天予想」に名前を変え、FBJP・福岡FIR解説報を高層天気図から悪天予想の末尾へ移す（分類は8つのまま）。
  // 新しいパックはすでにこの分け方で作られるので、そのときは何もしない（二重にならない）。旧パックはここで並べ替える。分類の id（lowLevel）は変えないので、保存済みの選択はそのまま効く
  const SIGWX_MOVE = ['fbjp', 'fircmnt'];
  const isLowCat = (c) => c.id === 'lowLevel' || c.label === '下層悪天' || c.label === '悪天予想';
  const isUpperCat = (c) => c.id === 'fxfe' || c.label === '高層天気図';
  function regroupSigwx(cats) {
    const low = cats.find(isLowCat);
    if (!low) return;
    if (!low.items) low.items = [];
    let changed = false;
    if (low.label === '下層悪天') low.label = '悪天予想';
    const moved = [];
    for (const c of cats) {
      if (c === low) continue;
      const keep = [];
      for (const it of c.items || []) {
        if (SIGWX_MOVE.includes(it.id)) moved.push({ it, from: c });
        else keep.push(it);
      }
      if (keep.length !== (c.items || []).length) {
        c.items = keep;
      }
    }
    moved.sort((a, b) => SIGWX_MOVE.indexOf(a.it.id) - SIGWX_MOVE.indexOf(b.it.id));
    const have = new Set((low.items || []).map((it) => it.id));
    for (const m of moved) if (!have.has(m.it.id)) { low.items.push(m.it); have.add(m.it.id); }
    // 龍斗さん 12/9：悪天予想の図の並びは左から FBJP・福岡FIR解説報・下層悪天予想図・狭域悪天予想図。最初に開く図（既定）は FBJP。
    // 新しいパックはパック作成側でこの並び・既定になっている。旧パック（v1.9.103 の分け方で末尾に付いたもの、それ以前のもの）もここでそろえる
    const order = [...SIGWX_MOVE, 'lowsigwx', 'narrow'];
    const rank = (it) => { const i = order.indexOf(it.id); return i < 0 ? order.length : i; };
    low.items = low.items.map((it, i) => [it, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
    const fb = low.items.findIndex((it) => it.id === 'fbjp');
    if (fb >= 0) low.defaultItem = fb;
    // 龍斗さん 12/9：高層天気図は最初に開く図を FXJP106 にする（ボタンの並びは AUPQ・FXJP106… のまま）
    const upperAll = cats.find((c) => c !== low && isUpperCat(c));
    if (upperAll) {
      const fx = (upperAll.items || []).findIndex((it) => it.id === 'fxjp106');
      if (fx >= 0) upperAll.defaultItem = fx;
    }
    // 保存済みの選択の引き継ぎ
    if (chartSel.cat === '下層悪天') { chartSel.cat = low.id; changed = true; }          // 旧名で覚えていた場合
    for (const id of SIGWX_MOVE) {
      if (chartSel.cat === id) { chartSel.cat = low.id; chartSel.item[low.id] = id; changed = true; }   // 図の id を分類として覚えていた場合
    }
    // 高層天気図で FBJP／福岡FIR解説報を見ていた場合も分類は高層天気図のまま（高層の中で覚えている図はもう無いので、高層の既定＝先頭の AUPQ を出す）。
    // ここで悪天予想へ移すと、そのあと高層天気図を押しても毎回悪天予想へ戻ってしまうため、分類は変えない。地域などの選択（variant）だけ新しい場所へ引き継ぐ
    const upper = cats.find((c) => c !== low && isUpperCat(c));
    if (upper) {
      for (const id of SIGWX_MOVE) {
        const oldKey = `${upper.id}/${id}`, newKey = `${low.id}/${id}`;
        if (chartSel.variant[oldKey] != null && chartSel.variant[newKey] == null) { chartSel.variant[newKey] = chartSel.variant[oldKey]; changed = true; }
      }
    }
    if (changed) saveSel();
  }
  function renderCharts() {
    if (window.FBRadarLive) window.FBRadarLive.unwatch();
    const ch = state.pack?.charts;
    const meta = $('charts-meta'), catsNav = $('chart-cats'), itemsNav = $('chart-items'), vbox = $('chart-variants'), body = $('chart-body');
    catsNav.innerHTML = ''; itemsNav.innerHTML = ''; vbox.innerHTML = ''; body.innerHTML = '';
    if (state.pack?.manifest?.packId !== chartsPackId) { for (const k of Object.keys(frameIdx)) delete frameIdx[k]; for (const k of Object.keys(radarSelTime)) delete radarSelTime[k]; chartsPackId = state.pack?.manifest?.packId; }
    // WX のサブタブは明示的に2行（幅による折り返しに頼らない）。1行目＝BRIEF と ALT TREND、2行目＝地上天気図〜AIRPORT（パックの分類順のまま）。最後に選んだサブタブは従来どおり覚えている。初めて開いた時の既定は BRIEF
    const row1 = [{ id: 'brief', label: 'BRIEF' }, { id: 'alttrend', label: 'ALT TREND' }];
    const row2 = chartCats();
    const cats = [...row1, ...row2];
    let cat = cats.find((c) => c.id === chartSel.cat) || cats[0];
    const addCatRow = (items) => {
      const row = document.createElement('div');
      row.className = 'chart-cats-row';
      items.forEach((c) => row.appendChild(chip(c.label, c === cat, () => { chartSel.cat = c.id; saveSel(); renderCharts(); })));
      catsNav.appendChild(row);
    };
    addCatRow(row1);
    addCatRow(row2);
    // v1.9.94 横向きの iPad：図と AIRPORT は左にメニュー。BRIEF・ALT TREND も左メニュー＋右を2列（龍斗さん 2026-12-09）。CSS の横向きブロックでだけ効く
    $('tab-wx').classList.add('wx-side');
    $('tab-wx').classList.toggle('wx-ap', cat.id === 'airport');
    const isBrief = cat.id === 'brief';
    $('brief-pane').hidden = !isBrief; meta.hidden = isBrief;
    if (isBrief) { meta.innerHTML = ''; renderBrief(); return; }
    // ALT TREND（人気巡航高度）：画面は英語のみ。データはパックの altTrend
    if (cat.id === 'alttrend') { meta.innerHTML = ''; meta.hidden = true; if (window.FBAltTrend) window.FBAltTrend.render(body, state.pack?.altTrend); return; }
    if (!ch) { meta.textContent = 'パックがありません。'; return; }
    if (cats.length < 2) { meta.innerHTML = '<span class="hint">このパックには図がありません。更新をお待ちください。</span>'; return; }
    const errs = ch.errors || [];
    const imS = state.pack?.imageState;
    const imMeta = imS && !imS.complete ? ` <span class="badge pending">${[imS.loading ? `取得中 ${imS.loading}` : '', imS.stale ? `古いコマ ${imS.stale}` : ''].filter(Boolean).join('・')}/${imS.variants}</span>` : '';
    meta.innerHTML = `取得 ${esc(fmtJst(ch.fetchedAt))}（${esc(ageText(ch.fetchedAt))}）${imMeta}${errs.length ? ` <details class="chart-errors"><summary>今回取得できなかった図 ${errs.length}件</summary><div class="hint">${errs.map(esc).join('<br>')}</div></details>` : ''}`;
    // AIRPORT の「飛行場時系列」の隣に「気温の鉛直分布」（逆転層。パックの inv から端末内で描く）
    const items = (cat.id === 'airport' && window.FBInversion && !(cat.items || []).some((it) => it.id === 'inversion'))
      ? (() => { const l = (cat.items || []).slice(); const i = l.findIndex((it) => it.id === 'apseries'); l.splice(i < 0 ? l.length : i + 1, 0, { id: 'inversion', label: '気温の鉛直分布', product: { type: 'inversion', title: '気温の鉛直分布（逆転層）' } }); return l; })()
      : (cat.items || []);
    let item = items.find((it) => it.id === chartSel.item[cat.id]) || items[cat.defaultItem || 0] || items[0];
    if (items.length > 1) items.forEach((it) => itemsNav.appendChild(chip(it.label, it === item, () => { chartSel.item[cat.id] = it.id; saveSel(); renderCharts(); })));
    if (!item) return;
    renderProduct(cat, item, vbox, body);
  }
  // WX > AIRPORT > 気温の鉛直分布。空港の選び方は飛行場時系列と同じ（SETTINGS で選んだ空港。パックの全空港から選べる）
  function renderInversion(panel, head, vbox, body, key) {
    const sel = mainAirports();
    const inv = (i) => state.pack?.inv?.[i];
    const have = sel.filter((i) => inv(i));
    const missing = sel.filter((i) => !inv(i));
    if (!have.length) {
      panel.innerHTML = head() + `<div class="chart-stage"><p class="hint">選択空港（${esc(sel.join(', '))}）の気温の鉛直分布はこのパックにありません（SETTINGS で空港を選ぶと、その空港のデータをダウンロードします）。</p></div>`;
      body.appendChild(panel); return;
    }
    if (missing.length) vbox.insertAdjacentHTML('beforeend', `<div class="hint">気温の鉛直分布なし：${esc(missing.join(', '))}</div>`);
    const cur = initialAirport('inversion', have);
    const pick = (id) => { setApPick('inversion', have, id); renderCharts(); };
    if (have.length > 10) {
      const s = document.createElement('select');
      s.innerHTML = have.map((i) => `<option value="${esc(i)}"${i === cur ? ' selected' : ''}>${esc(i)} ${esc(apName(i))}</option>`).join('');
      s.onchange = () => pick(s.value);
      vbox.appendChild(s);
    } else if (have.length > 1) {
      const w = document.createElement('div'); w.className = 'vchips';
      have.forEach((i) => w.appendChild(chip(i, i === cur, () => pick(i))));
      vbox.appendChild(w);
    }
    panel.innerHTML = head() + `<div class="inv-wrap"><div class="inv-ap">${esc(apName(cur))} <span class="codes hint">${esc(apCodes(cur))}</span></div>${window.FBInversion.html(cur, inv(cur), Date.now(), window.FBInversion.state(cur))}</div>`;
    body.appendChild(panel);
    window.FBInversion.wire(panel, inv);
  }
  // 図の画像がまだそろっていない図の印（js/pack.js の resolveChartImages が imgState を付ける）
  const imgBadge = (v) => (v && v.imgState === 'loading' ? ' <span class="badge pending">取得中</span>' : v && v.imgState === 'stale' ? ' <span class="badge pending">古いコマ</span>' : '');
  function imgNote(v) {
    if (!v || !v.imgState) return '';
    const running = !!(state.imgJob && state.imgJob.running);
    const got = `新しいコマ ${v.imgHave}/${v.imgTotal}`;
    if (v.imgState === 'loading') return `<div class="chart-note hint img-note">${running ? '取得中。' : '未取得（オンラインで続き）。'}届いたコマから表示（${esc(got)}）。</div>`;
    return `<div class="chart-note hint img-note">前のパックのコマ（古いコマ）を表示中${running ? '' : '・新しい図は未取得'}（${esc(got)}）。</div>`;
  }
  function renderProduct(cat, item, vbox, body) {
    const p = item.product || {};
    const key = `${cat.id}/${item.id}`;
    const panel = document.createElement('div'); panel.className = 'chart-panel';
    const head = (extra = '') => `<div class="chart-head"><span class="t">${esc(p.title || item.label)}</span><span class="hint">${p.source ? `© ${esc(p.source)}` : ''}${extra}</span></div>`;
    if (p.type === 'online') {
      const online = navigator.onLine;
      panel.innerHTML = head() + (online
        ? `<iframe class="windy-frame" src="${esc(p.embedUrl)}" loading="lazy" referrerpolicy="no-referrer" title="Windy"></iframe>`
        : '<div class="offline-box">オフラインでは表示不可<div class="hint" style="font-weight:400;margin-top:6px">Windy はオンライン専用です（端末には保存しません）。</div></div>')
        + `<div class="chart-note hint">${esc(p.note || '')} ${p.officialUrl ? `<a class="btn" href="${esc(p.officialUrl)}" target="_blank" rel="noopener">Windy で開く ↗</a>` : ''}</div>`;
      body.appendChild(panel); return;
    }
    if (p.type === 'wxtext') { renderWxText(panel, head, vbox, key); body.appendChild(panel); return; }
    if (p.type === 'inversion') { renderInversion(panel, head, vbox, body, key); return; }
    let variants = (p.variants || []).slice();
    if (item.id === 'apseries') {
      const sel = mainAirports();
      const mine = sel.map((i) => variants.find((v) => v.id === i)).filter(Boolean);
      const missing = sel.filter((i) => !variants.some((v) => v.id === i));
      variants = mine;
      if (!mine.length) { panel.innerHTML = head() + `<div class="chart-stage"><p class="hint">選択空港（${esc(sel.join(', '))}）の飛行場時系列予報はこのパックにありません。</p></div>`; body.appendChild(panel); return; }
      if (missing.length) vbox.insertAdjacentHTML('beforeend', `<div class="hint">時系列予報なし：${esc(missing.join(', '))}</div>`);
    }
    if (!variants.length) { panel.innerHTML = head() + '<div class="chart-stage"><p class="hint">今回は取得できませんでした（前回分もありません）。</p></div>'; body.appendChild(panel); return; }
    // グループ（例：断面図（航空路）/ 断面図（経度）/ 平面図）
    const groups = [...new Set(variants.map((v) => v.group).filter(Boolean))];
    const apIds = item.id === 'apseries' ? variants.map((x) => x.id) : null;   // 飛行場時系列：初期表示は上の決め方（端末には保存しない）
    let v = apIds ? variants.find((x) => x.id === initialAirport('apseries', apIds)) : (variants.find((x) => x.id === chartSel.variant[key]) || variants.find((x) => x.id === p.defaultVariant) || variants[0]);
    if (groups.length > 1) {
      const gwrap = document.createElement('div'); gwrap.className = 'vchips';
      groups.forEach((g) => gwrap.appendChild(chip(g, g === v.group, () => {
        chartSel.group[key] = g;
        const remembered = variants.find((x) => x.group === g && x.id === (chartSel.group[`${key}:${g}`]));
        // v1.9.129 三十分大気解析の断面図（経度）の既定は 140E（cs252）。すでに端末にあるパックの groupDefaults は 145E（cs250）のままなので、アプリ側で決める（龍斗さん 2026-12-15「三十分大気解析の経度は140Eにして。」）
        const gd = g === '断面図（経度）' && item.id === 'a30' && variants.some((x) => x.id === 'cs252') ? 'cs252' : (p.groupDefaults?.[g] || p.defaultVariant);
        const def = variants.find((x) => x.group === g && x.id === gd);
        chartSel.variant[key] = (remembered || def || variants.find((x) => x.group === g)).id; saveSel(); renderCharts();
      })));
      vbox.appendChild(gwrap);
    }
    const inGroup = variants.filter((x) => !groups.length || x.group === v.group);
    const pick = (id) => { if (apIds) { setApPick('apseries', apIds, id); renderCharts(); return; } chartSel.variant[key] = id; if (v.group) chartSel.group[`${key}:${v.group}`] = id; saveSel(); renderCharts(); };
    // 三十分大気解析：平面図（高度）と断面図（航空路）は、選択部（セレクト／チップ）の左右に「隣へ移動」ボタン（端では押せない）
    const stepWrap = (mid) => {
      if (!(v.group === '平面図' || v.group === '断面図（航空路）')) return mid;
      const plan = v.group === '平面図';
      const flNum = (x) => parseInt(String(x.label).replace(/[^0-9]/g, ''), 10) || 0;
      // 平面図：◀＝1つ低い高度、▶＝1つ高い高度（高度の数値順）。航空路：◀＝リストの1つ前、▶＝1つ後
      const ordered = plan ? inGroup.slice().sort((a, b) => flNum(a) - flNum(b)) : inGroup.slice();
      const i = ordered.indexOf(v);
      const prev = i > 0 ? ordered[i - 1] : null, next = i >= 0 && i < ordered.length - 1 ? ordered[i + 1] : null;
      const wrap = document.createElement('div'); wrap.className = 'sel-step';
      const mk = (txt, target, label) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn sel-step-btn'; b.textContent = txt; b.setAttribute('aria-label', label + (target ? `：${target.label}` : '')); b.disabled = !target; if (target) b.onclick = () => pick(target.id); return b; };
      wrap.appendChild(mk('◀', prev, plan ? '1つ低い高度へ' : '前の断面へ'));
      wrap.appendChild(mid);
      wrap.appendChild(mk('▶', next, plan ? '1つ高い高度へ' : '次の断面へ'));
      return wrap;
    };
    if (inGroup.length > 1 && (item.id === 'nowcast' || item.id === 'rainfc' || item.id === 'thunder')) {
      // v1.9.114 地域は全部見えるボタン（プルダウンだと目当ての地域にすぐ替えられないため）。並びは気象庁の地域の順（全国→北海道→東北→関東・甲信→東海・北陸→近畿・中国・四国→九州→南西諸島）の5列グリッド
      const w = document.createElement('div'); w.className = 'vchips rgn-grid'; w.setAttribute('role', 'group'); w.setAttribute('aria-label', '地域');
      inGroup.forEach((x) => w.appendChild(chip(x.label, x === v, () => pick(x.id), x.carriedOver || x.imgState ? ' stale' : '')));
      vbox.appendChild(w);
    } else if (inGroup.length > 10 || (inGroup.length > 1 && (v.group === '平面図' || v.group === '断面図（航空路）'))) {
      const s = document.createElement('select');
      s.innerHTML = inGroup.map((x) => `<option value="${esc(x.id)}"${x === v ? ' selected' : ''}>${esc(x.label)}${x.carriedOver ? '（前回分）' : ''}${x.imgState === 'loading' ? '（取得中）' : x.imgState === 'stale' ? '（古いコマ）' : ''}</option>`).join('');
      s.onchange = () => pick(s.value);
      vbox.appendChild(stepWrap(s));
    } else if (inGroup.length > 1) {
      const w = document.createElement('div'); w.className = 'vchips';
      // 三十分大気解析の断面図（経度）：左右の並びを逆にして西（122.5E）→東（145E）の順に表示する
      const shown = v.group === '断面図（経度）' ? inGroup.slice().reverse() : inGroup;
      shown.forEach((x) => w.appendChild(chip(x.label, x === v, () => pick(x.id), x.carriedOver || x.imgState ? ' stale' : '')));
      vbox.appendChild(stepWrap(w));
    }
    // PM2.5 予測：パック作成時点で「いま以降で一番早い時刻」から5コマ。開いた後に過去になっても作成時のまま全コマ表示する
    const packFrames = v.frames || [];
    const radarLive = !!(window.FBRadarLive && window.FBRadarLive.isLiveProduct(item.id));
    let frames = packFrames;
    if (radarLive) {
      const cached = window.FBRadarLive.get(item.id, v.id);
      if (cached) frames = window.FBRadarLive.mergeFrames(packFrames, cached).frames;
    }
    if (!frames.length) { panel.innerHTML = head(imgBadge(v)) + `<div class="chart-stage"><p class="hint">${v.imgState === 'loading' ? '取得中（まだ1コマも届いていません）。' : '表示できるコマがありません。'}</p></div>`; body.appendChild(panel); return; }
    const fkey = `${key}/${v.id}`;
    if (radarLive) {
      frameIdx[fkey] = window.FBRadarLive.indexAtTime(frames, radarSelTime[item.id]);
    } else if (frameIdx[fkey] == null || frameIdx[fkey] >= frames.length) {
      frameIdx[fkey] = Math.min(v.defaultFrame ?? frames.length - 1, frames.length - 1);
    }
    const carried = p.carriedOver || v.carriedOver;
    const isA30Latest = (cat.id === 'fxjp' || item.id === 'a30');
    let latestI = radarLive
      ? window.FBRadarLive.defaultObsIndex(frames)
      : (isA30Latest ? latestAnalysisIndex(frames) : -1);
    const latestAria = radarLive ? '最新の実況に戻る' : '最新の ANALYSIS に戻る';
    const latestBtnHtml = (latestI >= 0 && frames.length > 1)
      ? `<button type="button" class="btn f-latest" aria-label="${latestAria}">最新</button>` : '';
    const credit = radarLive ? `<div class="chart-note hint">${esc(window.FBRadarLive.CREDIT)}</div>` : '';
    const note = p.note ? `<div class="chart-note hint">${esc(p.note.replace('アプリを開いた時に過去になったコマは自動で隠す。', ''))}</div>` : '';
    panel.innerHTML = head((carried ? ' <span class="badge carried">前回分</span>' : '') + imgBadge(v))
      + '<div class="chart-stage"><p class="hint">読み込み中…</p></div>'
      + (frames.length > 1 ? `<div class="frame-bar"><button type="button" class="btn f-prev">◀</button><span class="lbl"></span>${latestBtnHtml}<button type="button" class="btn f-next">▶</button></div><input class="frame-slider" type="range" min="0" max="${frames.length - 1}" step="1" />` : '<div class="frame-bar"><span class="lbl"></span></div>')
      + imgNote(v) + note + credit;
    body.appendChild(panel);
    const stage = panel.querySelector('.chart-stage'), lbl = panel.querySelector('.lbl'), slider = panel.querySelector('.frame-slider');
    const latestBtnEl = () => panel.querySelector('.f-latest');
    let tok = 0;
    const urlFn = state.pack.imageUrl;
    const show = async (i) => {
      if (!frames.length) return;
      i = Math.max(0, Math.min(frames.length - 1, i)); frameIdx[fkey] = i;
      const fr = frames[i];
      if (radarLive && fr && fr.time) radarSelTime[item.id] = fr.time;
      const age = frameAge(fr);
      if (radarLive && lbl) {
        const badge = window.FBRadarLive.badgeHtml(fr, { online: navigator.onLine, receivedAt: fr.receivedAt });
        lbl.innerHTML = `${frames.length > 1 ? `${i + 1}/${frames.length} ・ ` : ''}${esc(fr.label || '')}${age ? `（${esc(age)}）` : ''} ${badge}`;
      } else if (lbl) {
        lbl.textContent = `${frames.length > 1 ? `${i + 1}/${frames.length} ・ ` : ''}${fr.label || ''}${age ? `（${age}）` : ''}`;
      }
      if (slider) { slider.max = String(Math.max(0, frames.length - 1)); slider.value = String(i); }
      const latestBtn = latestBtnEl();
      if (latestBtn) {
        const atLatest = i === latestI;
        latestBtn.disabled = atLatest;
        latestBtn.setAttribute('aria-disabled', atLatest ? 'true' : 'false');
      }
      const my = ++tok;
      const node = await window.FBViewer.compose(fr, urlFn, 'inline');
      if (my !== tok || !panel.isConnected) return;
      stage.innerHTML = ''; stage.appendChild(node);
      if (fr.live) stage.dataset.radarLive = '1'; else delete stage.dataset.radarLive;
      stage.dataset.frameTime = fr.time || '';
      stage.insertAdjacentHTML('beforeend', '<span class="zoom-hint">タップで拡大</span>');
      // 前後のコマを先読み
      for (const j of [i + 1, i - 1]) if (frames[j]) frames[j].images.forEach((im) => { if (im && im.file && !im.url) urlFn(im.file); });
    };
    const bindControls = () => {
      const prev = panel.querySelector('.f-prev'), next = panel.querySelector('.f-next'), sl = panel.querySelector('.frame-slider');
      if (prev) prev.onclick = () => show(frameIdx[fkey] - 1);
      if (next) next.onclick = () => show(frameIdx[fkey] + 1);
      const latestBtn = latestBtnEl();
      if (latestBtn) latestBtn.onclick = () => { if (latestI >= 0) show(latestI); };
      if (sl) sl.oninput = () => show(Number(sl.value));
    };
    bindControls();
    stage.onclick = () => window.FBViewer.open(frames, frameIdx[fkey], urlFn, `${p.title || item.label}${variants.length > 1 ? ' ・ ' + v.label : ''}`, (i) => { frameIdx[fkey] = i; show(i); });
    show(frameIdx[fkey]);
    if (radarLive) {
      window.FBRadarLive.watch({
        product: item.id,
        area: v.id,
        packFrames,
        reason: 'open',
        onUpdate: (rec) => {
          if (!panel.isConnected) return;
          const merged = window.FBRadarLive.mergeFrames(packFrames, rec);
          const nextI = window.FBRadarLive.resolveIndex(frames, frameIdx[fkey], merged.frames);
          frames = merged.frames;
          latestI = window.FBRadarLive.defaultObsIndex(frames);
          if (frames.length > 1 && latestI >= 0 && !latestBtnEl()) {
            const html = `<button type="button" class="btn f-latest" aria-label="${latestAria}">最新</button>`;
            const nxt = panel.querySelector('.f-next');
            if (nxt) nxt.insertAdjacentHTML('beforebegin', html);
            else {
              const bar = panel.querySelector('.frame-bar');
              if (bar) bar.insertAdjacentHTML('beforeend', html);
            }
            bindControls();
          }
          if (slider) slider.max = String(Math.max(0, frames.length - 1));
          else if (frames.length > 1 && !panel.querySelector('.frame-slider')) {
            const bar = panel.querySelector('.frame-bar');
            if (bar && !bar.querySelector('.f-prev')) {
              bar.insertAdjacentHTML('afterbegin', '<button type="button" class="btn f-prev">◀</button>');
              bar.insertAdjacentHTML('beforeend', '<button type="button" class="btn f-next">▶</button>');
            }
            bar.insertAdjacentHTML('afterend', `<input class="frame-slider" type="range" min="0" max="${frames.length - 1}" step="1" />`);
            bindControls();
          }
          show(nextI);
        },
      });
    }
  }
  function renderWxText(panel, head, vbox, key) {
    panel.innerHTML = head();
    const box = document.createElement('div'); box.className = 'wx-cards';
    panel.appendChild(box);
    // v1.9.94 全空港を縦に並べず、選んだ1空港だけ（選び方は飛行場時系列と同じ）
    const list = displayAirports();
    const cur = initialAirport('metartafatis', list);
    if (vbox && key) apPicker(vbox, list, cur, (id) => { setApPick('metartafatis', list, id); renderCharts(); });
    if (cur) box.classList.add('wx-one');
    renderWxCards(box, cur ? [cur] : []);
  }

  // ---------------------------------------------------------------- MAP（旧版の MAP タブ：Leaflet＋同梱基図、オフライン可）
  function renderMap() {
    const el = $('map-box');
    if (!el || !window.L || !window.FBMap) return;
    if (!$('tab-map').classList.contains('active')) { renderMap.dirty = true; return; }
    renderMap.dirty = false;
    const wx = state.pack?.wx?.airports || {};
    const prof = state.pack?.airports?.airports || {};
    const idx = state.pack?.index?.airports || {};
    const sel = mainAirports();
    const legs = dutyLegs();
    const dutyIcaos = new Set(dutyAirports());
    const list = [];
    const ids = new Set([...(state.pack?.manifest?.airports || []), ...sel, ...dutyIcaos]);
    for (const icao of ids) {
      const a = airportInfo(icao), p = prof[icao] || idx[icao];
      const lat = p?.lat ?? a?.lat, lon = p?.lon ?? a?.lon;
      if (lat == null || lon == null) continue;
      const e0 = liveOn() ? window.FBWxLive.mergedWx(state.pack, icao) : wx[icao];
      // 選んでいない空港は一覧（index.json）の天候区分だけ（METAR 本文などは選んだ空港の分だけダウンロード）
      // 取得失敗で前回の値（STALE）・観測から12時間超・METAR なしは、古い天候区分の色を付けずグレー
      const ms = window.FBWx.metarState(e0, idx[icao], icao);
      // v1.9.115 index.json の方が新しくてそちらで判定したときは、古い LIVE の METAR 本文は出さない（色と本文を食い違わせない）
      const e = ms.fromIndex ? null : e0, mt = e?.metar?.[0];
      const cat = ms.state === 'ok' ? ms.cat : null;
      list.push({ icao, lat, lon, cat, wxState: ms.state, sel: sel.includes(icao), duty: dutyIcaos.has(icao), name: apName(icao), codes: apCodes(icao),
        popupHtml: () => {
          const n = state.pack?.notam?.airports?.[icao];
          const nn = n?.items?.length;
          return `<div class="pop-title"><b>${esc(apName(icao))}</b> <span class="codes">${esc(apCodes(icao))}</span> ${cat ? `<span class="badge ${cat}">${cat}</span>` : ms.state === 'stale' ? '<span class="badge stale">STALE</span>' : ms.state === 'undetermined' ? '<span class="badge NODATA">判定不可</span>' : '<span class="badge na">METARなし</span>'}</div>
            ${ms.state === 'stale' ? `<p class="hint">${e?.carriedOver ? '今回の取得に失敗したため前回の値です。' : ''}${ms.lastObs ? `観測 ${esc(fmtJst(ms.lastObs))}（${esc(ageText(ms.lastObs))}）。` : ''}天候区分の色は付けていません。</p>` : ''}
            ${!e && state.pack?.manifest?.airportFiles ? `<p class="hint">${sel.includes(icao) ? esc(missText(icao)) : 'この空港は選択していません。SETTINGS で選ぶと METAR/TAF・NOTAM などをこの端末にダウンロードします。'}</p>` : ''}
            ${mt ? `<div class="sub-label">${(e.speci || (window.FBWxLive && window.FBWxLive.isSpeci(mt))) ? 'SPECI' : 'METAR'} ${esc(fmtUtc(mt.obsTime))} ${liveTag(e.live && e.live.metar)}</div><div class="raw${(e.speci || (window.FBWxLive && window.FBWxLive.isSpeci(mt))) ? ' speci-now' : ''}">${window.FBWx.highlight(mt.raw, icao)}</div>` : ''}
            ${e?.taf ? `<div class="sub-label">TAF ${liveTag(e.live && e.live.taf)}</div><div class="raw">${window.FBWx.tafLines(e.taf.raw, icao)}</div>` : ''}
            ${e ? `<div class="hint" style="margin-top:6px">${state.pack?.notam?.ok ? `NOTAM ${nn != null ? nn + '件' : '未収録'}` : (!state.pack?.notam?.note && n && (nn || n.fetchedAt) && notamPrevText(n.fetchedAt || state.pack?.notam?.prevFetchedAt) ? `NOTAM ${esc(notamPrevText(n.fetchedAt || state.pack?.notam?.prevFetchedAt))}` : 'NOTAM 未取得')}</div>` : ''}`;
        } });
    }
    const flightLines = [];
    for (const leg of legs) {
      const dep = list.find((a) => a.icao === leg.dep) || apPos(leg.dep);
      const arr = list.find((a) => a.icao === leg.arr) || apPos(leg.arr);
      if (dep.lat == null || dep.lon == null || arr.lat == null || arr.lon == null) continue;
      if (dep.lat <= -999 || arr.lat <= -999) continue;
      flightLines.push({ from: { lat: dep.lat, lon: dep.lon }, to: { lat: arr.lat, lon: arr.lon }, flight: leg.flight });
    }
    window.FBMap.render(el, list, flightLines);
    window.FBMap.invalidate();
    const shown = list.filter((x) => x.sel).length;
    const dutyTxt = flightLines.length ? `・ DUTY ${flightLines.length}区間` : '';
    $('map-meta').textContent = state.pack ? `空港 ${list.length}（選択 ${shown}）${dutyTxt}・ METAR ${fmtJst(state.pack.wx?.fetchedAt)}` : 'パックがありません。';
  }


  // ---------------------------------------------------------------- FLIGHTS（パックの時刻表から便名検索。通信しない）
  const fl = { carrier: 'ALL', date: null, manual: false };   // v1.9.114 会社の選択は保存しない。日付と同じ条件（起動・タブを開く・アプリに戻る・日付が変わる。ただし手で別の日を選んでいる間は除く）で ALL に戻す
  const apShort = (code) => { const p = state.pack?.airports?.airports?.[code]; const a = airportInfo(code); const nm = a?.name || state.pack?.flights?.airportNames?.[code] || p?.name || ''; const iata = a?.iata || p?.iata || (code.length === 3 ? code : ''); return { iata: iata || code, name: nm }; };
  const SRC_JA = { odpt: 'ODPT', 'ana-pdf': 'ANA公式PDF', 'official-pdf': '公式PDF', live: '公式サイト', official: '公式', toki: 'トキエア公式', board: '空港の発着案内', rararakt: 'rararakt' };
  // MAP の判定基準：初期は非表示。凡例（VFR/MVFR/IFR/LIFR）を押すとそのカテゴリの基準を表示（もう一度押すと閉じる）。航空法（国内）と FAA基準（海外）を分けて書く
  const CAT_CRITERIA = {
    VFR: ['国内（航空法）：IFR・MVFR のどちらにも当たらない（視程 5SM 超 かつ 雲高 3000ft 超）', 'FAA基準（海外・RJ/RO 以外）：視程 5SM 超 かつ 雲高 3000ft 超'],
    MVFR: ['国内（航空法）：視程 5000m〜5SM または 雲高 1000〜3000ft', 'FAA基準（海外・RJ/RO 以外）：視程 3〜5SM または 雲高 1000〜3000ft'],
    IFR: ['国内（航空法施行規則§5）：視程 5000m 未満 または 雲高 1000ft 未満。告示空港（8km/450m）は 視程 8000m 未満 または 1500ft 未満（現在 指定 0 件）', 'FAA基準（海外・RJ/RO 以外）：視程 1SM 以上 3SM 未満 または 雲高 500ft 以上 1000ft 未満'],
    LIFR: ['国内・海外とも FAA 基準：視程 1SM 未満 または 雲高 500ft 未満'],
    NODATA: ['グレー：いまの METAR で天候区分を出せない空港。今回の取得に失敗して前回の値（WX の STALE）・観測から12時間以上たった METAR・METAR なし・本文から視程も雲高も読めない（判定不可）。古い天候区分の色や VFR は付けません'],
  };
  function setupMapLegend() {
    const box = $('map-thresh'); const legend = document.querySelector('.map-legend');
    if (!box || !legend) return;
    let cur = null;
    legend.addEventListener('click', (e) => {
      const b = e.target.closest('[data-cat]'); if (!b) return;
      const c = b.dataset.cat; cur = cur === c ? null : c;
      legend.querySelectorAll('[data-cat]').forEach((x) => x.setAttribute('aria-expanded', String(x.dataset.cat === cur)));
      if (!cur) { box.classList.add('hidden'); box.innerHTML = ''; return; }
      box.innerHTML = `<b>${esc(cur)}</b><br>` + CAT_CRITERIA[cur].map((t) => esc(t)).join('<br>');
      box.classList.remove('hidden');
    });
  }
  // DATE は今日（JST）を既定にする。localStorage には保存しない（次回起動は必ず今日）。
  // 手動で別日を選んだときだけ、この起動のあいだはその日付を保つ。タブ再表示・日付の繰り越し・visibilitychange では、手動でなければ今日に戻す。
  function applyFlightsDate(date, render) {
    const el = $('fl-date');
    fl.date = date;
    if (el && el.value !== date) el.value = date;
    if (render) renderFlights();
  }
  function syncFlightsDate() {
    const today = todayJst();
    const el = $('fl-date');
    if (fl.manual && fl.date && fl.date !== today) {
      if (el && el.value !== fl.date) el.value = fl.date;
      return;
    }
    const prev = fl.date;
    fl.manual = false;
    const need = prev !== today || (el && el.value !== today);
    const carrierReset = fl.carrier !== 'ALL';
    fl.carrier = 'ALL';
    applyFlightsDate(today, (need && prev != null && prev !== today) || (carrierReset && prev != null));
  }
  function scheduleFlightsDateRollover() {
    if (scheduleFlightsDateRollover.t) clearTimeout(scheduleFlightsDateRollover.t);
    const shifted = Date.now() + 9 * 3600000;
    const [y, m, d] = todayJst().split('-').map(Number);
    const ms = Math.max(500, Date.UTC(y, m - 1, d + 1) - shifted + 50);
    scheduleFlightsDateRollover.t = setTimeout(() => { syncFlightsDate(); scheduleFlightsDateRollover(); }, ms);
  }
  function setupFlights() {
    try { localStorage.removeItem('fb.flCarrier'); } catch (e) { /* 旧版が保存していた会社の選択を片付ける */ }
    fl.carrier = 'ALL';
    fl.manual = false;
    applyFlightsDate(todayJst(), false);
    $('fl-date').onchange = (e) => {
      const today = todayJst();
      const v = e.target.value;
      if (!v || v === today) { fl.manual = false; applyFlightsDate(today, true); return; }
      fl.manual = true;
      applyFlightsDate(v, true);
    };
    $('fl-search').oninput = () => renderFlights();
    window.matchMedia('(orientation:landscape) and (min-width:1000px)').addEventListener('change', () => renderFlights());   // v1.9.119 横向き iPad と縦向きで説明の置き場所が違うため
    scheduleFlightsDateRollover();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncFlightsDate(); });
    window.addEventListener('pageshow', () => syncFlightsDate());
  }
  function renderFlights() {
    const d = state.pack?.flights, res = $('fl-results'), cbar = $('fl-carriers');
    // v1.9.119 件数・「見つかりません」などの説明と Google で検索は #fl-meta（横向き iPad では左の列。右の列は検索結果の一覧だけ）。縦向き・スマホでは今までと同じ位置に見える
    const meta = $('fl-meta'), notes = $('fl-notes'), landFl = window.matchMedia('(orientation:landscape) and (min-width:1000px)').matches;
    meta.innerHTML = ''; notes.innerHTML = '';
    if (!d || !d.rows) { res.innerHTML = ''; meta.innerHTML = '<p class="hint">パックに時刻表がありません。</p>'; cbar.innerHTML = ''; $('fl-status').innerHTML = ''; return; }
    const have = (d.carriers || []).filter((c) => c.count > 0);
    cbar.innerHTML = '';
    { const a = chip('ALL', fl.carrier === 'ALL', () => { fl.carrier = 'ALL'; renderFlights(); }); a.classList.add('al-all'); cbar.appendChild(a); }
    have.forEach((c) => { const b = chip(c.code, fl.carrier === c.iata2, () => { fl.carrier = c.iata2; renderFlights(); }); b.dataset.c = c.code; b.innerHTML = `<span class="al-t">${[...c.code].map((ch) => `<i>${esc(ch)}</i>`).join('')}</span>`; b.setAttribute('aria-label', c.name || c.code); cbar.appendChild(b); });
    if (fl.carrier !== 'ALL' && !have.some((c) => c.iata2 === fl.carrier)) fl.carrier = 'ALL';
    const q = $('fl-search').value;
    // 収録状況
    $('fl-status').innerHTML = `${d.note ? `<p class="hint">${esc(d.note)}</p>` : ''}<table class="tbl"><tr><th>会社</th><th>便数</th><th>出典</th></tr>${(d.carriers || []).map((c) => `<tr><td>${esc(c.name)} <span class="codes">${esc(c.iata2 || c.code)}</span></td><td>${c.count ? c.count : '<span class="badge na">未収録</span>'}</td><td class="hint">${c.count ? esc(c.sources.join('・')) + (c.stale ? ' <span class="badge stale">前回分</span>' : '') : esc(c.iata2 ? (c.fail ? '取得失敗' : '取得元なし') : '親会社の便名で運航（JL）')}</td></tr>`).join('')}</table>`;
    if (!q.trim()) { res.innerHTML = ''; meta.innerHTML = `<p class="hint">便名を入力してください。収録 ${have.map((c) => c.code).join(' ')}</p>`; return; }
    const r = window.FBFlights.search(d, q, { carrier: fl.carrier, date: fl.date });
    if (r.query?.bad) { res.innerHTML = ''; meta.innerHTML = '<p class="hint">便名の形が読み取れません（例：NH774 / 774）。</p>'; return; }
    const MAX = 80;
    const rows = r.results.slice(0, MAX).map((x) => {
      const [num, dep, arr, std, sta, type, days, from, to, src, op, cs, note] = x;
      const on = window.FBFlights.operatesOn(x, fl.date);
      const A = apShort(dep), B = apShort(arr);
      return `<li class="fl-row${on ? '' : ' fl-off'}"><div class="fl-top"><strong class="fl-num">${esc(num)}</strong>
        <span class="fl-route"><b>${esc(A.iata)}</b> ${esc(std || '--:--')} → <b>${esc(B.iata)}</b> ${esc(sta || '--:--')}</span>
        ${on ? '' : `<span class="badge na">${src === 'board' ? '発着案内に無い日' : 'この日は運航なし'}</span>`}${src === 'rararakt' ? '<span class="badge stale">rararakt</span>' : ''}</div>
        <div class="hint">${esc(A.name)} → ${esc(B.name)}${type ? ` ・ 機材 ${esc(type)}` : ''} ・ ${esc(window.FBFlights.daysText(days))}${from || to ? ` ・ ${esc((from || '').slice(5))}〜${esc((to || '').slice(5))}` : ''}${op && op !== 'JAL' && op !== 'ANA' ? ` ・ 運航 ${esc(op)}` : ''}${cs ? ` ・ 共同 ${esc(cs.split(' ').slice(0, 4).join(' '))}${cs.split(' ').length > 4 ? '…' : ''}` : ''}${note ? ` ・ ${esc(note)}` : ''} ・ ${esc(SRC_JA[src] || src)}</div></li>`;
    });
    let html = rows.length ? `<ul class="flight-list">${rows.join('')}</ul>` : '';
    meta.innerHTML = rows.length ? `<p class="hint">${r.results.length}件${r.results.length > MAX ? `（先頭${MAX}件）` : ''} ・ 時刻は現地時刻（時刻表）</p>` : '<p class="hint">パックの時刻表に見つかりません。</p>';
    let noteHtml = '';
    if (!rows.length || r.query?.carrier || r.results.every((x) => x[9] === 'rararakt')) {
      const code = r.query?.carrier ? r.query.carrier + r.query.number : (r.results[0] ? r.results[0][0] : null);
      if (!rows.length) {
        const cinfo = (d.carriers || []).find((c) => c.iata2 === r.query?.carrier);
        if (cinfo && !cinfo.count) noteHtml += `<p class="hint"><span class="badge na">未収録</span> ${esc(cinfo.name)} の時刻表はまだパックに入っていません。</p>`;
      }
      const onlyRara = rows.length && r.results.every((x) => x[9] === 'rararakt');
      if (code && (!rows.length || onlyRara)) noteHtml += (navigator.onLine
        ? `<p><a class="btn" href="https://www.google.com/search?q=${encodeURIComponent(code + ' フライト 運航状況')}" target="_blank" rel="noopener">Google で検索</a></p><p class="hint">外部サイト（オンライン時のみ）。</p>`
        : '<p class="hint">オフラインのため外部サイトでの確認はできません。</p>');
    }
    // 一覧があるときは、一覧のあとの説明は縦向き・スマホでは今までどおり一覧の下、横向き iPad では左の列（#fl-notes）。一覧が無いときは説明だけなので #fl-meta に入れる
    if (rows.length && !landFl) html += noteHtml; else meta.innerHTML += noteHtml;
    if (rows.length && landFl) notes.innerHTML = noteHtml;
    res.innerHTML = html;
  }

  // ---------------------------------------------------------------- NOTAM
  // ---- NOTAM > 空域（FIR のエンルート／警報＋ILS・航法援助の停波。地図・種別ごとの色・短いラベル・高度帯・JST の期間。パックの notam_area.json から。オフライン可）
  const areaOverlap = (it, now) => new Date(it.from).getTime() <= now + 24 * 3600000 && (!it.to || new Date(it.to).getTime() >= now);
  function areaAlt(it) { return `${it.lower || 'SFC'}〜${it.upper || 'UNL'}`; }
  function areaWhen(it) {
    const f = fmtJst(it.from), t = it.to ? fmtJst(it.to) : (it.perm ? '恒久' : '終了未定');
    return `${f} → ${t}`;
  }
  function areaState(it, now) {
    const f = new Date(it.from).getTime();
    if (f <= now) return { cls: 'on', text: '発効中' };
    const h = Math.round((f - now) / 3600000);
    return { cls: 'soon', text: h < 1 ? 'まもなく' : `${h}時間後から` };
  }
  function areaPopup(it) {
    const e = (x) => esc(x ?? '');
    return `<div class="area-pop"><div class="ap-h"><span class="area-badge" style="background:${esc(state.pack?.notamArea?.cats?.[it.cat]?.color || '#888')}">${e(it.label)}</span> <b>${e(it.name || '')}</b> <span class="hint">${e(it.loc)} ・ ${e(it.id)}</span></div>
      <div>高度 <b>${e(areaAlt(it))}</b></div><div>${e(areaWhen(it))}</div>${it.sched ? `<div class="hint">時間帯 ${e(it.sched)}</div>` : ''}
      <div class="ap-t">${e(it.text)}</div><details><summary>原文</summary><pre class="raw">${e(it.raw)}</pre></details></div>`;
  }
  function renderNotamArea() {
    const na = state.pack?.notamArea, meta = $('area-meta'), catsNav = $('area-cats'), list = $('area-list'), legend = $('area-legend'), mapEl = $('area-map');
    catsNav.innerHTML = ''; list.innerHTML = ''; legend.innerHTML = '';
    meta.hidden = false;
    if (!state.pack) { meta.textContent = 'パックがありません。'; return; }
    if (!na) { meta.innerHTML = '<span class="hint">このパックに空域NOTAMがありません。次の更新をお待ちください。</span>'; return; }
    const now = Date.now();
    const defHide = Object.entries(na.cats).filter(([, v]) => !v.default).map(([k]) => k);
    const hide = new Set(lsGet(LS.areaHide, defHide));
    const all = na.items.filter((it) => areaOverlap(it, now)).map((it, i) => ({ ...it, key: `${it.id}|${it.loc}|${i}` }));
    const count = {}; all.forEach((it) => { count[it.cat] = (count[it.cat] || 0) + 1; });
    const shown = all.filter((it) => !hide.has(it.cat));
    const areaBadge = na.carriedOver || na.note ? `<span class="badge stale">${esc(areaNoteJst(na.note) || '前回分')}</span>` : '';
    meta.innerHTML = areaBadge;
    meta.hidden = !areaBadge;
    for (const [k, v] of Object.entries(na.cats)) {
      if (!count[k]) continue;
      const b = document.createElement('button'); b.className = `chip area-chip${hide.has(k) ? ' off' : ''}`;
      b.innerHTML = `<i style="background:${esc(v.color)}"></i>${esc(v.label)} <span class="n">${count[k]}</span>`;
      b.onclick = () => { if (hide.has(k)) hide.delete(k); else hide.add(k); lsSet(LS.areaHide, [...hide]); renderNotamArea(); };
      catsNav.appendChild(b);
    }
    const geo = shown.filter((it) => it.geom), nogeo = shown.filter((it) => !it.geom);
    legend.innerHTML = `<span class="lg"><i class="lg-poly"></i>空域（多角形）</span><span class="lg"><i class="lg-circle"></i>円・半径</span><span class="lg"><i class="lg-dot"></i>小さな区域（花火など）</span><span class="lg"><i class="lg-pt">⚠</i>航法援助・ILS（位置は概略）</span>${nogeo.length ? `<span class="lg hint">図にできない ${nogeo.length}件は下の一覧のみ</span>` : ''}`;
    if (window.FBAreaMap && window.L) window.FBAreaMap.render(mapEl, geo, na.cats, areaPopup, geo.length <= 40);
    const card = (it) => {
      const st = areaState(it, now), c = na.cats[it.cat];
      const d = document.createElement('div'); d.className = 'area-item'; d.style.borderLeftColor = c.color;
      d.innerHTML = `<div class="ai-h"><span class="area-badge" style="background:${esc(c.color)}">${esc(it.label)}</span>${it.name ? ` <b>${esc(it.name)}</b>` : ''} <span class="hint">${esc(it.loc)}</span><span class="ai-st ${st.cls}">${esc(st.text)}</span></div>
        <div class="ai-m"><span>高度 <b>${esc(areaAlt(it))}</b></span><span>${esc(areaWhen(it))}</span></div>
        <div class="ai-t">${esc(it.text.slice(0, 150))}${it.text.length > 150 ? '…' : ''}</div>
        <details><summary>原文</summary><pre class="raw">${esc(it.raw)}</pre></details>`;
      if (it.geom) { d.classList.add('click'); d.querySelector('.ai-h').onclick = () => { mapEl.scrollIntoView({ block: 'center', behavior: 'smooth' }); setTimeout(() => window.FBAreaMap.focus(it.key), 250); }; }
      return d;
    };
    const sorted = shown.slice().sort((a, b) => (areaState(a, now).cls === 'on' ? 0 : 1) - (areaState(b, now).cls === 'on' ? 0 : 1) || a.from.localeCompare(b.from));
    const head = document.createElement('h3'); head.className = 'area-h'; head.textContent = `一覧（${sorted.length}件）`; list.appendChild(head);
    if (!sorted.length) list.insertAdjacentHTML('beforeend', '<p class="hint">該当なし（種別の絞り込みを確認してください）。</p>');
    sorted.forEach((it) => list.appendChild(card(it)));
  }
  function applyNotamMode() {
    const mode = (state.notamMode === 'area' || state.notamMode === 'ground') ? state.notamMode : 'ap';
    state.notamMode = mode;
    document.querySelectorAll('#notam-mode .chip').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    $('notam-ap').hidden = mode !== 'ap';
    $('notam-area').hidden = mode !== 'area';
    const ground = $('notam-ground');
    if (ground) ground.hidden = mode !== 'ground';
    if (!$('tab-notam').classList.contains('active')) return;
    if (mode === 'area') { renderNotamArea(); window.FBAreaMap && window.FBAreaMap.invalidate(); }
    if (mode === 'ground') renderNotamGround();
  }
  // NOTAM 地上図の初期空港（龍斗さん 2026-12-26 07:53 JST「ほかの画面と同じ決まり（DUTYの最初の便の出発空港、なければ東京駅に一番近い空港）にして。出発空港の地上図がない時は東京駅に一番近い空港で」）
  //   ほかの画面と同じ dutyFirstDep / nearestCenterAirport を使う。地上図がある空港＝表示する空港のうち、パックに地上図が入っている空港（宇部・広島は地上図側で外れる）。
  //   DUTY の一番早い出発空港に地上図があればそれ。DUTY が無い、または出発空港の地上図が無いときは、地上図がある空港のうち東京駅に一番近い空港。
  //   ref はほかの画面の defaultAirport と同じ「DUTY の一番早い出発空港」（無ければ null）。手で選んだ空港は、これが変わるまで覚えておく。
  const GROUND_SKIP_APP = new Set(['RJDC', 'RJOA']);
  function groundChartAirports() {
    const g = state.pack?.ground || {};
    return displayAirports().filter((i) => !GROUND_SKIP_APP.has(i) && g[i]);
  }
  function groundInitialAirport() {
    const ref = dutyFirstDep(displayAirports());
    const list = groundChartAirports();
    if (!list.length) return { id: null, ref };
    return { id: ref && list.includes(ref) ? ref : nearestCenterAirport(list), ref };
  }
  function renderNotamGround() {
    const el = $('notam-ground'); if (!el || !window.FBGround) return;
    const names = {};
    for (const icao of displayAirports()) names[icao] = `${apName(icao)} ${apCodes(icao)}`;
    window.FBGround.render(el, state.pack, { airports: displayAirports(), names, initial: groundInitialAirport() });
  }
  function renderNotam() {
    applyNotamMode();
    document.querySelectorAll('#notam-period .chip').forEach((b) => b.classList.toggle('active', Number(b.dataset.hours) === state.notamHours));
    const n = state.pack?.notam, list = $('notam-list'); list.innerHTML = '';
    // 期間＝パック作成時刻（generatedAt。無ければ現在）からさかのぼった 3H/1D/1W。判定は発行時刻（issued）。ALL(0)は絞らない。有効期間や DUTY とは無関係。
    const ref = state.pack ? new Date(state.pack.manifest.generatedAt).getTime() : Date.now();
    const inPeriod = (it) => !state.notamHours || (it.issued && ref - new Date(it.issued).getTime() <= state.notamHours * 3600000);
    // v1.9.94 全空港を縦に並べず、選んだ1空港だけ（選び方は WX の飛行場時系列と同じ。候補は今までの一覧と同じ全空港）
    const apList = displayAirports();
    const apCur = initialAirport('notam', apList);
    const pickBox = document.createElement('div'); pickBox.className = 'notam-ap-pick';
    apPicker(pickBox, apList, apCur, (id) => { setApPick('notam', apList, id); renderNotam(); });
    if (pickBox.childElementCount) list.appendChild(pickBox);
    for (const icao of (apCur ? [apCur] : [])) {
      const box = document.createElement('div'); box.className = 'card';
      const ap = n?.airports?.[icao];
      const items = (ap?.items || []).slice();
      items.sort((a, b) => String(b.issued || '').localeCompare(String(a.issued || '')));
      const shown = items.filter(inPeriod);
      const hidden = items.length - shown.length;
      // 空港独自ソース（FAA など）は、SWIM 全体の ok=false でもその空港の件を出す
      const hasLocal = !!(ap && (items.length || ap.ok || ap.source));
      let body;
      if (!n) body = '<p class="hint">パックがありません。</p>';
      else if (!hasLocal && !n.ok) body = `<p class="hint">未取得：${esc(n.note || '')}</p>`;
      else if (!ap && apProf(icao)?.foreign && !/^RC/.test(icao)) body = '<p class="hint">海外空港の NOTAM は対象外（国内 SWIM と台湾のみ）</p>';
      else if (!ap) body = '<p class="hint">このパックに未収録です。</p>';
      else if (ap.status && !items.length) body = `<p class="hint">${esc(ap.status)}</p>`;
      else if (!items.length) body = '<p class="hint">該当NOTAMなし（このパックの範囲）</p>';
      else {
        const hideNote = hidden > 0 ? `<p class="hint">期間外 ${hidden}件は非表示</p>` : '';
        const rows = shown.map((it) => `<div class="notam-item"><span class="nid">${esc(it.id || '')}</span> <span class="hint">発行 ${esc(fmtJst(it.issued))}${it.effectiveFrom ? ` ／ 有効 ${esc(fmtUtc(it.effectiveFrom))}〜${esc(it.effectiveTo ? fmtUtc(it.effectiveTo) : 'PERM')}` : ''}</span><pre>${esc(it.text || '')}</pre></div>`).join('');
        body = (shown.length ? hideNote + rows : `<p class="hint">この期間に発行されたNOTAMはありません。</p>${hideNote}`);
      }
      const badge = items.length ? `<span class="badge">${state.notamHours ? `${shown.length}件` : `全${items.length}件`}</span>` : '';
      const src = ap?.source ? `<p class="hint">出所：${esc(ap.source)}${ap.fetchedAt ? `（${esc(fmtJst(ap.fetchedAt))}取得・${esc(ageText(ap.fetchedAt))}）` : ''}${ap.carriedOver ? '（前回取得を表示）' : ''}</p>` : '';
      box.innerHTML = `<div class="card-title"><span>${esc(apName(icao))} <span class="hint">${esc(apCodes(icao))}</span></span>${badge}</div>${src}${body}`;
      list.appendChild(box);
    }
    // 最新の取得が失敗して前回分を表示しているときは、表示中のデータの実際の取得時刻（選んでいる空港の前回分の取得時刻、なければ prevFetchedAt）。文言は変えない（龍斗さん 2026-12-15 23:42「お任せします」）
    const footAp = apCur ? n?.airports?.[apCur] : null;
    const footAt = (n && !n.ok && (footAp && !footAp.source && footAp.fetchedAt && (!n.fetchedAt || footAp.fetchedAt < n.fetchedAt) ? footAp.fetchedAt : n.prevFetchedAt)) || n?.fetchedAt;
    if (n?.source) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = `出所：${n.source}${footAt ? `（${fmtJst(footAt)}取得・${ageText(footAt)}）` : ''}`; list.appendChild(p); }
    if (navigator.onLine) { const p = document.createElement('p'); p.innerHTML = '<a href="https://top.swim.mlit.go.jp" target="_blank" rel="noopener">SWIM portal（公式）を開く ▶</a>'; list.appendChild(p); }
  }

  // ---------------------------------------------------------------- AIRPORT
  function renderAirport() {
    const date = $('airport-date').value || todayJst();
    const list = $('airport-list'); if (!list) return; list.innerHTML = '';
    // v1.9.110 AIRPORT タブ：空港を1つ選んで表示（WX > AIRPORT・NOTAM 空港別と同じ選び方）。候補は今まで並んでいた空港すべて（絞らない）。
    // 初期値：前回選んだ空港（この画面用に別に保存）→ 今日の DUTY の最初の便の出発空港 → 一覧の先頭
    const apAll = displayAirports();
    // v1.9.129 AIRPORT タブも他の空港画面（METAR TAF ATIS・NOTAM 空港別・飛行場時系列・気温の鉛直分布）と同じ決め方（initialAirport）：DUTY の一番早い出発空港、なければ都心に近い空港。
    // 手で選んだ空港はアプリを開いている間だけ覚える（端末には保存しない）。旧：前回選んだ空港（fb.airportAp）→ DUTY の最初の便の出発空港 → 一覧の先頭
    const apCur = initialAirport('airportTab', apAll);
    const pickBox = document.createElement('div'); pickBox.className = 'airport-ap-pick';
    apPicker(pickBox, apAll, apCur, (id) => { setApPick('airportTab', apAll, id); renderAirport(); });
    if (pickBox.childElementCount) list.appendChild(pickBox);
    for (const icao of apAll.filter((i) => i === apCur)) {
      const p = state.pack?.airports?.airports?.[icao] || {};
      const sw = p.swim || null; const swOk = !!(sw && sw.ok);
      const base = airportInfo(icao);
      const lat = p.lat ?? base?.lat, lon = p.lon ?? base?.lon;
      // 国内は JST。海外は空港の現地時間（IANA tz・夏時間込み。日付はその空港の現地の日付として計算）
      const sunTz = /^R[JO]/.test(icao) ? null : window.FBAirportTz.tzOf(icao);
      const sun = lat != null ? (sunTz ? window.FBSun.sunTimesLocal(lat, lon, date, sunTz) : window.FBSun.sunTimesJst(lat, lon, date)) : null;
      const field = (k, v) => `<div class="field"><span class="k">${esc(k)}</span><span>${v == null || v === '' ? naBox() : v}</span></div>`;
      // 標高・磁気偏差・滑走路・周波数：国内は SWIM AIP（AD 2.2 / 2.12 / 2.18）。AIP に無い空港・項目は参考として NOAA（aviationweather.gov）を明記して出す
      const aip = sw?.aip || null;
      const airac = (aip?.url || '').match(/\/html\/(\d{4})(\d{2})(\d{2})\//);
      const srcAip = (sec) => `<span class="src ok">SWIM AIP${sec ? ` ${sec}` : ''}${airac ? ` AIRAC ${airac[1]}-${airac[2]}-${airac[3]}` : ''}</span>`;
      const srcNoaa = '<span class="src ref">参考 (NOAA AWC Data API)</span>';
      const tag = (html, fromAip, sec) => (html == null ? null : `${html} ${fromAip ? srcAip(sec) : srcNoaa}`);
      const rwyAip = aip?.runways?.length ? aip.runways.map((r) => { const sub = [r.surface, r.pcr, r.thrElevFt != null ? `THR ${r.thrElevFt}ft` : ''].filter(Boolean).map(esc).join(' / '); return `<div class="rwy-row">${esc(r.id)} <span class="hint">${esc(r.lengthM)}×${esc(r.widthM)}m${r.trueBrg != null ? ` / 真方位${esc(Number(r.trueBrg).toFixed(2))}°` : ''}</span>${sub ? `<div class="hint rwy-sub">${sub}</div>` : ''}</div>`; }).join('') : null;
      const rwyNoaa = p.runways?.length ? p.runways.map((r) => `${esc(r.id)} <span class="hint">${esc(r.dimensionFt || '')}ft${r.alignment != null ? ` / 真方位${esc(r.alignment)}°` : ''}</span>`).join('<br>') : null;
      const rwy = rwyAip ? tag(rwyAip, true, 'AD 2.12') : tag(rwyNoaa, false);
      const mv = aip?.magvar && aip.magvar.deg != null ? `${esc(aip.magvar.deg)}°${esc(aip.magvar.dir)}${aip.magvar.year ? `（${esc(aip.magvar.year)}）` : ''}${aip.magvar.annualChange ? ` <span class="hint">年変化 ${esc(aip.magvar.annualChange)}</span>` : ''}` : null;
      const elev = aip?.elevationFt != null ? `${esc(aip.elevationFt)} ft <span class="hint">(${esc(Math.round(aip.elevationFt * 0.3048))} m)</span>` : null;
      const fmtF = (f) => `<div>${esc(f.service)} <span class="hint">${esc(f.callsign || '')}</span> ${f.mhz.map((m) => (m === f.primary ? `<strong>${esc(m)}</strong>` : esc(m))).join(' / ')}${f.emergency?.length ? ` <span class="hint">緊急 ${f.emergency.map(esc).join('/')}</span>` : ''}${f.hours ? ` <span class="hint">(${esc(f.hours)})</span>` : ''}</div>`;
      const freqAip = aip?.freqs?.length ? aip.freqs.map(fmtF).join('') + '<div class="hint">太字＝主周波数</div>' : null;
      const freqNoaa = p.freqs?.length ? p.freqs.map((f) => `${esc(f.type)} ${esc(f.mhz)}`).join(' ／ ') : null;
      const freqs = freqAip ? tag(freqAip, true, 'AD 2.18') : tag(freqNoaa, false);
      const card = document.createElement('div'); card.className = 'card';
      if (state.pack?.manifest?.airportFiles && !loaded(icao)) {
        card.innerHTML = `<div class="card-title"><span>${esc(apName(icao))} <span class="hint">${esc(apCodes(icao))}</span></span><span class="badge na">${packHas(icao) ? '未ダウンロード' : 'パック未収録'}</span></div><p class="hint">${esc(missText(icao))}</p>${sun ? field('日の出・日没', `日の出 ${esc(sun.sunrise || '--:--')} / 日没 ${esc(sun.sunset || '--:--')} <span class="hint">(${esc(date)} ${sunTz ? `現地時間 ${esc(sun.offset)}` : 'JST'}・${SUN_SRC})</span>`) : ''}`;
        list.appendChild(card); continue;
      }
      card.innerHTML = `<div class="card-title"><span>${esc(apName(icao))} <span class="hint">${esc(apCodes(icao))}</span></span>${state.pack?.airports?.airports?.[icao] ? (p.foreign ? `<span class="badge">${esc(countryJa(p.country))}${p.verified === false ? '・出典弱' : ''}</span>` : '') : '<span class="badge na">パック未収録</span>'}</div>
        ${sw ? `<div class="hint" style="margin-bottom:4px"><span class="doc-status ${swOk ? 'ok' : 'fail'}">${swOk ? 'SWIM' : '未取得'}</span> SWIM 空港情報 ${esc(fmtJst(sw.fetchedAt))}取得（${esc(ageText(sw.fetchedAt))}）</div>${!swOk && sw.reason ? `<div class="doc-note">${esc(sw.reason)}</div>` : ''}` : ''}
        ${swOk ? field('空港運用状況', sw.operationalStatus.length ? sw.operationalStatus.map(esc).join('<br>') : '通常') : ''}
        ${swOk ? field('使用滑走路', sw.runwaysInUse.length ? sw.runwaysInUse.map(esc).join(' ／ ') : null) : ''}
        ${field('運用時間', swOk && sw.operatingHours ? `${esc(sw.operatingHours)} <span class="hint">(SWIM)</span>` : (p.operatingHours ? `${esc(p.operatingHours)}${p.operatingHoursSrc ? ` <span class="src ok">${esc(p.operatingHoursSrc)}</span>` : ''}` : null))}
        ${field('滑走路', rwy)}
        ${field('進入方式', swOk && sw.approach.length ? sw.approach.map(esc).join(' ／ ') : (p.approaches ? esc(p.approaches) : null))}
        ${swOk ? field('平均遅延', (sw.departureDelayMin != null || sw.arrivalDelayMin != null) ? `出発 ${esc(sw.departureDelayMin ?? '--')}分 ／ 到着 ${esc(sw.arrivalDelayMin ?? '--')}分` : null) : ''}
        ${swOk ? field('飛行場警報', sw.aerodromeWarning.length ? `<span class="hl-warn">${sw.aerodromeWarning.map(esc).join('<br>')}</span>` : '発表なし') : ''}
        ${field('日の出・日没', swOk && date === todayJst() && (sw.sunriseJst || sw.sunsetJst) ? `日の出 ${esc(sw.sunriseJst || '--:--')} / 日没 ${esc(sw.sunsetJst || '--:--')} <span class="hint">(SWIM)</span>` : (sun ? `日の出 ${esc(sun.sunrise || '--:--')} / 日没 ${esc(sun.sunset || '--:--')} <span class="hint">(${esc(date)} ${sunTz ? `現地時間 ${esc(sun.offset)}` : 'JST'}・${SUN_SRC})</span>` : null))}
        ${field('標高', elev ? tag(elev, true, 'AD 2.2') : tag(p.elevationFt != null ? `約 ${esc(p.elevationFt)} ft` : null, false))}
        ${field('磁気偏差', mv ? tag(mv, true, 'AD 2.2') : tag(p.magdec ? esc(p.magdec) : null, false))}
        ${field('周波数', freqs)}
        ${p.notes ? field('メモ', esc(p.notes)) : ''}
        ${aip?.unparsed?.length ? `<div class="doc-note">AIP から読み取れなかった項目：${esc(aip.unparsed.join('・'))}（その項目は NOAA 参考値）</div>` : ''}
        ${p.foreign ? '' : `<details class="lost-comm-details field"><summary>Lost Communication Procedures &#9662;</summary>${sw?.lostComm?.ok && sw.lostComm.text ? `<div class="lost-comm-source">SWIM（AIP AD 2 ${esc(icao)}${sw.lostComm.fetchedAt ? `・${esc(fmtJst(sw.lostComm.fetchedAt))}取得` : ''}）</div><div class="lost-comm-body">${esc(sw.lostComm.text)}</div>` : `<div class="lost-comm-body">未取得${sw?.lostComm?.reason ? `（${esc(sw.lostComm.reason)}）` : (state.pack?.airports?.swimTargets && !state.pack.airports.swimTargets.includes(icao) ? '（SWIM の取得対象外）' : '')}</div>`}</details>`}`;
      // 横向き2段組み：項目を順番のまま、高さの合計が半分になる所で右の段へ（試作 (b) と同じ分け方）。Lost Communication は下に全幅
      list.appendChild(card);
      splitAirportCard(card);
    }
    if (state.pack?.airports?.source) { const s = document.createElement('p'); s.className = 'hint'; s.textContent = `出所：${state.pack.airports.source}`; list.appendChild(s); }
  }

  function splitAirportCard(card) {
    card.querySelectorAll(':scope > .ap-col-start').forEach((e) => e.classList.remove('ap-col-start'));
    const kids = [...card.children];
    const fi = kids.map((k, i) => k.classList.contains('field') && k.tagName !== 'DETAILS' ? i : -1).filter((i) => i >= 0);
    if (fi.length < 2) return;
    const fields = kids.slice(fi[0], fi[fi.length - 1] + 1);
    const hs = fields.map((f) => f.getBoundingClientRect().height);
    const total = hs.reduce((a, b) => a + b, 0);
    let best = 1, bestDiff = Infinity, acc = 0;
    for (let i = 0; i < fields.length - 1; i++) { acc += hs[i]; const d = Math.abs(total - 2 * acc); if (d < bestDiff) { bestDiff = d; best = i + 1; } }
    fields[best].classList.add('ap-col-start');
  }
  // 向きが変わったら分け直す（高さは表示されているときだけ測れる）
  window.matchMedia('(orientation:landscape)').addEventListener?.('change', () => { const c = document.querySelector('#airport-list > .card'); if (c && $('tab-airport').classList.contains('active')) splitAirportCard(c); });
  // ---------------------------------------------------------------- DUTY
  function saveDuty() { lsSet(LS.duty, state.duty); }
  // DUTY の自動入力：パックの今日の便（duty_default.json）を、まだ今日手動で触っていない時だけ入れる。
  // 便の追加・削除・日付変更をした日（manualOn＝その日）は、その人の手動の内容を次の日まで残す。
  function markDutyManual() { const d = state.duty; d.source = 'manual'; d.manualOn = todayJst(); }
  function applyDutyDefault() {
    const dd = state.pack?.dutyDefault, d = state.duty, today = todayJst();
    if (!dd || dd.date !== today || !Array.isArray(dd.flights)) return false;
    if (d.manualOn === today) return false;                       // 今日はこの端末で手動編集済み → そのまま
    const flights = dd.flights.map((f) => `${f.airline || 'SFJ'}${f.flightNumber}`);
    const key = `${dd.date}|${flights.join(',')}`;
    if (d.source === 'auto' && d.autoKey === key && d.date === today) return false;   // すでに同じ内容を入れてある
    d.date = today; d.flights = flights; d.source = 'auto'; d.autoKey = key; d.autoFetchedAt = dd.fetchedAt || null; d.manualOn = null;
    saveDuty();
    const dateEl = $('duty-date'); if (dateEl) dateEl.value = today;
    const apd = $('airport-date'); if (apd) apd.value = today;
    return true;
  }
  function setupDuty() {
    const d = state.duty;
    $('duty-date').value = d.date || todayJst();
    $('duty-buffer').value = String(d.buffer == null ? 0 : d.buffer);
    const sel = $('duty-airline');
    sel.innerHTML = AIRLINES.map((c) => `<option${c === d.airline ? ' selected' : ''}>${c}</option>`).join('');
    $('duty-date').onchange = (e) => { d.date = e.target.value; markDutyManual(); saveDuty(); $('airport-date').value = d.date; renderAirport(); renderDuty(); renderMap(); };
    $('duty-buffer').onchange = (e) => { d.buffer = Number(e.target.value); saveDuty(); renderDuty(); };
    sel.onchange = (e) => { d.airline = e.target.value; saveDuty(); };
    $('duty-flight').oninput = (e) => { const v = e.target.value.replace(/[^0-9]/g, ''); if (v !== e.target.value) e.target.value = v; };
    const add = () => {
      const v = $('duty-flight').value.replace(/[^0-9]/g, '');
      if (!v) return;
      const fl = `${d.airline}${v}`;
      if (!d.flights.includes(fl)) d.flights.push(fl);
      markDutyManual();
      $('duty-flight').value = ''; saveDuty(); renderDuty(); renderMap(); ensureAirports();
    };
    $('duty-add').onclick = add;
    $('duty-flight').onkeydown = (e) => { if (e.key === 'Enter') add(); };
    renderDuty();
    window.matchMedia(DUTY_LAND_MQ).addEventListener('change', () => renderDuty());   // v1.9.119 回転で左右の分け方が変わるため
  }
  // anchor＝その時刻の UTC epoch（js/duty-time.js で各空港の現地時刻から換算。夏時間も考慮）。換算できない空港は強調なし
  function tafWindow(icao, anchor, hhmm, label) {
    const e = wxOf(icao);
    const buf = state.duty.buffer == null ? 0 : Number(state.duty.buffer);   // 0 もそのまま使う（|| だと 0 が初期値に化ける）
    const win = hhmm ? (() => { const [h, m] = hhmm.split(':').map(Number); const t = h * 60 + m; const f = (x) => { x = ((x % 1440) + 1440) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; }; return `${f(t - buf * 60)}〜${f(t + buf * 60)}`; })() : '';
    const head = `<div class="sub-label">${esc(label)} ${esc(apCodes(icao))}${win ? (buf === 0 ? ` ・ 時刻 ${esc(hhmm)}（現地）` : ` ・ 時間帯 ${esc(win)}（現地）`) : ''}</div>`;
    if (!e) return head + naBox(missText(icao));
    // 旧版 buildLegTafBlock と同じ：定刻±バッファに重なる変化群の行を強調
    const wi = Number.isFinite(anchor) ? { startEpoch: anchor - buf * 3600000, endEpoch: anchor + buf * 3600000, anchorEpoch: anchor } : null;
    return head + (e.taf ? `<div class="raw">${window.FBWx.tafLinesWithWindow(e.taf.raw, wi, icao)}</div>` : naBox('TAF なし')) + (e.metar?.[0] ? `<div class="raw">${window.FBWx.highlight(e.metar[0].raw, icao)}</div>` : '');
  }
  const DUTY_LAND_MQ = '(orientation:landscape) and (min-width:1000px)';
  // split＝true（横向き iPad v1.9.119）：一覧には区間だけ、出発・到着の TAF・METAR は right に分けて返す
  function dutyLeg(f, split, right) {
    const d = state.pack?.flights;
    if (!d?.rows) return '<span class="duty-leg hint">パックに時刻表がありません</span>';
    const r = window.FBFlights.search(d, f, { exact: true, date: state.duty.date || todayJst() }).results.filter((x) => window.FBFlights.operatesOn(x, state.duty.date || todayJst()));
    if (!r.length) return '<span class="duty-leg hint">この日の時刻表に見つかりません（FLIGHTS で確認）</span>';
    return r.slice(0, 2).map((x) => {
      const route = `${esc(apShort(x[1]).iata)} ${esc(x[3] || '--:--')} → ${esc(apShort(x[2]).iata)} ${esc(x[4] || '--:--')}`;
      const wx = ((ep) => tafWindow(x[1], ep.dep, x[3], '出発') + tafWindow(x[2], ep.arr, x[4], '到着'))(window.FBDutyTime.legEpochs(state.duty.date || todayJst(), x[1], x[2], x[3], x[4], window.FBAirportTz.tzOf));
      if (split) right.push(`<section class="duty-wx"><div class="duty-wx-h"><b>${esc(f)}</b><span>${route}</span></div>${wx}</section>`);
      return `<span class="duty-leg">${route}${x[5] ? ` ・ ${esc(x[5])}` : ''} <span class="hint">${esc(SRC_JA[x[9]] || x[9])}</span>${split ? '' : wx}</span>`;
    }).join('');
  }
  function renderDuty() {
    const srcEl = $('duty-src');
    if (srcEl) {
      const d = state.duty;
      srcEl.textContent = d.source === 'auto' ? `自動入力（iFlight）${d.autoFetchedAt ? ` ・ ${fmtJst(d.autoFetchedAt)}取得` : ''}` : d.source === 'manual' ? '手動' : '';
      srcEl.className = `duty-src ${d.source || ''}`;
    }
    const ul = $('duty-list'); ul.innerHTML = '';
    // v1.9.119 横向き iPad：左の列は一覧（区間まで）、右の列は便ごとの出発・到着の TAF・METAR（一覧と同じ順）
    const split = window.matchMedia(DUTY_LAND_MQ).matches, right = [], wxEl = $('duty-wx');
    if (!state.duty.flights.length) ul.innerHTML = '<li class="hint">便が登録されていません</li>';
    state.duty.flights.forEach((f, i) => {
      const li = document.createElement('li');
      li.innerHTML = `<span><strong>${esc(f)}</strong>${dutyLeg(f, split, right)}</span><button class="btn btn-danger">削除</button>`;
      li.querySelector('button').onclick = () => { state.duty.flights.splice(i, 1); markDutyManual(); saveDuty(); renderDuty(); renderMap(); };
      ul.appendChild(li);
    });
    const pd = state.pack?.manifest?.duty;
    if (wxEl) wxEl.innerHTML = split ? right.join('') : '';
    $('duty-pack').innerHTML = pd ? `ボットのパックのDUTY：${esc(pd.date || '')} ${esc((pd.flights || []).join(', '))}${pd.note ? ` ／ ${esc(pd.note)}` : ''}` : '';
  }

  // ---------------------------------------------------------------- TAS
  // ---------------------------------------------------------------- WIND（Wind Limitation）
  function setupWind() {
    if (!window.FBWind) return;
    window.FBWind.setup(() => ({
      airports: wantedAirports().map((icao) => ({
        icao, label: `${icao} ${apName(icao)}`,
        profile: state.pack?.airports?.airports?.[icao] || null,
        metar: (wxOf(icao)?.metar && wxOf(icao).metar[0]) || null,
        atis: state.pack?.atis?.airports?.[icao] || null,
        // v1.9.134 WIND 早見表：通報が VRB のとき真ん中を決めるため、METAR の履歴（3時間分）と LIVE の ATIS も渡す
        metars: (wxOf(icao)?.metar) || [],
        atisLive: (() => { if (!liveOn()) return null; const a = window.FBWxLive.mergedAtis(state.pack, icao); return a && a.text ? { text: a.text, fetchedAt: a.fetchedAt || null } : null; })(),
      })),
    }));
  }
  function renderWind() { try { window.FBWind?.render(); } catch (e) { console.warn(e); } }
  // PA タブ（英語の目的地の天気）：選んだ空港の METAR／ATIS／TAF を渡す。更新のたびに台本だけ描き直す
  function setupPa() {
    if (!window.FBPA || !window.FBPA.setup) return;
    window.FBPA.setup(() => wantedAirports().map((icao) => {
      const w = wxOf(icao);
      const aLive = liveOn() ? window.FBWxLive.mergedAtis(state.pack, icao) : null;
      const atis = (aLive && aLive.text) ? { text: aLive.text, fetchedAt: aLive.fetchedAt || null } : (state.pack?.atis?.airports?.[icao] || null);
      return { icao, label: `${icao} ${apName(icao)}`, metar: (w?.metar && w.metar[0]) || null, taf: w?.taf || null, atis };
    }));
  }
  function renderPa() { try { window.FBPA?.refresh?.(); } catch (e) { console.warn(e); } }
  function setupTas() {
    window.FBTas.setup();
    $('tas-kt').oninput = (e) => { const v = parseFloat(e.target.value); $('tas-kmh').value = Number.isFinite(v) ? (v * 1.852).toFixed(1) : ''; };
    $('tas-kmh').oninput = (e) => { const v = parseFloat(e.target.value); $('tas-kt').value = Number.isFinite(v) ? (v / 1.852).toFixed(1) : ''; };
  }

  // ---------------------------------------------------------------- SETTINGS
  function setupAirportPicker() {
    const search = $('ap-search');
    const renderSel = () => {
      const ul = $('ap-selected'); ul.innerHTML = '';
      const m = state.pack?.manifest;
      const bytes = m && window.FBPack.deviceBytes ? window.FBPack.deviceBytes(m, wantedAirports()) : 0;
      // SETTINGS の取得範囲の説明（以前の静的文と実行時の文を1つにまとめたもの）
      $('ap-sync').innerHTML = '<p class="hint">国別の一覧「パック収録空港」は SETTINGS の一番下にあり、そこからも追加できます。</p>';
      mainAirports().forEach((icao, i) => {
        const li = document.createElement('li');
        li.innerHTML = `<span>${esc(apName(icao))} <span class="codes">${esc(apCodes(icao))}</span>${!packHas(icao) ? ' <span class="badge na">パック未収録</span>' : (state.pack && !loaded(icao) ? ' <span class="badge na">未ダウンロード</span>' : '')}</span><span><button class="btn btn-danger" data-a="rm">削除</button></span>`;
        li.querySelector('[data-a=rm]').onclick = () => { const l = mainAirports().slice(); l.splice(i, 1); setAirports(l); renderAll(); };
        ul.appendChild(li);
      });
    };
    const renderRes = () => {
      const q = search.value.trim().toUpperCase(), qj = search.value.trim();
      const ul = $('ap-results'); ul.innerHTML = '';
      if (!q) return;
      // 選べるのはパックに入っている空港（ボットが取得している全空港）
      const ids = state.pack?.manifest?.airports || (window.FB_AIRPORTS || []).map((x) => x.icao);
      const base = ids.map((icao) => { const a = airportInfo(icao), p = apIdx(icao); return { icao, iata: a?.iata || p?.iata || '', name: `${a?.name || state.pack?.manifest?.airportNames?.[icao] || p?.name || icao}${p?.foreign ? '（' + countryJa(p.country) + '）' : ''}` }; });
      const res = base.filter((a) => a.icao.includes(q) || (a.iata || '').includes(q) || a.name.includes(qj) || a.name.toUpperCase().includes(q)).slice(0, 12);
      if (!res.length) ul.innerHTML = '<li class="hint">パックの空港に見つかりません</li>';
      res.forEach((a) => {
        const li = document.createElement('li');
        li.innerHTML = `<span>${esc(a.name)} <span class="codes">${esc(a.icao)}${a.iata ? ' / ' + esc(a.iata) : ''}</span></span><span>${mainAirports().includes(a.icao) ? '✓' : '＋'}</span>`;
        li.onclick = () => { const l = mainAirports().slice(); if (!l.includes(a.icao)) l.push(a.icao); setAirports(l); search.value = ''; ul.innerHTML = ''; renderAll(); };
        ul.appendChild(li);
      });
    };
    search.oninput = renderRes;
    const renderBrowse = () => {
      const box = $('ap-browse'); if (!box) return;
      const prof = Object.fromEntries((state.pack?.manifest?.airports || []).map((i) => [i, apIdx(i) || {}]));
      const ids = state.pack?.manifest?.airports || [];
      if (!ids.length) { box.innerHTML = ''; return; }
      const groups = {};
      for (const icao of ids) { const c = prof[icao]?.country || (airportInfo(icao) ? 'Japan' : null); (groups[countryJa(c)] = groups[countryJa(c)] || []).push(icao); }
      const order = Object.keys(groups).sort((a, b) => (a === '日本' ? -1 : b === '日本' ? 1 : a.localeCompare(b, 'ja')));
      const sel = mainAirports();
      box.innerHTML = `<h3>パック収録空港（国別・${ids.length}）</h3>` + order.map((g) => `<details class="ap-group"${g !== '日本' && groups[g].some((i) => sel.includes(i)) ? ' open' : ''}><summary>${esc(g)} <span class="hint">${groups[g].length}</span></summary><ul class="airport-list">${groups[g].sort().map((icao) => `<li data-icao="${esc(icao)}"><span>${esc(apName(icao))} <span class="codes">${esc(apCodes(icao))}</span>${prof[icao]?.verified === false ? ' <span class="badge na">出典弱</span>' : ''}</span><span>${sel.includes(icao) ? '✓' : '＋'}</span></li>`).join('')}</ul></details>`).join('');
      box.querySelectorAll('li[data-icao]').forEach((li) => { li.onclick = () => { const l = mainAirports().slice(); const i = l.indexOf(li.dataset.icao); if (i >= 0) l.splice(i, 1); else l.push(li.dataset.icao); setAirports(l); renderAll(); }; });
    };
    setupAirportPicker.renderSel = () => { renderSel(); renderBrowse(); };
  }
  async function renderPackInfo() {
    const box = $('pack-info');
    const packs = window.FBPack.list();
    const cur = state.pack?.manifest;
    let est = '';
    try { const e = await navigator.storage?.estimate?.(); if (e) est = `端末保存 ${fmtBytes(e.usage)} 使用`; } catch { /* ignore */ }
    const rows = [];
    for (const p of packs) {
      const v = await window.FBPack.verify(p.packId, wantedAirports());
      rows.push(`<li><span>${p.packId === cur?.packId ? '▶ ' : ''}${esc(fmtJst(p.generatedAt))} <span class="hint">${esc(p.packId)} ・ ${v.have}/${v.total}ファイル ・ ${fmtBytes(p.totalBytes)}</span>${v.ok ? '' : v.coreOk ? ' <span class="badge pending">図 取得中</span>' : ' <span class="badge pending">データ 取得中</span>'}</span><button class="btn" data-id="${esc(p.packId)}">表示</button></li>`);
    }
    box.innerHTML = `${cur ? `<div>表示中：<strong>${esc(fmtJst(cur.generatedAt))}</strong>（${esc(ageText(cur.generatedAt))}）</div><div class="hint">packId ${esc(cur.packId)} ・ パックの空港 ${cur.airports.length}（この端末に保存：${esc([...(state.pack.loadedAirports || [])].join(', ') || 'なし')}）</div>` : '<div>パック未保存</div>'}
      <div class="hint">${esc(est)}${state.remoteError ? ' ' : ''}${state.remoteError ? `／ 最新確認エラー：${esc(state.remoteError)}` : ''}</div>
      <h3>保存済みパック</h3><ul class="airport-list">${rows.join('') || '<li class="hint">なし</li>'}</ul>`;
    box.querySelectorAll('button[data-id]').forEach((b) => { b.onclick = () => showPack(b.dataset.id); });
  }

  // ---------------------------------------------------------------- pack flow
  let refreshing = false;
  let pendingLiveRender = false;
  const applyLiveRender = () => {
    pendingLiveRender = false;
    try { renderStatus(); renderCharts(); renderMap(); renderDuty(); renderWind(); renderPa(); } catch (err) { console.warn(err); }
  };
  function renderAll() {
    const dutyChanged = applyDutyDefault();
    pendingLiveRender = false;
    renderStatus(); renderMap(); renderCharts(); renderNotam(); renderAirport(); renderDuty(); renderFlights(); renderWind(); renderPa(); renderSwimStatus();
    setupAirportPicker.renderSel && setupAirportPicker.renderSel();
    renderPackInfo();
    if (dutyChanged) ensureAirports();   // 自動入力した便の空港をこの端末にもダウンロード
  }
  async function showPack(packId) {
    const p = await window.FBPack.load(packId, wantedAirports());
    if (!p) return false;
    state.pack = p;
    const packs = window.FBPack.list();
    state.packSource = packs[0]?.packId === packId ? (state.packSource === 'latest' ? 'latest' : 'cached') : 'previous';
    renderAll();
    return true;
  }
  // 図の画像を裏で取る。届いた図から画面を描き直す（js/pack.js の refreshCharts：全コマがそろった図だけ新しいコマに切り替わる）。
  // 新しいパックが来たら古い取得は止める（取れた画像は端末に残り、新しいパックでも使える）。切れたら次の SYNC が続きから取る
  let chartRedrawing = false;
  async function redrawCharts(packId) {
    const p = state.pack;
    if (!p || p.manifest.packId !== packId || chartRedrawing) return;
    chartRedrawing = true;
    try {
      const before = p.imageState && p.imageState.sig;
      await p.refreshCharts();
      if (state.pack === p && p.imageState.sig !== before) { renderCharts(); renderStatus(); }
    } catch (err) { console.warn(err); } finally { chartRedrawing = false; }
  }
  // v1.9.120 戻り値はこの画像取得が終わる（成功・失敗・中断）まで待つ Promise。SYNC ボタンの回転を画像の終わりまで続けるのに使う
  function startImages(m) {
    if (!window.FBPack.downloadImages) return Promise.resolve();
    const cur = state.imgJob;
    if (cur && cur.running) { if (cur.packId === m.packId) return cur.settled || Promise.resolve(); cur.abort(); }
    const job = { packId: m.packId, running: true, text: '', error: null, abort: () => {} };
    state.imgJob = job;
    const h = window.FBPack.downloadImages(m, wantedAirports(), {
      onProgress: (d, t, db, tb) => { job.text = `${d}/${t}（${fmtBytes(db)} / ${fmtBytes(tb)}）`; renderStatus(); },
      onChange: () => redrawCharts(m.packId),
    });
    job.abort = h.abort;
    renderStatus();
    job.settled = h.promise.then(async (r) => {
      job.running = false;
      await redrawCharts(m.packId);
      renderStatus(); renderPackInfo();
      if (r && r.dropped) return;
    }).catch(async (e) => {
      job.running = false;
      if (e && e.name === 'AbortError') return;
      job.error = e.message;
      state.remoteError = navigator.onLine ? e.message : 'オフライン';
      await redrawCharts(m.packId);
      renderStatus(); renderPackInfo();
      autoSync.noteFailure();
    });
    return job.settled;
  }
  // v1.9.120 SYNC ボタンの回転：図の画像の取得が終わるまで待つ。失敗・中断でも終わる。
  // 進み具合（取得できた数）が IMG_SPIN_STALL_MS のあいだ一度も変わらなければ待ちをやめる（取得そのものは続く）。全体でも IMG_SPIN_MAX_MS で打ち切る
  const IMG_SPIN_STALL_MS = 3 * 60 * 1000;
  const IMG_SPIN_MAX_MS = 30 * 60 * 1000;
  function waitImagesForSpin(job, p) {
    if (!p) return Promise.resolve();
    return new Promise((resolve) => {
      const t0 = Date.now();
      let lastText = job ? job.text : '', lastMove = t0, timer = null, done = false;
      const finish = () => { if (done) return; done = true; clearInterval(timer); resolve(); };
      Promise.resolve(p).then(finish, finish);
      timer = setInterval(() => {
        const now = Date.now();
        if (!job || !job.running) return finish();
        if (job.text !== lastText) { lastText = job.text; lastMove = now; }
        if (now - lastMove >= IMG_SPIN_STALL_MS || now - t0 >= IMG_SPIN_MAX_MS) finish();
      }, 1000);
    });
  }
  // 空港の選択・DUTY を変えた時：今のパックに足りない空港の分だけ取る（オフラインなら次にオンラインになった時）
  async function ensureAirports() {
    renderAll();
    const cur = state.pack?.manifest;
    if (!cur?.airportFiles) return;
    const v = await window.FBPack.verify(cur.packId, wantedAirports());
    if (v.ok) { await showPack(cur.packId); return; }
    if (v.coreOk) { await showPack(cur.packId); startImages(cur); return; }   // データはそろっている。図の画像の続きだけ裏で取る
    if (!navigator.onLine) return;
    if (refreshing) { setTimeout(ensureAirports, 1500); return; }
    if (state.packSource === 'previous') { refresh(false).then((r) => { if (r === 'fail') autoSync.noteFailure(); }); return; }
    refreshing = true;
    try {
      await window.FBPack.downloadCore(cur, (d, t, db, tb) => { state.downloading = `${d}/${t}（${fmtBytes(db)} / ${fmtBytes(tb)}）`; renderStatus(); }, wantedAirports());
      state.downloading = null;
      await showPack(cur.packId);
      startImages(cur);
    } catch (e) {
      state.downloading = null; state.remoteError = e.message;
      if (pendingLiveRender) applyLiveRender(); else renderStatus();
      autoSync.noteFailure();
    } finally { refreshing = false; }
  }
  async function refresh(force = false) {
    if (refreshing) return 'skip'; refreshing = true;
    $('refresh-btn').classList.add('spinning');
    let outcome = 'ok';
    try {
      const m = await window.FBPack.checkRemote();
      state.remoteError = null;
      const have = window.FBPack.list().find((p) => p.packId === m.packId);
      const v = have ? await window.FBPack.verify(m.packId, wantedAirports()) : null;
      const prog = (d, t, db, tb) => { state.downloading = `${d}/${t}（${fmtBytes(db)} / ${fmtBytes(tb)}）`; renderStatus(); };
      // コア（JSON・選んだ空港のファイル）がそろえば、図の画像を待たずに新しいパックを登録して表示する。図の画像は裏で続きを取る
      if (!have || !v.coreOk || force) {
        state.downloading = '準備中'; renderStatus();
        await window.FBPack.downloadCore(m, prog, wantedAirports());
      }
      state.downloading = null;
      state.packSource = 'latest';
      await showPack(m.packId);
      // 新しい時刻表で DUTY の区間の空港が増えた時はその分も取る
      const v2 = await window.FBPack.verify(m.packId, wantedAirports());
      if (!v2.coreOk) { await window.FBPack.downloadCore(m, prog, wantedAirports()); state.downloading = null; await showPack(m.packId); }
      state.packSource = 'latest';
      renderStatus();
      if (!v2.ok || force) {
        const ip = startImages(m);
        const job = state.imgJob;
        // v1.9.120 テキスト（コア）が終わっても、図の画像の取得が終わるまでは回転を止めない
        if (job && job.running && job.packId === m.packId) await waitImagesForSpin(job, ip);
      }
    } catch (e) {
      state.downloading = null;
      state.remoteError = navigator.onLine ? (e.name === 'AbortError' ? 'タイムアウト' : e.message) : 'オフライン';
      if (state.packSource === 'latest') state.packSource = 'cached';
      outcome = 'fail';
      if (pendingLiveRender) applyLiveRender();
      else { renderStatus(); renderPackInfo(); }
    } finally {
      refreshing = false; $('refresh-btn').classList.remove('spinning');
    }
    return outcome;
  }
  // 自動 SYNC（起動・画面に戻った・オンライン復帰、表示中かつオンラインなら10分おき）。失敗したら js/sync-retry.js が間隔を空けて再試行する。表示は従来どおり（成功すれば失敗表示は消える）。force は付けないので、目録だけ見て変わっていれば中身を取る
  const autoSync = window.FBSyncRetry.create({
    run: (o) => refresh(!!o.force),
    isOnline: () => navigator.onLine,
    isVisible: () => document.visibilityState !== 'hidden',
  });


  // ---------------------------------------------------------------- WX だけ更新（公開パックの気象部分だけ。端末は外部の気象サイトに直接アクセスしない）
  let toastTimer = null;
  function toast(text, bad = false, ms = 6000) {
    const t = $('toast'); if (!t) return;
    t.textContent = text; t.className = `toast show${bad ? ' bad' : ''}`;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = 'toast'; }, ms);
  }
  // ---------------------------------------------------------------- THEME（auto / light / dark）
  const darkMq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function applyTheme() {
    const t = lsGet(LS.theme, 'auto');
    const root = document.documentElement;
    if (t === 'light' || t === 'dark') root.setAttribute('data-theme', t); else root.removeAttribute('data-theme');
    const eff = t === 'auto' ? (darkMq && !darkMq.matches ? 'light' : 'dark') : t;
    const meta = document.querySelector('meta[name="theme-color"]');
    window.FBMap && window.FBMap.refreshTheme();
    window.FBAreaMap && window.FBAreaMap.refreshTheme();
    if (meta) meta.setAttribute('content', getComputedStyle(root).getPropertyValue('--bg-panel-solid').trim() || (eff === 'light' ? '#ffffff' : '#10151d'));
    // ヘッダーのテーマボタン：現在のモードのアイコン＋title/aria-label（押すと 自動→ライト→ダーク→自動）
    const tb = $('theme-btn');
    if (tb) {
      const NAME = { auto: `自動（端末設定。現在：${eff === 'light' ? 'ライト' : 'ダーク'}）`, light: 'ライト', dark: 'ダーク' }, NEXT = { auto: 'light', light: 'dark', dark: 'auto' }, NEXT_NAME = { light: 'ライト', dark: 'ダーク', auto: '自動' };
      tb.dataset.mode = t;
      tb.setAttribute('aria-label', `表示：${NAME[t]}。押すと${NEXT_NAME[NEXT[t]]}に切り替え`);
    }
  }
  function setupTheme() {
    $('theme-btn').onclick = () => { const cur = lsGet(LS.theme, 'auto'); lsSet(LS.theme, cur === 'auto' ? 'light' : cur === 'light' ? 'dark' : 'auto'); applyTheme(); };
    if (darkMq) (darkMq.addEventListener ? darkMq.addEventListener('change', applyTheme) : darkMq.addListener(applyTheme));
    applyTheme();
  }

  function renderSwimStatus() {
    const el = $('swim-status'); if (!el) return;
    const p = state.pack; if (!p) { el.textContent = 'パックがありません。'; return; }
    const at = p.atis, n = p.notam;
    const sm = p.airports?.swimSummary;
    const targets = p.airports?.swimTargets || [];
    if (!sm) { el.textContent = 'このパックには SWIM の集計がありません。'; return; }
    const ft = sm.fetched || {}, age = (t) => (t ? `${esc(fmtJst(t))}（${esc(ageText(t))}）` : '時刻不明');
    el.innerHTML = `ATIS：${at?.ok ? `${sm.atis}空港（SWIM ATIS の対象は${sm.atisSupported}空港） ・ ${age(at.fetchedAt)}` : esc(at?.note || '未取得')}<br>`
      + `空港プロファイル（停止中）：${sm.profile}/${sm.targets}空港 ・ ${age(ft.profile)}<br>`
      + `NOTAM：${n?.ok ? `${sm.notam}件 ・ ${age(n.fetchedAt)}` : esc((!n?.note && notamPrevText(n?.prevFetchedAt)) || n?.note || '未取得')}<br>`
      + `AIP（AD 2・Lost Communication）：Lost Comm ${sm.lostComm}/${sm.targets}空港（AIP に該当項目がある空港のみ） ・ ${age(ft.aip)}<br>`
      + `NOAA 空港情報・国内（参考値）：${age(ft.noaa)}<br>`
      + `海外空港：METAR/TAF 直近の取得 ${age(ft.wxForeign)}、空港情報（NOAA） ${age(ft.noaaForeign)}。海外の ATIS・NOTAM は対象外<br>`
      + `<span class="hint">この端末には SETTINGS で選んだ空港の分だけ保存されます（${targets.length ? `国内の選択 ${mainAirports().filter((i) => targets.includes(i)).length}空港` : ''}）。</span>`;
  }
  async function start() {
    $('app-version').textContent = `App v${APP_VERSION}`;
    setupTheme(); setupTabs(); setupTas(); setupWind(); setupDuty(); setupFlights(); setupMapLegend(); setupAirportPicker(); try { setupManuals(); } catch (e) { console.warn(e); } try { if (typeof setupFpc === 'function') setupFpc(); } catch (e) { console.warn(e); } try { if (typeof setupRecentChanges === 'function') setupRecentChanges(); } catch (e) { console.warn(e); } try { if (typeof setupBriefing === 'function') setupBriefing(); } catch (e) { console.warn(e); } try { setupPa(); if (window.FBPA) window.FBPA.init(); } catch (e) { console.warn(e); } try { localStorage.removeItem('fb.feedback'); } catch (e) { /* 旧 FEEDBACK 欄の保存分を片付け */ }
    window.FBViewer.setup();
    $('airport-date').value = state.duty.date || todayJst();
    $('airport-date').onchange = renderAirport;
    document.querySelectorAll('#notam-mode .chip').forEach((b) => { b.onclick = () => { state.notamMode = b.dataset.mode; lsSet(LS.notamMode, state.notamMode); applyNotamMode(); }; });
    document.querySelectorAll('#notam-period .chip').forEach((b) => { b.onclick = () => { state.notamHours = Number(b.dataset.hours); lsSet(LS.notamH, state.notamHours); renderNotam(); }; });
    $('refresh-btn').onclick = () => autoSync.trigger('manual');
    $('pack-redownload').onclick = () => autoSync.trigger('manual', { force: true });
    $('pack-clear').onclick = async () => { if (!confirm('保存済みパックを消去しますか？（オフラインで見られなくなります）')) return; await window.FBPack.clearAll(); state.pack = null; renderAll(); };
    window.addEventListener('online', () => { renderStatus(); renderCharts(); autoSync.trigger('online'); });
    window.addEventListener('offline', () => { renderStatus(); renderCharts(); });
    startClock();
    setupBrandLightbox();
    setInterval(() => { renderStatus(); }, 15000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') renderClock(); });

    if ('serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
        // ホーム画面アプリは閉じずに待機するだけで起動し直さないので、前面に戻るたびに（5分以上空けて）新しい版があるか確認する。
        // 新しい版が見つかると SW が入れ替わり、sw.js 側で開いている画面を読み込み直す
        let lastCheck = Date.now();
        const checkUpdate = () => { if (Date.now() - lastCheck < 5 * 60 * 1000) return; lastCheck = Date.now(); try { reg.update().catch(() => {}); } catch (e) { /* ignore */ } };
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) checkUpdate(); });
        window.addEventListener('online', checkUpdate);
        try { reg.update().catch(() => {}); } catch (e) { /* ignore */ }
        // 動いている SW の版を表示用に聞く
        const askSw = () => { try { const c = navigator.serviceWorker.controller; if (c) c.postMessage('version'); else { /* まだ制御されていない */ } } catch (e) { /* ignore */ } };
        navigator.serviceWorker.addEventListener('message', (ev) => { if (ev.data && ev.data.type === 'version') { /* 版を受け取るだけ */ } });
        navigator.serviceWorker.addEventListener('controllerchange', () => setTimeout(askSw, 300));
        askSw(); setTimeout(askSw, 2000);
        // 最後の砦：サーバー上の sw.js の版（キャッシュを使わず取得）が、このページの版と違うのに入れ替わらないときは、
        // SW とアプリ本体のキャッシュ（fb-shell-*）だけを消して読み込み直す（パックや設定は消さない）。30分に1回まで
        const liveCheck = async () => {
          if (!navigator.onLine) return;
          try {
            const t = await (await fetch(`sw.js?live=${Date.now()}`, { cache: 'no-store' })).text();
            const m = t.match(/const VERSION = 'v([0-9.]+)'/);
            if (!m || m[1] === APP_VERSION) return;
            try { reg.update().catch(() => {}); } catch (e) { /* ignore */ }
            setTimeout(async () => {
              try {
                const last = Number(localStorage.getItem('fb.swReset') || 0);
                if (Date.now() - last < 30 * 60 * 1000) return;
                localStorage.setItem('fb.swReset', String(Date.now()));
                for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
                for (const n of await caches.keys()) if (n.startsWith('fb-shell-')) await caches.delete(n);
                location.reload();
              } catch (e) { console.warn(e); }
            }, 20000);
          } catch (e) { /* オフライン等 */ }
        };
        setTimeout(liveCheck, 3000);
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') setTimeout(liveCheck, 1500); });
      } catch (e) { console.warn('SW登録失敗', e); }
    }
    try { await navigator.storage?.persist?.(); } catch { /* ignore */ }

    if (window.FBRadarLive) {
      try { await window.FBRadarLive.start(); } catch (err) { console.warn(err); }
    }
    // パック保存中は LIVE 更新で図・地図まで描き直さない（進行表示だけ更新し、保存後にまとめて描く）
    const onLiveUpdate = () => {
      if (state.downloading) { pendingLiveRender = true; try { renderStatus(); } catch (err) { console.warn(err); } return; }
      applyLiveRender();
    };
    if (window.FBWxLive) {
      window.FBWxLive.start({ onUpdate: onLiveUpdate });
    }
    const packs = window.FBPack.list();
    if (packs.length) { state.packSource = 'cached'; await showPack(packs[0].packId); } else renderAll();
    autoSync.trigger('start');
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) autoSync.trigger('visible'); });
  }
  document.addEventListener('DOMContentLoaded', start);
  window.FBApp = { state, refresh, ensureAirports };
})();
