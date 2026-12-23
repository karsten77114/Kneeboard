import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, searchNotams, snippet } from '../js/notam-search.js';
import { decodeWx, searchCodes, WX, TERMS, SYMBOLS } from '../js/wx-codes.js';

const RAW = `=================
DEPARTURE AIRPORT
=================

RPVM /CEB   MACTAN-CEBU INTL - DETAILED INFO
--------------------------------------------
+++++ RUNWAY +++++
1B5797/26
  EXER CTN RWY 04L/22R AT COORD: 101852.16N 1235901.75E.
AX911/25
  AX0911/25 AIP RESTRICTION RWY 04L
1B5751/26
  TWY A3 LTD TO ACFT CODE C AND BLW.

RCTP /TPE   TAIPEI/TAOYUAN INTL - DETAILED INFO
-----------------------------------------------
1A57/26
  <b>TWY</b> A3 CLSD. REF B5751/26

RC A4110/26
-----------
1P6482/26  VALID: 2612212345 - 2612220526
  GUN FIRING WI 5NM 2230N12000E
`;
const idx = buildIndex(RAW), ids = q => searchNotams(idx, q).map(n => n.id);

test('涵蓋沒有座標的 NOTAM，並帶出所屬機場', () => {
  assert.equal(idx.length, 5);
  assert.deepEqual(idx.map(n => n.code), ['RPVM', 'RPVM', 'RPVM', 'RCTP', '']);
  assert.doesNotMatch(idx[2].text, /RCTP|----/);
});

test('編號可省略前綴、前導零與年份，完全相符排最前', () => {
  for (const q of ['1B5797/26', 'b5797', '5797', '5797/26', 'B5797/']) assert.equal(ids(q)[0], '1B5797/26', q);
  assert.equal(ids('AX0911/25')[0], 'AX911/25');
  assert.equal(ids('A0057')[0], '1A57/26');
  assert.deepEqual(ids('B5751'), ['1B5751/26', '1A57/26']);     // 自己的編號在前，內文提到的在後
  assert.deepEqual(ids('A4110/26'), ['1P6482/26']);              // 原始編號寫在段落標題
  assert.deepEqual(ids('C5797'), []);
  assert.deepEqual(ids('5797/25'), []);
});

test('內文可用多個關鍵字與機場代碼搜尋', () => {
  assert.deepEqual(ids('twy a3'), ['1B5751/26', '1A57/26']);
  assert.deepEqual(ids('rctp twy'), ['1A57/26']);
  assert.deepEqual(ids('TPE A3'), ['1A57/26']);
  assert.deepEqual(ids('2230N'), ['1P6482/26']);
  assert.deepEqual(ids('x'), []);
  assert.match(snippet(idx[4], 'gun'), /GUN FIRING/);
});

test('不同機場的同編號同內文 NOTAM 分開列，各自跳到自己的機場', () => {
  const two = buildIndex(RAW.replace(/<b>TWY<\/b> A3 CLSD.*/, 'TWY A3 LTD TO ACFT CODE C AND BLW.').replace('1A57/26', '1B5751/26'));
  assert.deepEqual(searchNotams(two, '5751').map(n => n.code), ['RPVM', 'RCTP']);
});

test('標準 ICAO 格式由 A) 取得機場', () => {
  const [n] = buildIndex('A1234/26 NOTAMN\nQ) RCAA/QMXLC/IV/M/A/000/999\nA) RCTP B) 2612010000 C) 2612312359\nE) TWY N CLSD');
  assert.equal(n.code, 'RCTP');
});

test('短編號與補零', () => {
  const x = buildIndex('1B1/26\n  TWY CLSD\n1B12/26\n  RWY CLSD\n');
  for (const q of ['B1', 'B0001', 'B0001/26', '1B1/26']) assert.equal(searchNotams(x, q)[0]?.id, '1B1/26', q);
  assert.deepEqual(searchNotams(x, 'B0012').map(n => n.id), ['1B12/26']);
});

test('天氣電碼組合解讀', () => {
  assert.equal(decodeWx('+TSRAGR'), '強烈 雷暴 雨 冰雹');
  assert.equal(decodeWx('vcsh'), '機場附近 陣性');
  assert.equal(decodeWx('-FZDZ'), '輕度 凍／過冷 毛毛雨');
  assert.equal(decodeWx('RETSRA'), '近期 雷暴 雨');
  assert.equal(decodeWx('+FC'), '龍捲風或水龍捲');
  assert.equal(decodeWx('TS'), '雷暴');
  for (const ok of ['BLSN', 'VCBLSN', 'MIFG', 'FZFG', '-FZRAPL', '+SS', '-SHSN', 'RASN', '+PO', 'REFZRA', 'VCTS']) assert.ok(decodeWx(ok), ok);
  for (const bad of ['FZSN', 'MIRA', '-FG', 'SH', 'VCRA', '-FC', 'BRHZ', 'RARA', 'RCTP', 'TEMPO', 'RATS', 'FZ', '', '+']) assert.equal(decodeWx(bad), null, bad);
});

test('電碼表搜尋與資料完整性', () => {
  const terms = q => searchCodes(q).terms.flatMap(([, rows]) => rows.map(r => r[0]));
  assert.ok(terms('cavok').includes('CAVOK'));
  assert.ok(terms('embd').includes('EMBD'));
  assert.deepEqual(searchCodes('BR').wx.flatMap(([, rows]) => rows.map(r => r[0])), ['BR']);
  assert.deepEqual(searchCodes('積冰').symbols.flatMap(([, rows]) => rows.map(r => r[0])).slice(0, 2), ['中度積冰', '強烈積冰']);
  assert.equal(searchCodes('path').symbols.length, 0);   // SVG 原始碼不可被搜到
  for (const q of ['+', '(', '[', '\\', '$', '///']) assert.doesNotThrow(() => searchCodes(q), q);
  assert.equal(searchCodes('vmc').vmc.length, 4);
  assert.ok(searchCodes('icao').approach.length && searchCodes('CAT II').approach.length);
  const none = searchCodes('zzz');
  for (const k of ['wx', 'terms', 'categories', 'vmc', 'approach', 'symbols']) assert.equal(none[k].length, 0, k);
  const codes = Object.values(WX).flat().map(r => r[0]);
  assert.equal(new Set(codes).size, codes.length);
  for (const r of Object.values(TERMS).flat()) assert.ok(r[0] && r[1], r[0]);
  const syms = Object.values(SYMBOLS).flat();
  assert.equal(new Set(syms.map(r => r[0])).size, syms.length);
  for (const [zh, en, svg] of syms) assert.ok(zh && en && /^<(path|circle|rect|text)/.test(svg) && !svg.includes('undefined'), zh);
});
