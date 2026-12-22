// FAA 除冰預防時間（HOT）查表：純邏輯，畫面在 views/hot.js
import DATA from './hot-data.js';

export const HOT_META = { season: '2026-2027', issue: 'Original Issue, 2026-08-11' };
export const FLUIDS = DATA.fluids;
export const ALLOWANCE = DATA.allow;

// 前 9 項順序 = 資料表欄位；frost 另查 Table 1，pl 查冰珠容許時間
export const CONDITIONS = [
  { id: 'fzfg',   label: '凍霧／冰晶',       en: 'FZFG, IC, freezing mist' },
  { id: 'snfzfg', label: '雪混凍霧',         en: 'SN + FZFG' },
  { id: 'snvl',   label: '極小雪',           en: 'Very light SN/SG' },
  { id: 'snl',    label: '小雪',             en: 'Light SN/SG' },
  { id: 'snm',    label: '中雪',             en: 'Moderate SN/SG' },
  { id: 'fzdz',   label: '凍毛毛雨',         en: 'FZDZ' },
  { id: 'fzra',   label: '小凍雨',           en: '-FZRA' },
  { id: 'snra',   label: '中雪混雨',         en: 'Moderate SN + RA' },
  { id: 'csw',    label: '冷浸機翼遇雨',     en: 'Rain on cold-soaked wing' },
  { id: 'frost',  label: '結霜',             en: 'Active frost' },
  { id: 'pl',     label: '冰珠／小冰雹',     en: 'PL, small hail' },
];
const COL = Object.fromEntries(CONDITIONS.slice(0, 9).map((c, i) => [c.id, i]));

export const fluidOf = id => FLUIDS.find(f => String(f.id) === String(id));
export const isTypeI = f => f.id === 'al' || f.id === 'co';

// 溫度帶：由高至低，min 為下限（含），null = 無下限
const bandIndex = (bands, oat) => bands.findIndex(([min]) => min === null || oat >= min);

// 襟翼／縫翼先放出：FAA Appendix A（標準時間 × 76%，少數格採 FAA 公布值）
function cellOf(f, i, dil, j, flaps) {
  const c = f.bands[i][1][dil]?.[j] ?? null;
  if (!flaps || !Array.isArray(c)) return c;
  return DATA.adj[`${f.id},${i},${dil},${j}`] || c.map(m => Math.round(m * 0.76));
}

const none = reason => ({ kind: 'none', reason });

// 回傳 { kind:'time', lo, hi } | { kind:'max', max }（霜、容許時間）| { kind:'none', reason }
export function lookupHot({ fluid, dil = 100, oat, cond, flaps = false }) {
  const f = fluidOf(fluid);
  if (!f || !Number.isFinite(oat)) return none('請輸入外界溫度');
  if (isTypeI(f)) dil = 100;

  if (cond === 'frost') {
    if (isTypeI(f)) return { kind: 'max', max: DATA.frost.typeI[f.id][flaps ? 1 : 0], table: 1 };
    const rows = flaps ? DATA.frost.adj : DATA.frost.std;
    const v = rows[bandIndex(rows, oat)][1][dil];
    if (v === undefined) return none(`此溫度不可使用 ${dilLabel(dil)}`);
    if (v === 'X') return none('此溫度無 HOT');
    return { kind: 'max', max: v, table: 1 };
  }

  const j = COL[cond];
  if (j === undefined) return none('請選擇降水種類');
  const i = bandIndex(f.bands, oat);
  if (i < 0) return none('低於此液體的溫度下限');
  // 表註：凍毛毛雨／小凍雨在 -10 °C 以下、雪混雨／冷浸機翼在 0 °C（含）以下皆無 HOT
  if ((cond === 'fzdz' || cond === 'fzra') && oat < -10) return none('低於 -10 °C 無 HOT');
  if ((cond === 'snra' || cond === 'csw') && oat <= 0) return none('0 °C 以下無 HOT');
  // CAUTION：冷浸機翼不可用 50/50
  if (cond === 'csw' && dil === 50) return none('冷浸機翼不可使用 50/50');
  if (!(dil in f.bands[i][1])) return none(`此溫度不可使用 ${dilLabel(dil)}`);
  const c = cellOf(f, i, dil, j, flaps);
  if (c === null) return none(`此液體沒有 ${dilLabel(dil)} 的 HOT`);
  if (c === 'X') return none('FAA 未提供 HOT');
  return { kind: 'time', lo: c[0], hi: c[1], table: f.table };
}

export const dilLabel = d => (+d === 100 ? '100/0' : +d === 75 ? '75/25' : '50/50');

// 整張表（供對照）：[{ label, min, dil, cells }]
export function fullTable(fluid, flaps = false) {
  const f = fluidOf(fluid);
  return f.bands.flatMap(([min, by], i) => Object.keys(by).map(Number).sort((a, b) => b - a)
    .map(dil => ({ i, dil, label: bandLabel(f.bands, i), cells: by[dil].map((_, j) => cellOf(f, i, dil, j, flaps)) })));
}
export const bandOf = (fluid, oat) => bandIndex(fluidOf(fluid).bands, oat);
function bandLabel(bands, i) {
  const [min] = bands[i], top = i ? bands[i - 1][0] : null;
  return top === null ? `≥ ${min}` : min === null ? `< ${top}` : `< ${top} ～ ${min}`;
}

// 冰珠容許時間（Type IV 100/0；Table 53 驗證過的液體才可用）。不可因檢查而延長。
const PL_BANDS = [[0, false], [-5, true], [-10, true], [-16, true], [-22, true]];
export function lookupAllowance({ fluid, dil = 100, oat, row, flaps = false }) {
  const f = fluidOf(fluid);
  if (!f || !Number.isFinite(oat)) return none('請輸入外界溫度');
  if (!f.kind) return none(isTypeI(f) ? 'Type I 沒有冰珠容許時間' : '請選擇實際使用的 Type IV 品牌');
  if (!f.at) return none('此液體未通過容許時間驗證（Table 53）');
  if (+dil !== 100) return none('容許時間只適用未稀釋（100/0）');
  const i = PL_BANDS.findIndex(([min, incl]) => (incl ? oat >= min : oat > min));
  if (i < 0) return none('低於 -22 °C 無容許時間');
  if (!DATA.allow[f.kind][row]) return none('請選擇冰珠組合');
  const max = flaps ? DATA.allowAdj[f.kind][row]?.[i] : DATA.allow[f.kind][row]?.[1][i];
  return max ? { kind: 'max', max, table: f.kind === 'EG' ? 55 : 56 } : none('FAA 未提供容許時間');
}

// Table 57：以能見度（公尺）、日夜、溫度判定降雪強度 → 0 極小 1 小 2 中 3 大
const VIS_M = [600, 1000, 1400, 1800, 2200, 2600, 3000, 3600, 4400, 5200];
export function snowIntensity(visM, oat, night) {
  if (!Number.isFinite(visM) || !Number.isFinite(oat)) return null;
  // 哩換算公尺會略大於表列值（3/8 SM = 603 m），放寬 0.6% 才不會判成較輕的強度
  const i = VIS_M.findIndex(v => visM <= v * 1.006);
  return DATA.snow[i < 0 ? VIS_M.length : i][(night ? 2 : 0) + (oat > -1 ? 1 : 0)];
}
export const SNOW_NAME = ['極小雪', '小雪', '中雪', '大雪'];

// METAR 電碼 → 容許時間表列號。只接受單一降水組、且電碼與 FAA 表列完全相同；其餘回 null 由飛行員選
const PL_ROW = new Map(DATA.allow.EG.flatMap(([label], i) => label.slice(label.lastIndexOf(')') + 1).match(/-?\b(?=[A-Z]*PL)[A-Z]{2,}\b/g).map(c => [c, i])));
export function allowanceRow(wx) {
  const p = wx.filter(w => !/^(VC.*|BR|HZ|DU|FU)$/.test(w));
  return p.length === 1 ? PL_ROW.get(p[0]) ?? null : null;
}

// 由 METAR 現在天氣推測降水種類。只在能明確對應時給建議，其餘回 cond:null 並說明原因，由飛行員判斷。
export function suggestCondition({ wx = [], oat, visM, night }) {
  const g = wx.map(w => ({ w, light: w.startsWith('-'), heavy: w.startsWith('+'), b: w.replace(/^[-+]|^VC/, '') })).filter(x => !x.w.startsWith('VC'));
  const has = re => g.some(x => re.test(x.b));
  const no = why => ({ cond: null, why });
  if (has(/GR/)) return no('冰雹：無 HOT');
  if (has(/UP/)) return no('METAR 回報降水種類不明，請自行判斷');
  if (has(/PL/)) {
    if (g.some(x => x.heavy)) return no('大冰珠或混合大降水：無容許時間');
    const row = allowanceRow(wx);
    return { cond: 'pl', row, why: row === null ? '冰珠混合其他降水：請自行選擇組合' : '冰珠：改查容許時間' };
  }
  if (has(/GS/)) return no('GS 可能是小冰雹或霰，各國定義不同，請自行判斷');
  const fzra = g.find(x => /FZRA/.test(x.b)), snow = g.some(x => /SN|SG/.test(x.b) && !/^(DR|BL)SN$/.test(x.b));
  if (fzra) {
    if (!fzra.light) return no('中／大凍雨：無 HOT');
    return has(/FZFG/) || snow ? no('凍雨與其他降水混合，請自行判斷') : { cond: 'fzra', why: '-FZRA' };
  }
  if (has(/FZDZ/)) return snow ? no('凍毛毛雨混雪，請自行判斷') : { cond: 'fzdz', why: 'FZDZ' };
  if (snow) {
    const s = snowIntensity(visM, oat, night);
    if (s === null) return no('有降雪但缺能見度，無法判定強度');
    const why = `能見度 ${visM >= 9999 ? '10 km 以上' : `${Math.round(visM)} m`} → ${SNOW_NAME[s]}（Table 57）`;
    if (s === 3) return no(`${why}：無 HOT`);
    if (has(/FZFG/)) return { cond: 'snfzfg', why: `雪混凍霧；${why}`, s };
    if (has(/RA|DZ/)) return s === 2 ? { cond: 'snra', why: `雪混雨；${why}`, s } : { cond: 'fzra', why: `雪混雨、${SNOW_NAME[s]} → 依表註使用小凍雨欄`, s };
    return { cond: ['snvl', 'snl', 'snm'][s], why, s };
  }
  if (has(/FZFG|IC/)) return { cond: 'fzfg', why: has(/IC/) ? 'IC' : 'FZFG' };
  if (oat <= 0 && has(/FG|BR/)) return { cond: 'fzfg', why: '0 °C 以下有霧／靄，可能為 freezing mist' };
  if (oat <= 0 && has(/RA|DZ/)) return no('0 °C 以下回報液態降水，請自行判斷');
  return no('METAR 沒有需要除冰的降水；結霜或冷浸機翼請自行選擇');
}

// 計時期間條件變差就縮短期限，之後好轉也不恢復；無 HOT 則作廢。回傳新紀錄，無變化回原物件
export function tighten(run, r) {
  if (run.void) return run;
  if (r.kind === 'none') return /無 HOT|無容許時間|未提供/.test(r.reason) ? { ...run, void: true } : run;
  const lo = Math.min(r.lo ?? r.max, run.lo ?? Infinity), hi = Math.min(r.hi ?? r.max, run.hi ?? Infinity);
  return lo === run.lo && hi === run.hi ? run : { ...run, lo, hi };
}

export const hm = m => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
