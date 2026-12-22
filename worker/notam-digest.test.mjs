// NOTAM 停用設施摘要回歸測試（用語取自各地實際公告）
import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, navaidIdent, digestNotams, quickTags } from '../js/notam-digest.js';

test('分類：各國寫法', () => {
  for (const [text, kind] of [
    ['RWY 04R/22L CLSD DUE WIP (MAINT ACT).', 'runway'],
    ['FULL CLOSURE OF RWY 02R/20L', 'runway'],
    ['RWY 25L PAPI U/S', 'approach'],
    ['SEA NAV ILS RWY 34C GP U/S', 'approach'],
    ['LGT SYSTEM ON RWY 25R/07L U/S', 'approach'],
    ['SEQUENCED-FLG-LGT FOR RWY 06L/24R U/S', 'approach'],
    ['ILS CAT II RWY 36L DOWNGRADED TO CAT I DUE TO WIP', 'approach'],
    ['PORTION OF TWY R BTN TWY R1 AND TWY R3 CLSD FOR ACFT PRKG.', 'taxiway'],
    ['TWY L FM ACFT STAND F32 TIL ACFT STAND F34 CLSD', 'taxiway'],
    ['CLOSURE OF TWY ASSOCIATED WITH RWY02R/20L', 'taxiway'],
    ['DVOR/TACAN VKN FREQ 113.700MHZ CH 84X U/S.', 'navaid'],
    ['PROCEDURE NA EXCEPT FOR ACFT WITH GPS, OSI VOR/DME OUT OF SERVICE.', 'navaid'],
  ]) assert.equal(classify(text), kind, text);
});

test('分類：不該列入的敘述', () => {
  for (const text of [
    'RWY INCURSION WARNING OPERATION SUSPENDED DUE TO MAINT',
    'STOP-BAR-LGT FOR TWY B1 THRU B9 U/S',
    'RWY 02C/20C RAPID EXIT TWY INDICATOR LIGHTS (RETIL) WITHDRAWN',
    'INTERMEDIATE HOLDING POSITION LIGHT ON TWY W1 U/S.',
    'CHANGE NOTE TO READ: FOR INOP ALS, INCREASE LPV VISIBILITY ALL CATS TO RVR 4500',
    'ACFT STAND NR 525 CLSD DUE TO WIP',
    'RWY 05L/23R AVBL FOR TKOF',
  ]) assert.equal(classify(text), null, text);
});

test('導航台代碼', () => {
  for (const [text, id] of [
    ['THE BUSAN VORTAC(PSN) WILL BE U/S', 'PSN'],
    ['MIYAZU VOR/DME (YME) U/S', 'YME'],
    ['UNSERVICEABILITY OF PSN/BUSAN VORTAC', 'PSN'],
    ['NDB CE U/S.', 'CE'],
    ['UNSERVICEABILITY OF SAC VOR/DME', 'SAC'],
    ['EXCEPT FOR ACFT WITH GPS, CNX VORTAC OUT OF SERVICE.', 'CNX'],
    ['NAV VOR U/S', ''],
  ]) assert.equal(navaidIdent(text), id, text);
});

const BULLETIN = `=================
DEPARTURE AIRPORT
=================

RCTP /TPE   TAIPEI/TAOYUAN INTL - DETAILED INFO
-----------------------------------------------
++++++++++++++++ RUNWAY ++++++++++++++++
1A0001/26  VALID: 2612220130 - 2612220230
  MON WED 2200-0100
  <b>RWY 05L/23R</b> <b><u>CLSD</u></b> DUE TO WIP.
1A0002/26
  TWY CLSD DUE TO WIP DETAIL AS FLW:
   -TWY E BTN TWY E17 AND TWY E19
   -TWY D15
CO62/26
  CO62/26 COMPANY NOTAM
  RWY SCHED CLOSURE PERIOD:
  RWY 05R/23L CLOSING PERIOD      RMK
  -----------------------------------
  0400-0430   DLY                 NIL

=====================================
AREA ENROUTE DEPARTURE - DESTINATION
=====================================

            VKN         KUANTAN
VKN         KUANTAN
-------------------
1A4481/26
  DVOR/TACAN VKN FREQ 113.700MHZ CH 84X U/S.

UJ          GAOLAN
------------------
1G4492/26
  GAOLAN NDB 'UJ' 204KHZ LIMITED TO USE:
  1. U/S WI 2NM OF BEARING 051DEG.
`;

test('整份公告：機場分段、時間、清單、時段表', () => {
  const g = digestNotams(BULLETIN);
  assert.equal(g.total, 5);
  const [tpe] = g.airports;
  assert.equal(tpe.icao, 'RCTP');
  assert.equal(tpe.role, 'dep');
  const rwy = tpe.runway.find(e => e.id === '1A0001/26');
  assert.match(rwy.text, /RWY 05L\/23R CLSD/);
  assert.equal(rwy.when, '22DEC 0130Z–22DEC 0230Z · MON WED 2200-0100 UTC');
  assert.match(tpe.taxiway[0].text, /E17 AND TWY E19\nTWY D15/);
  assert.match(tpe.runway.find(e => e.id === 'CO62/26').text, /0400-0430 {3}DLY/);
  assert.deepEqual(g.navaids.map(n => [n.ident, n.partial]), [['VKN', false], ['UJ', true]]);
});

test('沒有資料時不丟錯', () => {
  assert.deepEqual(digestNotams(null), { total: 0, navaids: [], airports: [] });
});

test('主詞切換與跑道外施工區不列為跑道停用', () => {
  assert.equal(classify('THE CENTRE RWY (RWY 07C/25C) WERE COMMISSIONED IN NOV 2024. CONSEQUENTLY, THE FORMER TWY B6 WERE DECOMMISSIONED'), 'taxiway');
  assert.equal(classify('TEMPO CLOSURE AREA 1,200 METERS BEYOND RWY 36'), null);
});

test('分時段關閉的跑道保留各跑道時段', () => {
  const g = digestNotams(`=====
DESTINATION ALTERNATE
=====
WSSS /SIN   SINGAPORE/CHANGI
----------------------------
SX184/26
  VALIDITY:26NOV26 1730-15APR27 1830
  WSSS SINGAPORE CHANGI INTL RWY 02L/20R AND RWY 02C/20C CLOSURE
  SCHEDULE:
  RWY 02L/20R
  A. BTN 1730-2130UTC ON EVERY SUN AND WED OF THE MONTH.
  B. INSPECTION BTN 0100-0359UTC DAILY.
  RWY 02C/20C
  A. BTN 1730-2130UTC ON EVERY TUE AND FRI OF THE MONTH.
  B. INSPECTION BTN 0100-0359UTC DAILY.
  RWY 02R/20L
  A. RUNWAY 02R/20L IS CLOSED FOR ALL AIRCRAFT OPERATIONS.
`);
  const [e] = g.airports[0].runway;
  assert.equal(e.timed, true);
  assert.equal(e.text.match(/0100-0359UTC/g).length, 2);   // 兩條跑道各自保留
  assert.match(e.text, /RWY 02L\/20R\nBTN 1730-2130UTC ON EVERY SUN AND WED[\s\S]*RWY 02C\/20C\nBTN 1730-2130UTC ON EVERY TUE AND FRI/);
});

test('短標籤：只留跑道與儀器進場，認不出的要計數', () => {
  const e = (text, sched = '') => ({ text, sched, valid: [-Infinity, Infinity] });
  const q = quickTags({
    runway: [e('RWY 23R/05L CLSD'), e('RWY 05L/23R CLSD', 'DAILY 1700-2230'), e('RWYS 10R/28L AND 16 CLSD', 'DAILY 0845-1430'), e('MAIN RUNWAY CLOSED')],
    approach: [e('SEA NAV ILS RWY 34C U/S'), e('SEA NAV ILS RWY 34C GP U/S'), e('ILS GP FOR RWY 16L U/S'), e('ILS CAT II RWY 36L DOWNGRADED TO CAT I'),
      e('RWY 25L PAPI U/S'), e('KDN NAV ILS RWY 10R IM U/S'), e('TOKYO LDA-LOC/DME22 (IKL) U/S'), e('UNSERVICEABILITY OF KANSAI ILS')],
    taxiway: [],
  });
  assert.deepEqual(q.runway, { tags: [{ label: '05L/23R', v: 'direct', time: '' }, { label: '10R/28L', v: 'check', time: '' }, { label: '16', v: 'check', time: '' }], more: 1 });
  assert.deepEqual(q.approach.tags.map(t => t.label), ['ILS 34C', 'GP 16L', 'CAT II 36L', 'LDA 22']);
  assert.equal(q.approach.more, 1);
});

test('短標籤：整套 ILS、多跑道清單、CAT 降級不可縮錯', () => {
  const tags = text => quickTags({ runway: [], approach: [{ text, sched: '', valid: [-Infinity, Infinity] }], taxiway: [] }).approach.tags.map(t => t.label);
  assert.deepEqual(tags('ILS-LOC,GP,DME FOR RWY 36R U/S'), ['ILS 36R']);
  assert.deepEqual(tags('RNP APCH RWY 08L/08R/26L/26R NOT AVBL'), ['RNP 08L', 'RNP 08R', 'RNP 26L', 'RNP 26R']);
  assert.deepEqual(tags('ILS CAT-3 FOR RWY 19R DOWNGRADED TO CAT-2'), ['CAT III 19R']);
  assert.deepEqual(tags('ILS RWY23L AND ILS RWY23L(CAT II) ARE NOT AVAILABLE'), ['ILS 23L']);
  assert.deepEqual(tags('ILS RWY 26L CAT II NOT AVBL'), ['CAT II 26L']);
  assert.deepEqual(tags('ILS CAT II AND III APCH RWY 26L NOT AUTH'), ['CAT II/III 26L']);
  assert.deepEqual(tags('ILS RWY 18 CAT 3 VE CAT 2 OPERATIONS NOT AVBL'), ['CAT II/III 18']);
});

test('VOR／NDB 進場程序停用不是導航台停用（JX102 VECC 1G1498/26）', () => {
  const text = 'REFER AIP INDIA PAGE AD 2 VECC 2-207 DATED 06 AUG 2026. VOR RWY 19R (CAT A/B/C) PROC TEMPORARILY WITHDRAWN DUE DISPLACED THRESHOLD RWY 19R.';
  for (const t of [text, 'VOR/DME RWY 05 SUSPENDED', 'VOR Z RWY 23L NOT AVBL', 'NDB RWY 14 WITHDRAWN', 'VOR-A IAP SUSPENDED', 'VOR/DME APPROACH PROCEDURES RWY 36 SUSPENDED']) assert.equal(classify(t), 'approach', t);
  for (const t of ["DVOR/DME 'TPE' 113.7MHZ U/S", 'VOR/DME (YME) OUT OF SERVICE', 'NDB CE U/S DUE MAINT', 'UNSERVICEABILITY AND ALTERNATE PROC OF NKE/NANKI VORDME.', 'VOR TPE U/S. EXPECT RNP APCH']) assert.equal(classify(t), 'navaid', t);
  const ap = { role: 'enr', runway: [], taxiway: [], approach: [{ text, valid: null, sched: '' }] };
  assert.deepEqual(quickTags(ap).approach.tags.map(t => t.label), ['VOR 19R']);
});
