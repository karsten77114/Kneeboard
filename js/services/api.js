import storage from './storage.js';
import store from '../store.js';
import { parseMetarForWidget, normalizeReg, localDepDate, toIATA } from '../utils.js';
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
    } catch (e) {
      store.setAuth('lido', { status: _authFailStatus(e) });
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

  if (store.auth.lido.status !== 'ok') store.setAuth('lido', { status: 'ok' });
  // Success → persist for offline use (background, non-blocking) and tag as live.
  putBriefing(_briefingKey(flight, date), res.data).catch(() => {});
  return { ...res.data, _source: 'live', _fetchedAt: Date.now() };
}

function _dropLidoSession() {
  storage.clearLidoToken();
  store.setAuth('lido', { token: null, status: 'error' });
}

// 從 localStorage 還原 token 狀態並在背景驗證 / 自動登入。
export function restoreSessions() {
  const lido = storage.getLidoToken();
  // 有 token 不等於連得上：驗證成功才顯示已連線
  if (lido) store.setAuth('lido', { token: lido, status: store.auth.lido.status === 'ok' ? 'ok' : 'connecting' });
  const elb = storage.getELBToken();
  if (elb) store.setAuth('elb', { token: elb, status: store.auth.elb.status === 'ok' ? 'ok' : 'connecting' });
  return verifySessions().catch(() => {});
}

// 失敗原因 → 狀態：需要通行碼、離線、其他失敗
const _authFailStatus = e => (e?.passcode ? 'passcode' : e?.offline ? 'offline' : 'error');

// 驗證兩個 session 是否有效，過期時自動重新登入
export function verifySessions() {
  return Promise.allSettled([_verifyLido(), _verifyElb()]);
}

async function _verifyLido() {
  const lidoToken = storage.getLidoToken();
  if (lidoToken) {
    try {
      const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const res = await requestJson(`${WORKER}/flights?sessionToken=${encodeURIComponent(lidoToken)}&date=${date}`);
      if (res.status === 401) { _dropLidoSession(); throw new Error('session_expired'); }
      if (!res.ok) throw new Error(`伺服器錯誤 ${res.status}`);
      store.setAuth('lido', { status: 'ok' });
    } catch (e) {
      if (e.message === 'session_expired') {
        // 自動重新登入
        await ensureLido();
      } else store.setAuth('lido', { status: _authFailStatus(e) });
    }
  } else {
    // 沒有 token，直接自動登入
    await ensureLido();
  }
}

async function _verifyElb() {
  if (storage.getELBToken()) {
    try {
      await elbQuery('getAircraftState', { id: 'B-58201' });
      store.setAuth('elb', { status: 'ok' });
    } catch (e) {
      if (/session|auth|401/i.test(e.message)) {
        storage.clearELBToken();
        await _ensureElb();
      } else store.setAuth('elb', { status: _authFailStatus(e) });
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

// 一次取多個機場的最新 METAR：{ metars:{ ICAO: 原文 }, failed:[沒問到的 ICAO] }
export async function fetchMetars(icaos) {
  const res = await requestJson(`${WORKER}/api/weather/metar?ids=${icaos.join(',')}`, {}, 20000);
  if (!res.ok || !res.data?.metars) throw new Error(`METAR 查詢失敗 ${res.status}`);
  return { metars: res.data.metars, failed: res.data.failed || [] };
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
      // 來源偶爾只回 METAR 或 TAF 其中一種：缺的那半沿用 3 小時內的舊資料，並保留舊的抓取時間以便下次再試
      const now = Date.now();
      let { metar = null, taf = null } = data, metarAt = now, tafAt = now;
      if (!metar || !taf) {
        const c = hasPrev ? null : await getWx(icao).catch(() => null);
        const old = hasPrev ? prev : c?.data && { ...c.data, fetchedAt: c.savedAt };
        const mAt = old?.metarAt || old?.fetchedAt || 0, tAt = old?.tafAt || old?.fetchedAt || 0, ok = at => now - at < 3 * 3600000;
        if (!metar && old?.metar && ok(mAt)) { metar = old.metar; metarAt = mAt; }
        if (!taf && old?.taf && ok(tAt)) { taf = old.taf; tafAt = tAt; }
      }
      const fetchedAt = Math.min(metarAt, tafAt);
      delete store.airportWeather[icao];   // 先清衍生摘要，setWxData 觸發的重繪才會由新 METAR 解析
      store.setWxData(icao, { metar, taf, metarAt, tafAt, fetchedAt, loading: false, error: null, _source: 'live', _fetchedAt: fetchedAt });
      // Persist for offline (background, non-blocking). 合併的資料不寫入，免得舊的一半被當成剛抓到
      if (fetchedAt === now) putWx(icao, { metar, taf }).catch(() => {});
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

export async function gateUsage() {
  const {ok,data} = await requestJson(WORKER + '/api/gate-budget', {cache:'no-store'});
  return ok ? data : null;
}

const gateRequests = new Map();
export async function fetchGate(fno, date = '', global = false, current = store.flight) {
  const params = new URLSearchParams({ fno, date });
  const active = current?.flightNumber === fno && localDepDate(current) === date ? current : null;
  const pairing = (storage.get('roster',[]) || []).find(p => p.date?.replaceAll('-','') === date.replaceAll('-',''));
  const leg = pairing?.legs?.find(l => l.flightNumber === fno);
  const dep = toIATA(active?.dep || leg?.dep), dest = toIATA(active?.dest || leg?.dest);
  if (dep) params.set('dep', dep);
  if (dest) params.set('dest', dest);
  // TDX arrivals are indexed by Taiwan arrival date, including overnight flights.
  if (active && dest && ['TPE','RMQ','TSA','KHH'].includes(dest)) {
    const mins = v => { const m = /^(\d{2}):?(\d{2})/.exec(v || ''); return m ? +m[1]*60 + +m[2] : NaN; };
    const std = mins(active.std || active.times?.std), sta = mins(active.sta || active.times?.sta);
    const day = String(active.date).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    const stamp = Date.parse(day) + ((sta < std ? 1440 : 0) + sta + 480) * 60000;
    if (Number.isFinite(stamp) && Number.isFinite(std)) params.set('arrivalDate', new Date(stamp).toISOString().slice(0,10));
  }
  const url = WORKER + (global ? '/api/global-gate?' : '/api/gate?') + params;
  if (!gateRequests.has(url)) gateRequests.set(url, requestJson(url, {}, 25000).then(res => {
    if (!res.ok || !res.data) throw new Error('Gate 查詢失敗 ' + res.status);
    return res.data;
  }).finally(() => gateRequests.delete(url)));
  return gateRequests.get(url);
}

// 自己班表上航班的 CIC；抓取服務可能要約 1 分鐘才醒來
export async function fetchCic(fno, date) {
  const { ok, data } = await requestJson(`${WORKER}/api/cic?flight=${encodeURIComponent(fno)}&date=${encodeURIComponent(date)}`, {}, 150000);
  if (!ok || !data) throw new Error('CIC 查詢失敗');
  return data;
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
// 登入被拒後短暫沿用同一個錯誤：整批查詢的 401 會陸續回來，不可每筆都再登入一次（可能鎖住帳號）
const ELB_LOGIN_COOLDOWN = 15000;
let _elbLoginFailure = null;    // { at, error }

// 確保 ELB session 有效；無 token 時自動重新登入
async function _ensureElb() {
  if (_accountOperations.has('elb')) {
    try { await _accountOperations.get('elb'); } catch {}
  }
  const token = storage.getELBToken();
  if (token) return token;

  if (_elbLoginInflight) return _elbLoginInflight;
  if (_elbLoginFailure && Date.now() - _elbLoginFailure.at < ELB_LOGIN_COOLDOWN) throw _elbLoginFailure.error;
  _elbLoginInflight = (async () => {
    store.setAuth('elb', { status: 'connecting' });
    try {
      const newToken = await elbLogin();
      _elbLoginFailure = null;
      storage.saveELBToken(newToken);
      store.setAuth('elb', { token: newToken, status: 'ok' });
      return newToken;
    } catch (e) {
      // 斷線或缺通行碼時沒有真的向 ELB 登入，恢復後要能立刻重試
      _elbLoginFailure = e.offline || e.passcode ? null : { at: Date.now(), error: e };
      store.setAuth('elb', { status: _authFailStatus(e) });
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
// 有多個期限時取最早的
function _expireAt(baseIso, expArr) {
  const base = baseIso ? new Date(baseIso).getTime() : NaN;
  const ends = (expArr || []).map(x => (x.date ? new Date(x.date).getTime() : x.relativeTime?.days ? base + x.relativeTime.days * 86400000 : NaN)).filter(Number.isFinite);
  return ends.length ? Math.min(...ends) : null;
}

// activeFlights 只代表航班紀錄已開啟（起飛前一天就可能存在），要看 OUT／OFF／ON／IN 實際時間
export function flightPhase(f) {
  const t = k => f?.[k]?.actual || null;
  const at = [['in', 'oooiIn'], ['on', 'oooiOn'], ['air', 'oooiOff'], ['out', 'oooiOut']].find(([, k]) => t(k));
  return { phase: at ? at[0] : 'open', at: at ? t(at[1]) : null, flightNum: f?.flightNum || '', dep: f?.originStationCode || '', dest: f?.destinationStationCode || '' };
}

// 以 UTC 日曆日計算：0＝今天到期，負數＝已過期。與畫面上的到期日期永遠一致
function _daysUntil(at, now = Date.now()) {
  return Number.isFinite(at) ? Math.floor(at / 86400000) - Math.floor(now / 86400000) : null;
}

// 向 Worker 代理一次 ELB WebSocket 查詢，session 過期時自動重新登入。
// 每次查詢都取當下的 token：一次載入約 70 筆，若沿用開頭那一個，過期後每筆都會先被拒絕再重送
export async function elbQuery(funcName, content) {
  const token = await _ensureElb();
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

export async function getMELFull(id) {
  const ml = await elbQuery('getMaintLog', { id }).catch(() => null);
  if (!ml) return null;
  const maId = ml.latestDeferringMaintActionId;
  if (maId) {
    const ma = await elbQuery('getMaintAction', { id: maId }).catch(() => null);
    if (!ma) ml._incomplete = true;   // 有故障但分類 / 到期日讀不到
    const d  = ma?.maintActionDeferral;
    if (d) {
      ml._category   = d.deferralCategoryOther || d.deferralCategory || '?';
      // ELB 規則 MaintenanceSignature：從維修簽放起算，不是故障回報時間
      ml._expireAt   = _expireAt(ma.signatureDate || ma.originDateTime || ml.originDateTime, d.expiration);
      ml._restricted = !!d.restrictionLevelIds?.length;
      ml._expireDays = _daysUntil(ml._expireAt);
    }
    const refs     = ma?.actionAuthorityRef || [];
    const primary  = refs.filter(r => r.typeOfReference !== 'ACTION');
    const pick     = t => [...new Set(primary.filter(r => r.typeOfReference === t || r.typeOfDocumentOther === t).map(r => r.documentNumber).filter(Boolean))].join(' / ');
    const melRef   = pick('MEL'), cdlRef = pick('CDL');
    if (melRef)      { ml._melCode = melRef; ml._refType = 'MEL'; }
    else if (cdlRef) { ml._melCode = cdlRef; ml._refType = 'CDL'; }
    else if (ma)     { ml._refType = 'OTH'; ml._refDoc = primary.map(r => r.documentNumber).filter(Boolean).join(' / '); }

    const limits = (d?.expiration || []).filter(x => x.quantity && x.unitName);
    if (limits.length) {
      ml._expireLimit = limits.map(x => `${x.quantity} ${x.unitName}`).join('／');   // 從簽放起算的總額度，不是剩餘量
      ml._limitFrom   = String(ma.signatureDate || ma.originDateTime || '').slice(5, 10).replace('-', '/');
    }
  }
  return ml;
}

export async function getNTCFull(id) {
  const ntc = await elbQuery('getNoteToCrew', { id }).catch(() => null);
  return ntc && _fillNtc(ntc, id);
}

function _fillNtc(ntc, id) {
  // 更新過的 NTC 有多筆紀錄（CREATED、UPDATED…），要用最新一筆
  const act  = [...(ntc.ntcActions || [])].sort((a, b) => String(b.originDateTime || '').localeCompare(String(a.originDateTime || '')))[0];
  ntc._title = ntc.recordName || id;
  ntc._text  = act?.comments?.trim() || '';
  ntc._updated = ntc.ntcActions?.length > 1 ? String(act.originDateTime || '').slice(5, 10).replace('-', '/') : '';
  ntc._expireAt   = _expireAt(act?.originDateTime, act?.expiration);
  ntc._expireDays = _daysUntil(ntc._expireAt);
  return ntc;
}

export async function getFlightDetails(flight) {
  const ids = flight.maintLogIds || [];
  if (!ids.length) return { autoland: false, defects: [], routine: 0, missing: 0 };
  const logs = await Promise.all(ids.map(id => elbQuery('getMaintLog', { id }).catch(() => null)));
  const autoland = logs.some(ml => ml?.faultDescription === 'AUTOLAND SATISFACTORY');
  const real = logs.filter(ml => ml && !_ELB_SKIP.has(ml.faultDescription));
  // ML 也包含維修人員發現的故障；只有排定工作（REQUEST PERFORM …）收成件數
  const routine = ml => ml.recordName?.startsWith('ML') && /^\s*REQUEST(?:ED)? (?:TO )?PERFORM\b/i.test(ml.comments || '');
  const defectLogs = real.filter(ml => !routine(ml));
  const defects = await Promise.all(defectLogs.map(async ml => {
    const maId = ml.latestMaintActionId;
    if (maId) {
      const ma = await elbQuery('getMaintAction', { id: maId }).catch(() => null);
      if (ma) ml._actionDesc = ma.maintActionDescription?.trim() || '';
      else ml._actionMissing = true;
    }
    return ml;
  }));
  return { autoland, defects, routine: real.length - defectLogs.length, missing: logs.filter(ml => !ml).length };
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
    const raw   = await elbQuery('getAircraftState', { id: reg });
    const state = (raw && typeof raw === 'object')
      ? (raw.aircraftIdentifier ? raw : raw.data ?? raw.aircraft ?? raw)
      : null;
    if (!state?.aircraftIdentifier) throw new Error('找不到飛機 ' + reg);

    const maintIds  = Array.isArray(state.deferredDefects) ? state.deferredDefects : [];
    const ntcIds    = Array.isArray(state.notesToCrew)    ? state.notesToCrew    : [];
    // 尚未處理或暫停處理的故障：不在暫緩清單內，必須另外列出
    const openIds   = [...new Set([state.openDefects, state.suspendedDefects, state.suspendedOpenDefects].flatMap(x => (Array.isArray(x) ? x : [])))].filter(id => !maintIds.includes(id));
    const flightIds = (Array.isArray(state.closedFlights)  ? state.closedFlights  : []).slice(0, 8);

    const activeIds = Array.isArray(state.activeFlights) ? state.activeFlights : [];

    const [melResults, openResults, ntcResults, flightResults, activeResults] = await Promise.all([
      Promise.all(maintIds.map(id => getMELFull(id))),
      Promise.all(openIds.map(id => getMELFull(id))),
      Promise.all(ntcIds.map(id => getNTCFull(id))),
      Promise.all(flightIds.map(id => elbQuery('getFlightLog', { id }).catch(() => null))),
      Promise.all(activeIds.map(id => elbQuery('getFlightLog', { id }).catch(() => null))),
    ]);

    // closedFlights 已由新到舊；沒有起飛時間的航段保留在原位，不可排到最後
    const sortedFlights = flightResults.filter(Boolean);
    const details = await Promise.all(sortedFlights.map(f => getFlightDetails(f)));
    sortedFlights.forEach((f, i) => { f._autoland = details[i].autoland; f._defects = details[i].defects; f._routine = details[i].routine; f._missing = details[i].missing; });

    const mel = melResults.filter(Boolean);
    const ntc = ntcResults.filter(Boolean);
    // 讀不到的項目要計數並告知，不能默默當作沒有故障
    const open = openResults.filter(Boolean);
    const missingMel = maintIds.length - mel.length + openIds.length - open.length;
    const missingNtc = ntcIds.length - ntc.length;
    const result = {
      fleetType: (Array.isArray(state.facets) && state.facets.find(f => !/[_]/.test(f))) || 'STARLUX',
      // null＝沒有進行中的航班；'unknown'＝有但讀不到
      current: !activeIds.length ? null : (p => p.find(x => x.phase !== 'open') || (p.length === activeIds.length && p[0]) || { phase: 'unknown' })(activeResults.filter(Boolean).map(flightPhase)),
      missingFlights: flightResults.filter(f => !f).length,
      mel, open, ntc, missingMel, missingNtc,
      flights: sortedFlights,
    };
    // 只有完整結果才覆蓋離線快取
    const flightsOk = !result.missingFlights && sortedFlights.every(f => !f._missing && !f._defects.some(m => m._actionMissing));
    if (!missingMel && !missingNtc && flightsOk && ![...mel, ...open].some(m => m._incomplete)) putElb(reg, result).catch(() => {});
    commit({ reg, ...result, loading: false, error: null, _source: 'live', _fetchedAt: Date.now() });
  } catch (e) {
    const cached = await getElb(reg);
    if (cached?.data) {
      const fresh = list => (list || []).map(x => x._expireAt ? { ...x, _expireDays: _daysUntil(x._expireAt) } : x);
      commit({
        ...cached.data, reg, mel: fresh(cached.data.mel), open: fresh(cached.data.open), ntc: (cached.data.ntc || []).map(n => (n.ntcActions ? _fillNtc(n, n._title) : fresh([n])[0])),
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
