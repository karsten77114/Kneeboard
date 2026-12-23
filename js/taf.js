// METAR／TAF 解碼：飛行類別、分段狀態、時間軸取樣（純邏輯）
const SM = 1609.344, HOUR = 3600000;
export const CATS = ['VFR', 'MVFR', 'IFR', 'LIFR'];

// FAA 飛行類別。資料不足（沒有能見度也沒有雲）回 null
export function catIndex(s) {
  if (s.vis == null && !s.clouds) return null;
  const c = s.ceil ?? Infinity, v = s.vis ?? Infinity;
  if (c < 500 || v < SM) return 3;
  if (c < 1000 || v < 3 * SM) return 2;
  if (c <= 3000 || v <= 5 * SM) return 1;
  // 缺能見度、缺雲況或雲幕高度不明，都不能判為 VFR
  return s.vis == null || !s.clouds || s.ceilUnk ? null : 0;
}

const WX = /^(?:[-+]|VC)?(?:MI|BC|PR|DR|BL|SH|TS|FZ)?(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)*$/;

// 逐一解讀字組；只有出現的要素才會有欄位（供 BECMG 部分更新）
export function decode(text) {
  const out = {};
  const s = String(text || '').toUpperCase().replace(/=\s*$/, '').replace(/\b(\d+) (\d)\/(\d+)SM\b/g, (_, a, b, c) => `${+a + b / c}SM`);
  const clouds = [];
  let sky = false, wx = null, ceilUnk = false;
  for (const t of s.split(/\s+/)) {
    let m;
    if ((m = t.match(/^(VRB|\d{3})P?(\d{2,3})(?:GP?(\d{2,3}))?(KT|MPS)$/))) {
      const k = m[4] === 'MPS' ? 1.94384 : 1;
      out.wind = { dir: m[1], spd: Math.round(m[2] * k), gust: m[3] ? Math.round(m[3] * k) : null };
    } else if (t === 'CAVOK') { out.vis = 10000; sky = true; wx = wx || []; }
    else if (t === 'NSW') wx = [];
    else if (/^(NSC|NCD|SKC|CLR)$/.test(t)) sky = true;
    else if ((m = t.match(/^(\d{4})(NDV)?$/)) && out.vis == null) out.vis = +m[1] === 9999 ? 10000 : +m[1];
    else if ((m = t.match(/^([MP])?(\d+(?:\.\d+)?)(?:\/(\d+))?SM$/))) out.vis = Math.max(0, (m[3] ? m[2] / m[3] : +m[2]) * SM - (m[1] === 'M' ? 1 : 0));
    else if ((m = t.match(/^(FEW|SCT|BKN|OVC|VV)(\d{3})(CB|TCU)?/))) { sky = true; clouds.push({ cov: m[1], ft: m[2] * 100, cb: m[3] || '', raw: m[0] }); }
    else if (/^(BKN|OVC)\/\/\//.test(t)) { sky = true; if (!clouds.some(c => /BKN|OVC/.test(c.cov))) ceilUnk = true; }   // 雲層由低至高：前面已有雲幕就不受影響
    else if (t.length > 1 && !/^VC$/.test(t) && WX.test(t)) (wx = wx || []).push(t);
    else if ((m = t.match(/^(M?\d{2})\/(M?\d{2})?$/)) && out.temp == null) { const n = x => (x[0] === 'M' ? -x.slice(1) : +x); out.temp = n(m[1]); if (m[2]) out.dew = n(m[2]); }
    else if ((m = t.match(/^([QA])(\d{4})$/))) out.qnh = m[1] === 'Q' ? `Q${m[2]}` : `A${m[2].slice(0, 2)}.${m[2].slice(2)}`;
  }
  if (sky) {
    out.clouds = clouds;
    out.ceilUnk = ceilUnk;
    const c = clouds.filter(x => /BKN|OVC|VV/.test(x.cov)).map(x => x.ft);
    out.ceil = c.length ? Math.min(...c) : null;
  } else if (/\bVV\/\/\/\b|\bVV\/\/\//.test(s)) { out.clouds = []; out.ceil = 0; out.ceilUnk = false; }
  if (wx) out.wx = wx;
  return out;
}

// METAR 本文：去除趨勢預報、備註與跑道視程
export function decodeMetar(raw) {
  const body = String(raw || '').toUpperCase().replace(/\s(?:RMK|TEMPO|BECMG|NOSIG|INTER)\b[\s\S]*$/, '').replace(/^(?:METAR|SPECI)\s+/, '').replace(/^(?:COR\s+)?[A-Z]{4}\s+/, '');
  return decode(body);
}
export function metarCat(raw) {
  const i = raw ? catIndex(decodeMetar(raw)) : null;
  return i === null ? 'UNKN' : CATS[i];
}

// ddHH 或 ddHHMM → 離 ref 最近的時刻（跨月也正確）
function near(ref, dd, hh, mi = 0) {
  const r = new Date(ref);
  let best = null;
  for (const k of [-1, 0, 1]) {
    const base = new Date(Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + k, 1));
    const t = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), dd, hh, mi);
    if (new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), dd)).getUTCMonth() !== base.getUTCMonth()) continue;
    if (best === null || Math.abs(t - ref) < Math.abs(best - ref)) best = t;
  }
  return best;
}

// 回傳 { from, to, segs:[{ type, from, to, text, set }] }；無法解析回 null
export function parseTaf(raw, ref = Date.now()) {
  const s = String(raw || '').toUpperCase().replace(/\s+/g, ' ').replace(/=\s*$/, '').replace(/\sRMK\b.*$/, '').trim();
  const v = s.match(/\b(\d{2})(\d{2})\/(\d{2})(\d{2})\b/);
  if (!v || /\b(NIL|CNL)\b/.test(s)) return null;
  const from = near(ref, +v[1], +v[2]);
  if (from === null) return null;
  const to = near(from + 12 * HOUR, +v[3], +v[4]);
  if (!(to > from) || to - from > 40 * HOUR) return null;
  const body = s.slice(v.index + v[0].length).replace(/\s(?:TX|TN)M?\d{2}\/\d{4}Z\b/g, '');
  const re = /\s(FM\d{6}|BECMG|TEMPO|INTER|PROB\d{2}(?: TEMPO)?)\b/g;
  const marks = [...body.matchAll(re)];
  const segs = [{ type: 'BASE', from, to, text: body.slice(0, marks[0]?.index ?? body.length).trim() }];
  for (let i = 0; i < marks.length; i++) {
    let text = body.slice(marks[i].index + marks[i][0].length, marks[i + 1]?.index ?? body.length).trim();
    const type = marks[i][1];
    if (type.startsWith('FM')) { segs.push({ type: 'FM', from: near(from + 12 * HOUR, +type.slice(2, 4), +type.slice(4, 6), +type.slice(6, 8)), to, text }); continue; }
    const p = text.match(/^(\d{2})(\d{2})\/(\d{2})(\d{2})\b\s*/);
    if (!p) return null;                       // 缺時段：寧可不畫時間軸，也不猜
    text = text.slice(p[0].length);
    segs.push({ type, from: near(from + 12 * HOUR, +p[1], +p[2]), to: near(from + 12 * HOUR, +p[3], +p[4]), text });
  }
  if (segs.some(x => x.from === null || x.to === null)) return null;
  for (const x of segs) x.set = decode(x.text);
  return { from, to, segs };
}

const NONE = { wx: [] };
const uniq = list => list.filter((s, i) => list.findIndex(x => JSON.stringify(x) === JSON.stringify(s)) === i);
// 某一刻的狀態：states = 主要狀態（BECMG 過渡期內前後兩種都可能），over = TEMPO／PROB
export function tafAt(taf, t) {
  let states = [];
  for (const s of taf.segs) {
    if (t < s.from) continue;
    if (s.type === 'BASE' || s.type === 'FM') states = [{ ...NONE, ...s.set }];
    else if (s.type === 'BECMG') {
      const next = states.map(x => ({ ...x, ...s.set }));
      states = t < s.to ? [...states, ...next] : next;
    }
  }
  const over = taf.segs.filter(s => /TEMPO|PROB|INTER/.test(s.type) && t >= s.from && t < s.to)
    .map(s => ({ type: s.type, text: s.text, states: uniq((states.length ? states : [NONE]).map(b => ({ ...b, ...s.set }))) }));
  return { states, over };
}

// 取最差；其餘都是 VFR 但有一項無法判定時，回 null 而不是 VFR
const worst = cats => { const m = Math.max(-1, ...cats.map(c => c ?? -1)); return m <= 0 && cats.includes(null) ? null : m < 0 ? null : m; };
const worstCat = list => worst(list.map(catIndex));

// 時間軸分段：每段 { from, to, cat（主要）, over（TEMPO／PROB 最差，或 null）}
export function tafSlices(taf) {
  const cuts = [...new Set([taf.from, taf.to, ...taf.segs.flatMap(s => [s.from, s.to])])].filter(t => t >= taf.from && t <= taf.to).sort((a, b) => a - b);
  return cuts.slice(0, -1).map((from, i) => {
    const { states, over } = tafAt(taf, from);
    return { from, to: cuts[i + 1], cat: worstCat(states), over: worstCat(over.flatMap(o => o.states)), types: over.map(o => o.type) };
  });
}

// 需要注意的條件（航前注意用，不是公司最低天氣標準）
export function watchItems(s) {
  const out = [];
  if (s.ceilUnk) out.push('雲幕高度不明');
  if (s.ceil != null && s.ceil < 1000) out.push(`雲幕 ${s.ceil} ft`);
  if (s.vis != null && s.vis < 3000) out.push(`能見度 ${visText(s.vis)}`);
  const w = s.wind && Math.max(s.wind.spd, s.wind.gust || 0);
  if (w >= 30) out.push(`風 ${windText(s.wind)}`);
  const wx = (s.wx || []).filter(x => !x.startsWith('VC'));
  if (wx.some(x => /TS/.test(x)) || (s.clouds || []).some(c => c.cb === 'CB')) out.push(wx.find(x => /TS/.test(x)) || 'CB');
  for (const x of wx) if (/FZ|SN|PL|GR|GS|SS|DS|VA|FC|SQ/.test(x) && !/TS/.test(x)) out.push(x);
  return out;
}

// 沒有列出注意項目時的說明；低於 VFR 就不能說沒事
export const quietText = cat => (cat === 0 ? '無需特別注意的天氣' : cat === null ? '資料不足，無法判定' : '雲幕或能見度低於 VFR');

// 時段內最差天氣：{ cat, items:[文字], covered }。covered=false 表示 TAF 未涵蓋整個時段
export function tafWindow(taf, from, to) {
  const covered = from >= taf.from && to <= taf.to;
  const pts = [from, ...taf.segs.flatMap(s => [s.from, s.to]).filter(t => t > from && t < to)].filter(t => t >= taf.from && t < taf.to);
  if (!pts.length) return null;
  const cats = [], items = new Set();
  for (const t of pts) {
    const { states, over } = tafAt(taf, t);
    for (const [s, tag] of [...states.map(s => [s, '']), ...over.flatMap(o => o.states.map(s => [s, o.type]))]) {
      cats.push(catIndex(s));
      for (const i of watchItems(s)) if (!tag || !items.has(i)) items.add(tag ? `${tag} ${i}` : i);
    }
  }
  return { cat: worst(cats), items: [...items].filter(i => !/^(TEMPO|PROB|INTER)/.test(i) || !items.has(i.replace(/^(?:TEMPO|INTER|PROB\d{2}(?: TEMPO)?) /, ''))), covered };
}

export const visText = v => (v == null ? '—' : v >= 9999 ? '10 km+' : v >= 5000 ? `${+(v / 1000).toFixed(1)} km` : `${Math.round(v)} m`);
export const windText = w => (w ? `${w.dir}/${String(w.spd).padStart(2, '0')}${w.gust ? `G${w.gust}` : ''} kt` : '—');
export const ceilText = s => (!s.clouds ? '—' : s.ceilUnk ? '不明' : s.ceil == null ? '無雲幕' : `${s.ceil.toLocaleString()} ft`);
