// CIC 自動查詢：只查自己班表、避免重複登入 PegaSys、不洩漏帳密
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCic } from './cic.js';

const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
const kv = () => { const m = new Map(); return { m, get: async k => (m.has(k) ? JSON.parse(m.get(k)) : null), put: async (k, v) => { m.set(k, v); } }; };
const ask = async (env, flight, date = day(0)) => (await handleCic(new URL(`https://w.test/api/cic?flight=${flight}&date=${date}`), env, {})).json();

function service(t, { status = 200, crew = { cicByRoute: { 'TPE>PRG': { firstName: 'Mei', lastName: 'Test' }, 'PRG>TPE': null } } } = {}) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (status !== 200) return new Response('{}', { status });
    const leg = (flightNumber, dep, dest, tripDate) => ({ flightNumber, dep, dest, tripDate, activityId: 'A1' });
    return Response.json(path === '/roster' ? { pairings: [{ legs: [leg('JX101', 'TPE', 'PRG', day(0)), leg('JX102', 'PRG', 'TPE', day(1))] }] } : crew);
  });
  return calls;
}
const env = () => ({ ELB_USER: 'u1', ELB_PASS: 'secret-pw', NOTICES_KV: kv() });

test('自己班表上的航班查得到 CIC，第二次用快取', async t => {
  const calls = service(t), e = env();
  assert.deepEqual(await ask(e, 'JX101'), { cic: 'TEST,MEI', reason: null });
  assert.deepEqual(await ask(e, '101'), { cic: 'TEST,MEI', reason: null });
  assert.deepEqual(calls, ['/roster', '/crew']);
  assert.doesNotMatch(JSON.stringify([...e.NOTICES_KV.m]), /secret-pw/);
});

test('別人的航班、日期不符、回程沒有 CIC：不猜，也不重抓班表', async t => {
  const calls = service(t), e = env();
  assert.equal((await ask(e, 'JX800')).reason, 'not_in_roster');
  assert.equal((await ask(e, 'JX101', day(1))).reason, 'not_in_roster');
  assert.deepEqual(await ask(e, 'JX102', day(1)), { cic: null, reason: 'not_assigned' });
  assert.deepEqual(calls, ['/roster', '/crew']);
});

test('未設定帳密或日期太遠時不連 PegaSys', async t => {
  const calls = service(t);
  assert.equal((await ask({ NOTICES_KV: kv() }, 'JX101')).reason, 'not_configured');
  assert.equal((await ask(env(), 'JX101', day(-30))).reason, 'not_in_roster');
  assert.equal(calls.length, 0);
});

test('帳密錯誤只試一次，不反覆登入；抓取服務舊版視為暫時無法使用', async t => {
  const calls = service(t, { status: 401 }), e = env();
  for (let i = 0; i < 3; i++) assert.equal((await ask(e, 'JX101')).reason, 'auth');
  assert.equal(calls.length, 1);
  t.mock.restoreAll();
  service(t, { crew: { cockpitByRoute: {} } });
  assert.equal((await ask(env(), 'JX101')).reason, 'unavailable');
});

test('參數不正確回 400', async () => {
  for (const q of ['flight=../x&date=20261223', 'flight=JX101&date=2026-12-23']) {
    assert.equal((await handleCic(new URL(`https://w.test/api/cic?${q}`), {}, {})).status, 400);
  }
});
