// 依自己的 PegaSys 班表查某航班的 CIC。PegaSys 與 ELB 帳密相同，直接用已儲存的 ELB 帳密。
// PegaSys 封鎖過 Worker 的連線，實際抓取由 pegasys-fetch 服務代做。
// 每次抓取都會登入 PegaSys（把開著的網頁登出、太頻繁會被封鎖），所以班表、結果、失敗都要快取。
import { resolveSavedCredentials } from './accounts.js';

const SERVICE = 'https://pegasys-fetch.onrender.com';
const HOUR = 3600;
const flightNo = v => String(v || '').toUpperCase().replace(/^JX/, '').replace(/^0+(?=\d)/, '');
const utcDay = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10).replace(/-/g, '');

async function call(path, body) {
  let res;
  // 免費方案閒置後要約 50 秒才會醒來
  try {
    res = await fetch(`${SERVICE}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(75000),
    });
  } catch { throw new Error('unavailable'); }
  if (res.status === 401) throw new Error('auth');
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error('unavailable');
  return data;
}

// 回傳 { cic, reason }。reason：not_configured／not_in_roster／not_assigned／auth／unavailable
async function findCic(env, flight, date) {
  // 只有近期班表查得到，其他日期不必驚動 PegaSys
  if (date < utcDay(-3) || date > utcDay(45)) return { cic: null, reason: 'not_in_roster' };
  const { username, password, revision } = await resolveSavedCredentials(env, 'elb');
  if (!username || !password) return { cic: null, reason: 'not_configured' };

  // revision 隨帳密更新而變：換密碼後立即失效，不會卡在舊的失敗紀錄
  const kv = env.NOTICES_KV, scope = `cic:${revision}`;
  const read = key => (kv ? kv.get(`${scope}:${key}`, 'json') : null);
  const write = (key, value, ttl) => kv?.put(`${scope}:${key}`, JSON.stringify(value), { expirationTtl: ttl });

  const hit = await read(`${flight}:${date}`);
  if (hit) return hit;
  const failed = await read('failed');
  if (failed) return failed;

  try {
    const account = { employeeId: username, password };
    let legs = await read('roster');
    if (!legs) {
      const { pairings } = await call('/roster', account);
      if (!Array.isArray(pairings)) throw new Error('unavailable');
      legs = pairings.flatMap(p => p.legs || []).map(l => ({ fn: flightNo(l.flightNumber), date: l.tripDate, route: `${l.dep}>${l.dest}`, id: l.activityId }));
      await write('roster', legs, 6 * HOUR);
    }
    const leg = legs.find(l => l.fn === flight && l.date === date);
    if (!leg) return { cic: null, reason: 'not_in_roster' };

    const { cicByRoute } = await call('/crew', { ...account, activityId: leg.id });
    if (!cicByRoute) throw new Error('unavailable');   // 抓取服務還是舊版
    const m = cicByRoute[leg.route];
    const cic = m ? [m.lastName, m.firstName].map(x => String(x || '').trim()).filter(Boolean).join(',').toUpperCase() : '';
    const result = cic ? { cic, reason: null } : { cic: null, reason: 'not_assigned' };
    await write(`${flight}:${date}`, result, cic ? 12 * HOUR : HOUR);   // 組員可能異動，不長存
    return result;
  } catch (e) {
    const reason = e.message === 'auth' ? 'auth' : 'unavailable';
    const result = { cic: null, reason };
    // 帳密錯誤不可反覆嘗試，以免鎖住帳號；其他失敗也先停一下
    await write('failed', result, reason === 'auth' ? 3 * HOUR : HOUR / 4);
    return result;
  }
}

export async function handleCic(url, env, headers) {
  const flight = flightNo(url.searchParams.get('flight')), date = url.searchParams.get('date') || '';
  const reply = (body, status = 200) => Response.json(body, { status, headers: { ...headers, 'Cache-Control': 'no-store' } });
  if (!/^\d{1,4}[A-Z]?$/.test(flight) || !/^\d{8}$/.test(date)) return reply({ error: 'invalid flight or date' }, 400);
  try { return reply(await findCic(env, flight, date)); }
  catch { return reply({ cic: null, reason: 'unavailable' }); }
}
