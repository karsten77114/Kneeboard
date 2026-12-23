// 氣象電碼速查資料與組合解讀。定義依 ICAO Annex 3，美國不同處寫在 note；
// 圖例依 Annex 3 Appendix 1 Model SN 自行重繪。
export const WX = {
  強度: [['-', '輕度', 'Light'], ['無', '中度', 'Moderate；不加符號'], ['+', '強烈', 'Heavy；用於 FC、PO 表示發展完整'], ['VC', '機場附近', 'In the vicinity']],
  特徵: [['MI', '淺', 'Shallow'], ['BC', '散片', 'Patches'], ['PR', '部分覆蓋', 'Partial；蓋住機場一部分'], ['DR', '低吹', 'Low drifting；未達 2 m'], ['BL', '高吹', 'Blowing；2 m 以上'], ['SH', '陣性', 'Shower'], ['TS', '雷暴', 'Thunderstorm'], ['FZ', '凍／過冷', 'Freezing / supercooled']],
  降水: [['DZ', '毛毛雨', 'Drizzle'], ['RA', '雨', 'Rain'], ['SN', '雪', 'Snow'], ['SG', '雪粒', 'Snow grains'], ['IC', '冰晶', 'Ice crystals / diamond dust'], ['PL', '冰珠', 'Ice pellets；舊碼 PE'], ['GR', '冰雹', 'Hail；美國包含所有大小'], ['GS', '小冰雹／霰', 'Small hail / snow pellets；美國僅指霰'], ['UP', '不明降水', 'Unknown；自動觀測']],
  視障: [['BR', '靄', 'Mist'], ['FG', '霧', 'Fog'], ['FU', '煙', 'Smoke'], ['VA', '火山灰', 'Volcanic ash'], ['DU', '浮塵', 'Widespread dust'], ['SA', '沙', 'Sand'], ['HZ', '霾', 'Haze']],
  其他: [['PO', '塵捲／沙捲', 'Dust / sand whirls'], ['SQ', '颮', 'Squall'], ['FC', '漏斗雲', 'Funnel cloud；+FC 為龍捲風或水龍捲'], ['SS', '沙暴', 'Sandstorm'], ['DS', '塵暴', 'Duststorm']],
};

// [代碼, 定義, 補充]
export const TERMS = {
  '風、能見度與跑道': [
    ['VRB', '風速低於 3 kt，且風向變化 60° 以上。', '美國：6 kt 以下即可使用。'],
    ['VRB＋較大風速', '風向變化 180° 以上，或無法決定單一風向，例如雷暴通過機場。'],
    ['280V350', '風速 3 kt 以上，風向在 280° 與 350° 之間變化；變化 60° 以上、未達 180° 時才列出。', '美國：風速大於 6 kt 才列出。'],
    ['G', '陣風。31015G27KT＝平均 15 kt、最大 27 kt。', 'ICAO：最大風速比平均多 10 kt 以上才報。美國：峰值與低谷相差 10 kt 以上。'],
    ['MPS', '風速單位為公尺／秒，中國、俄羅斯等地使用。', '1 MPS 約 2 kt；08005MPS 約 10 kt。'],
    ['9999', '能見度 10 km 以上。', '0000 表示低於 50 m。'],
    ['P6SM M1/4SM', 'P 為大於、M 為小於。P6SM 是能見度大於 6 SM。'],
    ['NDV', '自動觀測無法分辨各方向的能見度差異。'],
    ['R05L/0600', '05L 跑道視程 600 m。能見度或 RVR 低於 1500 m 時報告。', '字首 P 超過量測上限、M 低於下限；字尾 U 上升、D 下降、N 無明顯變化。美國單位為 ft，會加註 FT。'],
    ['WS R05L', '05L 跑道有風切，範圍為跑道面至 1600 ft。WS ALL RWY 為所有跑道。', '美國 TAF 寫法：WS020/24045KT＝2000 ft 處風 240/45 kt。'],
  ],
  '天氣現象': [
    ['BR', '能見度 1000–5000 m。', '美國：5/8 SM 以上、未達 7 SM，所以會看到 6SM BR。'],
    ['FG', '能見度低於 1000 m。', '美國：低於 5/8 SM。MIFG、BCFG、PRFG 例外，能見度可以更高。'],
    ['TS', '觀測前 10 分鐘內，機場聽到雷聲或偵測到閃電。', '單獨出現代表有雷暴但機場沒有降水。'],
    ['VC', '距機場參考點約 8–16 km，不在機場上。', '美國：5–10 SM；VCSH 為觀測點以外、10 SM 以內。'],
    ['RE', '剛發生過、觀測時已停止或減弱的重要天氣，例 RETSRA。', '範圍為上次例行報告之後或過去 1 小時，取較短者。'],
    ['NSW', '先前預報的顯著天氣結束。'],
  ],
  雲: [
    ['FEW SCT', '雲量 1–2／8、3–4／8，不構成雲幕。', '後方三位數 ×100 ft，為離機場地面高度。'],
    ['BKN OVC', '雲量 5–7／8、8／8。最低的一層就是雲幕。'],
    ['VV', '天空被遮蔽時的垂直能見度，視為雲幕。VV001＝100 ft。'],
    ['CB TCU', '積雨雲、塔狀積雲。METAR 中只有這兩種會標出雲種。'],
    ['CAVOK', '同時符合：能見度 10 km 以上；5000 ft 或最高 MSA（取較高者）以下無雲；任何高度無 CB／TCU；無顯著天氣。', '美國不使用。'],
    ['NSC', '沒有影響運作的雲，也沒有 CB／TCU，但其他條件不符合 CAVOK。'],
    ['NCD', '自動觀測沒有偵測到雲。', '不保證沒有 CB／TCU。'],
    ['SKC CLR', '天空無雲。', '美國：CLR 是自動觀測在 12,000 ft 以下未偵測到雲。'],
    ['///', '自動觀測無法判定該項。BKN014/// 為雲種不明，//////CB 為雲量與雲高不明。'],
  ],
  '趨勢與預報': [
    ['FM', '從該時間起，整組取代前面的預報。'],
    ['BECMG', '在時段內逐漸變化，結束後維持新狀況。', '只取代有列出的項目，其餘沿用。時段通常 2 小時以內，最長 4 小時。美國國內 TAF 不使用。'],
    ['TEMPO', '暫時變化，之後回到主要預報。', '每次少於 1 小時，且合計少於該時段的一半。澳洲：每次 30–60 分鐘。'],
    ['INTER', '更短暫的變化，每次少於 30 分鐘。', '主要由澳洲使用，不是 ICAO 標準。'],
    ['PROB30 PROB40', '發生機率 30%、40%，可接 TEMPO。', 'ICAO 認為低於 30% 不值得報，50% 以上改用 BECMG、TEMPO 或 FM。'],
    ['TX TN', '預報最高、最低溫。TX25/2306Z＝23 日 06Z 最高 25°C。', 'M 為零下。'],
    ['FM TL AT', 'METAR 趨勢中的開始、結束、發生時間。'],
    ['NOSIG', '未來 2 小時沒有顯著變化。'],
    ['AMD COR CNL NIL', '修訂、更正、取消、缺報。'],
    ['AUTO', '全自動觀測，沒有人工確認。'],
  ],
  '美國 RMK 常見註記': [
    ['AO1 AO2', '自動測站型式。AO2 能分辨雨雪，AO1 不能。'],
    ['SLP132', '海平面氣壓 1013.2 hPa，不可當高度表撥定值。'],
    ['4/002', '地面積雪 2 吋。這是測站積雪深度，不是跑道狀況。'],
    ['P0003 60012 70125', '降水量，單位 0.01 吋：P 為最近 1 小時，6 為過去 3 或 6 小時，7 為過去 24 小時。', '0000 為微量，測不出；//// 為無法判定。00、06、12、18Z 報 6 小時量，03、09、15、21Z 報 3 小時量。'],
    ['10033 20017', '過去 6 小時最高 3.3°C、最低 1.7°C。', '開頭 1 為最高、2 為最低；第二碼 1 代表零下。'],
    ['401440044', '過去 24 小時最高 14.4°C、最低 4.4°C。'],
    ['53005', '過去 3 小時氣壓上升 0.5 hPa。', '第二碼 0–3 表示比 3 小時前高、5–8 表示低、4 為穩定；0 和 5 也可能相同。後三碼 000 就是沒有變化。'],
    ['SNINCR 2/10', '積雪快速增加：過去 1 小時增加 2 吋，目前地面積雪共 10 吋（含舊雪）。'],
    ['TWR VIS SFC VIS', '塔台、地面觀測的能見度，兩者不同時加註。'],
    ['T01060050', '精確溫度 10.6°C、露點 5.0°C。', '每組第一碼 1 代表零下。'],
    ['PK WND 28045/15', '最大瞬間風 280/45 kt，發生在 15 分。'],
    ['WSHFT 30', '30 分時風向轉變；後面加 FROPA 表示鋒面通過。'],
    ['PRESRR PRESFR', '氣壓快速上升、快速下降。'],
    ['RAB05E30', '雨在 05 分開始、30 分結束。TSB、SNB 同理。'],
    ['CIG 005V010', '雲幕在 500–1000 ft 之間變化。'],
    ['LTG VIRGA', '閃電、雨旛（降水未達地面）。', 'DSNT 為 10 SM 以外。'],
    ['TSNO PWINO RVRNO', '雷暴、天氣現象、RVR 資料不可用。', '沒報雷暴不代表沒有雷暴。'],
    ['$', '測站需要維護，資料可能不可靠。'],
  ],
  'SIGWX 縮寫與讀圖': [
    ['ISOL CB', '個別積雨雲，覆蓋不到 50%。'],
    ['OCNL CB', '有間隔的積雨雲，覆蓋 50–75%。'],
    ['FRQ CB', '幾乎沒有間隔的積雨雲，覆蓋超過 75%。'],
    ['EMBD', '藏在其他雲層中，或被霾遮蔽。', 'WAFC 的 SIGWX 自 2025 年 1 月起不再標示，沒寫不代表沒有。'],
    ['CB', '圖上標 CB，即包含雷暴、冰雹、中度以上亂流與積冰。'],
    ['XXX', '雲頂或雲底超出這張圖的高度範圍。', '例：CB 320/XXX＝頂 FL320，底低於圖的下限。'],
    ['LYR', '層狀雲。'],
    ['SWH SWM', '高層圖 FL250–600；中層圖 FL100–450。', 'WAFS 新版 SIGWX 資料合併為 FL100–600，以圖上標示的範圍為準。'],
  ],
};

export const CATEGORIES = [
  ['VFR', '高於 3000 ft', '大於 5 SM', '約 8000 m 以上'],
  ['MVFR', '1000–3000 ft', '3–5 SM', '約 4800–8000 m'],
  ['IFR', '500 至未達 1000 ft', '1 至未達 3 SM', '約 1600–4800 m'],
  ['LIFR', '低於 500 ft', '低於 1 SM', '約 1600 m 以下'],
];

// ICAO 沒有 VFR／MVFR／IFR／LIFR 分類；對應的是 Annex 2 的 VMC minima 與 Annex 6 的進場分類
export const VMC = [
  ['10,000 ft 以上', '8 km', '水平 1500 m、垂直 1000 ft'],
  ['高於 3000、未達 10,000 ft', '5 km', '水平 1500 m、垂直 1000 ft'],
  ['3000 ft 以下', '5 km', '水平 1500 m、垂直 1000 ft', 'F、G 類空域：雲外並可見地面'],
  ['管制地帶機場', '地面 5 km', '雲幕 1500 ft 以上', 'VFR 起降或進入航線；特種 VFR 除外'],
];
export const APPROACH = [
  ['Type A', '250 ft 以上', '—', 'MDH 或 DH'],
  ['Type B CAT I', '200 ft 以上', 'RVR 550 m 以上', '或能見度 800 m 以上；DH 低於 250 ft'],
  ['Type B CAT II', '100 至未達 200 ft', 'RVR 300 m 以上'],
  ['Type B CAT III', '低於 100 ft 或無 DH', 'RVR 低於 300 m 或無限制', '現行 ICAO 不再細分 IIIA／IIIB／IIIC'],
];

// 圖例 viewBox 為 64×40；L 線、F 實心、T 文字
const L = (d, x = '') => `<path d="${d}"${x}/>`;
const F = d => `<path class="f" d="${d}"/>`;
const T = (x, y, size, t) => `<text x="${x}" y="${y}" font-size="${size}">${t}</text>`;
const BASE = L('M3 28H61');
const TRI = ['M10 28l8-12 8 12', 'M38 28l8-12 8 12'];
const DOME = ['M10 28a8 8 0 0 1 16 0', 'M38 28a8 8 0 0 1 16 0'];
const OCC = ['M5 28l6-10 6 10', 'M20 28a6 6 0 0 1 12 0', 'M34 28l6-10 6 10', 'M49 28a6 6 0 0 1 12 0'];
const STAT = ['M6 20a8 8 0 0 1 16 0', 'M25 20l7 12 7-12', 'M42 20a8 8 0 0 1 16 0'];
const solid = a => a.map(d => F(`${d}z`)).join('');
const open = a => a.map(d => L(d)).join('');
const ICE = 'M14 9c6 0 12 6 14 17h8c2-11 8-17 14-17';

// [中文, 英文, 圖, 補充]
export const SYMBOLS = {
  '顯著天氣': [
    ['雷暴', 'Thunderstorm', L('M22 35V6h20L25 20l15 13')],
    ['熱帶氣旋', 'Tropical cyclone', '<circle cx="32" cy="20" r="7"/>' + L('M25 20c0-9 6-14 15-15M39 20c0 9-6 14-15 15')],
    ['強烈颮線', 'Severe squall line', L('M8 35l8-7M14 20l4 9 8-5M24 13l5 10 8-5M35 7l5 10 8-5M50 11l7-6'), 'FL100 以下的圖代表一般颮線'],
    ['中度亂流', 'Moderate turbulence', L('M8 28h15l9-13 9 13h15')],
    ['強烈亂流', 'Severe turbulence', L('M8 31h15l9-12 9 12h15M23 19l9-12 9 12')],
    ['山岳波', 'Mountain waves', L('M10 20q22-20 44 0q-22 20-44 0z')],
    ['中度積冰', 'Moderate icing', L(ICE + 'M28 17v18M36 17v18')],
    ['強烈積冰', 'Severe icing', L(ICE + 'M27 17v18M32 17v18M37 17v18')],
    ['凍降水', 'Freezing precipitation', L('M12 21c3-13 19-13 21-3 2 11 13 11 19 0') + '<circle class="f" cx="22" cy="21" r="4"/>', '不是指降水碰到低溫機體的積冰'],
    ['大範圍霧', 'Widespread fog', L('M16 13h32M16 20h32M16 27h32')],
    ['大範圍靄', 'Widespread mist', L('M16 16h32M16 24h32')],
    ['大範圍霾', 'Widespread haze', L('M32 20c-7-10-19-9-19 0s12 10 19 0 19-9 19 0-12 10-19 0z')],
    ['大範圍煙', 'Widespread smoke', L('M15 33V12c4-7 9-6 12 0s8 6 11 0 8-6 12 0')],
    ['強烈沙霾或塵霾', 'Severe sand / dust haze', L('M40 9c-5-6-16-3-15 4 1 8 15 6 15 14 0 7-11 9-16 3')],
    ['大範圍沙暴或塵暴', 'Widespread sandstorm / duststorm', L('M40 9c-5-6-16-3-15 4 1 8 15 6 15 14 0 7-11 9-16 3M12 20h40M46 15l6 5-6 5')],
    ['大範圍高吹雪', 'Widespread blowing snow', L('M12 22h40M46 17l6 5-6 5M32 36V5M27 11l5-6 5 6')],
    ['毛毛雨', 'Drizzle', '<circle class="f" cx="32" cy="15" r="5"/>' + L('M36 17c0 7-3 11-8 14')],
    ['雨', 'Rain', L('M14 17l5-10M22 17l5-10M30 17l5-10M38 17l5-10M20 33l5-10M28 33l5-10M36 33l5-10M44 33l5-10')],
    ['雪', 'Snow', F('M32 7l3.2 9.6 10.1.1-8.1 6 3 9.7-8.2-5.9-8.2 5.9 3-9.7-8.1-6 10.1-.1z')],
    ['陣性降水', 'Shower', L('M20 8h24L32 33z')],
    ['冰雹', 'Hail', L('M32 7l12 25H20z')],
    ['火山爆發', 'Volcanic eruption', L('M12 35l12-17h16l12 17zM32 13V4M25 13l-5-7M39 13l5-7') + '<circle class="f" cx="32" cy="35" r="2.5"/>', '另查 SIGMET、ASHTAM、NOTAM'],
    ['大氣中有放射性物質', 'Radioactive materials', '<circle cx="32" cy="20" r="15"/>' + F('M32 20L24.5 7a15 15 0 0 1 15 0zM32 20h15a15 15 0 0 1-7.5 13zM32 20l-7.5 13A15 15 0 0 1 17 20z')],
    ['山區被遮蔽', 'Mountain obscuration', F('M12 33l9-26 9 18 0 8h-4l-5-14-5 14zM30 33v-8l9-18 9 26h-4l-5-14-5 14z')],
  ],
  '鋒面與輻合': [
    ['地面冷鋒', 'Cold front at surface', BASE + solid(TRI)],
    ['高空冷鋒', 'Cold front above surface', BASE + open(TRI)],
    ['地面暖鋒', 'Warm front at surface', BASE + solid(DOME)],
    ['高空暖鋒', 'Warm front above surface', BASE + open(DOME)],
    ['地面囚錮鋒', 'Occluded front at surface', BASE + solid(OCC)],
    ['高空囚錮鋒', 'Occluded front above surface', BASE + open(OCC)],
    ['地面滯留鋒', 'Quasi-stationary front at surface', L('M3 20h58') + solid(STAT)],
    ['高空滯留鋒', 'Quasi-stationary front above surface', L('M3 20h58') + open(STAT)],
    ['輻合線', 'Convergence line', L('M4 21h56M12 21l8-7M24 21l-8 7M36 21l8-7M48 21l-8 7')],
    ['間熱帶輻合區', 'ITCZ', L('M4 13h56M4 27h56M14 13v14M19 13v14M43 13v14M48 13v14M53 13v14')],
  ],
  '噴流、對流層頂與其他': [
    ['噴流軸', 'Jet stream axis', L('M3 29h50', ' stroke-width="4"') + F('M52 22l10 7-10 7z') + F('M10 28l6-14 6 14z') + L('M27 28l5-13M33 28l5-13'), '風速 80 kt 以上才畫；三角旗 50、長槓 10、短槓 5 kt'],
    ['噴流雙槓', 'Change bars', L('M3 20h58', ' stroke-width="4"') + L('M28 9l3 22M34 9l3 22'), '該處高度變化 3000 ft，或風速變化 20 kt'],
    ['噴流高度與厚度', 'Jet level and depth', T(32, 17, 14, 'FL320') + T(32, 34, 13, '220/400'), '最大風在 FL320；80 kt 以上範圍 FL220–400。最大風 120 kt 以上才標'],
    ['晴空亂流區', 'CAT area', L('M5 20h54', ' stroke-width="4" stroke-dasharray="10 6" stroke-linecap="butt"'), '粗虛線圍出範圍，數字對照圖邊說明'],
    ['顯著天氣區', 'Area of significant weather', L('M6 29c0-15 17-15 17 0 0-15 18-15 18 0 0-15 17-15 17 0'), '扇形線圍出 CB 等雲區'],
    ['對流層頂高度', 'Tropopause level', '<rect x="12" y="9" width="40" height="22"/>' + T(32, 26, 16, '380'), 'FL380'],
    ['對流層頂高點', 'Tropopause high', L('M13 37V13L32 3l19 10v24z') + T(32, 19, 12, 'H') + T(32, 33, 14, '460'), 'WAFC 圖現已不再標示'],
    ['對流層頂低點', 'Tropopause low', L('M13 3v24l19 10 19-10V3z') + T(32, 17, 14, '270') + T(32, 31, 12, 'L'), 'WAFC 圖現已不再標示'],
    ['凍結高度', 'Freezing level', '<rect x="4" y="9" width="56" height="22"/>' + T(32, 25, 14, '0°:100'), '0°C 在 10,000 ft'],
    ['雲頂／雲底', 'Cloud top / base', T(32, 16, 14, '320') + L('M16 20h32') + T(32, 35, 14, 'XXX'), '上為頂、下為底，單位 FL'],
    ['氣壓中心', 'Pressure centre', T(21, 27, 22, 'H') + T(44, 27, 22, 'L'), 'H 高壓、L 低壓；X 為中心位置，單位 hPa'],
    ['系統移動', 'Movement of system', L('M8 20h40M41 13l8 7-8 7') + T(57, 25, 13, '10'), '箭頭為方向，數字為速度 kt'],
    ['海面狀況', 'State of the sea', L('M8 11q12-8 24 0t24 0v19q-12 8-24 0t-24 0z') + T(32, 26, 15, '10'), '數字為浪高'],
    ['海面溫度', 'Sea-surface temperature', '<circle cx="32" cy="20" r="15"/>' + T(32, 26, 16, '18'), '單位 °C'],
    ['大範圍強地面風', 'Widespread strong surface wind', L('M32 3l24 17-24 17L8 20z') + T(32, 26, 16, '40'), '風速超過 30 kt'],
  ],
};

const MAP = Object.fromEntries(Object.values(WX).flat().map(([c, zh]) => [c, zh]));
const DESC = new Set(WX.特徵.map(x => x[0]));
const PRECIP = new Set(WX.降水.map(x => x[0]));
// 各特徵可搭配的現象
const PAIR = { MI: 'FG', BC: 'FG', PR: 'FG', DR: 'DU SA SN', BL: 'DU SA SN', SH: 'RA SN PL GR GS UP', TS: 'RA SN PL GR GS UP', FZ: 'DZ RA UP FG' };
const VICINITY = /^(?:TS|SH|FG|FC|PO|SS|DS|VA|BL(?:DU|SA|SN))$/;

function validWx(lead, parts) {
  const desc = DESC.has(parts[0]) ? parts[0] : null, ph = desc ? parts.slice(1) : parts;
  if (ph.some(p => !MAP[p] || p === 'VC' || DESC.has(p)) || new Set(ph).size !== ph.length) return false;
  if (lead === 'VC') return VICINITY.test(parts.join(''));
  if (!ph.length) return desc === 'TS' && (!lead || lead === 'RE');
  if (ph.length > 1 && !ph.every(p => PRECIP.has(p))) return false;      // 只有降水可以併在同一組
  if (desc && !ph.some(p => PAIR[desc].split(' ').includes(p))) return false;
  if (lead === '-') return ph.every(p => PRECIP.has(p)) && !/^(?:DR|BL)$/.test(desc);
  if (lead === '+') return ph.every(p => PRECIP.has(p)) ? desc !== 'DR' : !desc && /^(?:FC|PO|SS|DS)$/.test(ph[0]);
  return true;
}

// 「+TSRAGR」→「強烈 雷暴 雨 冰雹」；不是有效的天氣組合則回 null
export function decodeWx(token) {
  const m = String(token || '').trim().toUpperCase().match(/^(RE|\+|-|VC)?((?:[A-Z]{2}){1,5})$/);
  if (!m) return null;
  const parts = m[2].match(/../g);
  if (!validWx(m[1], parts)) return null;
  if (m[1] === '+' && parts[0] === 'FC') return '龍捲風或水龍捲';
  const lead = { RE: '近期', '+': '強烈', '-': '輕度', VC: '機場附近' }[m[1]];
  return [lead, ...parts.map(p => MAP[p])].filter(Boolean).join(' ');
}

// 英數字比對字首，避免 BR 找到 embroidery 之類的字中片段；中文比對任意位置
function matcher(q) {
  if (/^[\x20-\x7e]+$/.test(q)) {
    const re = new RegExp(`(?:^|[^A-Z0-9])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    return row => row.some(x => x && re.test(String(x).toUpperCase()));
  }
  return row => row.some(x => x && String(x).toUpperCase().includes(q));
}
const filter = (groups, ok) => Object.entries(groups).map(([name, rows]) => [name, rows.filter(ok)]).filter(([, rows]) => rows.length);

export function searchCodes(query) {
  const q = String(query || '').trim().toUpperCase();
  const ok = q ? matcher(q) : () => true;
  return {
    decoded: q ? decodeWx(q) : null,
    wx: filter(WX, ok), terms: filter(TERMS, ok), categories: CATEGORIES.filter(ok), vmc: VMC.filter(r => ok([...r, 'ICAO VMC MINIMA'])), approach: APPROACH.filter(r => ok([...r, 'ICAO CAT 進場分類'])),
    symbols: filter(SYMBOLS, ([zh, en, , note]) => ok([zh, en, note])),   // 圖的 SVG 原始碼不參與比對
  };
}
