// 美國 METAR 的 RMK 與美式 TAF 寫法 → 中文。依 FMH-1 第 12 章；認不得的字組原樣列為「未解讀」，不猜
import { decodeWx } from './wx-codes.js';

export const isUS = icao => /^(?:K[A-Z0-9]{3}|P[AFGHKMOPTW][A-Z0-9]{2}|T[IJ][A-Z0-9]{2})$/.test(icao || '');

const D = '(?:NE|NW|SE|SW|N|S|E|W)', DIR = `${D}(?:-${D})*`;
const LOC = `(?:OHD|VC|DSNT|ALQD?S|${DIR})(?: (?:AND |TO )?(?:OHD|VC|DSNT|ALQD?S|${DIR})(?![A-Z0-9]))*`;
const MOVE = `(?: MOV(?:G|D|ING)? (?:LTL|${DIR}))?`;
const FRAC = '(?:\\d+ \\d/\\d+|\\d+/\\d+|\\d+)';
const WXC = '(?:[-+]?(?:MI|BC|PR|DR|BL|SH|TS|FZ|DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)+)';

const place = s => s.replace(/ (?:AND|TO) /g, '、').replace(/([NSEW]) (?=[NSEW])/g, '$1、').replace(/\bOHD\b/g, '機場上空').replace(/\bVC\b/g, '機場附近').replace(/\bDSNT\b/g, '遠處').replace(/\bALQD?S\b/g, '各方向');
const moving = s => { const m = (s || '').match(/MOV(?:G|D|ING)? (\S+)/); return m ? (m[1] === 'LTL' ? '，移動緩慢' : `，往 ${m[1]} 移動`) : ''; };
const temp = s => `${s[0] === '1' && +s.slice(1) ? '−' : ''}${(+s.slice(1) / 10).toFixed(1)}°C`;
const inch = (s, div = 100) => `${+(s / div).toFixed(2)} 吋（約 ${+(s / div * 25.4).toFixed(1)} mm）`;
const RATE = { FRQ: '頻繁', OCNL: '偶爾', CONS: '持續' };
const LTG = { IC: '雲中', CC: '雲間', CG: '雲對地', CA: '雲對空' };
const CLD = { CB: '積雨雲', TCU: '塔狀積雲', CBMAM: '帶乳狀雲的積雨雲', ACC: '堡狀高積雲', ACSL: '莢狀高積雲（山岳波）', SCSL: '莢狀層積雲（山岳波）', CCSL: '莢狀卷積雲（山岳波）', CU: '積雲' };
const NOT = { TSNO: '雷暴偵測停用，沒報雷暴不代表沒有', RVRNO: '應報 RVR 但資料缺漏', PWINO: '天氣現象感測器停用', PNO: '雨量計停用', VISNO: '第二處能見度資料缺漏', CHINO: '第二處雲幕資料缺漏', SLPNO: '海平面氣壓缺漏' };

// 只有分鐘代表與觀測同一小時；分鐘比觀測還晚時不合規則，不猜是哪一小時
function clock(t, obs) {
  if (t.length === 4) return `${t}Z`;
  return !obs || +t > obs.m ? `${t} 分（小時未註明）` : `${String(obs.h).padStart(2, '0')}${t}Z`;
}
const times = (s, obs) => [...s.matchAll(/([BE])(\d{4}|\d{2})/g)].map(t => `${clock(t[2], obs)} ${t[1] === 'B' ? '開始' : '停止'}`).join('、');
// 6 小時整點（00／06／12／18Z）報 6 小時量，其餘 3 小時整點報 3 小時量
function span(obs) {
  if (!obs) return '3 或 6 小時';
  const h = (obs.h + (obs.m >= 45 ? 1 : 0)) % 24;
  return h % 6 === 0 ? '6 小時' : h % 3 === 0 ? '3 小時' : '3 或 6 小時';
}

// [格式, 說明(m, ctx), 是否要注意]；依序比對，先長後短
const RULES = [
  [/^A[O0]([12])A?/, m => `自動測站，${m[1] === '2' ? '能' : '不能'}分辨雨和雪`],
  [/^PK WND (\d{3})(\d{2,3})\/(\d{4}|\d{2})/, (m, c) => `最大瞬間風 ${m[1]}/${m[2]} kt（${clock(m[3], c.obs)}）`, 1],
  [/^WSHFT (\d{4}|\d{2})( FROPA)?/, (m, c) => `${clock(m[1], c.obs)} 風向轉變${m[2] ? '，鋒面通過' : ''}`, 1],
  [/^(TWR|SFC) VIS (M?)(FR)/.source.replace('(FR)', `(${FRAC})`), m => `${m[1] === 'TWR' ? '塔台' : '地面'}觀測能見度${m[2] ? '低於' : ''} ${m[3]} SM`, 1],
  [`^VIS (M?${FRAC})V(P?${FRAC})`, m => `能見度在 ${m[1].replace('M', '低於 ')}–${m[2].replace('P', '大於 ')} SM 之間變化`, 1],
  [`^VIS (LWR|HIGHER) (${LOC})`, m => `${place(m[2])} 方向能見度較${m[1] === 'LWR' ? '低' : '高'}`, c => c.m[1] === 'LWR'],
  [`^VIS (${DIR}) (M?${FRAC})`, m => `${m[1]} 方向能見度 ${m[2].replace('M', '低於 ')} SM`, 1],
  [`^VIS (M?${FRAC}) (RWY ?\\d{2}[LRC]?)`, m => `${m[2]} 能見度 ${m[1].replace('M', '低於 ')} SM`, 1],
  [`^((?:(?:FRQ|OCNL|CONS) )?)LTG((?:IC|CC|CG|CA)*)(?: (${LOC}))?`, m => `${RATE[m[1].trim()] || ''}閃電${m[2] ? `（${m[2].match(/../g).map(x => LTG[x]).join('、')}）` : ''}${m[3] ? `：${place(m[3])}` : ''}`, 1],
  [`^(${WXC}[BE]\\d{2}(?:\\d{2})?(?:[BE]?\\d{2}(?:\\d{2})?|${WXC}[BE]\\d{2})*)`, (m, c) => {
    const parts = [...m[1].matchAll(new RegExp(`(${WXC})((?:[BE]\\d{2}(?:\\d{2})?)+)`, 'g'))];
    if (parts.map(p => p[0]).join('') !== m[1]) return null;
    return parts.map(p => `${decodeWx(p[1]) || p[1]} ${times(p[2], c.obs)}`).join('；');
  }, c => /TS|FZ|GR|GS|PL|FC|SQ/.test(c.m[1])],
  [`^TS(?: (${LOC}))?(${MOVE})`, m => (m[1] || m[2] ? `雷暴${m[1] ? `：${place(m[1])}` : ''}${moving(m[2])}` : null), 1],
  [`^(CBMAM|CB|TCU|ACC|ACSL|SCSL|CCSL|CU) (${LOC})(${MOVE})`, m => `${CLD[m[1]]}：${place(m[2])}${moving(m[3])}`, c => c.m[1] !== 'CU' && c.m[1] !== 'ACC'],
  [`^(SH(?:RA|SN)?|VIRGA)(?: (${LOC}))?(${MOVE})(?![A-Z])`, m => `${m[1] === 'VIRGA' ? '雨旛（降水未達地面，下方可能有下爆氣流）' : `${m[1] === 'SHRA' ? '陣雨' : m[1] === 'SHSN' ? '陣雪' : '陣性降水'}`}${m[2] ? `：${place(m[2])}` : ''}${moving(m[3])}`, c => c.m[1] === 'VIRGA'],
  [`^(\\+FC|TORNADO|FUNNEL CLOUD|WATERSPOUT)(?: ((?:[BE](?:\\d{4}|\\d{2}))+))?(?: (\\d+) (${DIR})| (${LOC}))?(${MOVE})`, (m, c) => `${{ TORNADO: '龍捲風', 'FUNNEL CLOUD': '漏斗雲', WATERSPOUT: '水龍捲' }[m[1]] || '龍捲風或水龍捲'}${m[2] ? ` ${times(m[2], c.obs)}` : ''}${m[3] ? `，${m[4]} 方 ${m[3]} SM` : m[5] ? `：${place(m[5])}` : ''}${moving(m[6])}`, 1],
  [`^GR (M?${FRAC})`, m => `冰雹直徑 ${m[1].replace('M', '小於 ')} 吋`, 1],
  [/^CIG (\d{3})V(\d{3})/, m => `雲幕在 ${m[1] * 100}–${m[2] * 100} ft 之間變化`, 1],
  [`^CIG (\\d{3}) ((?:${DIR} )?(?:RNWY|RWY) ?(?:\\d{2}[LRC]?)?|${DIR})`, m => `${m[2].trim()} 處雲幕 ${m[1] * 100} ft`, 1],
  [/^(FEW|SCT|BKN|OVC)(\d{3})? V (FEW|SCT|BKN|OVC)/, m => `${m[2] ? `${m[2] * 100} ft ` : ''}雲量在 ${m[1]} 與 ${m[3]} 之間變化`, c => /BKN|OVC/.test(c.m[1] + c.m[3])],
  [/^PRES([RF])R/, m => `氣壓快速${m[1] === 'R' ? '上升' : '下降'}`, c => c.m[1] === 'F'],
  [/^SNINCR (\d+)\/(\d+)/, m => `積雪快速增加：過去 1 小時增加 ${m[1]} 吋，目前地面積雪共 ${m[2]} 吋`, 1],
  [/^4\/(\d{3})/, m => `地面積雪 ${+m[1]} 吋（約 ${Math.round(m[1] * 2.54)} cm）`, c => +c.m[1] > 0],
  [/^931(\d{3})/, m => `過去 6 小時降雪 ${m[1] === '000' ? '微量' : `${+m[1] / 10} 吋`}`, 1],
  [/^933(\d{3})/, m => `積雪含水量 ${+m[1] / 10} 吋`],
  [/^98(\d{3})/, m => `日照 ${+m[1]} 分鐘`],
  [/^I([136])(\d{3})/, m => `過去 ${m[1]} 小時積冰 ${m[2] === '000' ? '微量' : inch(m[2])}`, 1],
  [/^SLP(\d{3})/, (m, c) => {
    const x = m[1] / 10, q = c.hpa, v = q ? [900 + x, 1000 + x].sort((a, b) => Math.abs(a - q) - Math.abs(b - q))[0] : (+m[1] >= 500 ? 900 : 1000) + x;
    return `海平面氣壓 ${v.toFixed(1)} hPa，不是高度表撥定值`;
  }],
  [/^P(\d{4})/, m => `最近 1 小時降水 ${m[1] === '0000' ? '微量，測不出' : inch(m[1])}`],
  [/^6(\d{4}|\/{4})/, (m, c) => `過去 ${span(c.obs)}降水 ${m[1][0] === '/' ? '無法判定' : m[1] === '0000' ? '微量，測不出' : inch(m[1])}`],
  [/^7(\d{4}|\/{4})/, m => `過去 24 小時降水 ${m[1][0] === '/' ? '無法判定' : m[1] === '0000' ? '微量，測不出' : inch(m[1])}`],
  [/^T([01]\d{3})([01]\d{3})?/, m => `精確溫度 ${temp(m[1])}${m[2] ? `、露點 ${temp(m[2])}` : ''}`],
  [/^4([01]\d{3})([01]\d{3})/, m => `過去 24 小時最高 ${temp(m[1])}、最低 ${temp(m[2])}`],
  [/^([12])([01]\d{3})/, m => `過去 6 小時最${m[1] === '1' ? '高' : '低'}溫 ${temp(m[2])}`],
  [/^5([0-8])(\d{3})/, m => `過去 3 小時氣壓${+m[2] === 0 || m[1] === '4' ? '沒有變化' : `${m[1] < 4 ? '上升' : '下降'} ${(m[2] / 10).toFixed(1)} hPa`}`],
  [/^FZRANO/, () => '凍雨偵測停用，沒報凍雨不代表沒有', c => c.cold],
  [/^(TSNO|RVRNO|PWINO|PNO|SLPNO|(?:VISNO|CHINO)(?: (?:RWY ?\d{2}[LRC]?|(?:NE|NW|SE|SW|N|S|E|W)))?)/, m => { const [k, w] = m[1].split(/ (.*)/); return `${w ? `${w}：` : ''}${NOT[k]}`; }, c => /^(TSNO|RVRNO|PWINO)/.test(c.m[1])],
  [/^FROIN/, () => '測站感測器結霜', 1],
  [/^NOSPECI/, () => '本站不發特別報告'],
  [/^LAST/, () => '人工觀測本時段最後一份'],
  [/^\$/, () => '測站需要維護，資料可能不可靠'],
].map(([re, text, warn]) => [new RegExp(`${typeof re === 'string' ? re : re.source}(?= |$)`), text, warn]);

// 以文字描述的現象，意思會被前後文改變（NO LTG、TS DSIPTD）；緊鄰看不懂的字時整段不解讀
const LOOSE = /^(?:(?:(?:FRQ|OCNL|CONS) )?LTG|(?:TS|CB|CBMAM|TCU|ACC|ACSL|SCSL|CCSL|CU|SH(?:RA|SN)?|VIRGA|TORNADO|FUNNEL|WATERSPOUT|\+FC|GR|CIG|VIS|TWR|SFC|PRES[RF]R)(?= |$))/;
function cautious(items) {
  const bad = items.map((x, i) => x.text === null || (LOOSE.test(x.code) && [items[i - 1], items[i + 1]].some(n => n && n.text === null)));
  const out = [];
  items.forEach((x, i) => {
    if (!bad[i]) out.push(x);
    else if (i && bad[i - 1]) out.at(-1).code += ` ${x.code}`;
    else out.push({ code: x.code, text: null, warn: false });
  });
  return out;
}

// 回傳 [{ code, text, warn }]；text 為 null 表示未解讀
export function decodeRmk(raw) {
  const s = String(raw || '').toUpperCase().replace(/=\s*$/, '').replace(/\s+/g, ' ').trim(), i = s.search(/ RMK /);
  if (i < 0) return [];
  const o = s.match(/ \d{2}(\d{2})(\d{2})Z /), a = s.slice(0, i).match(/ A(\d{4})(?= |$)/), t = s.slice(0, i).match(/ (M?)(\d{2})\/(?:M?\d{2})?(?= |$)/);
  const ctx = { obs: o && { h: +o[1], m: +o[2] }, hpa: a && a[1] / 100 * 33.8639, cold: !!t && (t[1] === 'M' || +t[2] <= 3) };
  const out = [];
  let rest = s.slice(i + 5);
  while (rest) {
    let hit = null;
    for (const [re, text, warn] of RULES) {
      const m = rest.match(re), say = m && text(m, ctx);
      if (say) { hit = { code: m[0], text: say, warn: !!(typeof warn === 'function' ? warn({ ...ctx, m }) : warn) }; break; }
    }
    if (!hit) {
      const code = rest.split(' ')[0], prev = out.at(-1);
      if (prev && prev.text === null) prev.code += ` ${code}`; else out.push({ code, text: null, warn: false });
      rest = rest.slice(code.length).trimStart();
      continue;
    }
    out.push(hit);
    rest = rest.slice(hit.code.length).trimStart();
  }
  return cautious(out);
}

// 美式 TAF：低空風切要注意；哩數換算供查閱
export function tafNotes(raw) {
  const s = String(raw || '').toUpperCase().replace(/\s+/g, ' ').replace(/ RMK .*$/, ''), out = [], seen = new Set();
  const tokens = s.matchAll(/\bFM(\d{2})(\d{4})\b|\b(?:TEMPO|BECMG|PROB\d{2}) (\d{4}\/\d{4})\b|\bWS(\d{3})\/(\d{3})(\d{2,3})KT\b|(?<![\w/])([PM]?)((?:\d+ )?\d+\/\d+|\d+)SM\b/g);
  let when = '';
  for (const m of tokens) {
    if (m[1]) when = `${m[1]}/${m[2]}Z 起`;
    else if (m[3]) when = `${m[3]}Z`;
    else if (m[4]) out.push({ code: m[0], text: `${when ? `${when}，` : ''}低空風切：${+m[4] * 100} ft 處風 ${m[5]}/${m[6]} kt`, warn: true });
    else if (!seen.has(m[0])) {
      seen.add(m[0]);
      const sm = m[8].split(' ').reduce((n, x) => { const [a, b] = x.split('/'); return n + (b ? a / b : +a); }, 0), k = sm * 1609.344;
      const metric = k >= 5000 ? `${+(k / 1000).toFixed(1)} km` : `${Math.round(k / 50) * 50} m`;
      out.push({ code: m[0], text: `能見度${{ P: '大於 ', M: '低於 ' }[m[7]] || ' '}${m[8]} SM（約 ${metric}）`, warn: false });
    }
  }
  return out;
}
