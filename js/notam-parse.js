// notam-parse.js — NOTAM 座標解析（純函式，不依賴 DOM / Leaflet，供 fc-notam.js 與測試共用）
//
// 原則：
//  - 座標格式不合或超出範圍就捨棄並警示，絕不猜測。過去位數不足的座標會被解成
//    「北緯 184 度」「東經 986 度」，畫面上就是一路拉到極點的尖角。
//  - 只有真正描述「範圍」的連續座標才連成多邊形；分開的障礙物、導航點各自畫點。

const EPS = 1e-6;

// ── 座標 token ────────────────────────────────────────────────────────
// 緯度只接受 DDMM / DDMMSS，經度只接受 DDDMM / DDDMMSS（秒可帶小數）
const LAT = '(\\d{6}|\\d{4})(\\.\\d+)?';
const LON = '(\\d{7}|\\d{5})(\\.\\d+)?';
// 緯經度之間允許空白、逗號、斜線；或表格換行（緯度行尾帶標高、經度在下一行）
const SEP = '(?:[\\s,/]*|[ \\t]+\\d{1,5}[ \\t]*\\n\\s*)';
const NUM_FIRST = `(?<![\\d.])${LAT}\\s?([NS])${SEP}${LON}\\s?([EW])(?![A-Z])`;
const LTR_FIRST = `(?<![A-Z\\d])([NS])\\s?${LAT}[\\s,/]*([EW])\\s?${LON}(?![\\d.])`;
// 24-46-02N 125-19-30E、24 46 02N 125 19 30E、24°46'02"N 125°19'30"E
const DMS = `(?<![\\d.\\-])(\\d{2})[-° ](\\d{2})(?:[-'′ ](\\d{2}(?:\\.\\d+)?))?["″'′]?\\s?([NS])[\\s,/]*`
          + `(\\d{3})[-° ](\\d{2})(?:[-'′ ](\\d{2}(?:\\.\\d+)?))?["″'′]?\\s?([EW])(?![A-Z])`;
// 看起來像座標（用來找出無法解析的）
const LOOSE = /(?<![\d.])\d{3,}(?:\.\d+)?\s?[NS][\s,/]*\d{3,}(?:\.\d+)?\s?[EW](?![A-Z])|(?<![A-Z\d])[NS]\s?\d{3,}(?:\.\d+)?[\s,/]*[EW]\s?\d{3,}(?:\.\d+)?/g;

function _dms(d, m, s, dir, maxDeg) {
  const deg = Number(d), min = Number(m), sec = Number(s || 0);
  if (!(min < 60) || !(sec < 60)) return null;
  const v = deg + min / 60 + sec / 3600;
  if (!(v <= maxDeg)) return null;
  return dir === 'S' || dir === 'W' ? -v : v;
}

// 'DDMM' / 'DDMMSS' / 'DDDMM' / 'DDDMMSS' + 小數 → 十進位度；不合理回 null
export function parseCoord(int, frac, dir) {
  const isLat = dir === 'N' || dir === 'S';
  const dLen = isLat ? 2 : 3;
  const f = frac || '';
  const rest = int.length - dLen;
  if (rest !== 2 && rest !== 4) return null;
  const min = int.slice(dLen, dLen + 2);
  return rest === 2
    ? _dms(int.slice(0, dLen), min + f, 0, dir, isLat ? 90 : 180)
    : _dms(int.slice(0, dLen), min, int.slice(dLen + 2) + f, dir, isLat ? 90 : 180);
}

// 依出現順序取出座標；bad 為「像座標但無法解析」的原文
export function tokenizeCoords(text) {
  const re = new RegExp(`${NUM_FIRST}|${LTR_FIRST}|${DMS}`, 'g');
  const tokens = [], bad = [], used = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    let lat, lon;
    if (m[3])       { lat = parseCoord(m[1], m[2], m[3]);  lon = parseCoord(m[4], m[5], m[6]); }
    else if (m[7])  { lat = parseCoord(m[8], m[9], m[7]);  lon = parseCoord(m[11], m[12], m[10]); }
    else            { lat = _dms(m[13], m[14], m[15], m[16], 90); lon = _dms(m[17], m[18], m[19], m[20], 180); }
    const start = m.index, end = re.lastIndex;
    used.push([start, end]);
    if (lat == null || lon == null) { bad.push({ text: m[0].replace(/\s+/g, ' '), start }); continue; }
    tokens.push({ lat, lon, start, end });
  }
  for (const l of text.matchAll(LOOSE)) {
    const s = l.index, e = s + l[0].length;
    if (!used.some(([a, b]) => s < b && e > a)) bad.push({ text: l[0].replace(/\s+/g, ' '), start: s });
  }
  bad.sort((a, b) => a.start - b.start);
  return { tokens, bad };
}

// ── 半徑 ──────────────────────────────────────────────────────────────
const _toNM = (v, u) => Number(v) * (u === 'KM' ? 1 / 1.852 : u === 'M' ? 1 / 1852 : 1);
const DIST = '(\\d+(?:\\.\\d+)?)\\s*(NM|KM|M)';
const R_BEFORE = new RegExp(`(?:${DIST}\\s*-?\\s*RADIUS|RADIUS\\s*(?:OF\\s*)?${DIST})\\s*`
  + `(?:(?:CIRCLE|CENT(?:ER|RE)(?:ED|D)?|AROUND|ABOUT|OF|ON|AT|FM|FROM|THE|PSN|POSITION|POINT|COORDS?|COORDINATES?|ARP|IS)\\b\\s*|[:(\\-]\\s*)*$`);
const R_AFTER = new RegExp(`^[\\s,)]*(?:(?:WI|WITHIN|WITH)\\s+)?(?:A\\s+)?(?:${DIST}\\s*-?\\s*RADIUS|RADIUS\\s*(?:OF\\s*)?${DIST})`
  + `(?!\\s*(?:CENT|OF\\b|ON\\b|FM\\b|FROM\\b|AROUND\\b|\\(?\\d{4}))`);

function _radius(before, after) {
  const m = before.match(R_BEFORE) || after.match(R_AFTER);
  if (!m) return 0;
  const nm = m[1] ? _toNM(m[1], m[2]) : _toNM(m[3], m[4]);
  return nm > 0 && nm <= 500 ? nm : 0;
}

// ── 幾何 ──────────────────────────────────────────────────────────────
const _same = (a, b) => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS;

// 相鄰頂點經度差超過 180 度代表跨換日線，改用連續經度，避免圖形橫貫整張地圖
export function unwrapLons(pts, refLon = null) {
  let prev = refLon;
  return pts.map(([lat, lon]) => {
    let l = lon;
    if (prev != null) { while (l - prev > 180) l -= 360; while (l - prev < -180) l += 360; }
    prev = l;
    return [lat, l];
  });
}

// 以 center 為圓心，從 a 到 b 的短弧（不含端點）
function _minorArc(a, b, center) {
  const R = Math.PI / 180, k = Math.cos(center[0] * R);
  const pol = p => { const y = p[0] - center[0], x = (p[1] - center[1]) * k; return [Math.hypot(x, y), Math.atan2(y, x)]; };
  const [r1, t1] = pol(a), [r2, t2] = pol(b);
  let d = t2 - t1;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  const n = Math.max(2, Math.ceil(Math.abs(d) / (5 * R))), out = [];
  for (let i = 1; i < n; i++) {
    const f = i / n, r = r1 + (r2 - r1) * f, t = t1 + d * f;
    out.push([center[0] + r * Math.sin(t), center[1] + r * Math.cos(t) / k]);
  }
  return out;
}

// 座標之間只有這些內容才算「同一串」
const LINK = /^(?:[\s\-–,.;/>]|\bTO\b|\bTHENCE\b|\bTHEN\b|\bAND\b)*$/;
const NUMBERED = /^[\s\-–,.;/]*(?:\(?[A-Z]?\d{1,2}[.):]\s*)$/;
const AREA_WORDS = /\bAREAS?\b|\bBOUNDED\b|\bZONES?\b|\bAIRSPACE\b|\bWI\b|\bWITHIN\b|\bPOLYGON\b|\bLATERAL\b|\bAIR EXER\b|\bVA (?:CLD|EXTENT)\b|\bOBS VA\b|\bFCST VA\b/;
const OBST_WORDS = /\bCRANES?\b|\bOBST|\bMACHINES?\b|\bMASTS?\b|\bTOWERS?\b|\bPILING\b/;   // 編號清單若是障礙物，就是各自獨立的點
const LINE_WORDS = /EITHER SIDE|CENT(?:ER|RE)\s*LINE|\bLINE\s*:|ALONG (?:THE |A )?(?:LINE|RTE|ROUTE)/;

export function extractShapes(text) {
  const shapes = [], warnings = [];
  let qCircle = null;

  // Q 行只是概略中心與影響半徑，不是範圍頂點；內文沒有座標時才採用
  const body = text.replace(/Q\)[^\n]*(?:\n(?!\s*[A-G]\))[^\n]*)?/g, seg => {
    const m = seg.match(/(\d{4})([NS])\s*(\d{5})([EW])\s*(\d{3})/);
    if (!m) return seg;
    const lat = parseCoord(m[1], '', m[2]), lon = parseCoord(m[3], '', m[4]), nm = Number(m[5]);
    if (lat != null && lon != null && nm > 0 && nm < 999) qCircle = { type: 'circle', center: [lat, lon], radiusNM: nm, approx: true };
    return ' '.repeat(seg.length);
  });

  const { tokens, bad } = tokenizeCoords(body);
  const flat = s => s.replace(/\s+/g, ' ');
  const groups = [], arcs = [];
  let g = null;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i], pt = [t.lat, t.lon];
    const prevEnd = i ? tokens[i - 1].end : 0;
    const gap = body.slice(prevEnd, t.start);
    const before = flat(gap.slice(-260));

    // 「THE LINE CONNECTING A TO B IS THE MINOR ARC WITH A RADIUS OF n NM FM C」只是補充說明
    if (/LINE\s+CONNECTING(?: POINTS?)?\s*$|CONNECTING POINTS?\s*$/.test(before) && tokens[i + 1]) {
      const b = tokens[i + 1], c = tokens[i + 2];
      const tail = c ? flat(body.slice(b.end, c.start)) : '';
      const isArc = c && /ARC/.test(tail) && /RADIUS/.test(tail) && !/MAJOR/.test(tail);
      if (isArc) arcs.push({ a: pt, b: [b.lat, b.lon], c: [c.lat, c.lon] });
      i += isArc ? 2 : 1; g = null; continue;
    }
    // 排除區不是活動區
    if (/\bEXCLUDING\b[^:]*$/.test(before)) { g = null; continue; }

    const nextStart = i + 1 < tokens.length ? tokens[i + 1].start : body.length;
    const nm = _radius(before.trimEnd() + ' ', flat(body.slice(t.end, nextStart)));
    if (nm) { shapes.push({ type: 'circle', center: pt, radiusNM: Math.round(nm * 100) / 100 }); g = null; continue; }

    const linked = g && !bad.some(b => b.start >= prevEnd && b.start < t.start)
      && (LINK.test(gap) || NUMBERED.test(gap));
    if (!linked) {
      g = { pts: [], numbered: NUMBERED.test((before.match(/(?:^|[\s:])\(?[A-Z]?\d{1,2}[.):]\s*$/) || [''])[0]),
            ctx: flat(body.slice(Math.max(prevEnd, t.start - 260), t.start)), end: 0, closed: false };
      groups.push(g);
    } else if (NUMBERED.test(gap)) g.numbered = true;
    g.pts.push(pt); g.end = t.end;

    // 回到起點＝一個範圍結束，後面的座標屬於下一個範圍
    if (g.pts.length >= 4 && _same(g.pts[0], pt)) { g.pts.pop(); g.closed = true; g = null; }
  }

  for (const grp of groups) {
    const pts = grp.pts.filter((p, i) => !i || !_same(p, grp.pts[i - 1]));
    const tail = flat(body.slice(grp.end, grp.end + 60));
    const closed = grp.closed || /^[\s\-,.]*(?:BACK )?TO (?:THE )?(?:POINT OF ORIGIN|ORIGIN|START|BEGINNING|FIRST POINT)/.test(tail);
    // 有座標壞掉時不能把剩下的點連成範圍，形狀會是錯的
    const damaged = bad.length > 0;
    if (!closed && LINE_WORDS.test(grp.ctx) && pts.length >= 2) {
      const w = grp.ctx.match(/(\d+(?:\.\d+)?)\s*(NM|KM|M)\s*(?:ON\s+)?EITHER SIDE/);
      shapes.push({ type: 'line', pts, widthNM: w ? Math.round(_toNM(w[1], w[2]) * 100) / 100 : 0 });
    } else if (pts.length >= 3 && (closed || (!damaged && (!grp.numbered || (AREA_WORDS.test(grp.ctx) && !OBST_WORDS.test(grp.ctx)))))) {
      const ring = [];
      pts.forEach((p, i) => {
        ring.push(p);
        const q = pts[(i + 1) % pts.length];
        const arc = arcs.find(x => (_same(x.a, p) && _same(x.b, q)) || (_same(x.b, p) && _same(x.a, q)));
        if (arc) ring.push(..._minorArc(p, q, arc.c));
      });
      shapes.push({ type: 'polygon', pts: ring, vertices: pts.length });
    } else if (pts.length === 2 && !grp.numbered && !damaged) {
      shapes.push({ type: 'line', pts, widthNM: 0 });
    } else {
      pts.forEach(p => shapes.push({ type: 'point', pts: [p] }));
    }
  }

  // 同一點重複出現只畫一次
  const seen = new Set();
  const out = shapes.filter(s => {
    if (s.type !== 'point') return true;
    const k = s.pts[0].map(v => v.toFixed(6)).join();
    return seen.has(k) ? false : seen.add(k);
  });
  if (!out.length && qCircle) out.push(qCircle);
  if (bad.length) warnings.push(`原文有 ${bad.length} 組座標格式異常，未繪製：${bad.slice(0, 3).map(b => b.text).join('、')}${bad.length > 3 ? '…' : ''}`);
  return { shapes: out, warnings };
}

export function shapeLabel(shapes) {
  const n = t => shapes.filter(s => s.type === t);
  const out = [], poly = n('polygon'), line = n('line'), pt = n('point');
  if (poly.length === 1) out.push(`多邊形・${poly[0].vertices} 頂點`);
  else if (poly.length) out.push(`多邊形 ×${poly.length}`);
  n('circle').slice(0, 3).forEach(c => out.push(`${c.approx ? '概略範圍' : '圓'} ${c.radiusNM}NM`));
  line.slice(0, 2).forEach(l => out.push(l.widthNM ? `走廊中心線・兩側 ${l.widthNM}NM` : '線段'));
  if (pt.length) out.push(`點位 ×${pt.length}`);
  return out.join(' + ');
}

// ── NOTAM 分則 ────────────────────────────────────────────────────────
export function splitNotams(text) {
  // NOTAM IDs: e.g. A1234/26, 1A1278/26, SX0007/26, 1J4898/26
  const re = /(?:^|\n)([A-Z0-9]{1,4}\d{1,5}\/\d{2})\b/g;
  const positions = [];
  let m;
  while ((m = re.exec(text)) !== null) positions.push({ id: m[1].trim(), pos: m.index });
  if (!positions.length) return [{ id: 'NOTAM', text }];
  return positions.map((p, i) => ({
    id: p.id,
    text: text.substring(p.pos, i + 1 < positions.length ? positions[i + 1].pos : text.length).trim(),
  }));
}

// 取本則 NOTAM 的乾淨內文：
// 公告每則前面有「（置中）段名 + 分隔線(----/====)」標題，這標題屬於「下一則」，
// 但區塊切割是「本則編號 → 下一則編號」，導致下一則的標題被吃進本則尾巴。
// 作法：切到本則第一條分隔線為止；若分隔線上一行是（前面隔著空行的）段名標題，一併移除。
export function notamBody(text) {
  const lines = text.split('\n');
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (/^[ \t]*[-=]{5,}[ \t]*$/.test(lines[i])) { cut = i; break; }
  }
  let end = cut;
  if (cut < lines.length && end - 1 >= 0 && lines[end - 1].trim() !== '' &&
      (end - 2 < 0 || lines[end - 2].trim() === '')) {
    end = end - 1;
  }
  return lines.slice(0, end).join('\n').trim();
}
