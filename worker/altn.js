// 備降航路：OFP 文字的 ALTERNATES 表（航路、距離、時間、油量）＋ OFPXML（ARINC 633）的逐點座標。
// 兩者以機場代碼對應；缺其中一種時仍回傳另一種。

// ALTERNATES 表每個備降場兩行：
// RCKH     039   239  198  M008  240  00.42  4337
//      RCTP/05L CHALI1C CHALI T3 MKG W6 TNN TNN1J RCKH/09
export function parseAltnTable(txt) {
  const sec = String(txt || '').match(/-{3,}\s*ALTERNATES\s*-{3,}([\s\S]*?)(?:\n-{3,}|$)/)?.[1];
  if (!sec) return [];
  const out = [];
  for (const line of sec.split('\n')) {
    const m = line.match(/^([A-Z]{4})\s+(\d{3})\s+(\d+)\s+(\d{3})\s+([PM]\d{3})\s+(\d{3})\s+(\d+)\.(\d{2})\s+(\d+)\s*$/);
    if (m) out.push({ icao: m[1], dist: +m[3], fl: +m[6], min: +m[7] * 60 + +m[8], fuel: +m[9], route: '' });
    else if (out.length && /^\s+\S/.test(line)) {   // 航路太長會折行
      const last = out[out.length - 1];
      last.route = `${last.route} ${line.trim()}`.trim();
    }
  }
  return out;
}

const deg = (h, d, m) => {
  const v = +d + +m / 60;
  return +((h === 'S' || h === 'W' ? -v : v).toFixed(4));
};

// 每條 <AlternateRoute> → { icao: 終點機場, points: [[緯度, 經度, 名稱], …] }；T_O_C、T_O_D 只留位置不留名稱
export function parseAltnXml(xml) {
  const sec = String(xml || '').match(/<AlternateRoutes>([\s\S]*?)<\/AlternateRoutes>/)?.[1];
  if (!sec) return [];
  return [...sec.matchAll(/<AlternateRoute>([\s\S]*?)<\/AlternateRoute>/g)].map(([, r]) => {
    const points = [];
    let icao = '', located = false;
    for (const [, attrs, body] of r.matchAll(/<Waypoint\s([^>]*)>([\s\S]*?)<\/Waypoint>/g)) {
      const name = attrs.match(/waypointName="([^"]*)"/)?.[1] || '';
      icao = name;   // 終點以最後一個航點為準，即使它沒有座標
      const c = body.match(/<Coordinates[^>]*>\s*([NS])(\d{2})(\d{2}(?:\.\d+)?)\s+([EW])(\d{3})(\d{2}(?:\.\d+)?)\s*</);
      if (!c) { located = false; continue; }
      located = true;
      points.push([deg(c[1], c[2], c[3]), deg(c[4], c[5], c[6]), /^[A-Z0-9]{2,7}$/.test(name) ? name : '']);
    }
    return { icao, points, located };
  }).filter(r => r.located && /^[A-Z]{4}$/.test(r.icao) && r.points.length > 1).map(({ icao, points }) => ({ icao, points }));
}

// 依 OFP 的優先順序排列，第一個是主備降
export function altnRoutes(txt, xml) {
  const table = parseAltnTable(txt), geo = parseAltnXml(xml);
  const list = table.map(t => ({ ...t, points: geo.find(g => g.icao === t.icao)?.points || [] }));
  for (const g of geo) if (!list.some(t => t.icao === g.icao)) list.push({ icao: g.icao, route: '', points: g.points });
  return list;
}
