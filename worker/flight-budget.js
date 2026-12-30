// One private object coordinates all devices. Count attempts, including upstream failures.
// The provider's billing cycle and consumption outside this app are not known.
const WINDOW = 31 * 86400000;
export class FlightBudget {
  constructor(ctx, env) {
    this.db = ctx.storage;
    this.env = env;
    this.inflight = new Map();
  }

  async budget(reserve = false) {
    return this.db.transaction(async tx => {
      const now = Date.now();
      const state = await tx.get('budget') || { since: now, calls: [] };
      state.calls = state.calls.filter(t => now - t < WINDOW);
      const limit = now - state.since < WINDOW ? 5 : 45;
      const blocked = (state.blockedUntil || 0) > now;
      const allowed = !blocked && state.calls.length < limit && now - (state.calls.at(-1) || 0) >= 1100;
      if (reserve && allowed) state.calls.push(now);
      await tx.put('budget', state);
      return { limit, used: state.calls.length, remaining: blocked ? 0 : Math.max(0, limit - state.calls.length), allowed };
    });
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/usage') return Response.json(await this.budget());
    const key = url.pathname;
    if (!/^\/[A-Z]{2,3}\d{1,4}\/\d{4}-\d\d-\d\d$/.test(key)) return new Response(null, {status:400});
    if (!this.inflight.has(key)) this.inflight.set(key, this.lookup(key).finally(() => this.inflight.delete(key)));
    return Response.json(await this.inflight.get(key));
  }

  async lookup(key) {
    const hit = await this.db.get(key);
    if (hit?.expires > Date.now()) return { ...hit.data, cached: true };
    if (!this.env.RAPIDAPI_KEY) return { error: 'unavailable' };
    if (!(await this.budget(true)).allowed) return { error: 'limited' };
    const response = await fetch('https://aerodatabox.p.rapidapi.com/flights/number' + key, {
      headers: { 'x-rapidapi-key': this.env.RAPIDAPI_KEY, 'x-rapidapi-host': 'aerodatabox.p.rapidapi.com' },
      signal: AbortSignal.timeout(9000), redirect: 'error',
    });
    const exhausted = [...response.headers].some(([k,v]) =>
      /^x-ratelimit-.*remaining$/i.test(k) && !/second|minute/i.test(k) && Number(v) === 0);
    if (response.status === 429 || exhausted) {
      await this.db.transaction(async tx => {
        const state = await tx.get('budget');
        state.blockedUntil = Date.now() + (exhausted ? WINDOW : 60000);
        await tx.put('budget', state);
      });
    }
    if (!response.ok && response.status !== 404) return { error: response.status === 429 ? 'limited' : 'unavailable' };
    const list = response.ok && response.status !== 204 ? await response.json() : [];
    const flight = Array.isArray(list) ? list.find(f => f.codeshareStatus === 'IsOperator') || list[0] : null;
    const data = { flight: flight || null, fetchedAt: new Date().toISOString() };
    const expires = Date.now() + (flight ? 300000 : 120000);
    await this.db.put(key, { data, expires });
    if (!(await this.db.getAlarm())) await this.db.setAlarm(Date.now() + 300000);
    return data;
  }

  async alarm() {
    const rows = await this.db.list({ prefix: '/' });
    const expired = [...rows].filter(([,v]) => v.expires <= Date.now()).map(([k]) => k);
    if (expired.length) await this.db.delete(expired);
    if (rows.size > expired.length) await this.db.setAlarm(Date.now() + 300000);
  }
}

export async function globalGate(env, path) {
  const ns = env.FLIGHT_BUDGET;
  const stub = ns.get(ns.idFromName('shared'));
  return (await stub.fetch('https://budget' + path)).json();
}
