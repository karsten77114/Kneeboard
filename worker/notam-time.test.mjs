// NOTAM 停用時段與航班時間比對
import test from 'node:test';
import assert from 'node:assert/strict';
import { flightTimes, parseValidity, parseSchedule, parseSentence, judge } from '../js/notam-time.js';
import { digestNotams, quickTags } from '../js/notam-digest.js';

const ALL = [-Infinity, Infinity];
const v = (sched, role, date, std, sta, valid = ALL) => judge({ valid, rules: parseSchedule(sched) }, role, flightTimes(date, std, sta));

test('航班時間：跨日到達與缺資料', () => {
  const f = flightTimes('2026-12-31', '15:40', '03:05');
  assert.equal(new Date(f.on).toISOString(), '2027-01-01T03:05:00.000Z');
  assert.ok(flightTimes('20261221', '12:30', '23:05'));
  assert.equal(flightTimes('2026-12-21', '', '03:05'), null);
});

test('各國時段寫法', () => {
  assert.equal(v('DAILY 0830-1430', 'dest', '2026-12-21', '0500', '1000').v, 'direct');
  assert.equal(v('MON WED FRI 2200-0100', 'dest', '2026-12-22', '2100', '0030').v, 'none');          // 週二晚上不關
  assert.equal(v('MON WED FRI 2200-0100', 'dest', '2026-12-21', '2100', '0030').v, 'direct');        // 週一晚間跨日
  assert.equal(v('DEC 07-11 14-18 21-25 1330-2100, JAN 05-08 1330-2100', 'dest', '2026-12-21', '1200', '1500').v, 'direct');
  assert.equal(v('DEC 07-11 14-18 21-25 1330-2100, JAN 05-08 1330-2100', 'dest', '2026-12-26', '1200', '1500').v, 'none');
  assert.equal(v('03-05 1600-1700 2230-2330, 19-27 2230-2330, 28-31 1600-1700', 'dest', '2026-12-21', '2000', '2300').v, 'direct');
  assert.equal(v('03-05 1600-1700 2230-2330, 19-27 2230-2330, 28-31 1600-1700', 'dest', '2026-12-21', '1200', '1630').v, 'none');
  assert.equal(v('DAILY 0800-1200 EXC SUN', 'dest', '2026-12-20', '0500', '1000').v, 'none');        // 週日
  assert.equal(v('DAILY 0830-1430', 'dep', '2026-12-21', '0700', '1500').v, 'near');                 // 延誤就會碰到
});

test('看不懂的寫法回 null，不可猜', () => {
  for (const s of ['SR-SS', 'DEC 21 1400-DEC 22 1500', '21-25', 'DAILY 0800-1200 EXC HOLIDAYS', '']) assert.equal(parseSchedule(s), null, s);
  assert.equal(parseSentence('CLOSED 1730-2130UTC'), null);
  assert.ok(parseSentence('BTN 1730-2130UTC ON EVERY SUN AND WED OF THE MONTH'));
  assert.equal(judge({ valid: ALL, rules: null, unknown: true }, 'dest', flightTimes('2026-12-21', '0500', '1000')).v, 'check');
});

test('有效期間各種格式', () => {
  const iso = s => parseValidity(s).map(t => Number.isFinite(t) ? new Date(t).toISOString().slice(0, 16) : t);
  assert.deepEqual(iso('2612211200 - 2612211400'), ['2026-12-21T12:00', '2026-12-21T14:00']);
  assert.deepEqual(iso('26NOV26 1730-15APR27 1830'), ['2026-11-26T17:30', '2027-04-15T18:30']);
  assert.deepEqual(iso('1500 UTC 08JUL26 - 1500 UTC 23DEC26'), ['2026-07-08T15:00', '2026-12-23T15:00']);
  assert.deepEqual(iso('13MAY26 - 17FEB2027'), ['2026-05-13T00:00', '2027-02-17T23:59']);
  assert.deepEqual(iso('31JAN25 1600 - UFN'), ['2025-01-31T16:00', Infinity]);
  assert.deepEqual(iso('WIE TILL 31DEC27'), [-Infinity, '2027-12-31T23:59']);
});

const TPE = `=====
DESTINATION AIRPORT
=====
RCTP /TPE   TAIPEI/TAOYUAN INTL
-------------------------------
CO62/26
  CO62/26 COMPANY NOTAM
  RWY SCHED CLOSURE PERIOD:
  RWY 05R/23L CLOSING PERIOD                   RMK
  -------------------------------------------------
  0400-0430   DLY                              NIL
  -------------------------------------------------
  1700-2230   ODD DAYS OF MONTH EXEPT JAN 31,  NIL
            DEC 31
  RWY 05L/23R CLOSING PERIOD                   RMK
  -------------------------------------------------
  1700-2230   EVEN DAYS OF MONTH, JAN 31,      THE INT OF RWY
            DEC 31                           05L/23R AND TWY
SX11/26
  VALIDITY:01JUL26 - 29SEP27
  OPERATIONAL HOURS REFER AIP RCTP AD 2.20.1, ITEM 4, SCHEDULED CLOSURE OF RWY 05R/23L, 1700-2230 UTC PERIOD.
  DURING THE OPERATIONAL HOURS, RCTP IAP ILS RWY23L IS NOT AVAILABLE.
`;
test('桃園單雙日關閉表：例外日互換，ILS 跟著跑道時段', () => {
  const [ap] = digestNotams(TPE).airports;
  const at = (date, sta) => {
    const q = quickTags(ap, flightTimes(date, '1500', sta));
    return Object.fromEntries([...q.runway.tags, ...q.approach.tags].map(t => [t.label, t.v]));
  };
  assert.deepEqual(at('2026-12-21', '2000'), { '05R/23L': 'direct', '05L/23R': 'none', 'ILS 23L': 'direct' });
  assert.deepEqual(at('2026-12-22', '2000'), { '05R/23L': 'none', '05L/23R': 'direct', 'ILS 23L': 'none' });
  assert.deepEqual(at('2026-12-31', '2000'), { '05R/23L': 'none', '05L/23R': 'direct', 'ILS 23L': 'none' });
});

test('樟宜：各跑道時段分開，全關的跑道不可牽連其他跑道', () => {
  const [ap] = digestNotams(`=====
DESTINATION AIRPORT
=====
WSSS /SIN   SINGAPORE/CHANGI
----------------------------
SX184/26
  VALIDITY:26NOV26 1730-15APR27 1830
  WSSS SINGAPORE CHANGI INTL RWY 02L/20R AND RWY 02C/20C CLOSURE
  SCHEDULE:
  RWY 02L/20R
  A. BTN 1730-2130UTC ON EVERY SUN AND WED OF THE MONTH.
  RWY 02C/20C
  A. BTN 1730-2130UTC ON EVERY TUE AND FRI OF THE MONTH.
  B. ON DAYS WHEN THERE IS NO SCHEDULED RUNWAY CLOSURE BTN
  1730-2130UTC
  RWY 02L/20R
  II. 30-MINUTE MAINTENANCE WILL BE CONDUCTED BTN 1830-1900UTC
  RWY 02R/20L
  I. RUNWAY 02R/20L IS CLOSED FOR ALL AIRCRAFT OPERATIONS
`).airports;
  const at = date => Object.fromEntries(quickTags(ap, flightTimes(date, '1500', '1930')).runway.tags.map(t => [t.label, t.v]));
  assert.deepEqual(at('2026-12-23'), { '02L/20R': 'direct', '02R/20L': 'direct', '02C/20C': 'none' });   // 週三
  assert.deepEqual(at('2026-12-22'), { '02C/20C': 'direct', '02R/20L': 'direct', '02L/20R': 'check' });  // 週二；02L 的 1830-1900 維護重疊
  const [t] = quickTags(ap, flightTimes('2026-12-22', '1500', '1930')).runway.tags.filter(x => x.label === '02L/20R');
  assert.equal(t.time, '1830–1900Z');
});
