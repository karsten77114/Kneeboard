// 前端資料時效與離線行為回歸測試：直接載入真實 js 模組，只模擬瀏覽器 API 與網路
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const ls = new Map();
globalThis.localStorage = {
  getItem: k => (ls.has(k) ? ls.get(k) : null),
  setItem: (k, v) => { ls.set(k, String(v)); },
  removeItem: k => { ls.delete(k); },
};

// 最小 IndexedDB：open / get / put
const idb = { briefing: new Map(), wx: new Map(), elb: new Map() };
globalThis.indexedDB = {
  open() {
    const req = {};
    req.result = {
      close() {},
      transaction(name) {
        const tx = {
          objectStore: () => ({
            get(key) { const r = { result: idb[name].get(key) }; queueMicrotask(() => r.onsuccess()); return r; },
            put(value, key) { idb[name].set(key, structuredClone(value)); queueMicrotask(() => tx.oncomplete()); },
          }),
        };
        return tx;
      },
    };
    queueMicrotask(() => req.onsuccess());
    return req;
  },
};

const api   = await import('../js/services/api.js');
const store = (await import('../js/store.js')).default;
const utils = await import('../js/utils.js');
const { default: worker } = await import('./worker.js');

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const swOffline = async () => json({ error: 'offline' }, 503);   // sw.js 斷線時的回應
const path = u => new URL(String(u)).pathname;
const HOUR = 3600000;

beforeEach(() => {
  ls.clear();
  for (const s of Object.values(idb)) s.clear();
  store.flight = store.briefing = store.elbData = null;
  store.wxData = {}; store.airportWeather = {};
  ls.set('kb_lido_token', '"old"');
  ls.set('kb_elb_token', '"elb"');
});

// ── Briefing ─────────────────────────────────────────────────────

test('SW 回 503 offline 時改用 briefing 離線快取並標 cache', async () => {
  idb.briefing.set('800_20261222', { data: { flightNumber: 'JX800' }, savedAt: 123 });
  globalThis.fetch = swOffline;
  const d = await api.fetchBriefing('800', '2026-12-22');
  assert.deepEqual([d.flightNumber, d._source, d._fetchedAt], ['JX800', 'cache', 123]);
});

test('逾時也改用離線快取；沒有快取則回報斷線', async () => {
  globalThis.fetch = async () => { throw new DOMException('timeout', 'TimeoutError'); };
  await assert.rejects(api.fetchBriefing('800', '20261222'), e => e.offline === true);
  idb.briefing.set('800_20261222', { data: { flightNumber: 'JX800' }, savedAt: 1 });
  assert.equal((await api.fetchBriefing('800', '20261222'))._source, 'cache');
});

test('伺服器明確回錯（非斷線）不可用快取掩蓋', async () => {
  idb.briefing.set('800_20261222', { data: { flightNumber: 'JX800' }, savedAt: 1 });
  globalThis.fetch = async () => json({ error: '查無班表' }, 404);
  await assert.rejects(api.fetchBriefing('800', '20261222'), /查無班表/);
});

test('LIDO session 過期會重新登入並只重試一次', async () => {
  const calls = [];
  globalThis.fetch = async u => {
    calls.push(path(u));
    if (path(u) === '/auth/login') return json({ sessionToken: 'new' });
    return new URL(u).searchParams.get('sessionToken') === 'new' ? json({ flightNumber: 'JX800' }) : json({ error: 'session_expired' }, 401);
  };
  assert.equal((await api.fetchBriefing('800', '20261222'))._source, 'live');
  assert.deepEqual(calls, ['/api/briefing', '/auth/login', '/api/briefing']);

  calls.length = 0;
  globalThis.fetch = async u => { calls.push(path(u)); return path(u) === '/auth/login' ? json({ sessionToken: 'x' }) : json({}, 401); };
  await assert.rejects(api.fetchBriefing('801', '20261222'), /session_expired/);
  assert.equal(calls.length, 3);
});

test('冷啟動還原的 briefing 不可再標 live', () => {
  const at = Date.now() - 40 * HOUR;
  ls.set('kb_session_snapshot', JSON.stringify({ flight: {}, briefing: { _source: 'live', _fetchedAt: at }, savedAt: Date.now() - HOUR }));
  assert.equal(store.hydrate(), true);
  assert.deepEqual([store.briefing._source, store.briefing._fetchedAt], ['cache', at]);
});

// ── Worker：LIDO 錯誤分類 ─────────────────────────────────────────

const briefingReq = extra => new Request(`https://w/api/briefing?flight=800&date=20261222&sessionToken=${btoa('{"lidoCsrf":"x"}')}${extra || ''}`);

test('Worker：LIDO 401 / 403 / HTML 登入頁一律回 401 session_expired', async () => {
  for (const up of [new Response('', { status: 401 }), new Response('', { status: 403 }), new Response('<html>', { headers: { 'content-type': 'text/html' } })]) {
    for (const extra of ['', '&legId=JX.800']) {
      globalThis.fetch = async () => up.clone();
      const r = await worker.fetch(briefingReq(extra), {});
      assert.equal(r.status, 401);
      assert.deepEqual(await r.json(), { error: 'session_expired' });
    }
  }
});

test('Worker：LIDO 5xx 回 502；真的沒有航班才回查無班表', async () => {
  globalThis.fetch = async () => new Response('', { status: 500 });
  assert.equal((await worker.fetch(briefingReq(), {})).status, 502);
  globalThis.fetch = async () => json([]);
  const r = await worker.fetch(briefingReq(), {});
  assert.equal(r.status, 404);
  assert.match((await r.json()).error, /查無班表/);
});

// ── METAR ────────────────────────────────────────────────────────

test('METAR 重抓失敗時保留既有資料並標 cache', async () => {
  store.wxData.RCTP = { metar: 'RCTP 220100Z', taf: null, fetchedAt: Date.now() - HOUR, _source: 'live' };
  globalThis.fetch = swOffline;
  await api.preloadMetarForFlight(['RCTP']);
  assert.equal(store.wxData.RCTP.metar, 'RCTP 220100Z');
  assert.equal(store.wxData.RCTP._source, 'cache');
});

test('METAR 超過 10 分鐘會更新、仍新鮮則跳過、force 必抓', async () => {
  let n = 0;
  globalThis.fetch = async () => { n++; return json({ metar: 'NEW', taf: null }); };
  store.wxData.RCTP = { metar: 'OLD', fetchedAt: Date.now() - 11 * 60000 };
  await api.preloadMetarForFlight(['RCTP']);
  assert.deepEqual([n, store.wxData.RCTP.metar], [1, 'NEW']);
  await api.preloadMetarForFlight(['RCTP']);
  assert.equal(n, 1);
  await api.preloadMetarForFlight(['RCTP'], { force: true });
  assert.equal(n, 2);
});

test('斷線後其餘機場不再逐一連線', async () => {
  let n = 0;
  globalThis.fetch = async () => { n++; return swOffline(); };
  await api.preloadMetarForFlight(['RCTP', 'RJAA', 'RJBB']);
  assert.equal(n, 1);
  assert.ok(store.wxData.RJBB.error);
});

test('metarObsTime：上個月同日同時的快取不可當成今天', () => {
  const fetched = Date.UTC(2026, 10, 22, 1, 5);
  assert.equal(utils.metarObsTime('RCTP 220100Z', fetched), Date.UTC(2026, 10, 22, 1, 0));
});

test('METAR 更新時，重繪當下就不可再讀到舊摘要', async () => {
  store.wxData.RCTP = { metar: 'RCTP 220000Z 10/05', fetchedAt: Date.now() - 11 * 60000 };
  store.airportWeather.RCTP = { temp: 10, fetchedAt: Date.now() - 60000 };
  globalThis.fetch = async () => json({ metar: 'RCTP 220100Z 25/20', taf: null });
  const seen = [];
  const off = store.subscribe(() => seen.push(store.airportWeather.RCTP));
  await api.preloadMetarForFlight(['RCTP']);
  off();
  assert.deepEqual(seen, [undefined]);
  assert.equal((await api.fetchAirportWeather('RCTP')).temp, 25);
});

test('shouldLoadElb：render 不可自動重查失敗的機號（避免無限迴圈）', () => {
  const failed = { reg: 'B-58201', error: 'x' };
  assert.equal(utils.shouldLoadElb(failed, 'B-58201'), false);
  assert.equal(utils.shouldLoadElb(failed, 'B-58201', true), true);
  assert.equal(utils.shouldLoadElb(failed, 'B-58202'), true);
  assert.equal(utils.shouldLoadElb(null, ''), false);
  assert.equal(utils.normalizeReg(' b58201 '), 'B-58201');
});

test('metarObsTime：同月、跨月、無效值', () => {
  const now = Date.UTC(2026, 11, 1, 0, 10);
  assert.equal(utils.metarObsTime('RCTP 010000Z 05010KT', now), Date.UTC(2026, 11, 1));
  assert.equal(utils.metarObsTime('RCTP 302330Z 05010KT', now), Date.UTC(2026, 10, 30, 23, 30));
  assert.equal(utils.metarObsTime('RCTP 312330Z', now), Date.UTC(2026, 9, 31, 23, 30));
  assert.equal(utils.metarObsTime('RCTP 992530Z', now), null);
  assert.equal(utils.metarObsTime(null, now), null);
});

// ── 日期 ─────────────────────────────────────────────────────────

test('localDepDate：UTC 日期轉起飛地當地日期', () => {
  const f = (date, std, stdLocal) => utils.localDepDate({ date, std, stdLocal });
  assert.equal(f('20261221', '23:40Z', '0740'), '2026-12-22');   // 台北清晨
  assert.equal(f('20261222', '01:00Z', '0900'), '2026-12-22');
  assert.equal(f('20261222', '07:30Z', '2330'), '2026-12-21');   // 洛杉磯深夜
  assert.equal(f('20261222', '02:00Z', '1600'), '2026-12-21');   // 夏威夷 UTC-10
  assert.equal(f('20261231', '23:00Z', '0800'), '2027-01-01');
  assert.equal(f('20261222', '01:00Z', ''), '2026-12-22');       // 無當地時間
  assert.equal(utils.localDepDate({ date: '20261221', times: { std: '23:40Z', stdLocal: '0740' } }), '2026-12-22');
  assert.equal(utils.localDepDate(null), '');
});

// ── ELB ──────────────────────────────────────────────────────────

// failing：讓指定 func 失敗
function elbServer(failing = []) {
  const originDateTime = new Date(Date.now() - 24 * HOUR).toISOString();
  const answers = {
    getAircraftState: { aircraftIdentifier: 'B-58201', deferredDefects: ['m1'], notesToCrew: [], closedFlights: [] },
    getMaintLog: { faultDescription: 'X', originDateTime, latestDeferringMaintActionId: 'a1' },
    getMaintAction: { maintActionDeferral: { deferralCategory: 'C', expiration: [{ relativeTime: { days: 10 } }] } },
  };
  return async (u, init) => {
    const { func } = JSON.parse(init.body);
    return failing.includes(func) ? json({ error: 'ELB 查詢失敗' }, 502) : json({ ok: true, data: answers[func] });
  };
}

test('ELB 完整結果會離線保存；斷線時還原並重算到期天數', async () => {
  globalThis.fetch = elbServer();
  await api.preloadElbForFlight('B58201');
  assert.deepEqual([store.elbData.reg, store.elbData._source, store.elbData.mel[0]._expireDays], ['B-58201', 'live', 9]);
  const rec = idb.elb.get('B-58201');
  rec.data.mel[0]._expireAt -= 3 * 24 * HOUR;   // 等同三天後再開
  rec.savedAt = Date.now() - 72 * HOUR;

  globalThis.fetch = swOffline;
  await api.preloadElbForFlight('B-58201');
  assert.deepEqual([store.elbData._source, store.elbData.mel[0]._expireDays], ['cache', 6]);
  assert.match(utils.elbWarnings(store.elbData)[0], /離線快取.*3d 0h/);
});

test('ELB 登入不了也能看離線快取；沒有快取則回錯，不殘留別架飛機', async () => {
  ls.delete('kb_elb_token');
  store.elbData = { reg: 'B-58299', mel: [{}] };
  globalThis.fetch = swOffline;
  await api.preloadElbForFlight('B-58201');
  assert.equal(store.elbData.reg, 'B-58201');
  assert.ok(store.elbData.error);
  idb.elb.set('B-58201', { data: { mel: [], ntc: [], flights: [] }, savedAt: 1 });
  await api.preloadElbForFlight('B-58201');
  assert.equal(store.elbData._source, 'cache');
});

test('MEL 讀取失敗要警示，且不可覆蓋完整快取', async () => {
  idb.elb.set('B-58201', { data: { mel: [{ faultDescription: '完整' }] }, savedAt: 1 });
  globalThis.fetch = elbServer(['getMaintLog']);
  await api.preloadElbForFlight('B-58201');
  assert.deepEqual([store.elbData.mel.length, store.elbData.missingMel], [0, 1]);
  assert.match(utils.elbWarnings(store.elbData)[0], /1 項暫緩故障讀取失敗/);

  globalThis.fetch = elbServer(['getMaintAction']);
  await api.preloadElbForFlight('B-58201');
  assert.match(utils.elbWarnings(store.elbData)[0], /分類或到期日/);
  assert.equal(idb.elb.get('B-58201').savedAt, 1);
});

test('ELB 慢的舊查詢不可蓋掉新機號', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  globalThis.fetch = async (u, init) => {
    const { content } = JSON.parse(init.body);
    if (content.id === 'B-58201') await gate;
    return json({ ok: true, data: { aircraftIdentifier: content.id } });
  };
  const slow = api.preloadElbForFlight('B-58201');
  await api.preloadElbForFlight('B-58202');
  release();
  await slow;
  assert.equal(store.elbData.reg, 'B-58202');
});

test('ELB 並行 token 過期只重新登入一次', async () => {
  let logins = 0;
  globalThis.fetch = async (u, init) => {
    if (path(u) === '/auth/elb') { logins++; return json({ sessionToken: 'fresh' }); }
    return JSON.parse(init.body).sessionToken === 'fresh' ? json({ data: 1 }) : json({ error: 'ELB session 已失效，請重新登入 ELB' }, 401);
  };
  await Promise.all([1, 2, 3].map(() => api.elbQuery('x', {}, 'elb')));
  assert.equal(logins, 1);
});

test('ELB：同一架飛機同時要求只載入一次', async () => {
  let states = 0;
  store.setAuth('elb', { token: 'tok', status: 'ok' });
  globalThis.fetch = async (u, init) => {
    if (/getAircraftState/.test(String(init?.body))) states++;
    return json({ aircraftIdentifier: 'B-58201', deferredDefects: [], notesToCrew: [], closedFlights: [], facets: [] });
  };
  await Promise.all([api.preloadElbForFlight('B58201'), api.preloadElbForFlight('B-58201')]);
  assert.equal(states, 1);
  assert.equal(store.elbData.reg, 'B-58201');
  await api.preloadElbForFlight('B58201');
  assert.equal(states, 2);   // 完成後仍可手動重查
});

test('通行碼：前端與真實 Worker 串接，錯的不存、對的才放行', async () => {
  const access = await import('../js/services/access.js');
  const env = { APP_PASSCODE: 'test-passcode-123' };
  globalThis.fetch = (url, init) => worker.fetch(new Request(url, init), env, {});
  const lists = () => api.requestJson(`${access.WORKER}/flights`);

  await assert.rejects(lists(), e => e.passcode === true && !e.offline);
  await assert.rejects(access.saveAccessKey('wrong'), /不正確/);
  await assert.rejects(access.saveAccessKey('中文通行碼'), /英文、數字/);
  assert.equal(access.hasAccessKey(), false);

  await access.saveAccessKey(' test-passcode-123 ');
  assert.equal(access.hasAccessKey(), true);
  assert.notEqual((await lists()).data?.error, 'passcode_required');   // 已通過，改由端點本身檢查參數
});
