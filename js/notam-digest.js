// notam-digest.js — 從 LIDO NOTAM 公告整理「停用設施」摘要（純函式，供 fc-briefing.js 與測試共用）
//
// 公告結構：
//   =====            ┐ 角色段落（DEPARTURE AIRPORT / DESTINATION AIRPORT / …）
//   DEPARTURE AIRPORT│
//   =====            ┘
//   RCTP /TPE  TAIPEI…   ← 機場（或 VKN  KUANTAN 之類的導航台、ZSHA SHANGHAI FIR 之類的空域）
//   -----
//   +++++ RUNWAY +++++   ← 分類
//   1A4539/26            ← NOTAM 編號，內文縮排
//
// 原則：只挑「停用／關閉」，保留原文敘述與編號，不改寫內容；判斷不出代碼就明說。

import { parseValidity, parseSchedule, parseSentence, parseTimes, parseClosureTable, judge, RANK } from './notam-time.js';

const HAS_TIME = /\b\d{4}\s*(?:UTC)?\s*(?:-|TO)\s*\d{4}(?!\d)/;

const ROLES = [
  [/^DEPARTURE AIRPORT/, 'dep'], [/^DESTINATION AIRPORT/, 'dest'],
  [/^DESTINATION ALTERNATE/, 'altn'], [/^(?:SUITABLE )?ENROUTE AIRPORT/, 'enr'],
];

const OUT = /U\/S\b|\bUNSERVICEABLE\b|\bUNSERVICEABILITY\b|\bOUT OF SER(?:VICE)?\b|\bCLSD\b|\bCLOSED\b|\bCLOSURE\b|\bCLOSING\b|\bSUSPENDED\b|\bNOT (?:AVBL|AVAILABLE|USABLE|AUTHORI[SZ]ED|AUTH)\b|\bUN(?:AVBL|USABLE|USBL|AVAILABLE)\b|\bINOP(?:ERATIVE)?\b|\bDECOMMISSION(?:ED|ING)?\b|\bWITHDRAWN\b|\bABOLISHED\b|\bDOWNGRADED?\b/;

// 依「最先出現的設施」決定類別；other 用來擋掉不需要列的項目（停止線燈、停機位等）
const FACILITY = [
  ['approach', /\b(?:ILS|LOC|LLZ|LDA|GP|GS|GLS|GBAS|MLS|IAP|IAC|PAPI|VASIS?|PALS|SALS|ALS|MALSR|RTZL|RCLL|REDL|RENL|TDZL?|RVR|SEQUENCED|SFL|(?:APCH|APPROACH)[- ](?:LGT|LIGHT|GUIDANCE)|RWY-THR-ID-LGT|RWY-(?:EDGE|END|CL)-LGT|LIGHTING SYSTEM|LGT SYSTEM|(?:RNP|RNAV|VOR|NDB)[A-Z0-9 ()-]{0,12}APCH|(?:RNP|RNAV|D?VOR(?:\/?DME)?|NDB(?:\/DME)?)(?:[ -][A-Z])? ?RWY ?\d{2}[LCR]?)\b/],
  ['navaid',   /\b(?:D?VOR(?:TAC|\/?DME)?|TACAN|NDB|DME|LOCATOR)\b/],
  ['other',    /\bRWY INCURSION\b|\bSTOP[- ]?BAR|\bACFT STANDS?\b(?! TXL)|\bPRKG BAY\b|\bT(?:AXIING|WY)-(?:GUIDANCE|EDGE|CL)|\bHOLDING POSITION|\bCHECK ?POINTS?\b|\bAIRSPACE\b|\bAPRON\b(?! TXL)|\bSID\b|\bSTAR\b|\bRTE\b|\bAWY\b/],
  ['runway',   /\b(?:RWYS?|RUNWAYS?) ?\d{2}/],
  ['taxiway',  /\bTWYS?\b|\bTXL\b|\bTAXI(?:WAY|LANE)S?\b/],
];

const strip = s => s.replace(/<\/?[a-z][^>]*>/gi, '');
const flat  = s => s.replace(/\s+/g, ' ').trim();

// ── 分段 ──────────────────────────────────────────────────────────────
export function parseBulletin(raw) {
  const lines = strip(String(raw || '')).split(/\r?\n/);
  const out = [];
  let role = '', section = null, cur = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], next = lines[i + 1] || '';
    if (/^={5,}\s*$/.test(line)) {
      cur = null;
      if (/^={5,}\s*$/.test(lines[i + 2] || '')) {
        role = (ROLES.find(([re]) => re.test(next)) || [, 'area'])[1];
        section = null; i += 2;
      }
      continue;
    }
    if (/^-{5,}\s*$/.test(next) && line.trim()) {
      const m = line.match(/^([A-Z0-9]{1,4})\s+(?:\/([A-Z0-9]{3})\s+)?(\S.*)$/);
      section = !m ? { type: 'area', code: '', name: line.trim() }
        : m[2] ? { type: 'airport', code: m[1], iata: m[2], name: m[3].replace(/ - DETAILED INFO| \/SUIT\b/g, '').trim() }
        : { type: /\bFIR\b|\bUIR\b/.test(m[3]) || m[1].length === 4 ? 'fir' : 'navaid', code: m[1], name: m[3].trim() };
      cur = null; i++; continue;
    }
    if (/^\+{5,}/.test(line)) { cur = null; continue; }
    const id = line.match(/^([A-Z0-9]{1,4}\d{1,5}\/\d{2})\b\s*(.*)$/);
    if (id) { cur = { id: id[1], head: id[2], role, section, lines: [] }; out.push(cur); continue; }
    if (cur) cur.lines.push(line);
  }
  return out;
}

// ── 敘述切分 ──────────────────────────────────────────────────────────
const SCHED = /^(?:(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|MON|TUE|WED|THU|FRI|SAT|SUN|DLY|DAILY|SR|SS|AND|EXC|[\d\s,\-:])+)$/;
const ITEM  = /^\s*(?:-|\(?\d{1,2}[.)](?:\d+\.?)*|(?:[IVX]{1,4}|[A-Z])[.)])\s*/;

function _statements(n) {
  const sched = [], st = [];
  let buf = '', inherit = false, rmk = false, wrapped = false;
  const flush = () => { const s = flat(buf); if (s) st.push({ text: s, inherit }); buf = ''; };
  for (const raw of n.lines) {
    const l = raw.trim();
    if (!l || /^[-=_]{4,}$/.test(l)) { flush(); inherit = false; continue; }
    if (/^(?:SX|AX|CO)\d+\/\d{2}\b/.test(l) || /^VALIDITY\b/.test(l) || /^[A-Z]{4}\/[A-Z/ ()]+$/.test(l)) { flush(); continue; }
    if (!st.length && !buf && SCHED.test(l) && /\d{4}/.test(l)) { sched.push(l); continue; }
    if (/^(?:RMK|REMARKS?|REF)\b/.test(l)) { flush(); inherit = false; rmk = true; continue; }
    if (rmk && !ITEM.test(raw) && !OUT.test(l)) continue;
    rmk = false;
    const item = ITEM.test(raw);
    // 時段句之後單獨一行的跑道是下一段標題，不可黏在前一句
    if (/^RWYS? [\d/LCR]+$/.test(l) && HAS_TIME.test(buf)) flush();
    // 前一句已完整（含停用字眼），且這行不是接續語，就是新的一句
    const cont = /^(?:DUE|FOR|AND|BTN|EXC|TO|OF|ON|AT|FM|TIL|UNTIL|WI|IN|WITH|BY|\(|&)/.test(l);
    if (buf && (item || /[.:]$/.test(flat(buf)) || (OUT.test(buf) && !cont && !wrapped))) flush();
    if (st.length && /:$/.test(st[st.length - 1].text) && !buf) inherit = OUT.test(st[st.length - 1].text);
    else if (!item && !buf) inherit = false;
    buf += ' ' + (buf ? l : raw.replace(ITEM, '').trim());
    // 整行寫滿或以介系詞結尾＝自動折行，下一行仍是同一句
    wrapped = l.length >= 56 || /\b(?:TO|FOR|AND|OF|BTN|WI|WITH|BY|THE|DUE|ON|AT|FM|OR)$/.test(l);
  }
  flush();
  return { sched: sched.join(' '), st };
}

const NAV_OOS = /\b(?!THE|AND|ILS|LOC|NAV)[A-Z]{3} (?:VOR(?:TAC|\/DME)?|NDB|DME|TACAN) (?:OUT OF SERVICE|U\/S)\b/;

// 一句話在講哪種設施；不是停用敘述回 null
export function classify(text, inherit = false) {
  const t = text.toUpperCase();
  const o = t.match(OUT);
  if (!o && !inherit) return null;
  // 吊車等障礙物「作業時間依跑道排定關閉時段」：講的是作業時間，不是另一次關閉
  if (/\bOPERATIONAL HOURS REFER\b/.test(t)) return null;
  if (/OTHER THAN CLSD|\bIS IN SER\b(?!.*U\/S)|\bBACK IN SER|RESUMED|\bCNL\b|TOWER CLOSED|CEILOMETER/.test(t) && !/IS U\/S/.test(t)) return null;
  // 最低標準修訂（FOR INOP ALS, INCREASE…、OCA/H 表）不是設施停用
  if (/\bFOR INOP|\bINOP(?:ERATIVE)? (?:ALS|OCA)|\bGP INOP\b|\bOCA\/H\b|\bNOTE TO READ\b|\bINCREASE\b|HELICOPTER VISIBILITY|\bALL CATS\b/.test(t)) return NAV_OOS.test(t) ? 'navaid' : null;
  // 美國程序 NOTAM 常把原因放在句尾：「…, OSI VOR/DME OUT OF SERVICE」
  if (NAV_OOS.test(t)) return 'navaid';
  const first = s => {
    let best = null;
    for (const [kind, re] of FACILITY) {
      const m = s.match(re);
      if (m && (!best || m.index < best.index)) best = { kind, index: m.index };
    }
    return best;
  };
  // 「CLOSURE OF X」「UNSERVICEABILITY OF X」的主詞在後面，其餘在前面
  let f, mid, tail = '';   // tail：從設施字眼開始的後文
  if (o && /^(?:CLOSURE|UNSERVICEABILITY|DECOMMISSIONING)$/.test(o[0]) && /^\s+(?:AND [A-Z ]+ )?OF\b/.test(t.slice(o.index + o[0].length))) {
    const after = t.slice(o.index + o[0].length);
    f = first(after); mid = f ? after.slice(0, f.index + 40).split(/ DUE | FOR /)[0] : ''; tail = f ? mid.slice(f.index) : '';
  } else {
    // 同一句換了主詞時（RWY … WERE COMMISSIONED … FORMER TWY B6 … DECOMMISSIONED）只看最後一段
    let before = o ? t.slice(0, o.index) : t;
    const clause = before.split(/[.;]\s|\bCONSEQUENTLY\b|\bCOMMISSIONED\b/).pop();
    if (first(clause)) before = clause;
    f = first(before); mid = tail = f ? before.slice(f.index) : '';
    if (!f && o && !/:$/.test(t)) { const after = t.slice(o.index); f = first(after); mid = tail = f ? after.slice(f.index) : ''; }
  }
  if (!f || f.kind === 'other') return null;
  // 跑道外的施工區
  if (f.kind === 'runway' && /\bCLOSURE AREA\b/.test(t) && /\b(?:BEYOND|OUTSIDE|ABEAM) (?:THE )?(?:(?:END|THR) OF )?RWY/.test(t)) return null;
  // 「VOR RWY 19R … PROC WITHDRAWN」「VOR-A IAP SUSPENDED」：停用的是進場程序，導航台本身仍可用
  if (f.kind === 'navaid' && /^[^.;,]{0,40}\b(?:PROC|PROCEDURES?|IAP|IAC|APCH|APPROACH(?:ES)?)\b/.test(tail)) return 'approach';
  if (f.kind === 'navaid' && /\bILS\b/.test(t)) return 'approach';         // DME ASSOCIATED WITH ILS
  if (f.kind === 'runway' && /\bFLT PROC\b/.test(t)) return 'approach';
  // 「RWY 25L PAPI U/S」「RWY 26R ALS U/S」「RWY 14 PROC … WITHDRAWN」：主詞是助導航設施或程序，不是跑道
  if (f.kind === 'runway' && (/\b(?:PAPI|VASI|ALS|MALSR|ILS|LOC|GP|GS|IM|MM|OM|RCLL|TDZL?|REIL|RTZL|PROC|PROCEDURES?|APPROACH(?:ES)?|APCH)\b/.test(mid))) return 'approach';
  if ((f.kind === 'runway' || f.kind === 'taxiway') && /\bL(?:GT|IGHTS?)\b|INDICATOR|\bRETILS?\b|\bSIGNS?\b|MARKINGS?\b|-LGT/.test(mid)) return null;
  return f.kind;
}

const NOT_ID = new Set(['NAV','SVC','THE','AND','DUE','FOR','NOT','OUT','OFF','ALL','NEW','VIA','USE','ARE','WAS','HAS','ITS','DME','VOR','NDB','ILS','LOC','RWY','TWY','INT','INTL','AP','AD','AT','IS','IN','ON','OF','TO','BY','OR','WI','US','FM','CH','AS','WILL','PART','FREQ','KHZ','MHZ','CL','GP','NO','BE','UFN','UTC','IAP','ID']);
const TYPE = '(?:D?VOR\\s*\\/?\\s*DME|D?VORTAC|D?VOR\\/TACAN|D?VOR|TACAN|NDB|LOCATOR|DME)';
export function navaidIdent(text) {
  const t = text.toUpperCase();
  const tries = [
    new RegExp(`\\b([A-Z]{3}) ${TYPE} (?:OUT OF SERVICE|U\\/S)`),    // CNX VORTAC OUT OF SERVICE
    new RegExp(`${TYPE}[^()]{0,14}\\(([A-Z]{2,3})\\)`),            // VORTAC(PSN)、VOR/DME (YME)
    new RegExp(`\\b([A-Z]{2,3})\\/[A-Z]+ ${TYPE}\\b`),             // PSN/BUSAN VORTAC
    new RegExp(`${TYPE}\\s+['"]?([A-Z]{2,3})['"]?(?=\\/|\\s|$|[.,(])`),// DVOR/TACAN VKN、NDB CE
    new RegExp(`(?:^|\\bOF |\\bTHE )([A-Z]{2,3}) ${TYPE}\\b`),     // SAC VOR/DME
  ];
  for (const re of tries) {
    const m = t.match(re);
    if (m && !NOT_ID.has(m[1])) return m[1];
  }
  return '';
}
const navaidType = t => (t.toUpperCase().match(new RegExp(TYPE)) || [''])[0].replace(/\s+/g, '').replace(/^D(?=VOR)/, '').replace('VORDME', 'VOR/DME');

// ── 時間 ──────────────────────────────────────────────────────────────
const MON = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const _t = s => /^\d{10}$/.test(s) ? `${s.slice(4, 6)}${MON[+s.slice(2, 4) - 1] || '???'} ${s.slice(6)}Z` : s;
function _when(n, sched) {
  const parts = [];
  const v = n.head.match(/VALID:\s*(\w+)\s*-\s*(\w+)/);
  if (v) parts.push(`${_t(v[1])}–${_t(v[2])}`);
  const y = n.lines.find(l => /^\s*VALIDITY\b/.test(l));
  if (y) parts.push(flat(y.replace(/^\s*VALIDITY\s*:?/, '')));
  if (sched) parts.push(`${sched} UTC`);
  return parts.join(' · ');
}

// 「RWY 02L/20R ⏎ A. BTN 1730-2130UTC ON EVERY SUN AND WED…」：依跑道標題歸時段
function _closures(st) {
  const out = new Map(); let rwys = [];
  for (const { text } of st) {
    if (/^(?:RWYS?|RUNWAYS?) [\d/LCR]+$/.test(text)) { rwys = _runways(text); continue; }
    if (/^(?:ADDITIONAL|ON DAYS)\b/.test(text)) { rwys = []; continue; }
    // 句中自己寫明跑道時，以句中為準
    const named = HAS_TIME.test(text) ? [] : _runways(text);
    for (const r of named.length && OUT.test(text) && !/\bCLOSURE\b/.test(text) ? named : rwys) {
      const e = out.get(r) || { rules: [], minor: false, unknown: false };
      if (HAS_TIME.test(text)) {
        const rules = parseSentence(text);
        if (/\b\d{1,2}-MINUTE INSPECTION\b/.test(text)) e.minor = true;   // 短暫檢查，不當成整段關閉
        else if (/\b\d{1,2}-MINUTE MAINTENANCE\b/.test(text)) (e.maybe ||= []).push(...parseTimes(text));   // 只在某些日子做：重疊就待確認
        else if (rules) e.rules?.push(...rules);
        else e.unknown = true;
      } else if (OUT.test(text)) e.rules = null;                    // 沒寫時段＝全時
      out.set(r, e);
    }
  }
  return out;
}

// ── 摘要 ──────────────────────────────────────────────────────────────
export function digestNotams(raw) {
  const blocks = parseBulletin(raw);
  const navaids = [], airports = new Map(), seen = new Set();

  for (const n of blocks) {
    const { sched, st } = _statements(n);
    const byKind = {};
    for (const s of st) {
      const kind = classify(s.text, s.inherit);
      if (kind) (byKind[kind] ||= []).push(s.text);
    }
    const full = flat(n.lines.join(' '));
    const base = {
      id: n.id, when: _when(n, sched), sched,
      valid: parseValidity(n.head.match(/VALID:\s*(.+)$/)?.[1] || n.lines.find(l => /^\s*VALIDITY\b/.test(l))?.replace(/^\s*VALIDITY\s*:?/, '')),
      follow: /\bOPERATIONAL HOURS\b/.test(full) ? _runways(full.match(/SCHEDULED CLOSURE OF (RWY \S+?),? /)?.[1] || '')[0] || '' : '',
      permanent: /\bPERM(?:ANENTLY|ANENT)?\b|DECOMMISSIONED|(?<!TEMPO )\bWITHDRAWN\b|ABOLISHED/.test(full),
      raw: n.lines.map(l => l.replace(/^ {1,2}/, '')).join('\n').trim(),
    };

    // 「GAOLAN NDB 'UJ' LIMITED TO USE: 1. U/S WI 2NM OF BEARING…」：停用字眼與設施不在同一句
    if (n.section?.type === 'navaid' && !byKind.navaid && !byKind.approach && st.some(s => OUT.test(s.text) || s.inherit)
        && /\bNDB\b|VOR|TACAN|\bDME\b|LOCATOR/.test(full)) {
      byKind.navaid = [flat(st.map(s => s.text).join(' ')).slice(0, 240)];
    }

    if (byKind.navaid) {
      const text = byKind.navaid[0];
      const ident = byKind.navaid.map(navaidIdent).find(Boolean) || (n.section?.type === 'navaid' ? n.section.code : '');
      const partial = /\bRADIALS?\b|\bBEYOND\b|LIMITED TO USE|\d{3}DEG|\bSECTORS?\b|\bPART(?:LY)?\b/.test(text);
      const entry = { ...base, named: n.section?.type === 'navaid', ident, type: navaidType(text), text, partial,
        place: n.section?.type === 'navaid' ? n.section.name : (full.match(/\b([A-Z]{4})\/[A-Z]/)?.[1] || n.section?.code || '') };
      const key = `${n.id}|${ident}`;
      if (!seen.has(key)) { seen.add(key); navaids.push(entry); }
    }

    if (n.section?.type !== 'airport' || n.role === 'area') continue;
    const k = `${n.role}|${n.section.code}`;
    if (!airports.has(k)) airports.set(k, { role: n.role, icao: n.section.code, iata: n.section.iata, name: n.section.name, runway: [], approach: [], taxiway: [] });
    const ap = airports.get(k);
    for (const kind of ['runway', 'approach', 'taxiway']) {
      if (!byKind[kind] || ap[kind].some(e => e.id === n.id)) continue;
      // 「DETAILS ON THE CLOSURE OF…」這類標題只在沒有其他敘述時才留
      const uniq = [...new Set(byKind[kind].map(t => t.replace(/\.$/, '')))];
      const real = uniq.filter(t => !/^(?:DETAILS\b|REVISED\b|AS A RESULT\b)/.test(t));
      const texts = real.length ? real : uniq;
      // 時段表（如公司公告的桃園跑道關閉時段）切句會失去對照，直接保留原表
      if (/^[ \t]*-{8,}/m.test(base.raw) && kind === 'runway') {
        ap[kind].push({ ...base, text: base.raw.replace(/^[ \t]*(?:-{8,}|CO\d+\/\d{2} COMPANY NOTAM)[ \t]*\n?/gm, ''), table: true, more: 0, closures: parseClosureTable(base.raw, _runways) });
        continue;
      }
      // 跑道分時段關閉：把各跑道標題與時段句一起留下，否則會被看成整段期間都關
      const isTime = t => HAS_TIME.test(t);
      const all = st.map(s => s.text.replace(/\.$/, ''))
        .filter(t => isTime(t) || texts.includes(t) || /^RWY \S+$/.test(t))
        .filter((t, i, a) => t !== a[i - 1]);   // 只去相鄰重複：不同跑道可能有相同時段
      if (kind === 'runway' && all.some(t => isTime(t) && !texts.includes(t))) {
        ap[kind].push({ ...base, text: all.slice(0, 10).join('\n'), timed: true, more: Math.max(0, all.length - 10), closures: _closures(st) });
        continue;
      }
      ap[kind].push({ ...base, text: texts.slice(0, 8).join('\n'), more: Math.max(0, texts.length - 8) });
    }
  }

  // 同一導航台常同時有 NOTAM 與 AIP SUP，合併成一筆
  const merged = [];
  for (const e of navaids) {
    const hit = e.ident && merged.find(x => x.ident === e.ident);
    if (hit) { hit.items.push(e); hit.partial = hit.partial && e.partial; if (e.type.length > hit.type.length) hit.type = e.type; if (e.named) hit.place = e.place; }
    else merged.push({ ident: e.ident, type: e.type, place: e.place, partial: e.partial, items: [e] });
  }
  return { total: blocks.length, navaids: merged, airports: [...airports.values()] };
}

// ── 一眼可讀的短標籤 ──────────────────────────────────────────────────
// 只取 FMS 會用到的跑道與儀器進場；燈光、PAPI、滑行道留在細節。
// 該列卻認不出跑道的不丟掉，計入 more，由畫面提示。
const RWY = '\\d{2}[LCR]?(?:\\/\\d{2}[LCR]?)*';
const RWY_LIST = new RegExp(`\\b(?:RWYS?|RUNWAYS?) ?(${RWY}(?:(?:, ?AND |, ?| AND | & )(?:RWY ?)?${RWY}(?![\\dA-Z]))*)`, 'g');
const isPair = (a, b) => Math.abs(parseInt(a, 10) - parseInt(b, 10)) === 18;
function _runways(text) {
  const out = [];
  for (const m of text.toUpperCase().matchAll(RWY_LIST)) {
    for (const r of m[1].match(new RegExp(RWY, 'g')) || []) {
      const ends = r.split('/');
      // 08L/26R 是同一條跑道；08L/08R/26L/26R 是四個方向，逐一列出
      if (ends.length === 2 && isPair(...ends)) out.push(ends.sort().join('/')); else out.push(...ends);
    }
  }
  return [...new Set(out)];
}
const APP_TYPES = [
  ['LDA', /\bLDA\b/], ['GP', /\b(?:GP|GS|GLIDE ?(?:PATH|SLOPE))\b/],
  ['ILS DME', /\b(?:ILS|LOC|LLZ)\b.*\bDME\b|\bDME\b.*\bILS\b/],
  ['ILS', /\bILS\b/], ['LOC', /\b(?:LOC|LLZ)\b/], ['GLS', /\b(?:GLS|GBAS)\b/],
  ['RNP', /\b(?:RNP|RNAV)\b/], ['VOR', /\bD?VOR\b/], ['NDB', /\bNDB\b/],
];
const LIGHTS = /\b(?:PAPI|VASIS?|ALS|MALSR|PALS|SALS|SEQUENCED|SFL|RCLL|RTZL|REDL|RENL|TDZL?|RVR)\b|LGT|LIGHT/;
// null：不需要一眼看到（燈光、標示台、RVR）；[]：該看但認不出跑道
function _approach(line) {
  const t = line.toUpperCase();
  // 「ILS-LOC,GP,DME FOR RWY 36R U/S」是整套 ILS，不是只有 GP
  const type = /\b(?:LOC|LLZ)\b.*\b(?:GP|GS)\b/.test(t) ? 'ILS' : APP_TYPES.find(([, re]) => re.test(t))?.[0];
  if (type !== 'GP' && /\b(?:IM|MM|OM|INNER MARKER|MIDDLE MARKER|OUTER MARKER)\b/.test(t)) return null;
  if (LIGHTS.test(t) && !type) return null;
  const cat = t.match(/\bCAT[ -]?(III|II|3|2)\b/);
  const both = /\bCAT[ -]?(?:III|3)\b|\bAND III\b|\/III\b/.test(t) && /\bCAT[ -]?(?:II|2)\b/.test(t) && !/DOWNGRADED?/.test(t);
  const label = cat && /DOWNGRADED?|NOT |NA\b|U\/S|SUSPENDED|UNAVBL/.test(t) ? `CAT ${both ? 'II/III' : { 3: 'III', 2: 'II' }[cat[1]] || cat[1]}` : type;
  if (!label) return [];
  let rwys = _runways(t);
  if (!rwys.length) rwys = [...new Set([...t.matchAll(/\b(?:LOC|DME|LDA|ILS) ?(\d{2}[LCR]?)\b/g)].map(m => m[1]))];
  const out = rwys.map(r => `${label} ${r}`);
  // 「ILS RWY23L AND ILS RWY23L(CAT II) ARE NOT AVAILABLE」：一般 ILS 也停用
  if (label !== type && !/DOWNGRADED?/.test(t)) {
    for (const m of t.matchAll(/\bILS (?:[XYZ] )?RWY ?(\d{2}[LCR]?)\b(?! ?\(?CAT)/g)) out.push(`ILS ${m[1]}`);
  }
  return out;
}

// 某則 NOTAM 對某條跑道的停用時段
function _plan(e, rwys, ap) {
  const base = { valid: e.valid, rules: null, minor: false, unknown: false };
  const unknown = { ...base, unknown: true };
  if (!e.closures && /\bWHEN\b/.test(e.text.toUpperCase())) return unknown;                 // 有條件停用
  if (e.follow) {                                                            // 「依 05R/23L 排定關閉時段」
    const src = ap.runway.find(x => x.closures?.has(e.follow));
    return src ? { ...base, ...src.closures.get(e.follow) } : unknown;
  }
  if (e.closures) {
    const hit = rwys.map(r => e.closures.get(r)).find(Boolean);
    return hit ? { ...base, ...hit } : unknown;
  }
  if (e.sched) { const rules = parseSchedule(e.sched); return rules ? { ...base, rules } : unknown; }
  const timed = e.text.split('\n').filter(t => HAS_TIME.test(t) && (!rwys.length || _runways(t).some(r => rwys.includes(r))));
  if (timed.length) {
    const rules = timed.map(parseSentence);
    return rules.every(Boolean) ? { ...base, rules: rules.flat() } : unknown;
  }
  return base;
}

// flight：flightTimes() 的結果；沒有時只能標「待確認」
export function quickTags(ap, flight = null) {
  const collect = (items, pick) => {
    const tags = new Map(); let more = 0;
    for (const e of items) {
      const picked = e.text.split('\n').map(pick).filter(Boolean);
      if (!picked.length) continue;
      const labels = [...new Set(picked.flat())];
      if (!labels.length) more++;
      for (const l of labels) {
        const r = judge(_plan(e, [l.split(' ').pop()], ap), ap.role, flight);
        if (ap.role === 'enr' && r.v === 'direct') r.v = 'near';          // 航路機場不是預定使用，最多算間接
        // 同一設施有多則時，取影響最大的
        if (!tags.has(l) || RANK[r.v] > RANK[tags.get(l).v]) tags.set(l, r);
      }
    }
    return { tags, more };
  };
  const rwy = collect(ap.runway, _runways), app = collect(ap.approach, _approach);
  // 整套 ILS 的影響已涵蓋時，不再重複列它的 GP／DME／CAT
  for (const l of [...app.tags.keys()]) {
    const m = l.match(/^(?:GP|ILS DME|CAT [I/]+) (.+)$/);
    const ils = m && app.tags.get(`ILS ${m[1]}`);
    if (ils && RANK[ils.v] >= RANK[app.tags.get(l).v]) app.tags.delete(l);
  }
  const out = o => ({ tags: [...o.tags].map(([label, r]) => ({ label, ...r })).sort((a, b) => RANK[b.v] - RANK[a.v]), more: o.more });
  return { runway: out(rwy), approach: out(app) };
}

// 導航台：以整段航程判斷，多則取影響最大的
export function navaidImpact(nav, flight = null) {
  return nav.items.map(e => judge(e.sched ? _plan({ ...e, text: '' }, [], null) : { valid: e.valid, rules: null }, 'enr', flight))
    .reduce((a, b) => RANK[b.v] > RANK[a.v] ? b : a);
}
