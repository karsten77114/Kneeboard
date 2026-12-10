// Private Durable Object: encrypted saved credentials, rate limits and compare-and-swap.
const SERVICES = ['lido', 'elb'];
const ORIGINS = new Set(['https://karsten77114.github.io', 'http://localhost:8000', 'http://127.0.0.1:8000']);
const encoder = new TextEncoder();
const unavailable = '帳號設定暫時無法使用，請稍後再試';
const json = (data, status = 200, headers = {}) => Response.json(data, {
  status, headers: { 'Cache-Control': 'no-store', ...headers },
});
class AccountError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
function defaults(env, service) {
  const prefix = service.toUpperCase();
  return { username: env[`${prefix}_USER`] || '', password: env[`${prefix}_PASS`] || '', revision: 'env', updatedAt: null };
}
const base64 = bytes => btoa(String.fromCharCode(...bytes));
const bytes = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
async function encryptionKey(env) {
  const raw = bytes(env.ACCOUNT_ENCRYPTION_KEY || '');
  if (raw.length !== 32) throw new Error('Invalid encryption key');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(env, service, credentials) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`accounts:v1:${service}`) },
    await encryptionKey(env), encoder.encode(JSON.stringify(credentials)));
  return { version: 1, iv: base64(iv), ciphertext: base64(new Uint8Array(ciphertext)), revision: crypto.randomUUID(), updatedAt: new Date().toISOString() };
}
async function unseal(env, service, record) {
  if (record.version !== 1) throw new Error('Invalid record version');
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(record.iv), additionalData: encoder.encode(`accounts:v1:${service}`) },
    await encryptionKey(env), bytes(record.ciphertext));
  const data = JSON.parse(new TextDecoder().decode(plaintext));
  if (!validText(data.username, 128) || !validText(data.password, 256)) throw new Error('Invalid record');
  return { ...data, revision: record.revision, updatedAt: record.updatedAt };
}
function validText(value, max) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
}
async function digest(value) { return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))); }
async function samePassword(a, b) {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export class AccountVault {
  constructor(ctx, env) { this.storage = ctx.storage; this.env = env; }
  async fetch(request) {
    const [, action, service] = new URL(request.url).pathname.split('/');
    if (!SERVICES.includes(service)) return json({ error: 'Not found' }, 404);
    const key = `credentials:${service}`;
    try {
      if (request.method === 'GET' && action === 'credentials') {
        const record = await this.storage.get(key);
        return json(record ? await unseal(this.env, service, record) : defaults(this.env, service));
      }
      if (request.method === 'POST' && action === 'attempt') {
        const { client } = await request.json();
        if (typeof client !== 'string' || !/^[a-f0-9]{64}$/.test(client)) return json({ error: 'Invalid client' }, 400);
        const allowed = await this.storage.transaction(async tx => {
          const now = Date.now();
          const bucketKey = `attempts:${service}`;
          let bucket = await tx.get(bucketKey);
          if (!bucket || now >= bucket.start + 60000) bucket = { start: now, total: 0, clients: {} };
          if (bucket.total >= 30 || (bucket.clients[client] || 0) >= 5) return false;
          bucket.total++;
          bucket.clients[client] = (bucket.clients[client] || 0) + 1;
          await tx.put(bucketKey, bucket);
          return true;
        });
        return json({ allowed }, allowed ? 200 : 429);
      }
      if (request.method === 'POST' && action === 'commit') {
        const { username, password, expectedRevision } = await request.json();
        if (!validText(username, 128) || !validText(password, 256) || typeof expectedRevision !== 'string') return json({ error: 'Invalid credentials' }, 400);
        const record = await seal(this.env, service, { username, password });
        const saved = await this.storage.transaction(async tx => {
          const previous = await tx.get(key);
          if ((previous?.revision || 'env') !== expectedRevision) return false;
          await tx.put(key, record);
          return true;
        });
        return saved ? json({ saved: true, updatedAt: record.updatedAt }) : json({ error: '設定已被更新，請使用最新儲存的密碼再試' }, 409);
      }
      return json({ error: 'Not found' }, 404);
    } catch { return json({ error: unavailable }, 503); }
  }
}

async function vaultCall(env, action, service, body) {
  if (!env.ACCOUNT_VAULT) throw new AccountError(unavailable, 503);
  try {
    const stub = env.ACCOUNT_VAULT.get(env.ACCOUNT_VAULT.idFromName('accounts-v1'));
    const response = await stub.fetch(new Request(`https://account-vault/${action}/${service}`, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }));
    if (!response.ok) {
      if (response.status === 429) throw new AccountError('嘗試次數過多，請稍候 1 分鐘再試', 429);
      if (response.status === 409) throw new AccountError('設定已被更新，請使用最新儲存的密碼再試', 409);
      throw new AccountError(unavailable, 503);
    }
    return await response.json();
  } catch (error) {
    if (error instanceof AccountError) throw error;
    throw new AccountError(unavailable, 503);
  }
}
export async function resolveSavedCredentials(env, service) {
  return env.ACCOUNT_VAULT ? vaultCall(env, 'credentials', service) : defaults(env, service);
}
async function readBody(request) {
  if (!((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() === 'application/json')) throw new AccountError('請使用 JSON 格式', 415);
  if (Number(request.headers.get('Content-Length')) > 4096) throw new AccountError('輸入內容過長', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new AccountError('請填寫帳密', 400);
  const chunks = []; let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 4096) { await reader.cancel(); throw new AccountError('輸入內容過長', 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const all = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder().decode(all)); }
  catch { throw new AccountError('輸入格式錯誤', 400); }
}

// verify(service, username, password) must return a verified upstream session.
export async function handleAccounts(request, env, headers, verify) {
  try {
    const origin = request.headers.get('Origin');
    if (origin && !ORIGINS.has(origin)) throw new AccountError('不允許此來源', 403);
    const path = new URL(request.url).pathname;
    if (path === '/api/accounts/status' && request.method === 'GET') {
      const status = {};
      for (const service of SERVICES) {
        const credentials = await resolveSavedCredentials(env, service);
        status[service] = { configured: !!(credentials.username && credentials.password), updatedAt: credentials.updatedAt };
      }
      return json(status, 200, headers);
    }
    const service = path.match(/^\/api\/accounts\/(lido|elb)$/)?.[1];
    if (!service) throw new AccountError('找不到此服務', 404);
    if (request.method !== 'POST') throw new AccountError('不支援此操作', 405);
    if (!env.ACCOUNT_VAULT) throw new AccountError(unavailable, 503);
    try { await encryptionKey(env); } catch { throw new AccountError(unavailable, 503); }
    const client = [...await digest(request.headers.get('CF-Connecting-IP') || 'unknown')].map(b => b.toString(16).padStart(2, '0')).join('');
    await vaultCall(env, 'attempt', service, { client });
    const body = await readBody(request);
    if (!body || Array.isArray(body) || !validText(body.currentPassword, 256) || !validText(body.password, 256)
        || (body.username !== undefined && (typeof body.username !== 'string' || body.username.length > 128 || /[\x00-\x1f\x7f]/.test(body.username)))) {
      throw new AccountError('請填寫有效的舊密碼、新帳號及新密碼', 400);
    }
    const current = await resolveSavedCredentials(env, service);
    if (!current.password || !await samePassword(current.password, body.currentPassword)) throw new AccountError('目前儲存的舊密碼不正確', 401);
    const username = body.username?.trim() || current.username;
    if (!validText(username, 128)) throw new AccountError('請填寫帳號', 400);
    let session;
    try { session = await verify(service, username, body.password); }
    catch { throw new AccountError('新帳密驗證失敗，原設定未變更。請確認官方帳密或稍後再試', 422); }
    // Encode before writing so an encoding failure cannot produce a false failed save.
    const sessionToken = btoa(JSON.stringify({ ...session, ts: Date.now() }));
    const saved = await vaultCall(env, 'commit', service, { username, password: body.password, expectedRevision: current.revision });
    if (saved.saved !== true) throw new AccountError(unavailable, 503);
    return json({ ok: true, saved: true, updatedAt: saved.updatedAt, sessionToken }, 200, headers);
  } catch (error) {
    const known = error instanceof AccountError;
    return json({ ok: false, error: known ? error.message : unavailable }, known ? error.status : 503,
      { ...headers, ...(error.status === 429 ? { 'Retry-After': '60' } : {}) });
  }
}
