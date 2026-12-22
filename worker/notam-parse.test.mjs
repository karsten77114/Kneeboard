// NOTAM 座標解析回歸測試（案例取自實際公告格式）
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractShapes, parseCoord, unwrapLons, shapeLabel, notamBody } from '../js/notam-parse.js';

const types = t => extractShapes(t).shapes.map(s => s.type);
const coords = t => extractShapes(t).shapes.flatMap(s => s.pts || [s.center]);

test('位數不足或超出範圍的座標一律捨棄，不可拉到極點', () => {
  assert.equal(parseCoord('18455', '', 'N'), null);     // 舊版 → 北緯 184 度
  assert.equal(parseCoord('98584', '.00', 'E'), null);  // 舊版 → 東經 986 度
  assert.equal(parseCoord('9959', '', 'N'), null);
  assert.equal(parseCoord('246099', '', 'N'), null);
  assert.ok(Math.abs(parseCoord('0985804', '.00', 'E') - 98.96778) < 1e-4);
});

test('缺位座標要警示，且剩餘頂點不可連成錯誤範圍', () => {
  const r = extractShapes('AREA: 18455N1202000E 184600N1213000E 194600N1213000E 194600N1202000E');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /18455N1202000E/);
  assert.ok(r.shapes.every(s => s.type === 'point'));
  const all = extractShapes('B1: 184546.62N 98584.00E\nB2: 184553.81N 98584.06E');
  assert.equal(all.shapes.length, 0);
  assert.equal(all.warnings.length, 1);
});

test('多個獨立範圍各自成形', () => {
  const r = extractShapes(`AREA A
  241650.8N/1203724.6E 241650.1N/1203726.6E
  241647.6N/1203722.4E 241648.7N/1203721.7E
  AREA B
  241649.9N/1203723.1E 241646.1N/1203723.8E
  241644.0N/1203721.0E 241644.7N/1203720.2E`);
  assert.deepEqual(r.shapes.map(s => [s.type, s.vertices]), [['polygon', 4], ['polygon', 4]]);
});

test('回到起點即結束，折行與連字號不影響', () => {
  const r = extractShapes(`AREA: BOUNDED BY FLW POINTS
  280412N1253353E - 284131N1262540E - 281732N1264719E -
  274036N1255521E
  - 280412N1253353E`);
  assert.deepEqual(r.shapes.map(s => [s.type, s.vertices]), [['polygon', 4]]);
});

test('分散的點位與障礙物清單不可連線', () => {
  assert.deepEqual(types(`(1)NAHA-SHI     : 261219N1273929E
  (2)MIYAKOJIMA   : 244602N1251930E
  (3)ISHIGAKIJIMA : 242404N1241121E`), ['point', 'point', 'point']);
  assert.deepEqual(types(`CRANE ERECTED AT COORD:
  1. 024357N, 1014111E
  2. 024403N, 1014120E
  3. 024351N, 1014115E`), ['point', 'point', 'point']);
  assert.deepEqual(types(`TS-002-26/TC-1     143112.4N           275
                  1210100.0E
  TS-003-26/TC-2     143110.8N           242
                  1210101.2E`), ['point', 'point']);
});

test('半徑範圍畫成圓', () => {
  for (const [t, nm] of [
    ['5NM RADIUS CENTRED ON 241554N 1203715E', 5],
    ['22NM RADIUS CENTERED ON 155035N 1211710E', 22],
    ['WI 40NM\n  RADIUS CENTRED ON 051617S1051213E', 40],
    ['ACT RADIUS 0.5NM CENTRE\n   135526.22N1003713.11E APPROVAL', 0.5],
  ]) {
    const { shapes } = extractShapes(t);
    assert.deepEqual(shapes.map(s => [s.type, s.radiusNM]), [['circle', nm]], t);
  }
  assert.ok(coords('WI 40NM RADIUS CENTRED ON 051617S1051213E')[0][0] < 0);
});

test('走廊畫成中心線，不可變成多邊形', () => {
  const { shapes } = extractShapes('WI AREA 3NM EITHER SIDE OF\n A LINE:151638.34N1001745.12E-145407.02N1004920.52E-\n 143000.00N1022800.00E (CHAINAT)');
  assert.deepEqual(shapes.map(s => [s.type, s.widthNM]), [['line', 3]]);
});

test('排除區與弧線說明不另外成形，弧線併入邊界', () => {
  const { shapes } = extractShapes(`AREA: BOUNDED BY FLW POINTS
  253107N1280953E - 242328N1292737E - 234201N1285647E -
  242247N1271822E - 252745N1280336E - 253107N1280953E,
  THE LINE CONNECTING 252745N1280336E TO 253107N1280953E IS THE
  MINOR
  ARC WITH A RADIUS OF 50NM FM 261230N1273834E.
  EXCLUDING THE OVERLAPPING AIRSPACE BLW 9000FT WI 18NM RADIUS OF
  404420.20N1404217.77E(MRE)`);
  assert.equal(shapes.length, 1);
  assert.equal(shapes[0].vertices, 5);
  assert.ok(shapes[0].pts.length > 5);
  for (const p of shapes[0].pts.slice(5)) {
    const nm = Math.hypot(p[0] - 26.20833, (p[1] - 127.64278) * Math.cos(26.2 * Math.PI / 180)) * 60;
    assert.ok(nm > 48 && nm < 52, `弧線半徑 ${nm}`);
  }
});

test('Q 行中心不可混入範圍頂點，只有在沒有其他座標時當概略範圍', () => {
  const q = 'Q) RJJJ/QRDCA/IV/BO/W/000/040/0000N00000E005\nB) 2612220000 C) 2612230000\nE) ';
  assert.ok(coords(q + 'AREA 244602N1251930E 244702N1261930E 254702N1261930E').every(p => p[0] > 20));
  const only = extractShapes(q + 'TEMPO RESTRICTED AREA').shapes;
  assert.deepEqual(only.map(s => [s.type, s.approx]), [['circle', true]]);
});

test('字母在前、分隔符與度分秒寫法', () => {
  assert.deepEqual(types('OBS VA CLD: N3136 E13039 - N3200 E13100 - N3100 E13200'), ['polygon']);
  const p = coords('PSN 24-46-02N 125-19-30E')[0];
  assert.ok(Math.abs(p[0] - 24.76722) < 1e-4 && Math.abs(p[1] - 125.325) < 1e-4);
});

test('跨換日線的圖形保持連續', () => {
  const lons = unwrapLons([[50, 179], [51, -179], [49, -178]], 150).map(p => p[1]);
  assert.deepEqual(lons, [179, 181, 182]);
});

test('標籤與內文切割', () => {
  assert.equal(shapeLabel(extractShapes('5NM RADIUS CENTRED ON 241554N 1203715E').shapes), '圓 5NM');
  const body = notamBody('1X7770/26\n  FLOW CTL\n\n     FUKUOKA US MIL 4125N1412945E\n--------------------');
  assert.ok(!body.includes('4125N'));
});
