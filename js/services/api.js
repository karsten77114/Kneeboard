import storage from './storage.js';
import store from '../store.js';
import { parseMetarForWidget, normalizeReg } from '../utils.js';
import { putBriefing, getBriefing, putWx, getWx, putElb, getElb } from './cache.js';

import { WORKER, workerFetch } from './access.js';

// ── 共用請求 ─────────────────────────────────────────────────────
// 連不上（斷線、逾時、SW 回的 503 offline）一律丟 offline=true 的錯誤，
// 呼叫端才能分辨「沒網路」與「伺服器回錯」，並改用離線快取。
function _offlineError() {
  const e = new Error('網路無法連線，請確認網路後再試');
  e.offline = true;
  return e;
}

// 回傳 { status, ok, data }；data 非 JSON 時為 null。逾時涵蓋 header 與 body。
export async function requestJson(url, init = {}, timeoutMs = 20000) {
  let resp, text;
  try {
    resp = await workerFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    text = await resp.text();
  } catch (e) { throw e.passcode ? e : _offlineError(); }
  let data = null;
  try { data = JSON.parse(text); } catch { /* 非 JSON */ }
  if (resp.status === 503 && data?.error === 'offline') throw _offlineError();
  return { status: resp.status, ok: resp.ok, data };
}

// ── LIDO ─────────────────────────────────────────────────────────

// 自動登入（帳密由 Worker secrets 提供，前端不需傳入）
export async function lidoLogin() {
  const { ok, data } = await requestJson(`${WORKER}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }, 30000);
  if (!ok || !data?.sessionToken) throw new Error(data?.error || '登入失敗');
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

const _briefingKey = (flight, dateStr) => `${flight}_${dateStr.replace(/-/g, '')}`;

// 離線快取的 briefing（標 cache）；沒有則 null。
export async function getCachedBriefing(flight, dateStr) {
  const cached = await getBriefing(_briefingKey(flight, dateStr));
  return cached?.data
    ? { ...cached.data, _source: 'cache', _fetchedAt: cached.savedAt }
    : null;
}

export async function fetchBriefing(flight, dateStr, dep = '', dest = '') {
  if (!storage.getLidoToken()) throw new Error('auth_required');

  const date   = dateStr.replace(/-/g, '');
  const cached = await getCachedBriefing(flight, date);

  const request = () => {
    let url = `${WORKER}/api/briefing?flight=${flight}&date=${date}&sessionToken=${encodeURIComponent(storage.getLidoToken())}`;
    if (dep)  url += `&dep=${dep}`;
    if (dest) url += `&dest=${dest}`;
    // 有快取可退時不必讓使用者在弱網路下久等
    return requestJson(url, {}, cached ? 20000 : 45000);
  };

  let res;
  try {
    res = await request();
    if (res.status === 401) {
      // session 過期 → 重新登入後重試一次
      _dropLidoSession();
      if (!await ensureLido()) {
        if (cached) return cached;
        throw new Error('session_expired');
      }
      res = await request();
    }
  } catch (e) {
    if (e.offline && cached) return cached;
    throw e;
  }

  if (res.status === 401) { _dropLidoSession(); throw new Error('session_expired'); }
  if (!res.ok || !res.data || res.data.error) {
    throw new Error(res.data?.error || `伺服器錯誤 ${res.status}`);
  }

  // Success → persist for offline use (background, non-blocking) and tag as live.
  putBriefing(_briefingKey(flight, date), res.data).catch(() => {});
  return { ...res.data, _source: 'live', _fetchedAt: Date.now() };
}

function _dropLidoSession() {
  storage.clearLidoToken();
  store.setAuth('lido', { token: null, status: 'error' });
}

export async function fetchFlightList(dateStr) {
  const token = storage.getLidoToken();
  if (!token) return [];

  const date = dateStr.replace(/-/g, '');
  const res = await requestJson(`${WORKER}/flights?sessionToken=${encodeURIComponent(token)}&date=${date}`);
  if (res.status === 401) {
    _dropLidoSession();
    throw new Error('session_expired');
  }
  return res.ok && Array.isArray(res.data) ? res.data : [];
}

// 從 localStorage 還原 token 狀態並在背景驗證 / 自動登入。
export function restoreSessions() {
  const lido = storage.getLidoToken();
  if (lido) store.setAuth('lido', { token: lido, status: 'ok' });
  const elb = storage.getELBToken();
  if (elb) store.setAuth('elb', { token: elb, status: 'ok' });
  return verifySessions().catch(() => {});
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
  const res = await requestJson(`${WORKER}/atis?icao=${icao}`);
  if (!res.ok || !res.data) throw new Error(`ATIS 查詢失敗 ${res.status}`);
  return res.data;
}

// ── METAR/TAF ────────────────────────────────────────────────────

export async function fetchMetar(icao) {
  const res = await requestJson(`${WORKER}/api/weather/metar?icao=${icao}`, {}, 12000);
  return res.ok ? res.data : null;
}

const WX_FRESH_MS = 600000;      // 10 分鐘內抓過就不重抓
const _wxInflight = new Set();   // 避免多個畫面同時抓同一機場

// 預載所有相關機場 METAR，存入 store.wxData（在航班查詢後背景執行）。
// 重抓期間與失敗時都保留既有資料：舊天氣（標明觀測時間）勝過空白。
export async function preloadMetarForFlight(airports, { force = false } = {}) {
  if (!airports?.length) return;
  let offline = false;
  for (const icao of airports) {
    if (!icao || icao === '—' || _wxInflight.has(icao)) continue;
    const prev = store.wxData[icao];
    const hasPrev = !!(prev && (prev.metar || prev.taf));
    if (!force && hasPrev && prev.fetchedAt && (Date.now() - prev.fetchedAt) < WX_FRESH_MS) continue;

    _wxInflight.add(icao);
    if (!hasPrev) store.setWxData(icao, { loading: true });
    try {
      if (offline) throw _offlineError();   // 已知斷線，其餘機場不再逐一等逾時
      const data = await fetchMetar(icao);
      if (!data || data.error || (!data.metar && !data.taf)) throw new Error(data?.error || `${icao} 查無資料`);
      const now = Date.now();
      delete store.airportWeather[icao];   // 先清衍生摘要，setWxData 觸發的重繪才會由新 METAR 解析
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
      if (e.offline) offline = true;
      if (hasPrev) {
        store.setWxData(icao, { ...prev, loading: false, error: null, _source: 'cache' });
        continue;
      }
      // Network/server failure → fall back to IndexedDB cache if present.
      const cached = await getWx(icao);
      if (cached?.data && (cached.data.metar || cached.data.taf)) {
        store.setWxData(icao, {
          metar:     cached.data.metar || null,
          taf:       cached.data.taf   || null,
          fetchedAt: cached.savedAt,
          loading:   false,
          error:     null,
          _source:   'cache',
          _fetchedAt: cached.savedAt,
        });
      } else {
        store.setWxData(icao, { loading: false, error: e.message });
      }
    } finally {
      _wxInflight.delete(icao);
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
  const res = await requestJson(url, {}, 25000);
  if (!res.ok || !res.data) throw new Error(`Gate 查詢失敗 ${res.status}`);
  return res.data;
}

// ── ELB ──────────────────────────────────────────────────────────

// 自動登入（帳密由 Worker secrets 提供）
export async function elbLogin() {
  const { ok, data } = await requestJson(`${WORKER}/auth/elb`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  }, 40000);
  if (!ok || !data?.sessionToken) throw new Error(data?.error || 'ELB 登入失敗');
  return data.sessionToken;
}

let _elbLoginInflight = null;   // 與 LIDO 相同：同時多處呼叫共用一次登入

// 確保 ELB session 有效；無 token 時自動重新登入
async function _ensureElb() {
  if (_accountOperations.has('elb')) {
    try { await _accountOperations.get('elb'); } catch {}
  }
  const token = storage.getELBToken();
  if (token) return token;

  if (_elbLoginInflight) return _elbLoginInflight;
  _elbLoginInflight = (async () => {
    store.setAuth('elb', { status: 'connecting' });
    try {
      const newToken = await elbLogin();
      storage.saveELBToken(newToken);
      store.setAuth('elb', { token: newToken, status: 'ok' });
      return newToken;
    } catch (e) {
      store.setAuth('elb', { status: 'error' });
      throw e;
    } finally {
      _elbLoginInflight = null;
    }
  })();
  return _elbLoginInflight;
}

const _ELB_SKIP = new Set([
  'NIL TECHNICAL DEFECT', 'AUTOLAND SATISFACTORY', 'AUTOLAND NOT PERFORMED',
  'AUTOLAND NOT ATTEMPTED', 'APU IN-FLIGHT START NOT PERFORMED', 'APU IN-FLIGHT START PERFORMED',
]);

// 存到期「時刻」，離線快取才能在還原時重算剩餘天數
function _expireAt(baseIso, expArr) {
  const days = expArr?.[0]?.relativeTime?.days;
  const base = baseIso ? new Date(baseIso).getTime() : NaN;
  return days && Number.isFinite(base) ? base + days * 86400000 : null;
}

function _daysUntil(at) {
  return Number.isFinite(at) ? Math.round((at - Date.now()) / 86400000) : null;
}

export function calcExpireDays(baseIso, expArr) {
  return _daysUntil(_expireAt(baseIso, expArr));
}

// 向 Worker 代理一次 ELB WebSocket 查詢，session 過期時自動重新登入
export async function elbQuery(funcName, content, token) {
  const _query = async (t) => {
    const { ok, data } = await requestJson(`${WORKER}/api/elb/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionToken: t, func: funcName, content }),
    });
    if (!ok || !data || data.error) throw new Error(data?.error || 'ELB 查詢失敗');
    return data.data;
  };

  try {
    return await _query(token);
  } catch (e) {
    if (!e.offline && /逾時|session|connect|401|重新連線/i.test(e.message)) {
      // 其他並行查詢可能已換好新 token，只清掉自己用的那一個
      if (storage.getELBToken() === token) {
        storage.clearELBToken();
        store.setAuth('elb', { token: null });
      }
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
    if (!ma) ml._incomplete = true;   // 有故障但分類 / 到期日讀不到
    const d  = ma?.maintActionDeferral;
    if (d) {
      ml._category   = d.deferralCategoryOther || d.deferralCategory || '?';
      ml._expireAt   = _expireAt(ml.originDateTime, d.expiration);
      ml._expireDays = _daysUntil(ml._expireAt);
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
  if (expDate) {
    ntc._expireAt   = new Date(expDate).getTime();
    ntc._expireDays = _daysUntil(ntc._expireAt);
  }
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
// 任何失敗都退回該機號的離線快取（標 cache）；沒有快取才顯示錯誤。
let _elbSeq = 0;   // 只讓最後一次查詢寫入，避免慢的舊機號蓋掉新機號

let _elbInflight = null;   // { reg, promise }：查詢航班與簡報頁會同時要同一架，共用一次載入（約 60 個請求）
export function preloadElbForFlight(rawReg) {
  if (!rawReg) return Promise.resolve();
  const reg = normalizeReg(rawReg);
  if (_elbInflight?.reg === reg) return _elbInflight.promise;
  const job = { reg };
  _elbInflight = job;   // 必須先登記：載入一開始就會 emit 重繪，重繪又會呼叫這裡
  job.promise = Promise.resolve().then(() => _loadElb(reg)).finally(() => { if (_elbInflight === job) _elbInflight = null; });
  return job.promise;
}

async function _loadElb(reg) {
  const seq = ++_elbSeq;
  const commit = data => { if (seq === _elbSeq) store.setElbData(data); };

  // 先標 loading 再登入：登入會 emit，畫面才不會誤以為還沒開始查而重複觸發
  commit({ reg, loading: true, mel: [], ntc: [], flights: [] });

  try {
    const token = await _ensureElb();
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

    const mel = melResults.filter(Boolean);
    const ntc = ntcResults.filter(Boolean);
    // 讀不到的項目要計數並告知，不能默默當作沒有故障
    const missingMel = maintIds.length - mel.length;
    const missingNtc = ntcIds.length - ntc.length;
    const result = {
      fleetType: (Array.isArray(state.facets) && state.facets.find(f => !/[_]/.test(f))) || 'STARLUX',
      inFlight:  Array.isArray(state.activeFlights) && state.activeFlights.length > 0,
      mel, ntc, missingMel, missingNtc,
      flights: sortedFlights,
    };
    // 只有完整結果才覆蓋離線快取
    if (!missingMel && !missingNtc && !mel.some(m => m._incomplete)) putElb(reg, result).catch(() => {});
    commit({ reg, ...result, loading: false, error: null, _source: 'live', _fetchedAt: Date.now() });
  } catch (e) {
    const cached = await getElb(reg);
    if (cached?.data) {
      const fresh = list => (list || []).map(x => x._expireAt ? { ...x, _expireDays: _daysUntil(x._expireAt) } : x);
      commit({
        ...cached.data, reg, mel: fresh(cached.data.mel), ntc: fresh(cached.data.ntc),
        loading: false, error: null, _source: 'cache', _fetchedAt: cached.savedAt,
      });
    } else {
      commit({ reg, loading: false, error: e.message, mel: [], ntc: [], flights: [] });
    }
  }
}

// ── Settings: credentials stay in the backend; only session tokens are cached. ──
const _accountOperations = new Map();
export async function fetchAccountStatus() {
  const response = await workerFetch(`${WORKER}/api/accounts/status`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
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
      response = await workerFetch(`${WORKER}/api/accounts/${service}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials), signal: AbortSignal.timeout(60000),
      });
    } catch (e) { if (e.passcode) throw e; throw new Error('儲存結果尚未確認，請重新連線確認。若仍無法連線，請稍後再試。'); }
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
        const response = await workerFetch(`${WORKER}/flights?date=${new Date().toISOString().slice(0, 10)}&sessionToken=${encodeURIComponent(token)}`);
        const flights = await response.json();
        if (!response.ok || !Array.isArray(flights)) throw new Error('Invalid flight list');
      }
      saveAccountSession(service, token);
    } catch (e) {
      store.setAuth(service, { status: 'error' });
      if (e.passcode) throw e;
      throw new Error('重新連線失敗，請確認網路或更新帳密後再試');
    }
  });
}
