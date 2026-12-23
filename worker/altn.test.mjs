// 備降航路解析（節錄格式，座標為公開航點）
import test from 'node:test';
import assert from 'node:assert/strict';
import { altnRoutes, parseAltnTable, parseAltnXml } from './altn.js';
import { altnList, stepFuel } from '../js/utils.js';

const TXT = `
---------------------------- ALTERNATES ----------------------------

       TMORA  DIST  TTK  W/C   FL   TIME    BOF
RCKH     039   239  198  M008  240  00.42  4337
     RCTP/05L CHALI1C CHALI T3 MKG W6
     TNN TNN1J RCKH/09
ROAH     047   415  079  P033  290  01.01  6190
     RCTP/05L KUDOS1C KUDOS R595 SEDKU ROAH/36R
                                                                    
-------------------------- NAVIGATION LOG --------------------------
KSEA     039   239  198  M008  240  00.42  4337
`;
const wp = (n, c) => `<Waypoint sequenceId="1" waypointId="${n}" waypointName="${n}" countryICAOCode="RC"> <Coordinates latitude="+1" longitude="+1">${c}</Coordinates><Airway type="Airway">T3</Airway></Waypoint>`;
const XML = `<Waypoints>${wp('KSEA', 'N4727.0 W12218.7')}</Waypoints><AlternateRoutes> <AlternateRoute> <Waypoints>${wp('RCTP', 'N2504.8 E12113.9')}${wp('T_O_C', 'N2430.0 E12030.0')}${wp('MKG', 'N2335.7 E11938.2')}${wp('RCKH', 'N2234.6 E12021.0')}</Waypoints></AlternateRoute></AlternateRoutes>`;

test('ALTERNATES 表：多個備降場、折行航路，不讀到後面的段落', () => {
  assert.deepEqual(parseAltnTable(TXT), [
    { icao: 'RCKH', dist: 239, fl: 240, min: 42, fuel: 4337, route: 'RCTP/05L CHALI1C CHALI T3 MKG W6 TNN TNN1J RCKH/09' },
    { icao: 'ROAH', dist: 415, fl: 290, min: 61, fuel: 6190, route: 'RCTP/05L KUDOS1C KUDOS R595 SEDKU ROAH/36R' },
  ]);
  assert.deepEqual([parseAltnTable(null), parseAltnTable('沒有備降')], [[], []]);
});

test('OFPXML：只取備降航路，座標與名稱正確，南緯西經為負', () => {
  const [r, ...rest] = parseAltnXml(XML);
  assert.equal(rest.length, 0);
  assert.deepEqual([r.icao, r.points], ['RCKH', [[25.08, 121.2317, 'RCTP'], [24.5, 120.5, ''], [23.595, 119.6367, 'MKG'], [22.5767, 120.35, 'RCKH']]]);
  const s = parseAltnXml(`<AlternateRoutes><AlternateRoute>${wp('YSSY', 'S3356.8 E15110.6')}${wp('KSEA', 'N4727.0 W12218.7')}</AlternateRoute></AlternateRoutes>`)[0];
  assert.deepEqual(s.points.map(p => p.slice(0, 2)), [[-33.9467, 151.1767], [47.45, -122.3117]]);
});

test('合併：依 OFP 順序；缺 XML 仍有文字，缺文字仍有路線', () => {
  assert.deepEqual(altnRoutes(TXT, XML).map(r => [r.icao, r.dist, r.points.length]), [['RCKH', 239, 4], ['ROAH', 415, 0]]);
  assert.equal(altnRoutes(TXT, null).length, 2);
  assert.deepEqual(altnRoutes('', XML).map(r => [r.icao, r.route]), [['RCKH', '']]);
  assert.deepEqual(altnRoutes(null, '<html>error</html>'), []);
});

test('終點沒有座標時不把前一個航點當成機場', () => {
  const bad = XML.replace('>N2234.6 E12021.0<', '><').replaceAll('"MKG"', '"RCNN"');
  assert.deepEqual(parseAltnXml(bad), []);
});

test('備降清單：主備降在前、舊簡報只剩名稱與油量、沒有主備降欄位時用第一條', () => {
  const routes = [{ icao: 'ROAH' }, { icao: 'RCKH', route: 'X' }, { icao: 'RCMQ' }];
  assert.deepEqual(altnList({ ofp: { altnApt: 'RCKH' }, altnRoutes: routes }).map(a => [a.icao, a.role]), [['RCKH', 'ALTN'], ['ROAH', 'ALT2'], ['RCMQ', 'ALT3']]);
  assert.deepEqual(altnList({ altnRoutes: routes }).map(a => a.icao), ['ROAH', 'RCKH', 'RCMQ']);
  const [old] = altnList({ ofp: { altnApt: 'KHH', altnFuel: 4337 } });
  assert.deepEqual([old.icao, old.role, old.fuel, old.route], ['RCKH', 'ALTN', 4337, '']);
  assert.deepEqual([altnList(null), altnList({})], [[], []]);
});

test('油量加減對齊 100，不低於 0', () => {
  assert.deepEqual([[0, 1], [100, 1], [250, 1], [250, -1], [300, -1], [50, -1], [0, -1]].map(a => stepFuel(...a)), [100, 200, 300, 200, 200, 0, 0]);
});
