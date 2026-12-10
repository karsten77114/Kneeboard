import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountVault, resolveSavedCredentials, handleAccounts } from './accounts.js';
import worker from './worker.js';

class Storage {
  values = new Map();
  queue = Promise.resolve();
  failWrites = false;
  async get(key) { return structuredClone(this.values.get(key)); }
  async put(key, value) { if (this.failWrites) throw new Error('secret must not leak'); this.values.set(key, structuredClone(value)); }
  transaction(fn) {
    const run = this.queue.then(async () => {
      const snapshot = structuredClone(this.values);
      try { return await fn(this); } catch (e) { this.values = snapshot; throw e; }
    });
    this.queue = run.catch(() => {});
    return run;
  }
}
function fixture() {
  const env = { LIDO_USER: 'old-user', LIDO_PASS: 'old-password', ELB_USER: 'elb-user', ELB_PASS: 'elb-password', ACCOUNT_ENCRYPTION_KEY: btoa('x'.repeat(32)) };
  const storage = new Storage();
  let vault = new AccountVault({ storage }, env);
  env.ACCOUNT_VAULT = { idFromName: n => n, get: () => ({ fetch: request => vault.fetch(request) }) };
  return { env, storage, restart: () => { vault = new AccountVault({ storage }, env); } };
}
const update = (body = {}, extra = {}) => new Request('https://worker.test/api/accounts/lido', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'Origin': 'https://karsten77114.github.io', 'CF-Connecting-IP': '192.0.2.1', ...extra },
  body: JSON.stringify({ currentPassword: 'old-password', username: 'new-user', password: 'new-password', ...body }),
});
const session = async () => ({ lidoAuth: 'test-auth', lidoCsrf: 'test-csrf' });
const handle = (request, env, verify = session) => handleAccounts(request, env, {}, verify);

for (const service of ['lido', 'elb']) {
  test(`${service}: no saved record uses existing environment credentials`, async () => {
    const { env } = fixture();
    const value = await resolveSavedCredentials(env, service);
    assert.equal(value.password, env[service.toUpperCase() + '_PASS']);
    assert.equal(value.revision, 'env');
  });
}

test('wrong saved password never calls upstream or replaces credentials', async () => {
  const { env, storage } = fixture(); let calls = 0;
  const r = await handle(update({ currentPassword: 'wrong' }), env, async () => { calls++; });
  assert.equal(r.status, 401); assert.equal(calls, 0);
  assert.equal(storage.values.has('credentials:lido'), false);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
});

test('new credentials rejected upstream preserve original and redact errors', async () => {
  const { env, storage } = fixture();
  const r = await handle(update(), env, async () => { throw new Error('new-password old-password secret upstream body'); });
  assert.equal(r.status, 422);
  assert.doesNotMatch(await r.text(), /new-password|old-password|secret upstream/);
  assert.equal(storage.values.has('credentials:lido'), false);
});

test('verified save encrypts at rest, survives new instance and rejects old password', async () => {
  const { env, storage, restart } = fixture(); let calls = 0;
  const r = await handle(update(), env, async (service, username, password) => {
    calls++; assert.equal(service, 'lido'); assert.equal(username, 'new-user'); assert.equal(password, 'new-password');
    return session();
  });
  assert.equal(r.status, 200); assert.equal(calls, 1);
  const data = await r.json(); assert.equal(data.saved, true); assert.ok(data.sessionToken); assert.ok(data.updatedAt);
  assert.doesNotMatch(JSON.stringify(data), /new-password|old-password|new-user/);
  const stored = storage.values.get('credentials:lido');
  assert.ok(stored.ciphertext); assert.ok(stored.iv);
  assert.doesNotMatch(JSON.stringify([...storage.values]), /new-password|old-password|new-user/);
  restart();
  const loaded = await resolveSavedCredentials(env, 'lido');
  assert.equal(loaded.username, 'new-user'); assert.equal(loaded.password, 'new-password');
  assert.equal((await handle(update(), env)).status, 401);
  assert.equal((await handle(update({ currentPassword: 'new-password', username: '', password: ' next password ' }), env)).status, 200);
  assert.equal((await resolveSavedCredentials(env, 'lido')).password, ' next password ');
});

test('status never returns username, password, session or encryption data', async () => {
  const { env } = fixture(); await handle(update(), env);
  const r = await handle(new Request('https://worker.test/api/accounts/status'), env);
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.lido.configured, true); assert.ok(data.lido.updatedAt);
  assert.deepEqual(Object.keys(data.lido).sort(), ['configured', 'updatedAt']);
  assert.doesNotMatch(JSON.stringify(data), /password|username|session|ciphertext|new-user/);
});

for (const body of [{ password: '' }, { currentPassword: 42 }, { password: 'bad\npassword' }, { username: 'bad\rname' }, { username: 'x'.repeat(129) }, { password: 'x'.repeat(257) }]) {
  test(`invalid input is rejected before upstream: ${Object.keys(body)[0]} length/type`, async () => {
    const { env } = fixture();
    const r = await handle(update(body), env, () => assert.fail('upstream called'));
    assert.equal(r.status, 400);
  });
}

test('rejects oversized body without trusting Content-Length', async () => {
  const { env } = fixture();
  const r = await handle(update({ extra: 'x'.repeat(5000) }), env);
  assert.equal(r.status, 413);
});

test('JSON arrays, invalid JSON and form-encoded requests are rejected', async () => {
  for (const [body, type, status] of [['[]', 'application/json', 400], ['{', 'application/json', 400], ['currentPassword=old-password', 'application/x-www-form-urlencoded', 415]]) {
    const { env } = fixture();
    const r = await handle(new Request('https://worker.test/api/accounts/lido', { method: 'POST', headers: { 'Content-Type': type }, body }), env);
    assert.equal(r.status, status);
  }
});

test('lookalike and null Origins are rejected; only exact trusted origin works', async () => {
  for (const origin of ['https://karsten77114.github.io.evil.test', 'null', 'https://evil.test']) {
    const { env, storage } = fixture();
    const r = await handle(update({}, { Origin: origin }), env);
    assert.equal(r.status, 403); assert.equal(storage.values.size, 0);
  }
});

test('missing vault or encryption key disables updates', async () => {
  for (const key of ['ACCOUNT_VAULT', 'ACCOUNT_ENCRYPTION_KEY']) {
    const { env } = fixture(); delete env[key];
    assert.equal((await handle(update(), env)).status, 503);
  }
});

test('failed durable write is never reported as saved', async () => {
  const { env, storage } = fixture();
  const r = await handle(update(), env, async () => { storage.failWrites = true; return session(); });
  assert.equal(r.status, 503); assert.equal(storage.values.has('credentials:lido'), false);
  assert.doesNotMatch(await r.text(), /secret must not leak/);
});

test('corrupt ciphertext fails closed instead of falling back to old env password', async () => {
  const { env, storage } = fixture(); await handle(update(), env);
  storage.values.get('credentials:lido').ciphertext = 'broken';
  await assert.rejects(resolveSavedCredentials(env, 'lido'));
  assert.equal((await handle(update(), env)).status, 503);
});

test('encrypted record cannot be copied to the other service (AAD binding)', async () => {
  const { env, storage } = fixture(); await handle(update(), env);
  storage.values.set('credentials:elb', structuredClone(storage.values.get('credentials:lido')));
  await assert.rejects(resolveSavedCredentials(env, 'elb'));
});

test('per-client rate limit survives instance restart and blocks before verification', async () => {
  const { env, restart } = fixture();
  for (let i = 0; i < 5; i++) assert.equal((await handle(update({ currentPassword: 'wrong' }), env)).status, 401);
  restart();
  const r = await handle(update(), env, () => assert.fail('upstream called'));
  assert.equal(r.status, 429); assert.equal(r.headers.get('Retry-After'), '60');
});

test('global service limit bounds distributed guessing and rate state size', async () => {
  const { env, storage } = fixture();
  for (let i = 0; i < 30; i++) assert.equal((await handle(update({ currentPassword: 'wrong' }, { 'CF-Connecting-IP': `192.0.2.${i}` }), env)).status, 401);
  assert.equal((await handle(update(), env)).status, 429);
  assert.equal(Object.keys(storage.values.get('attempts:lido').clients).length, 30);
});

test('two verified updates from the same revision: only one can commit', async () => {
  const { env } = fixture(); let waiting = 0; let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const verify = async () => { waiting++; if (waiting === 2) release(); await barrier; return session(); };
  const result = await Promise.all([handle(update({ password: 'candidate-A' }), env, verify), handle(update({ password: 'candidate-B' }), env, verify)]);
  assert.deepEqual(result.map(r => r.status).sort(), [200, 409]);
  const saved = await resolveSavedCredentials(env, 'lido');
  assert.ok(['candidate-A', 'candidate-B'].includes(saved.password));
});

test('automatic LIDO login reads newly saved credentials, not old env values', async t => {
  const { env } = fixture(); await handle(update(), env);
  let loginCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).includes('login.jsp')) return new Response('login', { headers: { 'Set-Cookie': 'lido_las=legacy; Path=/' } });
    assert.match(options.body, /c0-param0=string:new-user/);
    assert.match(options.body, /c0-param1=string:new-password/);
    loginCalls++;
    return new Response('{errorCode:null}', { headers: { 'Set-Cookie': 'lido_csrf=test-csrf; Path=/, lido_auth=test-auth; Path=/' } });
  });
  const response = await worker.fetch(new Request('https://worker.test/auth/login', { method: 'POST' }), env);
  assert.equal(response.status, 200); assert.equal(loginCalls, 1);
});
