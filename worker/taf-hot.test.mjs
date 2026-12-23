// TAF 時間軸、飛行類別、除冰 HOT 查表
import test from 'node:test';
import assert from 'node:assert/strict';
import { ceilText, parseTaf, tafAt, tafSlices, tafWindow, quietText, metarCat, decodeMetar } from '../js/taf.js';
import { flightWindow, tafLineHtml } from '../js/views/taf-line.js';
import { FLUIDS, CONDITIONS, lookupHot, lookupAllowance, snowIntensity, suggestCondition, allowanceRow, tighten, fullTable, isTypeI } from '../js/hot.js';

const D = (d, h, mi = 0) => Date.UTC(2027, 0, d, h, mi);
const TAF = 'TAF RCTP 312300Z 0100/0206 04018G28KT 9999 FEW010 BKN025 TX22/0106Z BECMG 0103/0105 3000 -RA BKN008 TEMPO 0106/0110 1500 TSRA SCT005 BKN012CB FM011400 09010KT P6SM SCT030 PROB30 TEMPO 0120/0124 0800 FG VV002=';
const taf = parseTaf(TAF, Date.UTC(2026, 11, 31, 23));

test('TAF：跨年時段與各類分段', () => {
  assert.deepEqual([taf.from, taf.to], [D(1, 0), D(2, 6)]);
  assert.deepEqual(taf.segs.map(s => [s.type, s.from, s.to]), [
    ['BASE', D(1, 0), D(2, 6)], ['BECMG', D(1, 3), D(1, 5)], ['TEMPO', D(1, 6), D(1, 10)],
    ['FM', D(1, 14), D(2, 6)], ['PROB30 TEMPO', D(1, 20), D(2, 0)]]);
});

test('TAF：BECMG 過渡期前後都可能，FM 之後全面取代', () => {
  assert.equal(tafAt(taf, D(1, 4)).states.length, 2);
  assert.equal(tafAt(taf, D(1, 5)).states.length, 1);
  assert.equal(tafAt(taf, D(1, 5)).states[0].wind.gust, 28);   // 未提到的要素沿用
  assert.equal(tafAt(taf, D(1, 15)).states[0].ceil, null);
  const s = tafSlices(taf);
  assert.equal(s[0].from, taf.from); assert.equal(s.at(-1).to, taf.to);
  for (let i = 1; i < s.length; i++) assert.equal(s[i].from, s[i - 1].to);
});

test('TAF：抵達時段取最差，未涵蓋要標示，看不懂就不畫', () => {
  const w = tafWindow(taf, D(1, 5), D(1, 7));
  assert.equal(w.cat, 3); assert.ok(w.covered); assert.ok(w.items.some(i => /TSRA/.test(i)));
  assert.equal(tafWindow(taf, D(2, 5), D(2, 7)).covered, false);
  assert.equal(tafWindow(taf, D(3, 0), D(3, 2)), null);
  assert.equal(parseTaf('TAF RCTP 010000Z NIL='), null);
  assert.equal(parseTaf('TAF RCTP 312300Z 0100/0206 9999 TEMPO 1500 TSRA', D(1, 0)), null);
});

test('飛行類別：NSC 不等於 VFR、分數能見度、趨勢與備註不算', () => {
  assert.equal(metarCat('RCTP 220200Z 04010KT 0800 R05/P2000 FG NSC 18/18 Q1018 NOSIG'), 'LIFR');
  assert.equal(metarCat('KSEA 220153Z 18008KT 1 1/2SM -SN BR OVC018 M01/M02 A2992'), 'IFR');
  assert.equal(metarCat('RJAA 220200Z CAVOK 10/01 Q1010 TEMPO 0500 FG'), 'VFR');
  assert.equal(metarCat('RJAA 220200Z 10/01 Q1010'), 'UNKN');
  assert.equal(decodeMetar('RJCC 220200Z 2000 -SHSN BKN012 M06/M08 Q1009').temp, -6);
});

const hot = o => lookupHot({ fluid: 33, oat: -6, cond: 'snm', ...o });
test('HOT：標準與襟翼放出（76%）取值', () => {
  assert.deepEqual([hot().lo, hot().hi], [55, 90]);
  assert.deepEqual([hot({ flaps: true }).lo, hot({ flaps: true }).hi], [42, 68]);
});

test('HOT：FAA 限制條件一律回無 HOT', () => {
  assert.equal(hot({ cond: 'fzdz', oat: -10 }).kind, 'time');
  assert.equal(hot({ cond: 'fzdz', oat: -10.1 }).kind, 'none');
  for (const cond of ['snra', 'csw']) assert.equal(hot({ cond, oat: 0 }).kind, 'none');
  assert.equal(hot({ cond: 'csw', oat: 3, dil: 50 }).kind, 'none');
  assert.equal(hot({ dil: 50, oat: -20 }).kind, 'none');
  for (const o of [{ oat: NaN }, { cond: '' }, { fluid: 'x' }, { oat: -60 }]) assert.equal(hot(o).kind, 'none');
});

test('HOT：溫度越低時間不會變長，修正值不超過標準值', () => {
  for (const f of FLUIDS) for (const c of CONDITIONS.slice(0, 9)) for (const dil of isTypeI(f) ? [100] : [100, 75, 50]) for (let oat = 5; oat >= -35; oat--) {
    const a = lookupHot({ fluid: f.id, dil, oat, cond: c.id }), b = lookupHot({ fluid: f.id, dil, oat, cond: c.id, flaps: true });
    if (a.kind !== 'time') { assert.equal(b.kind, 'none'); continue; }
    assert.ok(a.lo <= a.hi && a.hi > 0, `${f.id} ${c.id} ${oat}`);
    if (b.kind === 'time') assert.ok(b.lo <= a.lo && b.hi <= a.hi, `${f.id} ${c.id} ${oat} flaps`);
  }
  assert.ok(fullTable(33).length > 3);
});

test('冰珠容許時間：未驗證液體、稀釋、Type I 都不給時間', () => {
  assert.equal(lookupAllowance({ fluid: 33, oat: -3, row: 0 }).kind, 'max');
  assert.equal(lookupAllowance({ fluid: 33, oat: -3, row: 0, dil: 75 }).kind, 'none');
  assert.equal(lookupAllowance({ fluid: 'al', oat: -3, row: 0 }).kind, 'none');
  assert.equal(lookupAllowance({ fluid: 33, oat: -23, row: 0 }).kind, 'none');
  assert.equal(lookupAllowance({ fluid: 23, oat: 0, row: 0 }).kind, 'none');
});

test('降雪強度與降水判讀：不確定時不猜', () => {
  assert.equal(snowIntensity(3 / 8 * 1609.344, -5, false), 3);
  assert.equal(snowIntensity(null, -5, false), null);
  const s = (wx, o = {}) => suggestCondition({ wx, oat: -5, visM: 2000, night: true, ...o }).cond;
  assert.equal(s(['-FZRA']), 'fzra'); assert.equal(s(['FZRA']), null);
  assert.equal(s(['PL']), 'pl'); assert.equal(s(['GS']), null); assert.equal(s(['UP']), null);
  assert.equal(s(['-SN'], { visM: 400 }), null); assert.equal(s(['BLSN']), null);
  assert.equal(s([]), null);
});

test('冰珠：依 METAR 強度與組合選列，混合不明時不給時間', () => {
  const at = (...wx) => lookupAllowance({ fluid: 33, oat: -3, row: suggestCondition({ wx, oat: -3, visM: 3000 }).row });
  assert.equal(at('-PL').max, 50);
  assert.equal(at('PL').max, 15);
  assert.equal(at('-PLSN', 'BR').max, 40);
  assert.equal(at('-SNPL').max, 40);
  assert.equal(at('PLSN').max, 15);
  for (const wx of [['-PL', '-SN'], ['PL', 'FZFG'], ['-SHPL']]) assert.equal(at(...wx).kind, 'none');
  assert.equal(suggestCondition({ wx: ['+PL'], oat: -3 }).cond, null);
  assert.equal(allowanceRow([]), null);
});

test('雲幕高度不明不可顯示 VFR，也不沿用先前較好的雲況', () => {
  assert.equal(metarCat('RJCC 220200Z AUTO 33012KT 9999 BKN/// M06/M08 Q1009'), 'UNKN');
  assert.equal(metarCat('RJFF 220830Z 31004KT 9999 FEW030 BKN045 BKN/// 11/04 Q1029'), 'VFR');
  assert.equal(metarCat('RJCC 220200Z AUTO 33012KT 9999 M06/M08 Q1009'), 'UNKN');
  assert.equal(metarCat('RJCC 220200Z AUTO 33012KT 0800 FG OVC/// M06/M08 Q1009'), 'LIFR');
  const t = parseTaf('TAF RJCC 010000Z 0100/0206 33012KT 9999 FEW030 BECMG 0103/0105 OVC///', D(1, 0));
  assert.equal(tafSlices(t).at(-1).cat, null);
  assert.equal(tafWindow(t, D(1, 2), D(1, 6)).cat, null);
});

test('BECMG 過渡期間的 TEMPO 要套用轉變前後兩種天氣', () => {
  const t = parseTaf('TAF RCTP 010000Z 0100/0206 04005KT 0500 FG BKN002 BECMG 0103/0105 9999 NSW NSC TEMPO 0103/0105 20025G35KT', D(1, 0));
  assert.equal(tafAt(t, D(1, 4)).over[0].states.length, 2);
  assert.equal(tafSlices(t).find(s => s.from === D(1, 3)).over, 3);
});

test('計時：條件變差後好轉不可延長期限，曾無 HOT 即作廢', () => {
  let run = { at: 0, lo: 30, hi: 60 };
  run = tighten(run, { kind: 'time', lo: 10, hi: 20 });
  assert.deepEqual([run.lo, run.hi], [10, 20]);
  assert.equal(tighten(run, { kind: 'time', lo: 30, hi: 60 }), run);
  assert.equal(tighten(run, suggestedNone('請選擇降水種類')), run);
  run = tighten(run, suggestedNone('低於 -10 °C 無 HOT'));
  assert.ok(run.void);
  assert.ok(tighten(run, { kind: 'max', max: 50 }).void);
});
const suggestedNone = reason => ({ kind: 'none', reason });

test('較低雲層高度不明時，不可把上層高度當雲幕', () => {
  assert.equal(ceilText(decodeMetar('RJFF 220830Z 9999 BKN/// OVC020 11/04')), '不明');
});

test('低於 VFR 又沒有注意項目時，不說「無需特別注意」', () => {
  assert.match(quietText(0), /無需特別注意/);
  for (const c of [1, 2, 3, null]) assert.doesNotMatch(quietText(c), /無需特別注意/);
});

test('航路機場的時間軸停在預計最接近時刻，沒有時刻就不標', () => {
  const ft = { off: D(1, 0), on: D(1, 12) }, at = D(1, 6);
  assert.deepEqual(flightWindow('WX', ft, at), { at, from: D(1, 5), to: D(1, 7), label: '最接近', span: '最接近 ±1h' });
  assert.equal(flightWindow('WX', ft), null);
  const html = tafLineHtml('RJFF', 'TAF RJFF 010000Z 0100/0206 18010KT 9999 FEW030', D(1, 0), flightWindow('WX', ft, at));
  assert.match(html, /最接近 ±1h/);
  assert.match(html, new RegExp(`value="${at}"`));
});
