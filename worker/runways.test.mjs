import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unwrap, nearLon, placeLabels, hitPin } from '../js/views/wx-map.js';
import { parseRunways, windEnds, windParts } from '../js/runways.js';

const data = JSON.parse(readFileSync(new URL('../assets/runways.json', import.meta.url)));
const at = (icao, dir, spd = 9) => windEnds(parseRunways(data[icao]), { dir, spd }).map(e => e.id).sort();
const parts = (icao, id, dir, spd, gust = null) => windParts(parseRunways(data[icao]).flat().find(e => e.id === id), { dir, spd, gust });
const names = icao => parseRunways(data[icao]).map(([a, b]) => `${a.id}/${b.id}`);

test('跑道資料完整（含美國單位數跑道）', () => {
  assert.deepEqual(names('RPLL'), ['06/24', '13/31']);
  assert.deepEqual(names('RCTP'), ['05L/23R', '05R/23L']);
  assert.deepEqual(names('KSFO'), ['01L/19R', '01R/19L', '10L/28R', '10R/28L']);
  assert.equal(names('KLAX').length, 4);
  for (const [icao, s] of Object.entries(data)) for (const [a, b] of parseRunways(s)) {
    const off = Math.abs(((a.hdg - +a.id.slice(0, 2) * 10 + 540) % 360) - 180);
    assert.ok(off <= 46 && Math.abs(+a.id.slice(0, 2) - +b.id.slice(0, 2)) === 18, `${icao} ${a.id}/${b.id}`);
    assert.ok([...a.from, ...a.to].every(v => v >= 0 && v <= 100), icao);
  }
});

test('依風向挑出逆風端', () => {
  assert.deepEqual(at('RPLL', '020'), ['06']);
  assert.deepEqual(at('RPLL', '240'), ['24']);
  assert.deepEqual(at('RCTP', '060'), ['05L', '05R']);      // 平行跑道一起列
  assert.deepEqual(at('RCTP', '190'), ['23L', '23R']);
  assert.deepEqual(at('KLAX', '250'), ['24L', '24R', '25L', '25R']);
  assert.deepEqual(at('KDEN', '320'), ['34L', '34R', '35L', '35R']);
  assert.deepEqual(at('MPTO', '120', 30), ['03L']);         // 近乎正側風：已是順風的平行跑道不標
});

test('H／T／C 分量，可指定任一跑道', () => {
  assert.deepEqual(parts('RPLL', '06', '020', 9), { along: 'H', a: 7, c: 6, aG: null, cG: null });
  assert.deepEqual(parts('RPLL', '24', '020', 9), { along: 'T', a: 7, c: 6, aG: null, cG: null });
  assert.deepEqual(parts('RPLL', '06', '020', 20, 32), { along: 'H', a: 15, c: 13, aG: 25, cG: 21 });
  assert.deepEqual(parts('RPLL', '13', '000', 0), { along: 'H', a: 0, c: 0, aG: null, cG: null });
  assert.deepEqual(windParts({ hdg: 0 }, { dir: '091', spd: 20, gust: 40 }), { along: 'T', a: 0, c: 20, aG: 1, cG: 40 });
  assert.equal(parts('RPLL', '06', 'VRB', 3), null);
  assert.equal(windParts(undefined, { dir: '020', spd: 9 }), null);
});

test('靜風、微風、風向不定或沒有資料時不自動挑', () => {
  for (const [d, s] of [['VRB', 9], ['000', 0], ['020', 2]]) assert.deepEqual(at('RPLL', d, s), []);
  assert.deepEqual(windEnds([], { dir: '020', spd: 9 }), []);
  assert.deepEqual(windEnds(parseRunways(data.RPLL), null), []);
});

test('機場座標與地圖標籤', () => {
  const [lat, lon] = data.RCTP.split('|')[0].split(',').map(Number);
  assert.ok(Math.abs(lat - 25.08) < .05 && Math.abs(lon - 121.23) < .05);
  assert.deepEqual(unwrap([[30, 170], [40, -170], [45, -150]]), [[30, 170], [40, 190], [45, 210]]);
  assert.equal(nearLon(-122, 200), 238);
  assert.equal(nearLon(121, 200), 121);
  const s = placeLabels([{ x: 100, y: 100 }, { x: 108, y: 102 }, { x: 104, y: 98 }, { x: 101, y: 101 }, { x: 103, y: 103 }]);
  assert.ok(s[0]); assert.ok(s.some(v => v === null));       // 太擠時只留圓點
});

test('地圖點選：標籤整塊可按，圓點重疊時偏向簡報機場', () => {
  const spot = { dx: 13, dy: -15, w: 66, h: 30 };
  const brief = { x: 100, y: 100, items: [{ icao: 'RCTP', solo: true }], spot: { ...spot, dx: -79 } };
  const near = { x: 120, y: 100, items: [{ icao: 'RCSS' }], spot };
  const at = (x, y) => hitPin([brief, near], x, y)?.items[0].icao;
  assert.equal(at(195, 110), 'RCSS');                    // 標籤遠端
  assert.equal(at(25, 90), 'RCTP');
  assert.equal(at(110, 100), 'RCTP');                    // 兩點中間
  assert.equal(at(121, 100), 'RCSS');                    // 正中核准機場
  assert.equal(at(300, 300), undefined);
  assert.equal(hitPin([{ ...near, spot: null }], 140, 100)?.items[0].icao, 'RCSS');   // 沒有標籤仍可按圓點附近
});
