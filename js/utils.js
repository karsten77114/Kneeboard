// Shared utility functions

// 應用程式版本號（升版時同步更新 sw.js 的 CACHE）
export const APP_VERSION = 'v84';

// IATA → ICAO mapping (covers Star Lux network + common alternates)
const _IATA2ICAO = {
  // Taiwan
  TPE:'RCTP', TSA:'RCSS', KHH:'RCKH', RMQ:'RCMQ', TNN:'RCNN',
  MZG:'RCQC', HUN:'RCYU', TXG:'RCMQ', KNH:'RCDI', TTT:'RCFN',
  // Japan
  NRT:'RJAA', HND:'RJTT', KIX:'RJBB', ITM:'RJOO', NGO:'RJGG',
  FUK:'RJFF', OKA:'ROAH', CTS:'RJCC', SDJ:'RJSS', KMJ:'RJFT',
  HIJ:'RJOA', OIT:'RJFO', KOJ:'RJFK', MYJ:'RJOM', TAK:'RJOT',
  AOJ:'RJSA', AXT:'RJSK', KKJ:'RJFR', SHM:'RJBD',
  // Korea
  ICN:'RKSI', GMP:'RKSS', PUS:'RKPK', CJU:'RKPC',
  // SE Asia
  BKK:'VTBS', DMK:'VTBD', KUL:'WMKK', SIN:'WSSS', SGN:'VVTS',
  HAN:'VVNB', HKG:'VHHH', MNL:'RPLL', CEB:'RPVM', DPS:'WADD',
  CGK:'WIII', SUB:'WARR', MES:'WIMM',
  // Vietnam
  DAD:'VVDN', CXR:'VVCR', PQC:'VVPQ', VCA:'VVCT', HPH:'VVCI', VDO:'VVVD',
  // Philippines / Indonesia
  ILO:'RPVI', KLO:'RPVK', MNL:'RPLL', BXU:'RPME', GEN:'RPMR',
  // SE Asia additional
  PEN:'WMKP', LGK:'WMKL', BKI:'WBKK', KCH:'WBGG', MYY:'WBGR',
  // China / HK / Macau
  PEK:'ZBAA', PKX:'ZBAD', PVG:'ZSPD', SHA:'ZSSS', CAN:'ZGGG',
  CTU:'ZUUU', HKG:'VHHH', MFM:'VMMC',
  // US / Pacific
  LAX:'KLAX', SFO:'KSFO', JFK:'KJFK', SEA:'KSEA', ORD:'KORD',
  ONT:'KONT', SNA:'KSNA', SAN:'KSAN', LAS:'KLAS', DEN:'KDEN',
  HNL:'PHNL', OGG:'PHOG', KOA:'PHKO', LIH:'PHLI', ITO:'PHTO',
  GUM:'PGUM', SPN:'PGSN',
  // Middle East / Europe (occasional)
  DXB:'OMDB', DOH:'OTHH', AUH:'OMAA',
};

export function toICAO(code) {
  if (!code) return code;
  const u = String(code).trim().toUpperCase().split('/')[0];
  if (/^[A-Z]{4}$/.test(u)) return u;
  return _IATA2ICAO[u] || u;
}

const _ICAO2IATA = Object.fromEntries(Object.entries(_IATA2ICAO).map(([k, v]) => [v, k]));

export function toIATA(code) {
  if (!code) return code;
  const u = String(code).trim().toUpperCase().split('/')[0];
  if (/^[A-Z]{3}$/.test(u)) return u;  // already IATA
  return _ICAO2IATA[u] || u;
}

// 油量 kg → 公噸，無條件進位到 0.1（FMS 只能輸入 t，寧可多不可少）
export const fuelTon = kg => (Math.ceil(Math.round(kg) / 100) / 10).toFixed(1);

export function todayStr() {
  return new Date().toISOString().slice(0, 10); // UTC date
}

// 起飛地「當地」出發日 YYYY-MM-DD。航班的 date / std 是 UTC，登機門與亂流查詢要用當地日期。
// 接受 store.flight（std / stdLocal）或 briefing（times.std / times.stdLocal）。
export function localDepDate(f) {
  const ds = String(f?.date || '').replace(/-/g, '');
  if (!/^\d{8}$/.test(ds)) return '';
  const mins = v => {
    const m = String(v || '').match(/^(\d{2}):?(\d{2})/);
    return m ? +m[1] * 60 + +m[2] : null;
  };
  const utc   = mins(f.std ?? f.times?.std);
  const local = mins(f.stdLocal ?? f.times?.stdLocal);
  let shift = 0;
  if (utc !== null && local !== null) {
    let offset = (local - utc + 1440) % 1440;   // 時區差（分）
    if (offset >= 840) offset -= 1440;          // UTC+14 以上視為西半球（UTC-10 起）
    shift = Math.floor((utc + offset) / 1440);  // -1 / 0 / +1 天
  }
  const d = new Date(Date.UTC(+ds.slice(0, 4), +ds.slice(4, 6) - 1, +ds.slice(6, 8) + shift));
  return d.toISOString().slice(0, 10);
}

// 機號統一格式：B58201 → B-58201。store.elbData.reg 一律是這個格式，比對前要先轉換。
export function normalizeReg(raw) {
  return String(raw || '').trim().toUpperCase().replace(/^(B)(\d{5})$/, '$1-$2');
}

// 是否需要（重新）載入該機號的 ELB。render 觸發時 retryError 必須為 false：
// 失敗也會 emit 重繪，若 render 又自動重查就成了無限迴圈。
export function shouldLoadElb(elb, reg, retryError = false) {
  if (!reg) return false;
  if (!elb || elb.reg !== reg) return true;
  return !!(retryError && elb.error && !elb.loading);
}

// METAR 觀測時間（ddHHMMZ）→ epoch ms；無法解析回 null。
// METAR 不含年月，以「取得時間」推定，不可用現在時間，否則上個月同日的快取會被當成今天。
export function metarObsTime(metar, fetchedAt) {
  const now = fetchedAt || Date.now();
  const m = String(metar || '').match(/\b(\d{2})(\d{2})(\d{2})Z\b/);
  if (!m || +m[1] < 1 || +m[1] > 31 || +m[2] > 23 || +m[3] > 59) return null;
  const n = new Date(now);
  for (let back = 0; back < 3; back++) {
    const d = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - back, +m[1], +m[2], +m[3]));
    // 日期需存在於該月，且不可在未來（容許 1 小時時鐘誤差）
    if (d.getUTCDate() === +m[1] && d.getTime() <= now + 3600000) return d.getTime();
  }
  return null;
}

// 分鐘數 → 「12m」「3h 5m」「1d 4h」
export function ageLabel(mins) {
  const m = Math.max(0, Math.floor(mins));
  if (m < 60)   return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

// ELB 資料的可信度提醒：離線快取、讀取不完整。回傳純文字陣列（空 = 即時且完整）。
export function elbWarnings(elb, now = Date.now()) {
  if (!elb || elb.loading || elb.error) return [];
  const out = [];
  if (elb._source === 'cache' && elb._fetchedAt) {
    const t = new Date(elb._fetchedAt).toISOString();
    out.push(`離線快取 · ${t.slice(5, 10).replace('-', '/')} ${t.slice(11, 16)}Z 取得（${ageLabel((now - elb._fetchedAt) / 60000)} 前），請以 ELB 為準`);
  }
  if (elb.missingMel) out.push(`有 ${elb.missingMel} 項故障讀取失敗，清單不完整，請重新查詢`);
  if (elb.missingNtc) out.push(`有 ${elb.missingNtc} 則 Notice to Crew 讀取失敗，請重新查詢`);
  if ([...(elb.mel || []), ...(elb.open || [])].some(m => m._incomplete)) out.push('部分故障的分類或到期日讀取失敗，請重新查詢');
  return out;
}

export function elbWarningHtml(elb) {
  return elbWarnings(elb).map(t =>
    `<div class="elb-warn" style="font-size:12px;font-weight:700;color:#f59e0b;background:rgba(245,158,11,.12);border-radius:8px;padding:6px 10px;margin-bottom:8px">⚠ ${t}</div>`
  ).join('');
}

export function fuelStr(kg) {
  if (kg === null || kg === undefined || kg === '') return '—';
  return Math.round(kg).toLocaleString() + ' kg';
}

export function formatDateDisplay(yyyymmdd) {
  if (!yyyymmdd || yyyymmdd.length < 8) return yyyymmdd || '';
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  const y = yyyymmdd.slice(0,4), m = parseInt(yyyymmdd.slice(4,6))-1, d = yyyymmdd.slice(6,8);
  return `${d}${months[m]}${y}`;
}

// 資料更新時重畫 container；指定的欄位正在輸入時先不重畫（換掉欄位會讓手機鍵盤收起），離開後再補。
// 手指按著、或剛離開欄位的 300 ms 內也先不重畫，讓旁邊的「查詢」按鈕先收到點擊。回傳取消函式
export function liveRender(store, container, render, inputId) {
  let pending = false, timer = 0, down = false;
  const run = () => {
    if (down || timer || document.activeElement?.id === inputId) { pending = true; return; }
    pending = false;
    render(container);
  };
  const settle = () => { clearTimeout(timer); timer = setTimeout(() => { timer = 0; if (pending) run(); }, 300); };
  const onDown = () => { down = true; };
  const onUp = () => { if (down) { down = false; settle(); } };
  const off = store.subscribe(run);
  container.addEventListener('focusout', settle);
  container.addEventListener('pointerdown', onDown);
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onUp);
  return () => {
    off(); clearTimeout(timer);
    container.removeEventListener('focusout', settle);
    container.removeEventListener('pointerdown', onDown);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onUp);
  };
}

export function showToast(msg, isError = false) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = document.createElement('div');
  t.className = `toast${isError ? ' error' : ''}`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2800);
}

export function weightPct(pln, lim) {
  if (!pln || !lim) return 0;
  return Math.min(100, Math.round(pln / lim * 100));
}

export function weightClass(pct) {
  return pct >= 97 ? 'over' : pct >= 92 ? 'warn' : 'safe';
}

export function weightColor(pct) {
  return pct >= 97 ? 'var(--red)' : pct >= 92 ? 'var(--yellow)' : 'var(--green)';
}

// ── METAR → Weather Widget ────────────────────────────────────────
// Parses a raw METAR string into { temp, condition, emoji }
// No network requests — reads data already in store.wxData[ICAO].metar
export function parseMetarForWidget(metarStr) {
  if (!metarStr || typeof metarStr !== 'string') return null;

  // ── Temperature ─────────────────────────────────────────────────
  // Format: 26/21 or M01/M05 (M = minus)
  const tempM = metarStr.match(/\b(M?\d{2})\/(M?\d{2})\b/);
  if (!tempM) return null;
  const temp = parseInt(tempM[1].replace('M', '-'), 10);

  // ── Weather Phenomena (highest-priority first) ───────────────────
  let condition = null;
  let emoji = null;

  if (/\bTS/.test(metarStr)) {
    condition = 'Thunderstorm'; emoji = '⛈️';
  } else if (/\bFZFG\b/.test(metarStr)) {
    condition = 'Freezing fog'; emoji = '🌫️';
  } else if (/\bFZ(RA|DZ)\b/.test(metarStr)) {
    condition = 'Freezing rain'; emoji = '🌨️';
  } else if (/\+RA\b|\+SHRA\b/.test(metarStr)) {
    condition = 'Heavy rain'; emoji = '🌧️';
  } else if (/\bSHRA\b|\bRA\b/.test(metarStr)) {
    condition = 'Rain'; emoji = '🌧️';
  } else if (/-RA\b|-DZ\b|\bDZ\b/.test(metarStr)) {
    condition = 'Light rain'; emoji = '🌦️';
  } else if (/\+SN\b/.test(metarStr)) {
    condition = 'Heavy snow'; emoji = '❄️';
  } else if (/\bSN\b|\bSHSN\b/.test(metarStr)) {
    condition = 'Snow'; emoji = '🌨️';
  } else if (/-SN\b/.test(metarStr)) {
    condition = 'Light snow'; emoji = '🌨️';
  } else if (/\bFG\b/.test(metarStr)) {
    condition = 'Fog'; emoji = '🌫️';
  } else if (/\bBR\b/.test(metarStr)) {
    condition = 'Mist'; emoji = '🌫️';
  } else if (/\bHZ\b/.test(metarStr)) {
    condition = 'Haze'; emoji = '🌫️';
  } else if (/\bFU\b/.test(metarStr)) {
    condition = 'Smoke'; emoji = '🌫️';
  } else if (/\bSS\b|\bDS\b/.test(metarStr)) {
    condition = 'Dust storm'; emoji = '💨';
  }

  // ── Sky Condition (fallback if no wx phenomena) ──────────────────
  if (!condition) {
    if (/\bCAVOK\b/.test(metarStr) || /\bNSC\b|\bNCD\b|\bSKC\b|\bCLR\b/.test(metarStr)) {
      condition = 'Clear'; emoji = '☀️';
    } else if (/\bOVC/.test(metarStr)) {
      condition = 'Overcast'; emoji = '☁️';
    } else if (/\bBKN/.test(metarStr)) {
      condition = 'Mostly cloudy'; emoji = '🌥️';
    } else if (/\bSCT/.test(metarStr)) {
      condition = 'Partly cloudy'; emoji = '⛅';
    } else if (/\bFEW/.test(metarStr)) {
      condition = 'Mostly clear'; emoji = '🌤️';
    } else {
      condition = 'Clear'; emoji = '☀️';
    }
  }

  return { temp, condition, emoji };
}

// D-ATIS 收到時間：「12/20 1843Z・56 小時前」。ATIS 通常每小時更新，超過 90 分鐘視為過舊。
export function atisAge(receivedAt, now = Date.now()) {
  const t = Date.parse(receivedAt || '');
  if (Number.isNaN(t)) return { text: '收到時間不明', old: true };
  const min = Math.max(0, Math.round((now - t) / 60000)), iso = new Date(t).toISOString();
  const ago = min < 1 ? '剛剛' : min < 90 ? `${min} 分鐘前` : `${Math.round(min / 60)} 小時前`;
  return { text: `${iso.slice(5, 7)}/${iso.slice(8, 10)} ${iso.slice(11, 13)}${iso.slice(14, 16)}Z・${ago}`, old: min >= 90 };
}

// 主備降：簡報欄位優先，沒有就用 OFP 的第一條備降航路
export function mainAltn(b) {
  return toICAO(b?.ofp?.altnApt || b?.ofp?.altn || b?.altn || b?.alternate || b?.altnRoutes?.[0]?.icao || '') || '';
}

// OFP 的目的地備降，主備降在前：[{ icao, role:'ALTN'|'ALT2'…, dist, fl, min, fuel, route, points }]
export function altnList(b) {
  const main = mainAltn(b), all = (b?.altnRoutes || []).map(a => ({ ...a, icao: toICAO(a.icao) }));
  const first = all.find(a => a.icao === main) || (main ? { icao: main, fuel: b?.ofp?.altnFuel, route: '', points: [] } : null);
  return [...(first ? [first] : []), ...all.filter(a => a.icao !== main).slice(0, 3)].map((a, i) => ({ ...a, role: i ? `ALT${i + 1}` : 'ALTN' }));
}

export const hhmm = min => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;

// 油量加減：對齊到 100 的倍數，不低於 0（250 按加 → 300，按減 → 200）
export const stepFuel = (kg, dir, unit = 100) => Math.max(0, dir > 0 ? (Math.floor(kg / unit) + 1) * unit : (Math.ceil(kg / unit) - 1) * unit);
