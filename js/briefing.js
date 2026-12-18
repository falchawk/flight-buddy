// MANUALS「BRIEFING」：AOM REV32 PRO-NOR-SOP-06-(17) DEPARTURE BRIEFING と PRO-NOR-SOP-16-(7)/(8) ARRIVAL BRIEFING の表。
// 表の項目は AOM の英文のまま。各項目の解説と、表の下の注記の要約は日本語。
(function (global) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const sup = (n) => `<sup class="bf-ref">(${n})</sup>`;
  const ul = (items) => `<ul class="bf-ul">${items.map((t) => `<li>${esc(t).replace(/\//g, '/<wbr>')}</li>`).join('')}</ul>`;
  const DEP = {
    id: 'dep', title: 'DEPARTURE BRIEFING',
    source: '出典：AOM REV32 PROCEDURES - NORMAL PROCEDURES - STANDARD OPERATING PROCEDURES - COCKPIT PREPARATION「DEPARTURE BRIEFING」（PRO-NOR-SOP-06-(17)）',
    head: 'DEPARTURE BRIEFING', action: 'PERFORM (BOTH)', lead: '',
    rows: [
      { step: '1', both: `Cockpit door closed - Set an environment with no distraction${sup(1)}` },
      { step: '2a', pm: `Plan${sup(2)}${ul(['T.O RWY (Intersection)', 'SID designator', 'First cleared altitude', 'MSA/MORA for climb trajectory', 'Extra fuel and time'])}` },
      { step: '2b', pf: `Plan${sup(2)}${ul(['Hotspots of planned taxi route', 'Stop margin for RTO', 'EOSID', 'Return/diversion considerations', 'Special operation', 'Non-standard operation'])}` },
      { step: '3a', pm: `Identified THREATS${sup(3)}` },
      { step: '3b', pf: `Identified THREATS${sup(3)}` },
      { step: '4', both: `MITIGATIONS${sup(4)}` },
      { step: '5', both: `MISCELLANEOUS${sup(5)}` },
    ],
    expl: [
      ['Step 1', 'BOTH', 'Cockpit door closed - Set an environment with no distraction', [
        'コックピットのドアを閉め、話しかけられたり作業を遮られたりしない状態をつくってからブリーフィングを始める。',
        '質のよいブリーフィングには中断を減らすことが大切で、機長（PIC）が妨げになりそうなことを見越して、この Step を整える。途中で中断されたら、中断が起きた Step の最初からやり直す。']],
      ['Step 2a', 'PM', 'Plan', [
        'PM が先に、出発の計画（PLAN）の主な項目をブリーフィングする。PF が FMS を準備し、PM がそれを確認したあとで、二人が出発から上昇までの経路を同じように思い描けるようにするため。',
        'PLAN のブリーフィングは、ふつう要点だけを話す。SOP の各項目で行った FMS の細かい設定や確認を、そのまま繰り返すものではない。'], [
        ['T.O RWY (Intersection)', '離陸に使う滑走路。滑走路の途中の誘導路から離陸する（インターセクション離陸）場合は、その位置も確認する。'],
        ['SID designator', '出発方式（SID）の名称を確認する。'],
        ['First cleared altitude', '最初に許可されている高度を確認する。'],
        ['MSA/MORA for climb trajectory', '離陸後の上昇経路に沿った最低安全高度（MSA／MORA）を確認する。'],
        ['Extra fuel and time', '余分に積んでいる燃料と、その燃料で飛べる時間を確認する。']]],
      ['Step 2b', 'PF', 'Plan', [
        'PM のあと、PF がブリーフィングする。予定している地上走行経路にホットスポットがあればそれを話し、少なくとも次の項目を考える。PF は、適用する Special Operations や Supplementary procedures も確認する。'], [
        ['Hotspots of planned taxi route', '予定している地上走行経路にあるホットスポット（滑走路への誤進入などが起きやすい場所）を確認する。OM では、地上走行経路に滑走路の横断が含まれる場合、Departure Briefing で PF と PM が地上走行経路や、滑走路と誘導路の位置関係を確認し、チャートの Hot Spot などにも留意するとしている。'],
        ['Stop margin for RTO', '離陸を中止（RTO）したときに、滑走路内で止まれる余裕があるかを確認する。'],
        ['EOSID', 'エンジンが1発停止した場合の標準計器出発方式（EOSID）。EOSID が定められていない場合は、エンジン停止時に飛ぶ経路を確認する。'],
        ['Return/diversion considerations', '離陸後に出発空港へ引き返して着陸する場合や、他の空港へ向かう（ダイバート）場合に考えておくこと（天候や重量など）。'],
        ['Special operation', 'この便で適用する特別な運航（AOM の SPECIAL OPERATIONS に書かれているもの）があれば確認する。'],
        ['Non-standard operation', '通常とは異なる運航があれば確認する。']]],
      ['Step 3a', 'PM', 'Identified THREATS', [
        'PM が、出発までの準備の中で見つけた脅威（THREATS）をブリーフィングする。']],
      ['Step 3b', 'PF', 'Identified THREATS', [
        'PF が、必要であれば、PM が挙げたもの以外の脅威を付け加える。']],
      ['Step 4', 'BOTH', 'MITIGATIONS', [
        'PF と PM が、見つけた脅威への対策（MITIGATIONS）を話し合い、どうするか合意する。']],
      ['Step 5', 'BOTH', 'MISCELLANEOUS', [
        'ここまでの Step に入っていない追加の項目を確認する。例として、離陸後のオートメーションの使い方、まだ話していない Supplementary procedures、オブザーバーの安全に関するブリーフィングと任務、危険物の搭載がある。']],
    ],
    notes: [
      ['(1)', '質のよいブリーフィングのためには、中断をできるだけ減らすことが大切。コックピットのドアは閉めておく。機長（PIC）が、妨げになりそうなことを見越してこの Step を管理する。途中で中断された場合は、中断が起きた Step の最初から再開する。', null],
      ['(2)', 'PM が先に PLAN の主な項目をブリーフィングする。これは、SOP に従って PF が FMS を準備し PM が確認したあとで、二人のパイロットが出発から上昇までの経路を同じように思い描けるようにするため。そのあと PF が、予定している地上走行経路のホットスポットがあればそれを話し、少なくとも次の項目を考える。', ['離陸中止（RTO）についての考慮（止まれる余裕が分かればそれ）', 'EOSID／エンジン停止時の経路', '必要な場合の、引き返しての着陸やダイバートについての考慮（天候・重量）'], 'PF は、適用する Special Operations や Supplementary procedures を確認する。PLAN のブリーフィングは、ふつう要点だけの説明にする。SOP の各項目で行った、FMS の経路の細かい設定や確認を、ふつうは繰り返さない。'],
      
      ['(3)', 'PM が、運航の準備を通して見つけた脅威をブリーフィングする。PF は必要であれば追加の脅威を示す。', null],
      ['(4)', 'PF と PM が、見つけた脅威への対策を話し合い、合意する。', null],
      ['(5)', 'MISCELLANEOUS は、追加の項目を考えるためのもの。例は次のとおり。', ['離陸後のオートメーションの使い方', 'まだブリーフィングしていない Supplementary procedures', 'オブザーバーの安全に関するブリーフィングと任務', '危険物の搭載']],
    ],
  };

  const ARR = {
    id: 'arr', title: 'ARRIVAL BRIEFING',
    source: '出典：AOM REV32 PROCEDURES - NORMAL PROCEDURES - STANDARD OPERATING PROCEDURES - DESCENT PREPARATION「ARRIVAL BRIEFING」（PRO-NOR-SOP-16-(7)、注(5)は PRO-NOR-SOP-16-(8)）',
    head: 'ARRIVAL BRIEFING', action: 'PERFORM (BOTH)', lead: 'The structure and minimum items of the arrival briefing are:',
    rows: [
      { step: '1', both: `Set an environment with no distraction${sup(1)}` },
      { step: '2a', pm: `Plan${sup(2)}${ul(['STAR/Transition Designator', 'MORA/MOCA/MSA for planned trajectory', 'Runway and type of approach', 'Approach minimum', 'Go-around trajectory', 'Extra fuel and time'])}` },
      { step: '2b', pf: `Plan${sup(2)}${ul(['Guidance for approach', 'Landing flaps setting', 'Stop margin', 'Use of reverse thrust', 'Use of autobrake', 'Planned runway exit', 'Hotspots for taxi-in', 'Special operation', 'Non-standard operation'])}` },
      { step: '3a', pm: `Identified THREATS${sup(3)}` },
      { step: '3b', pf: `Identified THREATS${sup(3)}` },
      { step: '4', both: `MITIGATIONS${sup(4)}` },
      { step: '5', both: `MISCELLANEOUS${sup(5)}` },
    ],
    expl: [
      ['Step 1', 'BOTH', 'Set an environment with no distraction', [
        '話しかけられたり作業を遮られたりしない状態をつくってからブリーフィングを始める。',
        '降下の準備と到着ブリーフィングは、降下開始点（Top of Descent）より前に終えておく。降下開始点より前に十分な時間をとることで、妨げを減らせる。機長（PIC）が、妨げになりそうなことを見越してこの Step を管理する。途中で中断されたら、中断が起きた Step の最初からやり直す。']],
      ['Step 2a', 'PM', 'Plan', [
        'PM が先に、到着の計画（PLAN）の主な項目をブリーフィングする。PF が FMS を準備し、PM がそれを確認したあとで、二人が到着から進入までの経路を同じように思い描けるようにするため。',
        'PLAN のブリーフィングは、ふつう要点だけを話す。SOP の各項目で行った FMS の細かい設定や確認を、そのまま繰り返すものではない。'], [
        ['STAR/Transition Designator', '到着方式（STAR）とトランジションの名称を確認する。'],
        ['MORA/MOCA/MSA for planned trajectory', '予定している経路に沿った最低安全高度（MORA／MOCA／MSA）を確認する。'],
        ['Runway and type of approach', '着陸する滑走路と、進入方式の種類を確認する。'],
        ['Approach minimum', '進入の最低気象条件（ミニマム）を確認する。'],
        ['Go-around trajectory', 'ゴーアラウンドになったときに飛ぶ経路を確認する。'],
        ['Extra fuel and time', '余分に積んでいる燃料と、その燃料で飛べる時間を確認する。']]],
      ['Step 2b', 'PF', 'Plan', [
        'PM のあと、PF が着陸について自分が考えていることをブリーフィングする。'], [
        ['Guidance for approach', '進入で使う誘導の方法を確認する。'],
        ['Landing flaps setting', '着陸するときのフラップの設定を確認する。'],
        ['Stop margin', '着陸して止まれる余裕があるかを確認する。'],
        ['Use of reverse thrust', '逆推力を使うかどうかを確認する。'],
        ['Use of autobrake', 'オートブレーキの使い方を確認する。'],
        ['Planned runway exit', '着陸後に滑走路から出る予定の誘導路を確認する。'],
        ['Hotspots for taxi-in', '着陸後、駐機場までの地上走行経路にあるホットスポットを確認する。OM では、地上走行経路に滑走路の横断が含まれる場合、Arrival Briefing で PF と PM が地上走行経路や、滑走路と誘導路の位置関係を確認し、チャートの Hot Spot などにも留意するとしている。'],
        ['Special operation', 'この便で適用する特別な運航（AOM の SPECIAL OPERATIONS に書かれているもの）があれば確認する。'],
        ['Non-standard operation', '通常とは異なる運航があれば確認する。']]],
      ['Step 3a', 'PM', 'Identified THREATS', [
        'PM が、見つけた脅威（THREATS）をブリーフィングする。']],
      ['Step 3b', 'PF', 'Identified THREATS', [
        'PF が、必要であれば、PM が挙げたもの以外の脅威を付け加える。']],
      ['Step 4', 'BOTH', 'MITIGATIONS', [
        'PF と PM が、見つけた脅威への対策（MITIGATIONS）を話し合い、どうするか合意する。']],
      ['Step 5', 'BOTH', 'MISCELLANEOUS', [
        'ここまでの Step に入っていない追加の項目を確認する。例として、Special Operations、まだ話していない Supplementary procedures がある。']],
    ],
    notes: [
      ['(1)', '質のよいブリーフィングのためには、中断をできるだけ減らすことが大切。降下開始点（Top of Descent）より前に適切な時間をとることで、妨げを減らせる。機長（PIC）が、妨げになりそうなことを見越してこの Step を管理する。途中で中断された場合は、中断が起きた Step の最初から再開する。', null],
      ['(2)', 'PM が先に PLAN の主な項目をブリーフィングする。これは、SOP に従って PF が FMS を準備し PM が確認したあとで、二人のパイロットが到着から進入までの経路を同じように思い描けるようにするため。PF は、着陸について自分が考えていることをブリーフィングする。PLAN のブリーフィングは、ふつう要点だけの説明にする。SOP の各項目で行った、FMS の経路の細かい設定や確認を繰り返すものではない。', null],
      ['(3)', 'PM が、見つけた脅威をブリーフィングする。PF は必要であれば追加の脅威を示す。', null],
      ['(4)', 'PF と PM が、見つけた脅威への対策を話し合い、合意する。', null],
      ['(5)', 'MISCELLANEOUS は、追加の項目を考えるためのもの。例は次のとおり。', ['Special Operations', 'まだブリーフィングしていない Supplementary procedures']],
    ],
  };

  function table(b) {
    const rows = b.rows.map((r) => {
      const cells = r.both !== undefined
        ? `<td class="bf-both" colspan="2">${r.both}</td>`
        : `<td class="bf-pf">${r.pf || ''}</td><td class="bf-pm">${r.pm || ''}</td>`;
      return `<tr><th class="bf-step" scope="row">${esc(r.step)}</th>${cells}</tr>`;
    }).join('');
    return `<table class="bf-tbl"><thead><tr><th class="bf-step">Step</th><th>PF</th><th>PM</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function expl(b) {
    return `<h4 class="bf-h">各項目の解説</h4>` + b.expl.map(([st, who, name, paras, items]) => `<div class="bf-ex">
      <div class="bf-ex-h"><span class="bf-ex-step">${esc(st)}</span><span class="bf-ex-who">${esc(who)}</span><span class="bf-ex-name">${esc(name)}</span></div>
      ${paras.map((p) => `<p class="bf-p">${esc(p)}</p>`).join('')}
      ${items ? `<dl class="bf-dl">${items.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
    </div>`).join('');
  }

  // DEPARTURE の注記 (2) の要約は B 案：1つの (2) に、文 → 3つの箇条書き → 続く文（龍斗さん 2026-12-18 12:55 JST「B 案（(2) ひとつにまとめる）」）
  function notes(b) {
    return `<h4 class="bf-h">表の下の注記（要約）</h4><div class="bf-notes">${b.notes.map(([n, t, list, after]) => `<div class="bf-note"><span class="bf-note-n">${esc(n)}</span><div><p class="bf-p">${esc(t)}</p>${list ? `<ul class="bf-nl">${list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}${after ? `<p class="bf-p">${esc(after)}</p>` : ''}</div></div>`).join('')}</div>`;
  }

  function fixedPart(b) {
    return `<h3 class="manual-title">${esc(b.title)}</h3><p class="manual-source">${esc(b.source)}</p>${table(b)}`;
  }
  function scrollPart(b) {
    return `${expl(b)}${notes(b)}`;
  }

  const LS_KIND = 'fb.briefingKind';
  function savedKind() {
    try { const v = global.FBSel ? global.FBSel.get(LS_KIND) : null; return v === 'arr' ? 'arr' : 'dep'; } catch (e) { return 'dep'; }
  }
  function saveKind(k) {
    try { if (global.FBSel) global.FBSel.set(LS_KIND, k); } catch (e) { /* ignore */ }
  }

  function setupBriefing() {
    const root = document.getElementById('briefing-root');
    if (!root) return;
    root.innerHTML = `<div class="chips manual-sub bf-kind" role="tablist"><button class="chip" type="button" data-kind="dep">DEPARTURE</button><button class="chip" type="button" data-kind="arr">ARRIVAL</button></div>`
      + `<article class="manual-card bf-card"></article>`;
    const card = root.querySelector('.bf-card');
    const show = (k, save) => {
      const b = k === 'arr' ? ARR : DEP;
      root.querySelectorAll('.bf-kind .chip').forEach((c) => { const on = c.dataset.kind === b.id; c.classList.toggle('active', on); c.setAttribute('aria-selected', on ? 'true' : 'false'); });
      card.innerHTML = fixedPart(b) + scrollPart(b);
      if (save) saveKind(b.id);
    };
    root.querySelector('.bf-kind').addEventListener('click', (ev) => { const c = ev.target.closest('.chip'); if (c) show(c.dataset.kind, true); });
    // BRIEFING を開いたとき・アプリを前面に戻したときに、保存が 30 分を過ぎていれば DEPARTURE に戻す
    const refresh = () => show(savedKind(), false);
    root.bfRefresh = refresh;
    document.getElementById('manual-sub')?.addEventListener('click', (ev) => { const c = ev.target.closest('.chip'); if (c && c.dataset.sub === 'briefing') refresh(); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
    refresh();
  }

  global.setupBriefing = setupBriefing;
})(typeof window !== 'undefined' ? window : globalThis);
