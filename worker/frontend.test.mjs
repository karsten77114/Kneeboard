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

test('來源只回 TAF 時沿用 3 小時內的 METAR，太舊就不沿用', async () => {
  globalThis.fetch = async () => json({ metar: null, taf: 'TAF NEW' });
  const at = Date.now() - 20 * 60000;
  store.wxData.RCTP = { metar: 'GOOD', taf: 'TAF OLD', fetchedAt: at };
  await api.preloadMetarForFlight(['RCTP']);
  assert.deepEqual([store.wxData.RCTP.metar, store.wxData.RCTP.taf, store.wxData.RCTP.fetchedAt], ['GOOD', 'TAF NEW', at]);
  store.wxData.RCTP = { metar: 'ANCIENT', taf: 'TAF OLD', fetchedAt: Date.now() - 4 * HOUR };
  await api.preloadMetarForFlight(['RCTP']);
  assert.equal(store.wxData.RCTP.metar, null);
  // 兩半各自計時：METAR 剛更新過，不因 TAF 較舊而被丟掉
  store.wxData.RCTP = { metar: 'FRESH', taf: 'TAF OLD', metarAt: at, tafAt: Date.now() - 4 * HOUR, fetchedAt: Date.now() - 4 * HOUR };
  await api.preloadMetarForFlight(['RCTP']);
  assert.equal(store.wxData.RCTP.metar, 'FRESH');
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
  assert.match(utils.elbWarnings(store.elbData)[0], /1 項故障讀取失敗/);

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
  await Promise.all([1, 2, 3].map(() => api.elbQuery('x', {})));
  assert.equal(logins, 1);
});

test('ELB token 過期後，整批載入只被拒絕一次，其餘直接用新 token', async () => {
  const serve = elbServer();
  let rejected = 0, logins = 0;
  globalThis.fetch = async (u, init) => {
    if (path(u) === '/auth/elb') { logins++; return json({ sessionToken: 'fresh' }); }
    if (JSON.parse(init.body).sessionToken !== 'fresh') { rejected++; return json({ error: 'ELB session 已失效，請重新登入 ELB' }, 401); }
    return serve(u, init);
  };
  await api.preloadElbForFlight('B-58201');
  assert.deepEqual([rejected, logins, store.elbData._source, store.elbData.mel.length], [1, 1, 'live', 1]);
});

test('ELB 重新登入失敗時，陸續回來的 401 不會各自再登入；冷卻後可重試', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let logins = 0, n = 0;
  globalThis.fetch = async u => {
    if (path(u) === '/auth/elb') { logins++; return json({ error: 'ELB 登入失敗' }, 401); }
    await new Promise(r => setTimeout(r, 4 * n++));   // 分批回傳
    return json({ error: 'ELB session 已失效，請重新登入 ELB' }, 401);
  };
  const out = await Promise.allSettled(Array.from({ length: 8 }, () => api.elbQuery('x', {})));
  assert.ok(out.every(x => x.status === 'rejected'));
  assert.equal(logins, 1);
  t.mock.timers.tick(16000);
  globalThis.fetch = async u => (path(u) === '/auth/elb' ? json({ sessionToken: 'fresh' }) : json({ data: 1 }));
  assert.equal(await api.elbQuery('x', {}), 1);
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

// ── 連線燈號 ─────────────────────────────────────────────────────

test('燈號：有 token 不算已連線，依驗證結果顯示原因', async () => {
  const run = async reply => {
    store.setAuth('lido', { token: null, status: 'idle' }); store.setAuth('elb', { token: null, status: 'idle' });
    globalThis.fetch = async () => reply();
    const p = api.restoreSessions();
    const during = store.auth.lido.status;
    await p;
    return [during, store.auth.lido.status, store.auth.elb.status];
  };
  assert.deepEqual(await run(() => json({ error: 'offline' }, 503)), ['connecting', 'offline', 'offline']);
  assert.deepEqual(await run(() => json({ error: 'passcode_required' }, 401)), ['connecting', 'passcode', 'passcode']);
  assert.equal((await run(() => json({ error: 'x' }, 500)))[1], 'error');
});

test('Block Fuel：kg 轉公噸無條件進位到 0.1', () => {
  assert.deepEqual([33631, 33600, 33601, 34131, 0].map(utils.fuelTon), ['33.7', '33.6', '33.7', '34.2', '0.0']);
});

// ── ELB 內容正確性（結構取自實際回應）───────────────────────────

const fmt = await import('../js/elb-format.js');

async function loadElb(answers) {
  globalThis.fetch = async (u, init) => {
    const { func, content } = JSON.parse(init.body);
    const a = answers[content.id] ?? answers[func];
    return a ? json({ ok: true, data: a }) : json({ error: 'ELB 查詢失敗' }, 502);
  };
  await api.preloadElbForFlight('B-58553');
  return store.elbData;
}

test('ELB：故障寫實際內容與分類、CDL 標 CDL、到期由簽放起算、限制與次數額度要帶出', async () => {
  const now = Date.now(), day = 86400000, sign = new Date(now - 2 * day);
  const d = await loadElb({
    'B-58553': { aircraftIdentifier: 'B-58553', deferredDefects: ['a', 'b'], openDefects: ['c'] },
    a: { id: 'a', ataNum: '5756', comments: 'FLAP SEAL <BROKEN>', faultDescription: 'Outboard Flap', originDateTime: new Date(now - 9 * day).toISOString(), latestDeferringMaintActionId: 'ma' },
    ma: { signatureDate: sign.toISOString(), actionAuthorityRef: [{ documentNumber: '99-99', typeOfReference: 'ACTION', typeOfDocumentOther: 'CDL' }, { documentNumber: '27-19', typeOfReference: 'CDL', typeOfDocumentOther: 'CDL' }],
      maintActionDeferral: { deferralCategoryOther: 'D', restrictionLevelIds: [1], expiration: [{ relativeTime: { days: 10 } }] } },
    b: { id: 'b', comments: 'LIGHTNING STRIKE RIGHT HAND SIDE', faultDescription: 'LIGHTNING STRIKE', latestDeferringMaintActionId: 'mb' },
    mb: { signatureDate: '2026-11-17T08:15:00Z', actionAuthorityRef: [{ documentNumber: 'AMM 05-51', typeOfReference: 'O' }], maintActionDeferral: { deferralCategoryOther: 'O', expiration: [{ quantity: 200, unitName: 'FC' }] } },
    c: { id: 'c', comments: 'NEW DEFECT' },
  });
  assert.equal(d.mel[0]._expireDays, 8);
  const h = fmt.defectListHtml(d);
  for (const t of ['CDL 27-19', 'FLAP SEAL &lt;BROKEN&gt;', 'Outboard Flap', '有使用限制', '到期 8 天', '限 200 FC 內（11/17 起算）', 'OTH AMM 05-51', 'NEW DEFECT', '未處理故障']) assert.ok(h.includes(t), t);
  assert.equal(fmt.defectBadge(d).text, '1 未處理 · 1 CDL · 1 OTH');
});

test('ELB：NTC 更新後顯示最新版內容與到期日，不是最初版', async () => {
  const today = new Date().toISOString().slice(0, 10) + 'T00:00:00Z';
  const d = await loadElb({ 'B-58553': { aircraftIdentifier: 'B-58553', notesToCrew: ['n'] },
    n: { recordName: 'NTC043', ntcActions: [
      { comments: '舊', originDateTime: '2026-12-15T00:00:00Z', expiration: [{ date: '2026-12-01T00:00:00Z' }] },
      { comments: '新', originDateTime: '2026-12-21T00:25:43Z', expiration: [{ date: today }] }] } });
  assert.deepEqual([d.ntc[0]._text, d.ntc[0]._expireDays, d.ntc[0]._updated], ['新', 0, '12/21']);
  assert.match(fmt.expireText(0, Date.parse(today)), /今天到期/);
  assert.equal(fmt.expireText(-1), '已過期');
});

test('ELB：近期航班要列出維修發現的故障與實際內容，排定工作計數，讀不到要提示', async () => {
  const d = await loadElb({ 'B-58553': { aircraftIdentifier: 'B-58553', closedFlights: ['f1', 'f2', 'f3'] },
    f1: { flightNum: 'JX1', oooiOff: { actual: '2026-12-20T00:00:00Z' }, maintLogIds: ['l1', 'l2', 'l3', 'l4', 'zz'] },
    f2: { flightNum: 'JX2' }, f3: { flightNum: 'JX3', oooiOff: { actual: '2026-12-18T00:00:00Z' } },
    l1: { recordName: 'ML0272', faultDescription: 'NAV GNSS 2', comments: 'DISPATCHED IAW MEL' },
    l2: { recordName: 'ML0276', faultDescription: 'AED', comments: 'REQUEST PERFORM TASK CARD' },
    l3: { recordName: 'FL0971', faultDescription: 'ITEM NOT FOUND IN FAULT TREE', comments: 'FMS2 NAV PRIMARY LOST' },
    l4: { recordName: 'FL0970', faultDescription: 'NIL TECHNICAL DEFECT' } });
  assert.deepEqual(d.flights.map(f => f.flightNum), ['JX1', 'JX2', 'JX3']);   // 無時間的航段留在原位
  const f = d.flights[0];
  assert.deepEqual([f._defects.map(x => x.recordName), f._routine, f._missing], [['ML0272', 'FL0971'], 1, 1]);
  assert.deepEqual(fmt.defectText(f._defects[1]), { main: 'FMS2 NAV PRIMARY LOST', sub: '' });
});

test('ELB：航班紀錄已開啟但未推出不可顯示飛行中', () => {
  const f = { flightNum: 'JX102', originStationCode: 'PRG', destinationStationCode: 'TPE', oooiOut: { latestEstimated: '2026-12-22T09:25:00Z' } };
  assert.equal(fmt.phaseText(api.flightPhase(f)), '地面 · JX102 PRG→TPE 尚未推出');
  f.oooiOut.actual = '2026-12-22T09:40:00Z';
  assert.match(fmt.phaseText(api.flightPhase(f)), /^已推出 .*OUT 09:40Z/);
  f.oooiOff = { actual: '2026-12-22T09:58:00Z' };
  assert.match(fmt.phaseText(api.flightPhase(f)), /^飛行中 .*OFF 09:58Z/);
});

test('ELB：航段、處置或進行中航班讀取失敗要看得出來，且不可覆蓋完整快取', async () => {
  idb.elb.set('B-58553', { data: { mel: [] }, savedAt: 1 });
  const base = { aircraftIdentifier: 'B-58553', closedFlights: ['f1'] };
  const f1 = { flightNum: 'JX1', maintLogIds: ['l1'] }, l1 = { recordName: 'FL1', comments: 'X', latestMaintActionId: 'gone' };
  let d = await loadElb({ 'B-58553': base, f1, l1 });
  assert.equal(d.flights[0]._defects[0]._actionMissing, true);
  d = await loadElb({ 'B-58553': { ...base, closedFlights: ['f1', 'zz'] }, f1: { flightNum: 'JX1' } });
  assert.equal(d.missingFlights, 1);
  assert.equal(idb.elb.get('B-58553').savedAt, 1);
  d = await loadElb({ 'B-58553': { aircraftIdentifier: 'B-58553', activeFlights: ['a1', 'zz'] }, a1: { flightNum: 'JX2' } });
  assert.equal(fmt.phaseText(d.current), '目前航班讀取失敗');
});
