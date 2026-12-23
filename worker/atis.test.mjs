// D-ATIS：共用判斷、收到時間、來源切換
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAtisGuru, parseAtisInfo, isShared, buildSections, fetchAtisSections } from './atis.js';
import { atisAge } from '../js/utils.js';

const card = (title, when, text) => `<h5 class="card-title" data-toggle="tooltip">\n  ${title}\n </h5>\n<h6 class="card-subtitle" title="Requested by X">${when}</h6>\n<div class="atis">${text}</div></div>`;
const RCTP = ['<h1>D-ATIS for RCTP</h1>', card('Arrival ATIS', '2026-12-23 02:35 UTC', 'RCTP ARR ATIS U&#xA;0230Z &#xA;&#x9;EXP ILS APCH&#xA;&#x9;RWY05L AND RWY05R ARR/DEP.'),
  card('Departure ATIS', '2026-12-20 00:03 UTC', 'RCTP DEP ATIS O&#xA;0000Z &#xA;&#x9;EXP ILS APCH&#xA;&#x9;RWY05L ARR/DEP.'),
  '<h5 class="card-title">METAR</h5><div class="atis">METAR RCTP 230200Z</div>'].join('');

test('共用 ATIS 只以最新一筆為主，舊的保留並附收到日期', () => {
  const s = buildSections(parseAtisGuru(RCTP));
  assert.deepEqual(s.map(x => [x.kind, x.receivedAt, !!x.older]), [['both', '2026-12-23T02:35:00Z', false], ['dep', '2026-12-20T00:03:00Z', true]]);
  assert.match(s[0].text, /^RCTP ARR ATIS U\n0230Z/);
  const swapped = buildSections(parseAtisGuru(RCTP.replace('2026-12-20', '2026-12-24')));
  assert.match(swapped[0].text, /DEP ATIS O/);
});

test('頁面重複輸出同一張卡時不重複；內容相同時不列舊版', () => {
  assert.equal(parseAtisGuru(RCTP + RCTP).length, 2);
  const same = [{ kind: 'arr', text: 'RJAA ARR ATIS N\n0243Z M0230 (APCH)ILS LDG RWY 34R\nDEP RWY 34L', receivedAt: '2026-12-23T02:43:00Z' },
    { kind: 'dep', text: 'RJAA DEP ATIS N\n0237Z M0230 (APCH)ILS\nLDG RWY 34R DEP RWY 34L', receivedAt: '2026-12-23T02:37:00Z' }];
  assert.equal(buildSections(same).length, 1);
});

test('真正分開的機場保留兩筆，不會漏掉離場資訊', () => {
  const pairs = {
    RKSI: ['RKSI ARR ATIS Q\n0230Z\n EXP SIMUL PARALLEL ILS Z APCH RWY 15L', 'RKSI DEP ATIS G\n0230Z\n DEP RWY 15R FOR ROUTE Y697 RWY 15R EXPECT SID EGOBA2C GPS INTERFERENCE IN SEOUL APCH AREA'],
    VHHH: ['VHHH ARR ATIS K\n0205Z\n ARRIVALS, RWY 07L/R. EXP ILS APCH', 'VHHH DEP ATIS Y\n0105Z\n DEPARTURES, RWY 07C/R.'],
    WSSS: ['WSSS ARR ATIS D\n0230Z ILS APCHRWY 02L SIMUL INDEPENDENT ILS AND VISUAL APPROACHES ON RWY 02', 'WSSS DEP ATIS Z\n0000Z RWY 02C ILS AND VISUAL APPROACHES ON RWY 02 DEP, INITIAL CMB 3000 FT'],
  };
  for (const [k, [a, d]] of Object.entries(pairs)) assert.equal(isShared(a, d), false, k);
  assert.equal(isShared('LKPR ARR ATIS P\n0130Z  LKPR ATIS P AT 0130 ILS APPROACH', 'LKPR DEP ATIS P\n1830Z LKPR ATIS P AT 1830 ILS APPROACH'), true);
  assert.equal(isShared('KSEA ARR ATIS J\n0223Z SEA ATIS INFO J ILS RY 16R , APCH IN USE. DEPG RWY 16C', 'KSEA DEP ATIS H\n0153Z ILS AND CHARTED VISUAL APPROACH RWYS 16R. DEPG RWY 16L'), true);
});

test('兩筆都提到進離場，但離場有獨有資訊或同時間不同代號時不合併', () => {
  assert.equal(isShared('AAAA ARR ATIS D\n0230Z ILS APCH RWY 01 DEP RWY 02', 'AAAA DEP ATIS P\n0200Z DEP RWY 02 ILS APCH IN USE EXPECT SID ABC1A'), false);
  assert.equal(isShared('AAAA ARR ATIS D\n0230Z ILS APCH RWY 01 DEP RWY 02', 'AAAA DEP ATIS P\n0230Z DEP RWY 02 ILS APCH IN USE'), false);
});

test('來源已標明 ARR/DEP 分開時，不論內文都不合併', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { type: 'arr', datis: 'ATL ARR INFO F ILS APCH DEPG RWY 9L', updatedAt: '2026-12-23T02:51:08Z' }, { type: 'dep', datis: 'ATL DEP INFO S ILS APCH DEPG RWY 9L', updatedAt: '2026-12-23T02:51:09Z' }]));
  assert.deepEqual((await fetchAtisSections('KATL')).map(s => [s.kind, !!s.older]), [['arr', false], ['dep', false]]);
});

test('沒有收到時間就不合併；頁面改版會報錯而不是顯示無資料', () => {
  const s = buildSections(parseAtisGuru(RCTP.replaceAll(/<h6[\s\S]*?<\/h6>/g, '')));
  assert.equal(s.length, 2); assert.equal(s[0].receivedAt, null);
  assert.throws(() => parseAtisGuru('<p>new</p><div class="atis">X</div>'), /格式/);
  assert.throws(() => parseAtisGuru(`${RCTP}<section class="atis extra">X</section>`), /格式/);
  assert.throws(() => parseAtisGuru('<h1>Error</h1>'), /異常/);
  assert.deepEqual(parseAtisGuru('<h1>D-ATIS for RPLL (MNL)</h1>'), []);
});

test('美國機場用 atis.info 的標示；失敗時退回 atis.guru', async t => {
  assert.deepEqual(parseAtisInfo([{ type: 'arr', datis: 'A', updatedAt: '2026-12-23T02:51:08.6Z' }, { type: 'combined', datis: 'B', updatedAt: 'bad' }]).map(x => [x.kind, x.receivedAt]), [['arr', '2026-12-23T02:51:08.600Z'], ['both', null]]);
  let hosts = [], ok = true;
  t.mock.method(globalThis, 'fetch', async u => {
    const h = new URL(u).hostname; hosts.push(h);
    if (h === 'atis.info') return ok ? Response.json([{ type: 'combined', datis: 'SEA', updatedAt: '2026-12-23T02:51:08Z' }]) : new Response('x', { status: 500 });
    return new Response(RCTP);
  });
  assert.equal((await fetchAtisSections('KSEA')).length, 1); assert.deepEqual(hosts, ['atis.info']);
  hosts = []; ok = false; assert.equal((await fetchAtisSections('KSEA')).length, 2); assert.deepEqual(hosts, ['atis.info', 'atis.guru']);
  hosts = []; await fetchAtisSections('RCTP'); assert.deepEqual(hosts, ['atis.guru']);
});

test('收到時間含日期與經過時間，90 分鐘以上標示過舊', () => {
  const now = Date.parse('2026-12-23T02:46:00Z');
  assert.deepEqual(atisAge('2026-12-20T18:43:00Z', now), { text: '12/20 1843Z・56 小時前', old: true });
  assert.deepEqual(atisAge('2026-12-23T02:35:00Z', now), { text: '12/23 0235Z・11 分鐘前', old: false });
  assert.equal(atisAge(null, now).old, true);
});
