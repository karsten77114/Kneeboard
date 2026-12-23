// D-ATIS：抓取、判斷 ARR/DEP 是否為同一份廣播。
// atis.guru 只在有飛機以 ACARS 索取時更新，ARR、DEP 兩格各自停在最後一次收到的內容，
// 所以只發一份 ATIS 的機場會出現一新一舊兩筆，舊的可能是好幾天前。
const decode = s => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/<[^>]*>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/\r/g, '').replace(/\t/g, '  ').trim();

const kindOf = title => (/^arr/i.test(title) ? 'arr' : /^dep/i.test(title) ? 'dep' : 'both');

export function parseAtisGuru(html) {
  const card = /class="card-title"[^>]*>([^<]*)<\/h5>\s*(?:<h6[^>]*>([^<]*)<\/h6>\s*)?<div[^>]*class="(?:[^"]* )?atis(?: [^"]*)?"[^>]*>([\s\S]*?)<\/div>/gi;
  const byKind = new Map();   // 頁面分段輸出時同一張卡會重複出現，以最後一張為準
  let found = 0;
  for (const [, title, when, text] of html.matchAll(card)) {
    found++;
    if (/^\s*(?:metar|speci|taf)\s*$/i.test(title)) continue;
    const t = (when || '').match(/(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/);
    byKind.set(kindOf(title.trim()), { kind: kindOf(title.trim()), text: decode(text), receivedAt: t ? `${t[1]}T${t[2]}:00Z` : null });
  }
  // 有任何一張卡沒解析到、或根本不是機場頁，都要報錯，不可當成「無資料」
  const total = (html.match(/class="(?:[^"]* )?atis(?: [^"]*)?"/gi) || []).length;
  if (found < total || !/D-ATIS for/i.test(html)) throw new Error('來源網頁異常或格式已變更');
  return [...byKind.values()];
}

export function parseAtisInfo(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(x => x?.datis).map(x => ({
    kind: x.type === 'arr' || x.type === 'dep' ? x.type : 'both',
    text: String(x.datis).trim(),
    receivedAt: Number.isNaN(Date.parse(x.updatedAt)) ? null : new Date(x.updatedAt).toISOString(),
  }));
}

// 去掉「RCTP ARR ATIS U 0230Z」標頭
const body = text => text.replace(/\s+/g, ' ').trim().replace(/^[A-Z]{4} (?:ARR|DEP) ATIS [A-Z] (?:\d{4}Z ?)?/, '');
const HAS_APPROACH = /\((?:APCH)\)|\bLDG RWY|\b(?:ILS\w?|I-L-S|LOC|VOR|RNP|RNAV|VISUAL|INST)\b.{0,30}\b(?:APCHS?|APPROACH(?:ES)?)\b/;
const HAS_DEPARTURE = /\bARR\/DEP\b|\bDEP(?:G|ARTING|ARTURES?)?\b.{0,20}\b(?:RWYS?|RYS?|RUNWAYS?)\b/;
const DEP_ONLY = /\bSIDS?\b|\bINITIAL (?:CLIMB|CMB)\b/;
const PLAIN_NAME = /^[A-Z]{4} ATIS [A-Z]\b/;

// 兩筆都同時涵蓋進場與離場，才視為同一份；判斷不出來就保留兩筆
export function isShared(arrText, depText) {
  const arr = body(arrText), dep = body(depText);
  if (!HAS_APPROACH.test(dep)) return false;
  // 離場獨有的資訊，或同一發布時間卻是不同代號：是兩份不同的廣播
  if (DEP_ONLY.test(dep) && !DEP_ONLY.test(arr)) return false;
  const [a, d] = [arrText, depText].map(t => t.match(/ATIS ([A-Z])\s+(\d{4})Z/));
  if (a && d && a[2] === d[2] && a[1] !== d[1]) return false;
  return HAS_DEPARTURE.test(arr) || (PLAIN_NAME.test(arr) && PLAIN_NAME.test(dep));
}

const TITLE = { arr: 'Arrival ATIS', dep: 'Departure ATIS', both: 'ATIS（ARR/DEP 共用）' };

const titled = e => ({ title: TITLE[e.kind], ...e });

export function buildSections(entries) {
  const arr = entries.find(e => e.kind === 'arr'), dep = entries.find(e => e.kind === 'dep');
  // 沒有時間就無法判斷哪一筆較新，不合併
  if (!arr?.receivedAt || !dep?.receivedAt || !isShared(arr.text, dep.text)) return entries.map(titled);
  const [latest, older] = Date.parse(arr.receivedAt) >= Date.parse(dep.receivedAt) ? [arr, dep] : [dep, arr];
  const main = titled({ ...latest, kind: 'both' });
  return body(latest.text) === body(older.text) ? [main] : [main, { ...titled(older), older: true }];
}

const US = /^(?:K[A-Z]{3}|P[AGH][A-Z]{2}|TJ[A-Z]{2})$/;

export async function fetchAtisSections(icao) {
  if (US.test(icao)) {
    // 直接標明合併或分開；失敗或查無資料時退回 atis.guru
    try {
      const r = await fetch(`https://atis.info/api/${icao}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
      const entries = r.ok ? parseAtisInfo(await r.json()) : [];
      if (entries.length) return entries.map(titled);   // 來源已標明，不再推測
    } catch { /* 改用 atis.guru */ }
  }
  const r = await fetch(`https://atis.guru/atis/${icao}`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible)', Accept: 'text/html,*/*' }, signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`atis.guru HTTP ${r.status}`);
  return buildSections(parseAtisGuru(await r.text()));
}
