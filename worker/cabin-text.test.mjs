// INFO TO CABIN 純文字（故障用語取自實際 ELB 格式）
import test from 'node:test';
import assert from 'node:assert/strict';
import { cabinText, melBlocks, isCabinItem } from '../js/cabin-text.js';

const M = (ataNum, _melCode, faultDescription, comments, _refType = 'MEL') => ({ ataNum, _melCode, faultDescription, comments, _refType });
const mel = [
  M('3450', '34-50-06A', '34 - 5 Dependent Position Determining', 'PRE-DEPARTURE CHECK FOUND DM “ NAV GNSS 2 REJECTED BY IRS”.'),
  M('2536', '25-90-01A', '25 - 36 Electrical Galley Insert Equipment - Beverage Maker', 'PRE-DEPARTURE CHECK FOUND G2F33B BEVERAGE MAKER NO WATER.'),
  M('0504', null, 'LIGHTNING STRIKE', 'LIGHTNING STRIKE RIGHT HAND SIDE', 'OTH'),
];

test('客艙故障排前面，寫實際故障與位置；非客艙另列，不可漏掉', () => {
  const [cabin, other, ...rest] = melBlocks({ mel });
  assert.deepEqual(cabin, ['CABIN MEL (1)', ['1. G2F33B BEVERAGE MAKER NO WATER', '    Electrical Galley Insert Equipment - Beverage Maker | MEL 25-90-01A']]);
  assert.equal(other[0], 'OTHER MEL/CDL (1)');
  assert.match(other[1][0], /GNSS 2 REJECTED/);
  assert.equal(rest.length, 0);
  assert.ok(!isCabinItem({ ataNum: '5230' }) && !isCabinItem({ ataNum: '2550' }) && isCabinItem({ ataNum: '5210' }));
});

test('沒有或不完整的 MEL 不可看起來像「無」', () => {
  for (const e of [null, { loading: true }, { error: 'x' }]) assert.match(melBlocks(e)[0][1][0], /Not available/);
  assert.match(melBlocks({ mel: [], missingMel: 2 }).flat(2).join(), /incomplete.*2 item\(s\) failed/);
  assert.deepEqual(melBlocks({ mel: [] }), [['CABIN MEL', ['None']]]);
});

test('空白欄位不留空行或空標題', () => {
  const t = cabinText({ flight: 'JX1', dep: 'TPE', dest: 'PRG', std: '—', sta: '—', ete: '—', block: '—', fl: '330', wx: 'smooth', mel: [] });
  assert.ok(!/GATE|undefined|null|\n{3}/.test(t));
});

test('輸出全為英文', () => {
  const full = cabinText({ flight: 'JX1', dep: 'TPE', dest: 'PRG', std: '01:00Z (0900L)', sta: '-', ete: '1', block: '1', fl: '330', water: '80%', wx: 'smooth', depGate: 'Gate 1', arrGate: 'Gate 2',
    mel: [...melBlocks({ mel, missingMel: 1, _source: 'cache', _fetchedAt: 0 }), ...melBlocks(null)] });
  assert.ok(!/[\u3000-\u9fff\uff00-\uffef]/.test(full), full);
});
