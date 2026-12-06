// DUTY：時刻表の時刻（各空港の現地時刻）を UTC の時刻（epoch ms）に直す。夏時間は端末の Intl（tz データ内蔵・オフライン可）が処理。
// 出発＝DUTY の日付・出発空港の現地時刻。到着＝出発より後で最初に来る「到着空港の現地時刻」（日付をまたぐ便・日付変更線をまたぐ便も同じ扱い）。
(function (root) {
  const fmtCache = {};
  function offsetMs(epoch, tz) {   // その瞬間の tz の UTC との差（ms）
    const f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    const p = {}; for (const x of f.formatToParts(new Date(epoch))) p[x.type] = x.value;
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(epoch / 1000) * 1000;
  }
  function localToEpoch(date, hhmm, tz) {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || ''), tm = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
    if (!dm || !tm || !tz) return null;
    const wall = Date.UTC(+dm[1], +dm[2] - 1, +dm[3], +tm[1], +tm[2]);
    try {
      let t = wall - offsetMs(wall, tz);
      t = wall - offsetMs(t, tz);   // 夏時間の切り替わり前後でもう一度合わせる
      return t;
    } catch (e) { return null; }
  }
  const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  // 戻り値 { dep, arr }（epoch ms。分からない方は null）。tzOf(icao) は IANA 名か null
  function legEpochs(date, depIcao, arrIcao, std, sta, tzOf) {
    const dtz = tzOf(depIcao), atz = tzOf(arrIcao);
    const dep = std ? localToEpoch(date, std, dtz) : null;
    let arr = null;
    if (sta && atz) {
      if (dep == null) arr = std ? null : localToEpoch(date, sta, atz);   // 到着時刻だけの行（発着案内）はその日の到着
      else {
        for (let n = -1; n <= 2 && arr == null; n++) {
          const t = localToEpoch(addDays(date, n), sta, atz);
          if (t != null && t > dep && t - dep <= 22 * 3600000) arr = t;
        }
      }
    }
    return { dep, arr };
  }
  const api = { localToEpoch, legEpochs, offsetMs };
  if (typeof window !== 'undefined') window.FBDutyTime = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
