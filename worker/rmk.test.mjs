import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeRmk, isUS, tafNotes } from '../js/rmk.js';

const one = (rmk, head = 'KXXX 230553Z 12005KT 9SM OVC032 03/00 A3029') => decodeRmk(`${head} RMK ${rmk}`);
const text = (...a) => one(...a).map(x => x.text).join('|');

test('KSEA 實例逐項解讀，只有積雪要注意', () => {
  const r = one('AO2 SLP267 4/002 60000 T00280000 10033 20017 53005');
  assert.equal(r.length, 8);
  assert.ok(r.every(x => x.text));
  assert.deepEqual(r.filter(x => x.warn).map(x => x.code), ['4/002']);
  assert.match(r[1].text, /1026\.7/);
  assert.match(r[2].text, /2 吋（約 5 cm）/);
  assert.match(r[3].text, /6 小時.*微量/);
  assert.match(r[7].text, /上升 0\.5/);
});

test('時間、正負溫度與氣壓', () => {
  assert.match(text('TSB05E30'), /雷暴 0505Z 開始、0530Z 停止/);
  assert.match(text('SNB58'), /58 分（小時未註明）/);                       // 比觀測時間晚：不猜
  assert.match(text('SNB0458'), /0458Z 開始/);
  assert.match(text('T10501083'), /−5\.0°C、露點 −8\.3°C/);
  assert.match(text('11021 21001 58009'), /最高溫 −2\.1.*最低溫 −0\.1.*下降 0\.9/);
  assert.match(text('SLP621', 'PACD 230053Z 15015KT 10SM CLR 02/01 A2841'), /962\.1/);
  assert.match(text('60012', 'KXXX 230253Z 00000KT 10SM CLR 10/09 A3000'), /3 小時降水 0\.12 吋/);
});

test('多字註記與未解讀', () => {
  assert.match(text('PK WND 28045/15'), /280\/45 kt（0515Z）/);
  assert.match(text('CIG 005V010 VIS 1 1/2V3 WSHFT 0530 FROPA'), /500–1000 ft.*1 1\/2–3 SM.*0530Z 風向轉變，鋒面通過/);
  assert.match(text('OCNL LTGICCG DSNT NE-E S-SW CB DSNT NE MOV NE'), /偶爾閃電（雲中、雲對地）：遠處 NE-E、S-SW\|積雨雲：遠處 NE，往 NE 移動/);
  assert.deepEqual(one('AO2 FOO BAR TSNO $').map(x => [x.code, x.text === null, x.warn]), [['AO2', false, false], ['FOO BAR', true, false], ['TSNO', false, true], ['$', false, false]]);
  assert.equal(one('FZRANO')[0].warn, true);
  assert.equal(one('FZRANO', 'KXXX 230553Z 12005KT 9SM CLR 25/10 A3029')[0].warn, false);
  assert.deepEqual(decodeRmk('RCTP 230530Z 02005KT 9999 FEW015 25/19 Q1019 NOSIG'), []);
  assert.deepEqual(decodeRmk(null), []);
});

test('前後文看不懂時不解讀，避免把意思講反', () => {
  assert.deepEqual(one('AO2 NO LTG DSNT NE SLP267').map(x => [x.code, x.text === null]), [['AO2', false], ['NO LTG DSNT NE', true], ['SLP267', false]]);
  assert.equal(one('TS OHD DSIPTD')[0].text, null);
  assert.ok(one('NO LTG DSNT NE').every(x => !x.warn));
  assert.match(text('TORNADO E50'), /^龍捲風 0550Z 停止$/);
  assert.match(text('TORNADO B13 6 NE'), /龍捲風 0513Z 開始，NE 方 6 SM/);
  assert.match(text('931000 SNINCR 2/10 50000'), /微量\|.*增加 2 吋，目前地面積雪共 10 吋\|.*沒有變化/);
});

test('只用於美國機場；美式 TAF 的風切與哩數', () => {
  assert.ok(['KSEA', 'PANC', 'PHNL', 'PGUM', 'TJSJ'].every(isUS));
  assert.ok(!['RCTP', 'RJAA', 'CYVR', 'RPLL', ''].some(isUS));
  const t = tafNotes('TAF KSEA 230520Z 2306/2412 12005KT P6SM OVC032 WS020/24045KT FM231200 18010KT 1 1/2SM BR TEMPO 2314/2318 1/2SM FG');
  assert.deepEqual(t.map(x => [x.code, x.warn]), [['P6SM', false], ['WS020/24045KT', true], ['1 1/2SM', false], ['1/2SM', false]]);
  assert.match(t[1].text, /^低空風切：2000 ft 處風 240\/45 kt/);
  assert.match(t[2].text, /2400 m/);
});
