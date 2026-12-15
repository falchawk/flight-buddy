// SWIM のメンテナンス時間帯（龍斗さん 2026-12-15 22:58「それでいいよ。今後メンテナンスの時は勝手にそうしていいよ」）。
// 時間帯の一覧は FB_SWIM_MAINTENANCE_FILE（既定 /workspace/fb-staging/swim-maintenance.json。リポジトリ外）に置く。
//   { "windows": [ { "start_utc": "2026-12-16T13:00:00Z", "end_utc": "2026-12-16T18:00:00Z", "source": "..." } ] }
// start_utc 以上 end_utc 未満の間は SWIM へ一切問い合わせない。終わった時間帯は無視されるので、終了後は自動で元に戻る。
// ファイルが無いときは時間帯なし。ファイルはあるのに読めない・形式が違うときは、時間帯の中かどうか分からないので問い合わせない（安全側）。
'use strict';
const fs = require('fs');
const FILE = () => process.env.FB_SWIM_MAINTENANCE_FILE || '/workspace/fb-staging/swim-maintenance.json';

function nowMs() {
  const v = process.env.FB_SWIM_NOW;   // テスト用の時計（例 2026-12-16T14:00:00Z）
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : Date.now();
}

const parseUtc = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(s) ? Date.parse(s) : NaN);

/** メンテナンス中なら { start_utc, end_utc, source } または { invalid: true }、そうでなければ null。 */
function activeWindow(now = nowMs(), file = FILE()) {
  let txt;
  try { txt = fs.readFileSync(file, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? null : { invalid: true }; }
  let list;
  try {
    const d = JSON.parse(txt);
    list = Array.isArray(d) ? d : d && d.windows;
    if (!Array.isArray(list)) return { invalid: true };
  } catch (_e) { return { invalid: true }; }
  let invalid = false;
  for (const w of list) {
    const s = parseUtc(w && w.start_utc);
    const e = parseUtc(w && w.end_utc);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) { invalid = true; continue; }
    if (now >= s && now < e) return { start_utc: w.start_utc, end_utc: w.end_utc, source: w.source || null };
  }
  return invalid ? { invalid: true } : null;
}

module.exports = { activeWindow };
