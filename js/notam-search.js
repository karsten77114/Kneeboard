// NOTAM 搜尋：涵蓋公告內全部 NOTAM，包含沒有座標、地圖上畫不出來的。
import { splitNotams, notamBody } from './notam-parse.js';
import { parseBulletin } from './notam-digest.js';

const flat = s => s.replace(/\s+/g, ' ').trim();

export function buildIndex(raw) {
  const clean = String(raw || '').replace(/<\/?[a-z][^>]*>/gi, '');
  const sections = parseBulletin(clean), used = new Set(), seen = new Map(), out = [];
  for (const b of splitNotams(clean)) {
    if (b.id === 'NOTAM' && !b.text.trim()) continue;
    // 兩種切法都依原文順序，取下一個同編號的段落
    const i = sections.findIndex((s, k) => !used.has(k) && s.id === b.id);
    if (i >= 0) used.add(i);
    const sec = sections[i]?.section || null, text = notamBody(b.text);
    // 機場歸屬：優先用 LIDO 段落，標準 ICAO 格式則取 A) 欄
    const code = sec ? (sec.type === 'airport' ? sec.code : '') : text.match(/\bA\)\s*([A-Z]{4})\b/)?.[1] || '';
    const key = `${b.id}|${code}|${flat(text)}`;   // 不同機場可能有編號與內文都相同的 NOTAM，不可合併
    const area = sec ? flat(`${sec.code || ''} ${sec.iata || ''} ${sec.name || ''}`) : code;
    const dup = seen.get(key);
    if (dup) { if (area && !dup.area.includes(area)) dup.area += ` · ${area}`; continue; }
    const n = { id: b.id, text, area, code };
    seen.set(key, n); out.push(n);
  }
  return out;
}

// 編號可省略 LIDO 前綴、前導零與年份：B5797、5797/26、1B5797/26 都能找到
const refs = s => [...s.toUpperCase().matchAll(/\b([A-Z0-9]{0,3}?[A-Z])0*(\d{1,5})\/(\d{2})\b/g)].map(m => ({ p: m[1], n: m[2], y: m[3] }));

export function searchNotams(index, query) {
  const q = flat(String(query || '').toUpperCase());
  if (q.length < 2) return [];
  const m = q.match(/^([A-Z0-9]{0,3}?[A-Z])? ?(\d{1,5})(?:\/(\d{0,2}))?$/), words = q.split(' ');
  const num = m ? m[2].replace(/^0+/, '') : '', useRef = num && (m[1] || m[2].length > 1);
  const partial = num.length > 1 && num === m[2];   // 補了零或只有一位數時，只找完全相同的編號
  const hits = [];
  for (const n of index) {
    let rank = 0;
    if (useRef) {
      const ok = r => (!m[1] || r.p.endsWith(m[1])) && (!m[3] || r.y.startsWith(m[3]));
      // 自己的編號優先於內文提到的編號
      const own = refs(`${n.id} ${n.area}`).filter(ok), inText = refs(n.text).filter(ok);
      rank = own.some(r => r.n === num) ? 4 : partial && own.some(r => r.n.startsWith(num)) ? 3 : inText.some(r => r.n === num) ? 2 : 0;
    }
    if (!rank) {
      const hay = flat(`${n.id} ${n.area} ${n.text}`).toUpperCase();
      if (words.every(w => hay.includes(w))) rank = 1;
    }
    if (rank) hits.push({ n, rank });
  }
  return hits.sort((a, b) => b.rank - a.rank).map(h => h.n);
}

// 結果列的一行摘要：盡量從符合的字開始
export function snippet(n, query) {
  const t = flat(n.text).replace(n.id, '').trim(), w = String(query).toUpperCase().trim().split(/\s+/)[0];
  const i = t.toUpperCase().indexOf(w);
  return (i > 30 ? '…' + t.slice(i - 20) : t).slice(0, 140);
}
