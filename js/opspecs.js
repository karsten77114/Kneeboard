// 公司核准機場（OpSpecs Part C 6.4）與航路相對位置。名單不在公開程式碼裡，由需通行碼的後端提供，本機留一份供離線。
// 名單由 scripts/build_opspecs.py 產生：{ rev, effective, fleets:[…], airports:{ ICAO:[緯度,經度,各機型代碼…] } }
import storage from './services/storage.js';
import { WORKER, hasAccessKey, workerFetch } from './services/access.js';

const KEY = 'opspecs';
const CODES = { R: '定期', A: '備用', P: '臨時', RF: '加油', S: '特殊' };
const FLEET_NAMES = { A21N: 'A321-252NX', A339: 'A330-941', A359: 'A350-941', A35K: 'A350-1041' };
let _loading = null, _checked = 0;

const valid = d => !!(d && d.rev && Array.isArray(d.fleets) && d.airports && typeof d.airports === 'object');
export const opspecs = () => { const d = storage.get(KEY); return valid(d) ? d : null; };

// 每 6 小時最多向後端確認一次；失敗就沿用本機那份
export function loadOpspecs() {
  if (Date.now() - _checked < 6 * 3600000 || !hasAccessKey()) return Promise.resolve(opspecs());
  return _loading ||= (async () => {
    try {
      const r = await workerFetch(`${WORKER}/api/opspecs`, { signal: AbortSignal.timeout(12000) });
      const d = r.ok ? await r.json() : null;
      if (valid(d)) { storage.set(KEY, d); _checked = Date.now(); }
    } catch { /* 離線或後端尚未更新 */ }
    _loading = null;
    return opspecs();
  })();
}

// 本班機型：簡報的 ICAO 機型碼優先，其次是 FPL 內的 -A21N/M。A350 兩型核准機場不同，不可互相代替
export function fleetOf(b) {
  const t = String(b?.aircraft?.aircraftICAOType || '').toUpperCase();
  if (t) return FLEET_NAMES[t] ? t : null;   // 已明示但不支援的機型不可改猜
  return (String(b?.icaoFpl || '').match(/-(A21N|A339|A359|A35K)\/[LMHJ]/)?.[1] || null);
}
export const fleetName = f => FLEET_NAMES[f] || '';

// 某機型的核准機場：[{ icao, ll:[緯度,經度], code:'R, S' }]
export function fleetAirports(data, fleet) {
  const i = data?.fleets.indexOf(fleet) ?? -1;
  if (i < 0) return [];
  return Object.entries(data.airports).filter(([, v]) => v[2 + i]).map(([icao, v]) => ({ icao, ll: [v[0], v[1]], code: v[2 + i] }));
}
export const codeText = c => String(c || '').split(',').map(x => CODES[x.trim()]).filter(Boolean).join('・');

// ── 航路相對位置 ─────────────────────────────────────────────────
const RAD = Math.PI / 180;
// 以 ref 為中心的近似平面座標（海里）
const flat = (ref, p) => [(((p[1] - ref[1] + 540) % 360 + 360) % 360 - 180) * 60 * Math.cos(ref[0] * RAD), (p[0] - ref[0]) * 60];

export function distNm(a, b) {
  const h = Math.sin((b[0] - a[0]) * RAD / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin((b[1] - a[1]) * RAD / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// 航點表可能在目的地之後接著備降航段，只取到最接近目的地的那一點
export function mainRoute(points, dest) {
  if (!dest || !(points?.length > 1)) return points || [];
  let k = 0;
  points.forEach((p, i) => { if (distNm(p, dest) <= distNm(points[k], dest)) k = i; });
  return k > 0 ? points.slice(0, k + 1) : points;
}

// 機場投影到航路：{ frac: 沿航路 0–1, nm: 距航路 }；航路不足兩點回 null
export function alongRoute(route, ll) {
  if (!ll || !(route?.length > 1)) return null;
  let done = 0, best = null;
  for (let i = 1; i < route.length; i++) {
    const len = distNm(route[i - 1], route[i]);
    // 終點由起點連續推算，兩端不可各自換算，否則跨換日線會變成繞地球的長線
    const a = flat(ll, route[i - 1]), dLon = ((route[i][1] - route[i - 1][1] + 540) % 360 + 360) % 360 - 180;
    const dx = dLon * 60 * Math.cos(ll[0] * RAD), dy = (route[i][0] - route[i - 1][0]) * 60, q = dx * dx + dy * dy;
    const t = q ? Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / q)) : 0;
    const nm = Math.hypot(a[0] + t * dx, a[1] + t * dy);
    if (!best || nm < best.nm) best = { nm, at: done + t * len };
    done += len;
  }
  return done ? { frac: best.at / done, nm: Math.round(best.nm) } : null;
}

// 起飛地 → 目的地 → 備降 → 其餘沿航路先後；算不出位置的排最後
export function sortByRoute(list, route, llOf) {
  const rank = { DEP: 0, DEST: 1, ALTN: 2, ALT2: 2.2, ALT3: 2.3, ALT4: 2.4 };
  return list.map((a, i) => ({ a, i, r: rank[a.role] ?? 3, f: a.role === 'WX' ? alongRoute(route, llOf(a.icao))?.frac ?? 2 : 0 }))
    .sort((x, y) => x.r - y.r || x.f - y.f || x.i - y.i).map(x => x.a);
}
