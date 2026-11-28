// MANUALS（規程類）。項目を FB_MANUALS に足すとタブに並ぶ
(function (global) {
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // 出典：OM REV145（20261201）＝REV144 と同文。Operations Manual Supplement
  // 2－S6「8. Turbulence の強度について」の表「Turbulence 強度判定基準」（2－S7、改訂：REV55、発効：14/03/2017）。
  // 文言・行・列は OM 表のまま（言い換え・要約・翻訳・追加なし）。EXTREME の機内の動き・機内サービスは原文どおり空欄。
  const TURB_TABLE = {
    id: 'turbulence-intensity',
    title: '表： Turbulence 強度判定基準',
    source: 'Operations Manual Supplement　8. Turbulence の強度について　2－S7　改訂：REV55　発効：14/03/2017',
    headers: { intensity: 'Turbulence の強度', code: '略号', aircraft: '機体の動き', cabin: '機内の動き', service: '機内サービス' },
    groups: [
      {
        name: 'LIGHT', nameJa: '（弱）', codeClass: 'lgt',
        aircraft: '高度および／または姿勢（ Pitch、Roll、Yaw ）にわずかで不規則な変化が一時的に生じる。',
        cabin: '搭乗者は Seat BeltまたはShoulder Harnessに多少締めつけられるように感じることがある。固縛されていない物は多少動くことがある。歩行はほとんど支障ない。',
        services: [
          { name: 'LIGHT MINUS', code: 'LGTM', codeClass: 'lgtm', service: '支障なく実施できる。' },
          { name: 'LIGHT', code: 'LGT', codeClass: 'lgt', service: '実施可能であるが、注意を要する。' },
          { name: 'LIGHT PLUS', code: 'LGTP', codeClass: 'lgtp', service: '実施には非常に慎重さを要し、一時的ではあるが実施を見合わせることもある。' }
        ]
      },
      {
        name: 'MODERATE', nameJa: '（並）', code: 'MOD', codeClass: 'mod',
        aircraft: '強さが違うだけで、Light Turbulence と同様である。高度および／または姿勢の変化は生じるが、常時、機のコントロールは可能である。通常指示対気速度に変動を生じることが多い。',
        cabin: '搭乗者は、 Seat BeltまたはShoulder Harnessにかなり締めつけられるように感じる。固縛されていない物は移動する。歩行は困難である。',
        service: '実施は困難である。'
      },
      {
        name: 'SEVERE', nameJa: '（強）', code: 'SEV', codeClass: 'sev',
        aircraft: '高度および／または姿勢に大きく急激な変化が生じる。通常指示対気速度に大きな変動を生じることが多い。機のコントロールが一時的に不能になることがある。',
        cabin: '搭乗者は、 Seat BeltまたはShoulder Harnessに激しく押しつけられる。固縛されていない物は、ほうり上げられる。歩行は不可能である。',
        service: '実施は不可能である。'
      },
      {
        name: 'EXTREME', nameJa: '（強烈）', code: 'EXT', codeClass: 'ext',
        aircraft: '機が激しく上下し、コントロールがほとんど不可能となる。機体構造に損傷を生じることがある。',
        cabin: '',
        service: ''
      }
    ]
  };

  const SECTIONS = [TURB_TABLE];

  function codeBadge(code, cls) {
    if (!code) return '';
    return `<span class="tu-code tu-${esc(cls)}">${esc(code)}</span>`;
  }

  function field(label, text) {
    return `<div class="tu-field">
      <div class="tu-k">${esc(label)}</div>
      <div class="tu-v">${esc(text)}</div>
    </div>`;
  }

  function renderGroup(g, headers) {
    if (g.services) {
      const badges = g.services.map((s) => (
        `<span class="tu-sub">` +
          `<span class="tu-sub-name">${esc(s.name)}</span>` +
          codeBadge(s.code, s.codeClass) +
        `</span>`
      )).join('');
      const svcRows = g.services.map((s) => (
        `<div class="tu-svc-row">` +
          codeBadge(s.code, s.codeClass) +
          `<div class="tu-v">${esc(s.service)}</div>` +
        `</div>`
      )).join('');
      return `<article class="tu-group tu-${esc(g.codeClass)}">
        <header class="tu-head">
          <div class="tu-name">${esc(g.name)} <span class="tu-ja">${esc(g.nameJa)}</span></div>
          <div class="tu-subs">${badges}</div>
        </header>
        ${field(headers.aircraft, g.aircraft)}
        ${field(headers.cabin, g.cabin)}
        <div class="tu-field">
          <div class="tu-k">${esc(headers.service)}</div>
          <div class="tu-svc">${svcRows}</div>
        </div>
      </article>`;
    }
    return `<article class="tu-group tu-${esc(g.codeClass)}">
      <header class="tu-head">
        <div class="tu-name">${esc(g.name)} <span class="tu-ja">${esc(g.nameJa)}</span></div>
        ${codeBadge(g.code, g.codeClass)}
      </header>
      ${field(headers.aircraft, g.aircraft)}
      ${field(headers.cabin, g.cabin)}
      ${field(headers.service, g.service)}
    </article>`;
  }

  function renderTurbulence(sec) {
    return `<article class="manual-card" id="manual-${esc(sec.id)}">
      <h3 class="manual-title">${esc(sec.title)}</h3>
      <p class="manual-source">${esc(sec.source)}</p>
      <div class="tu-list">
        ${sec.groups.map((g) => renderGroup(g, sec.headers)).join('')}
      </div>
    </article>`;
  }

  function renderSection(sec) {
    if (sec.groups) return renderTurbulence(sec);
    return `<article class="manual-card" id="manual-${esc(sec.id)}">
      <h3 class="manual-title">${esc(sec.title)}</h3>
      ${sec.source ? `<p class="manual-source">${esc(sec.source)}</p>` : ''}
      ${sec.bodyHtml || ''}
    </article>`;
  }

  function setupManuals() {
    const root = document.getElementById('manuals-list');
    if (!root) return;
    root.innerHTML = SECTIONS.map(renderSection).join('');
  }

  global.FB_MANUALS = SECTIONS;
  global.setupManuals = setupManuals;
})(window);
