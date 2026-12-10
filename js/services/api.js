import storage from './storage.js';
import store from '../store.js';
import { parseMetarForWidget } from '../utils.js';
import { putBriefing, getBriefing, putWx, getWx } from './cache.js';

const WORKER = 'https://jx-briefing.karsten77114.workers.dev';

// ── LIDO ─────────────────────────────────────────────────────────

// 自動登入（帳密由 Worker secrets 提供，前端不需傳入）
export async function lidoLogin() {
  const resp = await fetch(`${WORKER}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const data = await resp.json();
  if (!resp.ok || data.error) throw new Error(data.error || '登入失敗');
  return data.sessionToken;
}

// 確保 LIDO session 有效；無 token 時自動重新登入。
// In-flight dedup：啟動時 verifySessions（home mount）與 _autoLoadToday 可能同時呼叫，
// 共用同一個登入 promise，避免對 /auth/login 雙重登入、token 互踩。
let _lidoLoginInflight = null;

export async function ensureLido() {
  if (_accountOperations.has('lido')) {
    try { await _accountOperations.get('lido'); } catch {}
  }
  const token = storage.getLidoToken();
  if (token) return true;

  if (_lidoLoginInflight) return _lidoLoginInflight;

  store.setAuth('lido', { status: 'connecting' });
  _lidoLoginInflight = (async () => {
    try {
      const newToken = await lidoLogin();
      storage.saveLidoToken(newToken);
      store.setAuth('lido', { token: newToken, status: 'ok' });
      return true;
    } catch {
      store.setAuth('lido', { status: 'error' });
      return false;
    } finally {
      _lidoLoginInflight = null;
    }
  })();
  return _lidoLoginInflight;
}

export async function fetchBriefing(flight, dateStr, dep = '', dest = '') {
  const token = storage.getLidoToken();
  if (!token) throw new Error('auth_required');

  const date = dateStr.replace(/-/g, '');
  const cacheKey = `${flight}_${date}`;
  let url = `${WORKER}/api/briefing?flight=${flight}&date=${date}&sessionToken=${token}`;
  if (dep)  url += `&dep=${dep}`;
  if (dest) url += `&dest=${dest}`;

  let resp;
  try {
    resp = await fetch(url);
  } catch (netErr) {
    // Network unreachable (offline) → try IndexedDB cache before failing.
    const cached = await getBriefing(cacheKey);
    if (cached?.data) {
      return { ...cached.data, _source: 'cache', _fetchedAt: cached.savedAt };
    }
    throw netErr;
  }

  if (resp.status === 401) {
    storage.clearLidoToken();
    store.setAuth('lido', { token: null, status: 'error' });
    throw new Error('session_expired');
  }
  const data = await resp.json();
  if (!resp.ok || data.error) throw new Error(data.error || `伺服器錯誤 ${resp.status}`);

  // Success → persist for offline use (background, non-blocking) and tag as live.
  putBriefing(cacheKey, data).catch(() => {});
  return { ...data, _source: 'live', _fetchedAt: Date.now() };
}

export async function fetchFlightList(dateStr) {
  const token = storage.getLidoToken();
  if (!token) return [];

  const date = dateStr.replace(/-/g, '');
  const resp = await fetch(`${WORKER}/flights?sessionToken=${token}&date=${date}`);
  if (resp.status === 401) {
    storage.clearLidoToken();
    store.setAuth('lido', { token: null, status: 'error' });
    throw new Error('session_expired');
  }
  if (!resp.ok) return [];
  return resp.json();
}

// 驗證兩個 session 是否有效，過期時自動重新登入
export async function verifySessions() {
  // LIDO
  const lidoToken = storage.getLidoToken();
  if (lidoToken) {
    try {
      await fetchFlightList(new Date().toISOString().split('T')[0]);
      store.setAuth('lido', { status: 'ok' });
    } catch (e) {
      if (e.message === 'session_expired') {
        // 自動重新登入
        await ensureLido();
      }
    }
  } else {
    // 沒有 token，直接自動登入
    await ensureLido();
  }

  // ELB
  const elbToken = storage.getELBToken();
  if (elbToken) {
    try {
      await elbQuery('getAircraftState', { id: 'B-58201' }, elbToken);
      store.setAuth('elb', { status: 'ok' });
    } catch (e) {
      if (/session|auth|401/i.test(e.message)) {
        storage.clearELBToken();
        await _ensureElb();
      }
    }
  } else {
    await _ensureElb();
  }
}

// ── D-ATIS ────────────────────────────────────────────────────────

export async function fetchAtis(icao) {
  const resp = await fetch(`${WORKER}/atis?icao=${icao}`);
  if (!resp.ok) throw new Error(`ATIS fetch failed ${resp.status}`);
  return resp.json();
}

// ── METAR/TAF ────────────────────────────────────────────────────

export async function fetchMetar(icao) {
  const resp = await fetch(`${WORKER}/api/weather/metar?icao=${icao}`);
  if (!resp.ok) return null;
  return resp.json();
}

// 預載所有相關機場 METAR，存入 store.wxData（在航班查詢後背景執行）
export async function preloadMetarForFlight(airports) {
  if (!airports?.length) return;
  for (const icao of airports) {
    if (!icao || icao === '—') continue;
    const existing = store.wxData[icao];
    if (existing && !existing.error && existing.fetchedAt && (Date.now() - existing.fetchedAt) < 600000) continue;
    store.setWxData(icao, { loading: true });
    try {
      const data = await fetchMetar(icao);
      if (!data || data.error) throw new Error(data?.error || `${icao} 查無資料`);
      const now = Date.now();
      store.setWxData(icao, {
        metar:     data.metar || null,
        taf:       data.taf   || null,
        fetchedAt: now,
        loading:   false,
        error:     null,
        _source:   'live',
        _fetchedAt: now,
      });
      // Persist for offline (background, non-blocking).
      putWx(icao, { metar: data.metar || null, taf: data.taf || null }).catch(() => {});
    } catch (e) {
      // Network/server failure → fall back to IndexedDB cache if present.
      const cached = await getWx(icao);
      if (cached?.data && (cached.data.metar || cached.data.taf)) {
        // 鐵則 1：preloadMetarForFlight 可能由 render 觸發，寫入時直接改屬性、
        // 不經過會 emit 的 setter，避免 re-render 迴圈。
        store.wxData[icao] = {
          metar:     cached.data.metar || null,
          taf:       cached.data.taf   || null,
          fetchedAt: cached.savedAt,
          loading:   false,
          error:     null,
          _source:   'cache',
          _fetchedAt: cached.savedAt,
        };
      } else {
        store.setWxData(icao, { loading: false, error: e.message });
      }
    }
  }
}

// ── Airport Weather Widget ────────────────────────────────────────

export function fetchAirportWeather(icao) {
  if (!icao || icao === '—') return Promise.resolve(null);

  const cached = store.airportWeather?.[icao];
  if (cached && !cached.error && cached.fetchedAt &&
      (Date.now() - cached.fetchedAt) < 1800000) {
    return Promise.resolve(cached);
  }

  const metarEntry = store.wxData?.[icao];
  if (!metarEntry || metarEntry.loading || !metarEntry.metar) {
    return Promise.resolve(null);
  }

  const parsed = parseMetarForWidget(metarEntry.metar);
  if (!parsed) {
    store.airportWeather[icao] = { error: 'parse failed', fetchedAt: Date.now() };
    return Promise.resolve(store.airportWeather[icao]);
  }

  const result = {
    temp:      parsed.temp,
    condition: parsed.condition,
    emoji:     parsed.emoji,
    fetchedAt: metarEntry.fetchedAt || Date.now(),
    error:     null,
  };
  store.airportWeather[icao] = result;
  return Promise.resolve(result);
}

// ── Gate Info (TDX) ──────────────────────────────────────────────

export async function fetchGate(fno, date = '') {
  let url = `${WORKER}/api/gate?fno=${encodeURIComponent(fno)}`;
  if (date) url += `&date=${encodeURIComponent(date)}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Gate 查詢失敗 ${resp.status}`);
  return resp.json();
}

// ── ELB ──────────────────────────────────────────────────────────

// 自動登入（帳密由 Worker secrets 提供）
export async function elbLogin() {
  const resp = await fetch(`${WORKER}/auth/elb`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const data = await resp.json();
  if (!resp.ok || data.error) throw new Error(data.error || 'ELB 登入失敗');
  return data.sessionToken;
}

// 確保 ELB session 有效；無 token 時自動重新登入
async function _ensureElb() {
  if (_accountOperations.has('elb')) {
    try { await _accountOperations.get('elb'); } catch {}
  }
  const token = storage.getELBToken();
  if (token) return token;

  store.setAuth('elb', { status: 'connecting' });
  try {
    const newToken = await elbLogin();
    storage.saveELBToken(newToken);
    store.setAuth('elb', { token: newToken, status: 'ok' });
    return newToken;
  } catch (e) {
    store.setAuth('elb', { status: 'error' });
    throw e;
  }
}

const _ELB_SKIP = new Set([
  'NIL TECHNICAL DEFECT', 'AUTOLAND SATISFACTORY', 'AUTOLAND NOT PERFORMED',
  'AUTOLAND NOT ATTEMPTED', 'APU IN-FLIGHT START NOT PERFORMED', 'APU IN-FLIGHT START PERFORMED',
]);

export function calcExpireDays(baseIso, expArr) {
  const days = expArr?.[0]?.relativeTime?.days;
  if (!days || !baseIso) return null;
  const expire = new Date(new Date(baseIso).getTime() + days * 86400000);
  return Math.round((expire - new Date()) / 86400000);
}

// 向 Worker 代理一次 ELB WebSocket 查詢，session 過期時自動重新登入
export async function elbQuery(funcName, content, token) {
  const _query = async (t) => {
    const resp = await fetch(`${WORKER}/api/elb/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionToken: t, func: funcName, content }),
    });
    const data = await resp.json();
    if (!resp.ok || data.error) throw new Error(data.error || 'ELB 查詢失敗');
    return data.data;
  };

  try {
    return await _query(token);
  } catch (e) {
    if (/逾時|session|Session|connect|401/i.test(e.message)) {
      storage.clearELBToken();
      store.setAuth('elb', { token: null });
      const freshToken = await _ensureElb();
      return await _query(freshToken);
    }
    throw e;
  }
}

// ── ELB High-level helpers ────────────────────────────────────────

export async function getMELFull(id, token) {
  const ml = await elbQuery('getMaintLog', { id }, token).catch(() => null);
  if (!ml) return null;
  const maId = ml.latestDeferringMaintActionId;
  if (maId) {
    const ma = await elbQuery('getMaintAction', { id: maId }, token).catch(() => null);
    const d  = ma?.maintActionDeferral;
    if (d) {
      ml._category   = d.deferralCategoryOther || d.deferralCategory || '?';
      ml._expireDays = calcExpireDays(ml.originDateTime, d.expiration);
    }
    const refs     = ma?.actionAuthorityRef || [];
    const primary  = refs.filter(r => r.typeOfReference !== 'ACTION');
    const melRef   = primary.find(r => r.typeOfReference === 'MEL' || r.typeOfDocumentOther === 'MEL')?.documentNumber;
    const cdlRef   = primary.find(r => r.typeOfReference === 'CDL' || r.typeOfDocumentOther === 'CDL')?.documentNumber;
    if (melRef)      { ml._melCode = melRef; ml._refType = 'MEL'; }
    else if (cdlRef) { ml._melCode = cdlRef; ml._refType = 'CDL'; }
    else             { ml._refType = 'OTH'; }

    const exp0 = d?.expiration?.[0];
    if (!ml._expireDays && exp0?.quantity && exp0?.unitName) {
      ml._expireLimit = `${exp0.quantity} ${exp0.unitName}`;
    }
  }
  return ml;
}

export async function getNTCFull(id, token) {
  const ntc = await elbQuery('getNoteToCrew', { id }, token).catch(() => null);
  if (!ntc) return null;
  const act  = ntc.ntcActions?.[0];
  ntc._title = ntc.recordName || id;
  ntc._text  = act?.comments?.trim() || '';
  const expDate = act?.expiration?.[0]?.date;
  if (expDate) ntc._expireDays = Math.round((new Date(expDate) - new Date()) / 86400000);
  return ntc;
}

export async function getFlightDetails(flight, token) {
  const ids = flight.maintLogIds || [];
  if (!ids.length) return { autoland: false, defects: [] };
  const logs = await Promise.all(ids.map(id => elbQuery('getMaintLog', { id }, token).catch(() => null)));
  const autoland = logs.some(ml => ml?.faultDescription === 'AUTOLAND SATISFACTORY');
  const defectLogs = logs.filter(ml =>
    ml && ml.faultDescription && !_ELB_SKIP.has(ml.faultDescription) &&
    (ml.recordName?.startsWith('FL') || ml.recordName?.startsWith('CL'))
  );
  const defects = await Promise.all(defectLogs.map(async ml => {
    const maId = ml.latestMaintActionId;
    if (maId) {
      const ma = await elbQuery('getMaintAction', { id: maId }, token).catch(() => null);
      if (ma) ml._actionDesc = ma.maintActionDescription?.trim() || '';
    }
    return ml;
  }));
  return { autoland, defects };
}

// 預載 ELB 所有資料並存入 store（在航班查詢後背景執行）
export async function preloadElbForFlight(reg) {
  if (!reg) return;
  let token;
  try {
    token = await _ensureElb();
  } catch {
    return;
  }

  store.setElbData({ reg, loading: true, mel: [], ntc: [], flights: [] });

  try {
    const raw   = await elbQuery('getAircraftState', { id: reg }, token);
    const state = (raw && typeof raw === 'object')
      ? (raw.aircraftIdentifier ? raw : raw.data ?? raw.aircraft ?? raw)
      : null;
    if (!state?.aircraftIdentifier) throw new Error('找不到飛機 ' + reg);

    const maintIds  = Array.isArray(state.deferredDefects) ? state.deferredDefects : [];
    const ntcIds    = Array.isArray(state.notesToCrew)    ? state.notesToCrew    : [];
    const flightIds = (Array.isArray(state.closedFlights)  ? state.closedFlights  : []).slice(0, 8);

    const [melResults, ntcResults, flightResults] = await Promise.all([
      Promise.all(maintIds.map(id => getMELFull(id, token))),
      Promise.all(ntcIds.map(id => getNTCFull(id, token))),
      Promise.all(flightIds.map(id => elbQuery('getFlightLog', { id }, token).catch(() => null))),
    ]);

    const sortedFlights = flightResults.filter(Boolean).sort((a, b) => {
      const ta = a.oooiOff?.actual || a.oooiOut?.actual || '';
      const tb = b.oooiOff?.actual || b.oooiOut?.actual || '';
      return tb > ta ? 1 : -1;
    });
    const details = await Promise.all(sortedFlights.map(f => getFlightDetails(f, token)));
    sortedFlights.forEach((f, i) => { f._autoland = details[i].autoland; f._defects = details[i].defects; });

    store.setElbData({
      reg,
      fleetType: (Array.isArray(state.facets) && state.facets.find(f => !/[_]/.test(f))) || 'STARLUX',
      inFlight:  Array.isArray(state.activeFlights) && state.activeFlights.length > 0,
      mel:     melResults.filter(Boolean),
      ntc:     ntcResults.filter(Boolean),
      flights: sortedFlights,
      loading: false,
      error:   null,
    });
  } catch (e) {
    store.setElbData({ reg, loading: false, error: e.message, mel: [], ntc: [], flights: [] });
  }
}

// ── Settings: credentials stay in the backend; only session tokens are cached. ──
const _accountOperations = new Map();
export async function fetchAccountStatus() {
  const response = await fetch(`${WORKER}/api/accounts/status`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('無法讀取帳號設定');
  return response.json();
}
function saveAccountSession(service, token) {
  if (service === 'lido') storage.saveLidoToken(token);
  else storage.saveELBToken(token);
  store.setAuth(service, { token, status: 'ok' });
}
function accountOperation(service, operation) {
  if (!['lido', 'elb'].includes(service)) return Promise.reject(new Error('不支援此服務'));
  if (_accountOperations.has(service)) return Promise.reject(new Error('正在處理，請稍候'));
  const promise = operation().finally(() => _accountOperations.delete(service));
  _accountOperations.set(service, promise);
  return promise;
}
export function updateAccountCredentials(service, credentials) {
  return accountOperation(service, async () => {
    // Finish an existing automatic LIDO login before installing a new session.
    if (service === 'lido' && _lidoLoginInflight) await _lidoLoginInflight;
    let response;
    try {
      response = await fetch(`${WORKER}/api/accounts/${service}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials), signal: AbortSignal.timeout(60000),
      });
    } catch { throw new Error('儲存結果尚未確認，請重新連線確認。若仍無法連線，請稍後再試。'); }
    let data;
    try { data = await response.json(); }
    catch { throw new Error('儲存結果尚未確認，請重新連線確認。'); }
    if (!response.ok || data.ok !== true || data.saved !== true || !data.sessionToken) {
      const messages = {
        400: '請確認填寫內容，密碼不可含換行或控制字元',
        401: '目前儲存的舊密碼不正確，請輸入上次存入 Kneeboard 的密碼',
        409: '設定已被更新，請使用最新儲存的密碼再試',
        422: '新帳密驗證失敗，原設定未變更。請確認官方帳密或稍後再試',
        429: '嘗試次數過多，請稍候 1 分鐘再試',
        503: '帳號服務暫時無法使用，請稍後再試；若更新結果不明，請重新連線確認',
      };
      throw new Error(messages[response.status] || '更新未完成，請稍後再試');
    }
    saveAccountSession(service, data.sessionToken);
    return data;
  });
}
export function reconnectAccount(service) {
  return accountOperation(service, async () => {
    if (service === 'lido' && _lidoLoginInflight) await _lidoLoginInflight;
    store.setAuth(service, { status: 'connecting' });
    try {
      const token = service === 'lido' ? await lidoLogin() : await elbLogin();
      if (service === 'lido') {
        const response = await fetch(`${WORKER}/flights?date=${new Date().toISOString().slice(0, 10)}&sessionToken=${encodeURIComponent(token)}`);
        const flights = await response.json();
        if (!response.ok || !Array.isArray(flights)) throw new Error('Invalid flight list');
      }
      saveAccountSession(service, token);
    } catch {
      store.setAuth(service, { status: 'error' });
      throw new Error('重新連線失敗，請確認網路或更新帳密後再試');
    }
  });
}
