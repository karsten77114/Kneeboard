// 核准機場、航路排序、地圖合併、電報著色、批次 METAR（資料皆為虛構，不含公司名單）
import test from 'node:test';
import assert from 'node:assert/strict';
import { alongRoute, codeText, distNm, fleetAirports, fleetOf, mainRoute, sortByRoute } from '../js/opspecs.js';
import { groupPins, placeLabels, satDisk } from '../js/views/wx-map.js';
import worker from './worker.js';

const data = { rev: 1, effective: '2026-01-01', fleets: ['A21N', 'A339', 'A359', 'A35K'], airports: { AAAA: [1, 2, 'R, S', '', 'A', ''], BBBB: [3, 4, '', '', '', 'A, RF'] } };

test('機型：簡報優先、FPL 備援，A350 兩型分開，認不出來不猜', () => {
  assert.equal(fleetOf({ aircraft: { aircraftICAOType: 'A21N' }, icaoFpl: '-A359/H-' }), 'A21N');
  assert.equal(fleetOf({ icaoFpl: '(FPL-XXX1-IS\n-A35K/H-SDE' }), 'A35K');
  assert.equal(fleetOf({ aircraft: { aircraftICAOType: 'B738' }, icaoFpl: '-A359/H-' }), null);
  assert.equal(fleetOf(null), null);
  assert.deepEqual(fleetAirports(data, 'A359').map(a => a.icao), ['AAAA']);
  assert.deepEqual(fleetAirports(data, 'A35K'), [{ icao: 'BBBB', ll: [3, 4], code: 'A, RF' }]);
  assert.deepEqual([fleetAirports(data, null), fleetAirports(null, 'A359')], [[], []]);
  assert.equal(codeText('A, RF'), '備用・加油');
});

test('航路投影與排序，含跨換日線', () => {
  const route = [[0, 170], [0, 180], [0, -170]];
  const mid = alongRoute(route, [1, -175]);
  assert.ok(Math.abs(mid.frac - 0.75) < 0.01 && Math.abs(mid.nm - 60) <= 1, JSON.stringify(mid));
  assert.ok(alongRoute([[0, 170], [0, -170]], [0, 0]).nm > 9000);   // 航段在換日線那側，不可投影到反向長線
  assert.equal(alongRoute([[0, 0]], [0, 0]), null);
  const ll = { D1: [0, 170], W1: [1, 172], W2: [-1, -172], T1: [0, -170], N1: [0, -169] };
  const list = [['D1', 'DEP'], ['T1', 'DEST'], ['N1', 'ALTN'], ['XX', 'WX'], ['W2', 'WX'], ['W1', 'WX']].map(([icao, role]) => ({ icao, role }));
  assert.deepEqual(sortByRoute(list, route, i => ll[i]).map(a => a.icao), ['D1', 'T1', 'N1', 'W1', 'W2', 'XX']);
  assert.equal(sortByRoute(list, [], () => null).length, 6);
  assert.ok(Math.abs(distNm([0, 0], [0, 1]) - 60) < 0.1);
});

test('航點表尾端的備降航段不算在航路內', () => {
  const pts = [[0, 0], [0, 5], [0, 10], [0, 12], [0, 14]];
  assert.deepEqual(mainRoute(pts, [0, 10.1]), pts.slice(0, 3));
  assert.deepEqual(mainRoute(pts, null), pts);
  assert.deepEqual(mainRoute(undefined, [0, 0]), []);
});

test('地圖合併：簡報機場獨立，其餘合併並取最差分類', () => {
  const g = groupPins([{ icao: 'B', x: 0, y: 0, solo: true, cat: 'VFR' }, { icao: 'C', x: 5, y: 0, cat: 'VFR' }, { icao: 'D', x: 9, y: 0, cat: 'LIFR' }, { icao: 'E', x: 12, y: 0, cat: null }, { icao: 'F', x: 200, y: 0, cat: null }]);
  assert.deepEqual(g.map(x => [x.items.length, x.cat]), [[1, 'VFR'], [3, 'LIFR'], [1, null]]);
});

test('衛星圓盤範圍跟著目前視角的經度，不跳到另一側', () => {
  const lons = satDisk(-160).map(p => p[1]), lats = satDisk(140).map(p => p[0]);
  assert.ok(Math.max(...lons) < -140 && Math.min(...lons) > -300, String(Math.max(...lons)));
  assert.ok(Math.max(...lats) <= 77.01 && Math.min(...lats) >= -77.01);
});

test('標籤不超出畫面邊緣；畫面外的點不受限', () => {
  const view = { x: 0, y: 0, w: 300, h: 300 };
  const [edge, out] = placeLabels([{ x: 290, y: 100 }, { x: 400, y: 200 }], 44, 18, 9, view);
  assert.deepEqual([edge.dx, out.dx], [-53, 9]);
});

test('電報著色與飛行分類使用同一組門檻', async () => {
  globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.window ??= { addEventListener() {}, dispatchEvent() {} };
  globalThis.document ??= { addEventListener() {}, getElementById: () => null };
  const { colorizeWx } = await import('../js/views/fc-weather.js');
  const marks = s => [...colorizeWx(s).matchAll(/<span class="wx-(\w+)">([^<]+)</g)].map(m => `${m[2]}:${m[1]}`);
  assert.deepEqual(marks('RCTP 230400Z 05010KT 9999 FEW010 SCT008 BKN040 20/15 Q1018'), []);
  assert.deepEqual(marks('RCTP 230400Z 05010KT 4000 -RA BKN008 OVC030'), ['4000:ifr', 'BKN008:ifr', 'OVC030:mvfr']);
  assert.deepEqual(marks('KSFO 230400Z 1 1/2SM BR VV003 RMK SLP123 BKN002 2000'), ['1 1/2SM:ifr', 'VV003:lifr']);
  assert.deepEqual(marks('KSFO 230400Z M1/4SM FG OVC001'), ['M1/4SM:lifr', 'OVC001:lifr']);
  assert.deepEqual(marks('KSFO 230400Z P6SM R28R/2400FT 2312/2418'), []);
  assert.ok(!colorizeWx('<img src=x> 9999').includes('<img'));
});

const env = { APP_PASSCODE: 'p', NOTICES_KV: { get: async k => (k === 'opspecs' ? JSON.stringify(data) : null) } };
const call = (path, e = env, key = 'p') => worker.fetch(new Request(`https://w.test${path}`, { headers: key ? { 'X-App-Key': key } : {} }), e, {});

test('核准名單一定要通行碼；未設定通行碼或未上傳都不外流', async () => {
  assert.equal((await (await call('/api/opspecs')).json()).rev, 1);
  assert.equal((await call('/api/opspecs', env, null)).status, 401);
  assert.equal((await call('/api/opspecs', { ...env, APP_PASSCODE: '' }, null)).status, 403);
  assert.equal((await call('/api/opspecs', { ...env, NOTICES_KV: { get: async () => null } })).status, 404);
});

test('批次 METAR：取各站最新一則，拒絕不合法代碼', async () => {
  const old = globalThis.fetch;
  try {
    globalThis.fetch = async u => { assert.match(String(u), /ids=RCTP,RJAA&/); return Response.json([
      { icaoId: 'RCTP', obsTime: 2, rawOb: 'NEW' }, { icaoId: 'RCTP', obsTime: 1, rawOb: 'OLD' }, { icaoId: 'ZZZZ', obsTime: 9, rawOb: 'X' }]); };
    assert.deepEqual((await (await call('/api/weather/metar?ids=RCTP,RJAA,rctp', env, null)).json()).metars, { RCTP: 'NEW' });
    const many = Array.from({ length: 35 }, (_, i) => `AA${String.fromCharCode(65 + i % 26, 65 + (i / 26 | 0))}`);
    globalThis.fetch = async u => (String(u).includes(many[0]) ? new Response('x', { status: 504 }) : Response.json([{ icaoId: many[34], obsTime: 1, rawOb: 'OK' }]));
    const part = await call(`/api/weather/metar?ids=${many.join(',')}`), body = await part.json();
    assert.deepEqual([part.status, body.metars, body.failed.length, part.headers.get('Cache-Control')], [200, { [many[34]]: 'OK' }, 30, 'no-store']);
    globalThis.fetch = async () => new Response(null, { status: 204 });
    assert.deepEqual((await (await call('/api/weather/metar?ids=RCTP')).json()).metars, {});
    globalThis.fetch = async () => new Response('x', { status: 500 });
    assert.equal((await call('/api/weather/metar?ids=RCTP')).status, 502);
    assert.equal((await call('/api/weather/metar?ids=RCTP,../x')).status, 400);
    assert.equal((await call(`/api/weather/metar?ids=${Array.from({ length: 121 }, (_, i) => 'A' + String.fromCharCode(65 + i % 26, 65 + (i / 26 | 0)) + 'A').join(',')}`)).status, 400);
  } finally { globalThis.fetch = old; }
});
