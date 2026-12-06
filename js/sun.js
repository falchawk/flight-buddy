// 日の出・日没。式は NOAA Solar Calculator（Meeus『Astronomical Algorithms』）。完全オフライン計算。scripts/build_pack.py の sun_times と同じ式。
// 国立天文台 暦計算室の値との比較（6空港×春分・夏至・秋分・冬至）で誤差 最大0.6分（旧 USNO Almanac for Computers 式は最大1.6分）。
(function () {
  const rad = (d) => (d * Math.PI) / 180, deg = (r) => (r * 180) / Math.PI;
  // NOAA Solar Calculator（NOAA Global Monitoring Laboratory）の日の出・日没の式。Jean Meeus『Astronomical Algorithms』にもとづく。
  // 大気差と太陽の半径を含む天頂角 90.833°。時刻は太陽の位置をその時刻で計算し直して3回詰める。戻り値は UTC の ms（極夜・白夜は null）
  const jd0 = (y, m, d) => { if (m <= 2) { y -= 1; m += 12; } const A = Math.floor(y / 100), B = 2 - A + Math.floor(A / 4); return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + B - 1524.5; };
  function sunPos(jd) {
    const t = (jd - 2451545) / 36525;
    const l0 = (((280.46646 + t * (36000.76983 + t * 0.0003032)) % 360) + 360) % 360;
    const mA = 357.52911 + t * (35999.05029 - 0.0001537 * t), mr = rad(mA);
    const ecc = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
    const c = Math.sin(mr) * (1.914602 - t * (0.004817 + 0.000014 * t)) + Math.sin(2 * mr) * (0.019993 - 0.000101 * t) + Math.sin(3 * mr) * 0.000289;
    const om = rad(125.04 - 1934.136 * t);
    const lam = l0 + c - 0.00569 - 0.00478 * Math.sin(om);
    const eps = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(om);
    const decl = Math.asin(Math.sin(rad(eps)) * Math.sin(rad(lam)));
    let y = Math.tan(rad(eps) / 2); y *= y;
    const l0r = rad(l0);
    const eqt = 4 * deg(y * Math.sin(2 * l0r) - 2 * ecc * Math.sin(mr) + 4 * ecc * y * Math.sin(mr) * Math.cos(2 * l0r) - 0.5 * y * y * Math.sin(4 * l0r) - 1.25 * ecc * ecc * Math.sin(2 * mr));
    return { decl, eqt };
  }
  function calc(lat, lon, y, m, d, rising) {
    const J = jd0(y, m, d);
    let tm = 720, ok = true;
    for (let i = 0; i < 4; i++) {
      const { decl, eqt } = sunPos(J + tm / 1440);
      const cosH = Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(decl)) - Math.tan(rad(lat)) * Math.tan(decl);
      if (cosH > 1 || cosH < -1) { ok = false; break; }
      const h = deg(Math.acos(cosH));
      tm = 720 - 4 * lon - eqt + (rising ? -4 * h : 4 * h);
    }
    return ok ? Date.UTC(y, m - 1, d) + tm * 60000 : null;
  }
  // dateStr: "YYYY-MM-DD"（JSTの日付）→ {sunrise, sunset} JSTの "HH:MM"
  function sunTimesJst(lat, lon, dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const fmt = (ms, want) => {
      if (ms == null) return null;
      ms += 30000;   // 分に四捨五入
      const jst = new Date(ms + 9 * 3600000);
      const day = jst.toISOString().slice(0, 10);
      if (day < want) ms += 86400000; else if (day > want) ms -= 86400000;
      return new Date(ms + 9 * 3600000).toISOString().slice(11, 16);
    };
    return { sunrise: fmt(calc(lat, lon, y, m, d, true), dateStr), sunset: fmt(calc(lat, lon, y, m, d, false), dateStr) };
  }
  // 海外空港：その空港の現地の日付 dateStr の日の出・日没を、現地時間（IANA tz・夏時間込み）の "HH:MM" で。offset は "UTC-5" など
  function sunTimesLocal(lat, lon, dateStr, tz) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const parts = (ms) => { const p = {}; for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value; return p; };
    const fmt = (ms) => {
      if (ms == null) return null;
      ms += 30000;   // 分に四捨五入
      let p = parts(ms); let day = `${p.year}-${p.month}-${p.day}`;
      if (day < dateStr) { ms += 86400000; p = parts(ms); } else if (day > dateStr) { ms -= 86400000; p = parts(ms); }
      day = `${p.year}-${p.month}-${p.day}`;
      return day === dateStr ? `${String(+p.hour % 24).padStart(2, '0')}:${p.minute}` : null;
    };
    const noon = Date.UTC(y, m - 1, d, 12) - lon / 15 * 3600000;
    const pn = parts(noon), offMin = Math.round((Date.UTC(+pn.year, +pn.month - 1, +pn.day, +pn.hour % 24, +pn.minute) - Math.floor(noon / 60000) * 60000) / 60000);
    const offset = `UTC${offMin >= 0 ? '+' : '-'}${Math.floor(Math.abs(offMin) / 60)}${Math.abs(offMin) % 60 ? ':' + String(Math.abs(offMin) % 60).padStart(2, '0') : ''}`;
    return { sunrise: fmt(calc(lat, lon, y, m, d, true)), sunset: fmt(calc(lat, lon, y, m, d, false)), offset };
  }
  const api = { sunTimesJst, sunTimesLocal, calc };
  if (typeof window !== 'undefined') window.FBSun = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
