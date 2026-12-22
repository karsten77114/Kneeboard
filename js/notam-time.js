// notam-time.js — 判讀停用時段與本班時間的關係（純函式，全部以 UTC 計算）
//
// 結論只有四種：direct 直接影響、near 間接（前後接近或僅短暫檢查）、none 不影響、check 待確認。
// 原則：任何看不懂的時段一律 check，不可猜成不影響。
const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const MON = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const DOW = ['SUN','MON','TUE','WED','THU','FRI','SAT'];
const hm = s => (+s.slice(0, 2)) * 60 + (+s.slice(2, 4));
const okTime = s => +s.slice(0, 2) <= 24 && +s.slice(2, 4) < 60 && hm(s) <= 1440;

// 各角色的使用時段（分鐘）：起飛看離場後 45 分內；到達看落地前 45 分；備降往後 90 分；航路看整段航程
const USE = {
  dep:  (o, i) => [o, o + 45 * MIN, 2 * HOUR],
  dest: (o, i) => [i - 45 * MIN, i + 10 * MIN, 2 * HOUR],
  altn: (o, i) => [i, i + 90 * MIN, 2 * HOUR],
  enr:  (o, i) => [o, i, HOUR],
};
export function flightTimes(date, std, sta) {
  const d = String(date || '').replace(/-/g, '').match(/^(\d{4})(\d{2})(\d{2})$/);
  const t = s => { const m = String(s || '').match(/^(\d{1,2}):?(\d{2})/); return m ? +m[1] * 60 + +m[2] : null; };
  const a = t(std), b = t(sta);
  if (!d || a === null || b === null) return null;
  const base = Date.UTC(+d[1], d[2] - 1, +d[3]);
  return { off: base + a * MIN, on: base + (b < a ? b + 1440 : b) * MIN };
}

// ── 有效期間 ─────────────────────────────────────────────────────────
function _stamp(s, end) {
  const t = s.trim();
  if (/^(?:UFN|PERM)/.test(t)) return Infinity;
  if (/^WIE|^WEF$/.test(t)) return -Infinity;
  let m = t.match(/^(\d{2})(\d{2})(\d{2})(\d{4})$/);
  if (m) return Date.UTC(2000 + +m[1], m[2] - 1, +m[3]) + hm(m[4]) * MIN;
  m = t.match(/^(?:(\d{4}) ?(?:UTC)? ?)?(\d{1,2}) ?([A-Z]{3}) ?(?:20)?(\d{2})(?: (\d{4}) ?(?:UTC)?)?/);
  if (!m || !MON.includes(m[3])) return null;
  const time = m[1] || m[5];
  return Date.UTC(2000 + +m[4], MON.indexOf(m[3]), +m[2]) + (time ? hm(time) * MIN : end ? DAY - MIN : 0);
}
// 回傳 [起, 迄]；沒寫或看不懂時視為持續有效（偏向列為影響）
export function parseValidity(text) {
  const p = String(text || '').toUpperCase().split(/\s*(?:-|\bTILL?\b)\s*/);
  if (p.length < 2) return [-Infinity, Infinity];
  return [_stamp(p[0], false) ?? -Infinity, _stamp(p[1], true) ?? Infinity];
}

// ── 時段規則：{ match(Date) , start, end } ───────────────────────────
// 例：DAILY 0830-1430／MON WED FRI 2200-0100／DEC 07-11 14-18 1330-2100, JAN 05-08 1330-2100／DAILY 0800-1200 EXC SUN
export function parseSchedule(text) {
  const toks = String(text || '').toUpperCase().replace(/\bUTC\b/g, ' ').replace(/[,.]/g, ' ').replace(/\s*-\s*/g, '-').trim().split(/\s+/);
  const rules = [];
  let month = null, days = [], exc = false, timesSeen = false, excluded = [];
  const addDay = f => {
    if (exc) { excluded.push(f); return; }
    if (timesSeen) { days = []; timesSeen = false; }
    days.push(f);
  };
  for (const k of toks) {
    let m;
    if (!k || k === 'AND' || k === 'EVERY') continue;
    if (/^(?:DAILY|DLY)$/.test(k)) addDay(() => true);
    else if (k === 'EXC') exc = true;
    else if (MON.includes(k)) month = MON.indexOf(k);
    else if (DOW.includes(k)) { const w = DOW.indexOf(k); addDay(d => d.getUTCDay() === w); }
    else if ((m = k.match(/^([A-Z]{3})-([A-Z]{3})$/)) && DOW.includes(m[1]) && DOW.includes(m[2])) {
      const a = DOW.indexOf(m[1]), n = (DOW.indexOf(m[2]) - a + 7) % 7;
      addDay(d => (d.getUTCDay() - a + 7) % 7 <= n);
    } else if ((m = k.match(/^(\d{4})-(\d{4})$/)) && okTime(m[1]) && okTime(m[2])) {
      if (exc) return null;
      const match = days.length ? days : [() => true];
      rules.push({ match: d => match.some(f => f(d)), start: hm(m[1]), end: hm(m[2]) });
      timesSeen = true;
    } else if ((m = k.match(/^(\d{1,2})(?:-(\d{1,2}))?$/)) && +m[1] >= 1 && +(m[2] || m[1]) <= 31 && +(m[2] || m[1]) >= +m[1]) {
      const a = +m[1], b = +(m[2] || m[1]), mo = month;
      addDay(d => (mo === null || d.getUTCMonth() === mo) && d.getUTCDate() >= a && d.getUTCDate() <= b);
    } else return null;
  }
  if (!rules.length || (days.length && !timesSeen)) return null;   // 只有日期、沒有時間：不猜
  return rules.map(r => ({ ...r, match: d => r.match(d) && !excluded.some(f => f(d)) }));
}

// 句中所有時段，不管日期
export const parseTimes = text => [...text.toUpperCase().matchAll(/\b(\d{4}) ?(?:UTC)? ?(?:-|TO) ?(\d{4})(?!\d)/g)]
  .filter(m => okTime(m[1]) && okTime(m[2])).map(m => ({ match: () => true, start: hm(m[1]), end: hm(m[2]) }));

// 內文句子：BTN 1730-2130UTC ON EVERY SUN AND WED／EVERY TUE 0830-1030 RWY…
export function parseSentence(text) {
  const t = text.toUpperCase();
  const times = [...t.matchAll(/\b(\d{4}) ?(?:UTC)? ?(?:-|TO) ?(\d{4})(?!\d)/g)].filter(m => okTime(m[1]) && okTime(m[2]));
  if (!times.length) return null;
  const daily = /\b(?:DAILY|DLY|EVERY ?DAY)\b/.test(t);
  const wd = daily ? [] : [...(t.match(/\bEVERY ((?:(?:SUN|MON|TUE|WED|THU|FRI|SAT)[A-Z]*(?:, ?| AND | & |\/| )*)+)/)?.[1] || '').matchAll(/SUN|MON|TUE|WED|THU|FRI|SAT/g)].map(m => DOW.indexOf(m[0]));
  if ((!daily && !wd.length) || /\bEXC/.test(t)) return null;
  return times.map(m => ({ match: d => daily || wd.includes(d.getUTCDay()), start: hm(m[1]), end: hm(m[2]) }));
}

// 桃園公司公告的關閉表：每條跑道下列「時段 + DLY／ODD／EVEN DAYS（含例外日）」
export function parseClosureTable(raw, runwaysOf) {
  const out = new Map();
  let rwys = [], row = null;
  const close = () => {
    if (!row) return;
    const t = row.text, dates = [...t.matchAll(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC) (\d{1,2})\b/g)].map(m => `${MON.indexOf(m[1])}/${+m[2]}`);
    const listed = d => dates.includes(`${d.getUTCMonth()}/${d.getUTCDate()}`);
    const match = /^DLY|^DAILY/.test(t) ? () => true
      : /^ODD DAYS/.test(t) ? d => d.getUTCDate() % 2 === 1 && !listed(d)
      : /^EVEN DAYS/.test(t) ? d => d.getUTCDate() % 2 === 0 || listed(d) : null;
    for (const r of rwys) {
      const e = out.get(r) || { rules: [], unknown: false };
      if (match) e.rules.push({ match, start: row.start, end: row.end }); else e.unknown = true;
      out.set(r, e);
    }
    row = null;
  };
  for (const line of raw.toUpperCase().split('\n')) {
    const l = line.trim();
    const m = l.match(/^(\d{4})-(\d{4})\s+(.*)$/);
    if (/^RWY .*CLOSING PERIOD/.test(l)) { close(); rwys = runwaysOf(l); }
    else if (m && okTime(m[1]) && okTime(m[2])) { close(); row = { start: hm(m[1]), end: hm(m[2]), text: m[3] }; }
    else if (/^-{5,}/.test(l)) close();
    else if (row) row.text += ` ${l}`;
  }
  close();
  return out;
}

// ── 比對 ─────────────────────────────────────────────────────────────
// plan：{ valid:[起,迄], rules:null|[], minor:bool, unknown:bool }；rules 為 null 代表有效期間內全時停用
export function judge(plan, role, flight) {
  if (plan.maybe?.length && flight) {
    const { maybe, ...rest } = plan, main = judge(rest, role, flight), alt = judge({ ...rest, rules: maybe, minor: false }, role, flight);
    return main.v !== 'direct' && alt.v === 'direct' ? { v: 'check', time: alt.time } : main;
  }
  if (!flight) return { v: plan.rules || plan.unknown ? 'check' : 'direct', time: '' };
  const [u0, u1, near] = USE[role](flight.off, flight.on);
  const [v0, v1] = plan.valid;
  let spans;
  if (!plan.rules) spans = [[v0, v1]];
  else {
    spans = [];
    for (let d = Math.floor((u0 - 2 * DAY) / DAY) * DAY; d <= u1 + 2 * DAY; d += DAY) {
      const day = new Date(d);
      for (const r of plan.rules) {
        if (!r.match(day)) continue;
        const a = Math.max(v0, d + r.start * MIN), b = Math.min(v1, d + (r.end <= r.start ? r.end + 1440 : r.end) * MIN);
        if (a < b) spans.push([a, b]);
      }
    }
  }
  const gap = ([a, b]) => a > u1 ? a - u1 : b < u0 ? u0 - b : 0;
  spans.sort((x, y) => gap(x) - gap(y));
  const best = spans[0], g = best ? gap(best) : Infinity;
  const inWindow = v0 <= u1 + near && v1 >= u0 - near;      // 有效期間外，內容看不看得懂都不影響
  const v = g === 0 && !(plan.unknown && !plan.rules) ? 'direct'
    : plan.unknown && inWindow ? 'check'
    : g <= near || (plan.minor && inWindow) ? 'near' : 'none';
  return { v, time: v === 'check' && !plan.rules ? '' : _span(best, u0) };
}
function _span(s, ref) {
  if (!s) return '';
  const [a, b] = s;
  const f = (t, day) => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${day ? `${p(d.getUTCDate())}${MON[d.getUTCMonth()]} ` : ''}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`; };
  const far = t => Math.abs(t - ref) > 2 * DAY;
  const today = t => Math.floor(t / DAY) === Math.floor(ref / DAY);
  if (far(a) && far(b)) return b < ref ? '已結束' : a > ref ? '尚未開始' : '';
  if (far(a)) return `至 ${f(b, !today(b))}Z`;
  if (far(b)) return `${f(a, !today(a))}Z 起`;
  // 跨日很長的要標迄日，否則 0122–0100Z 看不出是隔天
  return `${f(a, !today(a))}–${f(b, b - a > 12 * HOUR && Math.floor(a / DAY) !== Math.floor(b / DAY))}Z`;
}
export const RANK = { none: 0, near: 1, check: 2, direct: 3 };
