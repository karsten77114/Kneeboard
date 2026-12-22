// 後端通行碼回歸測試
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAccess } from './access.js';
import worker from './worker.js';

const env = { APP_PASSCODE: 'test-passcode-123\n', UPLOAD_TOKEN: 'up', NOTICE_IMPORT_TOKEN: 'imp' };
const run = (path, { method = 'GET', headers = {}, e = env } = {}) =>
  checkAccess(new Request(`https://w.test${path}`, { method, headers }), e, {});
const KEY = { 'X-App-Key': 'test-passcode-123' };

test('設定後，動用帳密與讀公告的端點都要通行碼', async () => {
  for (const [path, method] of [['/auth/login', 'POST'], ['/auth/elb', 'POST'], ['/api/accounts/status'], ['/api/accounts/lido', 'POST'],
    ['/api/briefing'], ['/flights'], ['/charts'], ['/chart'], ['/api/elb/query', 'POST'], ['/api/notices'], ['/debug/login'], ['/new-endpoint']]) {
    const r = await run(path, { method });
    assert.equal(r?.status, 401, path);
    assert.equal((await r.json()).error, 'passcode_required');
    assert.equal((await run(path, { method, headers: { 'X-App-Key': 'wrong' } }))?.status, 401, path);
    assert.equal(await run(path, { method, headers: KEY }), null, path);
  }
});

test('Logbook 共用端點、公開資料與自帶 token 的公告端點不受影響', async () => {
  for (const [path, method] of [['/pegasys/auth', 'POST'], ['/pegasys/roster', 'POST'], ['/api/track'], ['/api/track/fr24'], ['/api/airport'],
    ['/api/gate'], ['/api/weather/metar'], ['/atis'], ['/turbli'], ['/api/notices/upload', 'POST'], ['/api/notices/import', 'POST'], ['/api/notices/abc', 'PATCH']]) {
    assert.equal(await run(path, { method }), null, path);
  }
  assert.equal(await run('/api/notices', { headers: { Authorization: 'Bearer imp' } }), null);
  assert.equal((await run('/api/notices', { headers: { Authorization: 'Bearer bad' } })).status, 401);
});

test('未設定通行碼時維持原行為，但 /debug 一律關閉', async () => {
  assert.equal(await run('/auth/login', { method: 'POST', e: {} }), null);
  assert.equal(await run('/api/notices', { e: {} }), null);
  assert.equal((await run('/debug/login', { e: {} })).status, 401);
  assert.deepEqual(await (await run('/api/access', { e: {} })).json(), { required: false, ok: true });
});

test('/api/access 回報通行碼是否正確', async () => {
  assert.deepEqual(await (await run('/api/access')).json(), { required: true, ok: false });
  assert.deepEqual(await (await run('/api/access', { headers: KEY })).json(), { required: true, ok: true });
});

test('Worker 接線：預檢允許標頭、相似網域不放行、401 帶 CORS', async () => {
  const call = (origin, method = 'GET') => worker.fetch(new Request('https://w.test/flights', { method, headers: { Origin: origin } }), env, {});
  const site = 'https://karsten77114.github.io';
  const pre = await call(site, 'OPTIONS');
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('Access-Control-Allow-Headers'), /X-App-Key/);
  const denied = await call(site);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), site);
  assert.equal((await call('http://localhost:7788')).headers.get('Access-Control-Allow-Origin'), 'http://localhost:7788');
  for (const bad of ['https://karsten77114.github.io.example.com', 'http://localhost.example.com', 'http://localhost:80@evil.test']) {
    assert.notEqual((await call(bad)).headers.get('Access-Control-Allow-Origin'), bad);
  }
});
