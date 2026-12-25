// Flight Crew > Weather
import store from '../store.js';
import storage from '../services/storage.js';
import { fetchAtis, fetchMetars, preloadMetarForFlight, requestJson } from '../services/api.js';
import { showToast, toICAO, toIATA, localDepDate, metarObsTime, ageLabel, atisAge, mainAltn, altnList, hhmm, liveRender } from '../utils.js';

import { WORKER, workerFetch } from '../services/access.js';
import { decodeMetar, metarCat, watchItems, visText, windText, ceilText } from '../taf.js';
import { decodeRmk, isUS, tafNotes } from '../rmk.js';
import { flightTimes } from '../notam-time.js';
import { tafLineHtml, bindTafLine, flightWindow } from './taf-line.js';
import { loadRunways, airportLatLon, runwayHtml, bindRunways, runwaysReady } from '../runways.js';
import { alongRoute, codeText, fleetAirports, fleetName, fleetOf, loadOpspecs, mainRoute, opspecs, sortByRoute } from '../opspecs.js';
import { openWxMap, updateWxMap, wxMapOpen, showAltnRoute } from './wx-map.js';
import { openWxCodes } from './wx-codes-card.js';
import { icon } from '../icons.js';

// ── Navigation model ─────────────────────────────────────────────
// 頂端切換列固定顯示，任一子頁一按就到，不必先返回。_wxView 為目前子頁。
const _WX_VIEWS = [
  { id: 'metar', icon: 'cloud',  label: 'METAR' },
  { id: 'chart', icon: 'map',    label: 'Charts' },
  { id: 'cold',  icon: 'thermo', label: 'Cold' },
];

// ── Chart state ──────────────────────────────────────────────────
let _chartsData  = null;
let _activeGroup = 0;
let _activeSub   = 0;
let _chartZoom   = 1.0;

// ── ATIS state ───────────────────────────────────────────────────
let _atisCache   = {};
const _atisPending = new Set();
let _atisShown   = null;

let _wxView          = 'metar';
let _flightKey       = null;   // 換航班時重設選取的機場
let _metarActiveIcao = null;   // 目前選取的機場，METAR、D-ATIS 與地圖共用

// ── Helpers ──────────────────────────────────────────────────────

function _airports() {
  const b = store.briefing;
  const f = store.flight;
  const seen = new Set();
  const list = [];
  const add = (raw, role) => {
    if (!raw || raw === '—') return;
    const ic = toICAO(raw);
    if (!ic || seen.has(ic)) return;
    seen.add(ic);
    list.push({ icao: ic, role });
  };
  if (b) {
    add(b.dep,  'DEP');
    add(b.dest, 'DEST');
    altnList(b).forEach(a => add(a.icao, a.role));   // ALTN、ALT2、ALT3…
    for (const a of (b.wxAirports || [])) add(a, 'WX');
  } else if (f) {
    add(f.dep,  'DEP');
    add(f.dest, 'DEST');
  }
  return list;
}

// ── 電報內文著色：只標出使分類變差的能見度與雲幕，顏色與 VFR／MVFR／IFR／LIFR 完全相同 ──
const _catSpan = (i, m) => (i ? `<span class="wx-${['', 'mvfr', 'ifr', 'lifr'][i]}">${m}</span>` : m);
const _visCat  = m => (m < 1609 ? 3 : m < 4828 ? 2 : m <= 8047 ? 1 : 0);
const _ceilCat = ft => (ft < 500 ? 3 : ft < 1000 ? 2 : ft <= 3000 ? 1 : 0);
export function colorizeWx(raw) {
  if (!raw) return '';
  const esc = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const [, body, rmk] = esc.match(/^([\s\S]*?)(\bRMK\b[\s\S]*)?$/);
  return body
    .replace(/\b(BKN|OVC|VV)(\d{3})(CB|TCU)?\b/g, (m, c, h) => _catSpan(_ceilCat(h * 100), m))
    // 美式哩數（1 1/2SM、M1/4SM、P6SM）與公制四位數能見度
    .replace(/(?<![\w/])([MP]?)(?:(\d+) )?(\d+)(?:\/(\d+))?SM\b/g, (m, pre, whole, a, b) => _catSpan(_visCat(((+whole || 0) + (b ? a / b : +a)) * 1609.344 - (pre === 'M' ? 1 : 0)), m))
    .replace(/(?<![\w/])\d{4}(?![\w/])/g, m => _catSpan(_visCat(+m === 9999 ? 10000 : +m), m)) + (rmk || '');
}
function _formatTAF(raw) {
  if (!raw) return raw;
  return raw
    .replace(/\s+(TEMPO|BECMG|PROB\d{2}\s+TEMPO|PROB\d{2}|INTER|FM\d{6})\b/g, '\n  $1')
    .trim();
}
function _stripWxType(raw) {
  if (!raw) return raw;
  return raw.replace(/^(METAR|SPECI|TAF(?:\s+AMD)?)\s+/, '');
}
const _flightCat = metarCat;
function _catClass(cat) {
  const map = { VFR:'aw-vfr', MVFR:'aw-mvfr', IFR:'aw-ifr', LIFR:'aw-lifr' };
  return map[cat] || 'aw-unkn';
}

// ── Styles ───────────────────────────────────────────────────────

function _applyStyles() {
  if (document.getElementById('wx-style')) return;
  const s = document.createElement('style');
  s.id = 'wx-style';
  s.textContent = `
    /* ── AeroWeather-style card ── */
    .aw-card { background:var(--surface); border-radius:12px; border:1px solid var(--border);
               margin-bottom:10px; overflow:hidden; display:flex; }
    .aw-stripe { width:5px; flex-shrink:0; }
    .aw-body   { flex:1; min-width:0; }
    .aw-vfr  .aw-stripe { background:#4ade80; }
    .aw-mvfr .aw-stripe { background:#60a5fa; }
    .aw-ifr  .aw-stripe { background:#f87171; }
    .aw-lifr .aw-stripe { background:#e879f9; }
    .aw-unkn .aw-stripe { background:var(--border); }
    .aw-header { display:flex; align-items:center; gap:8px; padding:10px 12px 6px; flex-wrap:wrap; }
    .aw-btns { display:flex; gap:6px; margin-left:auto; }
    .aw-id > div:first-child { display:flex; align-items:center; gap:6px; }
    .aw-pass { margin-top:2px; font-size:12px; color:var(--text2); }
    .aw-seen { margin-top:4px; font:12px 'JetBrains Mono','SF Mono',monospace; color:var(--text2); }
    .aw-btns .aw-refr { margin-left:0; }
    .aw-atis { min-height:44px; padding:0 10px; border:1px solid var(--border); border-radius:8px; background:none; color:var(--gold); font-size:13px; font-weight:700; font-family:inherit; cursor:pointer; }
    .aw-card { container-type:inline-size; }
    .aw-rwy { display:flex; align-items:center; gap:10px; flex:1 1 0; min-width:0; }
    @container (max-width:470px) { .aw-rwy { order:9; flex-basis:100%; } }
    .aw-rwy svg { width:72px; height:72px; margin:-4px 0; flex-shrink:0; fill:none; stroke-linecap:round; }
    .rw-ring { fill:rgba(255,255,255,.025); stroke:var(--border); stroke-width:2; }
    .rw-tick { stroke:var(--text3); stroke-width:2.5; }
    .rw { stroke:#5d5b56; stroke-width:9; stroke-linecap:butt; }
    .rw-c { stroke:#a9a69e; stroke-width:1.2; stroke-dasharray:5 4; stroke-linecap:butt; }
    .rw-on { stroke:#f4f2ec; stroke-width:9; stroke-linecap:butt; }
    .rw-tip { fill:#f4f2ec; }
    .rw-wind { fill:#b9b6ae; }
    .rwy-side { flex:1; min-width:0; }
    .rwy-info { display:flex; flex-wrap:wrap; align-items:center; gap:0 12px; min-height:26px; }
    .rwy-info em { font-style:normal; font-size:12px; color:var(--text2); }
    .rwy-v { font:800 16px 'JetBrains Mono','SF Mono',monospace; color:var(--text); }
    .rwy-v i { margin-right:4px; font-style:normal; font-size:13px; color:var(--text2); }
    .rwy-v small { margin-left:4px; font-size:12px; color:var(--amber); }
    .rwy-auto { min-height:26px; padding:0 8px; border:1px solid var(--border); border-radius:7px; background:none; color:var(--text2); font-size:12px; font-family:inherit; cursor:pointer; }
    .rwy-chips { display:flex; flex-wrap:wrap; gap:0 12px; margin-left:-5px; color:var(--text3); }
    .rwy-chips span { white-space:nowrap; }
    .rwy-chips button { min-height:34px; padding:0 5px; border:0; border-radius:6px; background:none; color:var(--text2); font:600 14px 'JetBrains Mono','SF Mono',monospace; cursor:pointer; }
    .rwy-chips [aria-pressed=true] { color:#fff; font-weight:800; text-decoration:underline; text-underline-offset:4px; }
    .aw-icao   { font-size:17px; font-weight:800; font-family:'SF Mono',ui-monospace,monospace; letter-spacing:.5px; }
    .aw-role   { font-size:11px; font-weight:700; letter-spacing:.6px; padding:2px 6px; border-radius:4px; background:rgba(255,255,255,.08); color:var(--text2); }
    .aw-fc-badge { font-size:12px; font-weight:700; letter-spacing:.5px; padding:2px 7px; border-radius:4px; }
    .aw-vfr  .aw-fc-badge { background:rgba(74,222,128,.18); color:#4ade80; }
    .aw-mvfr .aw-fc-badge { background:rgba(96,165,250,.18); color:#60a5fa; }
    .aw-ifr  .aw-fc-badge { background:rgba(248,113,113,.18); color:#f87171; }
    .aw-lifr .aw-fc-badge { background:rgba(232,121,249,.18); color:#e879f9; }
    .aw-unkn .aw-fc-badge { background:rgba(255,255,255,.08); color:var(--text3); }
    .aw-times { padding:0 12px 8px; font-size:12px; color:var(--text3); font-family:'SF Mono',ui-monospace,monospace; }
    .aw-sec   { padding:4px 12px 2px; font-size:11px; color:var(--text3); letter-spacing:.5px; text-transform:uppercase; border-top:1px solid var(--border); }
    .aw-raw   { padding:6px 12px 10px; font-family:'SF Mono',ui-monospace,monospace; font-size:12px; line-height:1.6; color:var(--text); white-space:pre-wrap; word-break:break-word; }
    .aw-taf   { font-size:12px; color:var(--text2); }
    .aw-refr  { margin-left:auto; background:none; border:1px solid var(--border); color:var(--text2); border-radius:6px; padding:2px 8px; font-size:12px; cursor:pointer;
                min-width:44px; min-height:44px; display:inline-flex; align-items:center; justify-content:center; }
    .aw-loading-dot { display:inline-block; width:10px; height:10px; border:2px solid var(--border); border-top-color:var(--text3); border-radius:50%; animation:spin .8s linear infinite; }

    .wx-mvfr { color:#60a5fa; } .wx-ifr { color:#f87171; font-weight:700; } .wx-lifr { color:#e879f9; font-weight:700; }

    /* ── 機場按鈕：全部直接列出，依航路先後 ── */
    .apt-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(66px,1fr)); gap:6px; margin-bottom:10px; }
    .apt { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:1px; min-height:46px; padding:3px 2px 4px; border:1.5px solid var(--border); border-radius:9px;
           background:var(--surface); color:var(--text); font-family:inherit; cursor:pointer; }
    .apt b { font:800 14px 'JetBrains Mono','SF Mono',monospace; }
    .apt small { display:flex; gap:5px; font-size:11px; font-weight:700; color:var(--text2); white-space:nowrap; }
    .apt i { font-style:normal; color:var(--c); }
    .apt.c-ifr.c-ifr, .apt.c-lifr.c-lifr { background:color-mix(in srgb, var(--c) 24%, var(--surface)); border-color:var(--c); }
    .apt.apt[aria-pressed=true] { border-color:#fff; box-shadow:0 0 0 2px #fff; }
    /* DEP／DEST／ALTN：亮底、白色角色標；航路機場較暗 */
    .apt.key { background:#3b3933; border-color:#8f897c; }
    .apt.key b { color:#fff; font-size:15px; }
    .apt.key small { gap:3px; font-size:10px; }
    .apt.key span { padding:0 3px; border-radius:4px; background:#efece4; color:#17150f; font-weight:800; }
    .apt.alt2 { background:#2c2a26; border-color:#6a655b; } .apt.alt2 span { background:#a9a498; }
    .apt.way b { color:#c9c5bb; font-weight:700; }
    .aw-alt { display:flex; align-items:center; gap:10px; margin:0 12px 10px; padding:8px 10px; border:1px dashed #8f897c; border-radius:9px; }
    .aw-alt div { flex:1; min-width:0; } .aw-alt small { display:block; font-size:12px; color:var(--text2); }
    .aw-alt p { margin:3px 0 0; font:600 13px/1.5 'JetBrains Mono','SF Mono',monospace; overflow-wrap:anywhere; }
    .aw-alt button { min-height:44px; padding:0 11px; border:1px solid var(--gold); border-radius:9px; background:none; color:var(--gold); font-size:13px; font-weight:700; font-family:inherit; white-space:nowrap; cursor:pointer; }
    .apt-tool { flex-direction:row; gap:5px; border-color:var(--gold); background:none; color:var(--gold); font-size:13px; font-weight:700; }
    .apt-find { display:flex; gap:6px; margin-bottom:10px; }
    .apt-find input { flex:1; min-width:0; height:44px; font-size:16px; }
    .apt-find button { height:44px; white-space:nowrap; }

    /* ── OFP Chart tab ── */
    .chart-group-btn { flex-shrink:0; font-size:12px; font-weight:600; letter-spacing:.3px;
                       padding:5px 12px; border-radius:20px; background:var(--surface);
                       border:1px solid var(--border); color:var(--text2); cursor:pointer; }
    .chart-group-btn.active { background:var(--accent); border-color:var(--accent); color:#fff; }
    .chart-sub-btn  { flex-shrink:0; font-size:12px; font-weight:600; padding:4px 10px; border-radius:16px;
                      background:rgba(255,255,255,.06); border:1px solid var(--border); color:var(--text2); cursor:pointer; }
    .chart-sub-btn.active { background:rgba(99,102,241,.2); border-color:var(--accent); color:var(--accent); }

    /* ── 天氣切換列 ── */
    .wx-nav { display:grid; grid-template-columns:repeat(4,1fr); gap:6px; padding:8px 14px; position:sticky; top:45px; z-index:90;
              background:var(--bg); border-bottom:1px solid var(--border); }
    .wx-nav button { display:flex; align-items:center; justify-content:center; gap:6px; min-height:44px; padding:4px 2px;
                     border:1px solid transparent; border-radius:10px; background:var(--surface); color:var(--text2);
                     font-size:13px; font-weight:600; font-family:inherit; cursor:pointer; }
    .wx-nav [aria-current], .chart-tabs [aria-current] { color:var(--gold); border-color:var(--gold); background:rgba(196,154,60,.12); }
    .wx-nav .wx-codes-btn { background:none; border:1px dashed var(--border); }

    /* ── 全螢幕地圖 ── */
    .wx-full { width:100vw; height:100dvh; max-width:none; max-height:none; border:0; border-radius:0; box-sizing:border-box; padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom); }
    .wx-full header { gap:8px; padding:8px 12px; }
    .wx-full h2 { outline:none; flex:1; min-width:0; margin:0; font-size:15px; line-height:1.3; }
    .wx-map-btns { display:flex; gap:6px; }
    .wx-map-btns button { display:flex; align-items:center; gap:5px; min-height:44px; padding:0 11px; border:1px solid var(--border); border-radius:10px; background:none; color:var(--text2); font-size:13px; font-weight:600; font-family:inherit; white-space:nowrap; cursor:pointer; }
    .wx-map-btns [aria-pressed=true] { color:var(--gold); border-color:var(--gold); }
    .wx-map-wrap { position:relative; flex:1; min-height:0; isolation:isolate; }
    .wx-map { width:100%; height:100%; background:#14171a; }
    .wx-map .leaflet-tile-pane { filter:invert(1) hue-rotate(180deg) saturate(.35) brightness(.95) contrast(.88); }
    .wx-map .leaflet-sat-pane { mix-blend-mode:screen; }
    .wx-map .leaflet-control-attribution { background:rgba(0,0,0,.55); color:#aaa; font-size:9px; line-height:1.4; }
    .wx-map .leaflet-control-attribution a { color:#bbb; }
    .wx-pin i { position:absolute; left:-7px; top:-7px; width:14px; height:14px; border-radius:50%; border:3.5px solid var(--c); background:#14171a; box-sizing:border-box; font-style:normal; }
    .wx-pin.brief i { left:-10px; top:-10px; width:20px; height:20px; border:2px solid #111; background:var(--c); }
    .wx-pin.many i { left:-15px; top:-15px; width:30px; height:30px; display:grid; place-items:center; color:#e8e6e1; font:700 14px 'JetBrains Mono','SF Mono',monospace; }
    .wx-pin.on i { box-shadow:0 0 0 3px #fff; }
    .wx-pin b { position:absolute; width:var(--lw); height:var(--lh); display:grid; place-items:center; border-radius:7px; background:rgba(12,14,17,.8); color:#d8d5cc; font:700 var(--lf) 'JetBrains Mono','SF Mono',monospace; }
    .wx-pin.brief b { color:#fff; font-weight:800; background:rgba(12,14,17,.9); }
    .wx-fix i { position:absolute; left:-5px; top:-5px; border:5px solid transparent; border-top:0; border-bottom:9px solid #e8e6e1; }
    .wx-fix b { position:absolute; width:48px; height:20px; display:grid; place-items:center; color:#d8d5cc; font:600 12px 'JetBrains Mono','SF Mono',monospace; text-shadow:0 0 3px #000,0 0 3px #000; }
    .wx-pin.on b { background:#fff; color:#0c1118; }
    .wx-map-time { position:absolute; left:10px; top:10px; z-index:500; padding:4px 9px; border-radius:8px; background:rgba(16,18,21,.88); color:var(--text); font-size:12px; line-height:1.5; }
    .wx-map-card { position:absolute; left:10px; right:10px; bottom:22px; z-index:500; max-width:520px; max-height:55%; overflow-y:auto; margin:0 auto; padding:12px 14px; border:1px solid var(--border); border-radius:14px; background:var(--card); }
    .wx-map-card > h3 { display:flex; flex-wrap:wrap; align-items:center; gap:4px 9px; margin:0 0 6px; font:800 17px 'JetBrains Mono','SF Mono',monospace; }
    .wx-map-card > h3 span { font:600 12px 'Plus Jakarta Sans',sans-serif; color:var(--text2); }
    .wx-map-card > p, .wx-map-detail > p { margin:0 0 10px; font:13px/1.55 'JetBrains Mono','SF Mono',monospace; overflow-wrap:anywhere; }
    .wx-map-card[hidden] { display:none; }
    .wx-map-card.full { left:auto; top:10px; bottom:26px; width:min(460px,42vw); box-sizing:border-box; max-width:none; max-height:none; padding:8px; }
    .wx-map-card.full .wx-map-x { position:sticky; top:0; z-index:2; float:right; margin:0 0 4px; border-radius:10px; background:var(--card); }
    .wx-map-tags { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px; min-height:44px; padding-left:6px; font-size:13px; color:var(--text2); }
    .wx-map-card .aw-card { margin:0 !important; clear:both; }
    .wx-map-card .aw-raw { font-size:14px; }
    .wx-map-card .wx-map-detail > p { margin:10px 6px 4px; }
    @media (orientation:portrait) { .wx-map-card.full { left:10px; top:auto; width:auto; max-height:52%; } }
    .wx-map-open { width:100%; min-height:44px; border:1px solid var(--gold); border-radius:10px; background:none; color:var(--gold); font-size:14px; font-weight:700; font-family:inherit; cursor:pointer; }
    .wx-full footer { display:flex; flex-wrap:wrap; justify-content:space-between; gap:2px 14px; padding:7px 12px; border-top:1px solid var(--border); font-size:11.5px; color:var(--text2); }
    .wx-map-key { display:flex; flex-wrap:wrap; gap:0 11px; } .wx-map-key span { display:flex; align-items:center; gap:4px; } .wx-map-key i { width:9px; height:9px; border-radius:50%; }
    @media (max-width:600px) { .wx-full header { flex-wrap:wrap; } .wx-map-btns { order:9; width:100%; } .wx-map-btns button { flex:1; justify-content:center; } }

    /* ── Charts 分類 ── */
    .chart-tabs { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:12px; }
    .chart-tabs button { min-height:44px; padding:0 13px; border:1px solid var(--border); border-radius:10px; background:var(--surface); color:var(--text2); font-size:13px; font-weight:600; font-family:inherit; cursor:pointer; }
    .chart-tabs .wni { margin-left:auto; color:var(--gold); border-color:var(--gold); background:none; }
    .chart-tabs .wni:disabled { opacity:.4; }
    .jp-chart { margin:0 0 14px; border:1px solid var(--border); border-radius:12px; overflow:hidden; background:var(--card); }
    .jp-chart figcaption { padding:10px 14px; font-size:14px; font-weight:700; }
    .jp-chart div { overflow:auto; background:#fff; }
    .jp-chart img { display:block; width:100%; min-height:120px; cursor:zoom-in; }
    .jp-chart img.zoom { width:200%; cursor:zoom-out; }
    .jp-err { padding:24px; text-align:center; background:var(--card); color:var(--text2); font-size:13px; }
    .jp-src { font-size:12px; color:var(--text3); }

    .wx-spin-sm { display:inline-block; width:12px; height:12px; border:2px solid var(--border);
                  border-top-color:var(--gold); border-radius:50%; animation:spin .8s linear infinite;
                  flex-shrink:0; }
  `;
  document.head.appendChild(s);
}

// ── Mount / Unmount ──────────────────────────────────────────────

export function mount(container) {
  _applyStyles();
  _render(container);
  container._unsub = liveRender(store, container, _render, 'metar-icao');
  // 補抓缺少的，並更新超過 10 分鐘的（preload 內部會跳過仍新鮮的）
  preloadMetarForFlight(_airports().map(a => a.icao)).catch(() => {});
}

export function unmount(container) {
  if (container._unsub) container._unsub();
}

// ── Top-level render ─────────────────────────────────────────────

function _syncFlight() {
  const b = store.briefing || store.flight;
  const key = b ? `${b.flightNumber}|${b.date}|${b.dep}|${b.dest}` : null;
  if (key !== _flightKey) { _flightKey = key; _metarActiveIcao = null; }
}

// 供 Briefing 使用：直接看某條備降航路，不必先開過 Weather
export function openAltnMap(icao) {
  _applyStyles();
  _syncFlight();
  preloadMetarForFlight(_airports().map(a => a.icao)).then(() => { if (wxMapOpen()) updateWxMap(_mapState()); }).catch(() => {});
  return _openMap(icao);
}

function _render(container) {
  _syncFlight();

  container.innerHTML = `
    <nav class="wx-nav" aria-label="天氣資料">
      ${_WX_VIEWS.map(v => `<button type="button" data-view="${v.id}" ${v.id === _wxView ? 'aria-current="page"' : ''}>${icon(v.icon, 18)}${v.label}</button>`).join('')}
      <button type="button" class="wx-codes-btn">${icon('book', 18)}Codes</button>
    </nav>
    <div id="wx-panel" class="view-content"></div>`;
  container.querySelectorAll('[data-view]').forEach(btn => { btn.onclick = () => _go(container, btn.dataset.view); });
  container.querySelector('.wx-codes-btn').onclick = openWxCodes;
  _renderPanel(container.querySelector('#wx-panel'), _wxView);
}

function _go(container, id) {
  _wxView = id;
  _render(container);
  const main = document.getElementById('main');
  if (main) main.scrollTop = 0;
}

function _renderPanel(panel, id) {
  switch (id) {
    case 'chart':  _renderCharts(panel); break;
    case 'cold':   _renderCold(panel);   break;
    default:
      panel.innerHTML = '<div id="wx-metar-section"></div>';
      _renderMetar(panel.querySelector('#wx-metar-section'));
  }
}

// 跳出視窗：關閉後留在原頁
function _sheet(title, action = '') {
  document.querySelector('dialog.wc:not(.wx-full)')?.remove();   // 地圖留著，疊在它上面
  const box = document.createElement('dialog');
  box.className = 'wc wc-sheet';
  box.innerHTML = `<header><h2>${title}</h2>${action}<button type="button" class="acct-x" aria-label="關閉">✕</button></header><div class="wc-body"></div>`;
  document.body.append(box);
  box.addEventListener('close', () => box.remove());
  box.addEventListener('pointerdown', e => { if (e.target === box) box.close(); });
  box.querySelector('.acct-x').onclick = () => box.close();
  box.showModal();
  return box;
}

// ── 亂流（Charts 分頁）────────────────────────────────────────────
const _turbliCache = {};   // key → { at, data }

// 亂流預報要用航班的起飛日（當地），不是今天
function _turbliDate() {
  return localDepDate(store.flight || store.briefing) || new Date().toISOString().slice(0, 10);
}

// 查無此航班（404）回空資料；來源拒絕、斷線等一律丟錯，不可當成「沒有亂流」
async function _fetchTurbli(dep, dest, date, fltNo) {
  const { data: d } = await requestJson(`${WORKER}/turbli?dep=${dep}&dest=${dest}&date=${date}&flight=${fltNo || ''}`);
  if (!d) throw new Error('回應格式異常');
  if (!d.ok && d.status !== 404) throw new Error(d.status ? `turbli 拒絕連線（HTTP ${d.status}）` : 'turbli 無法連線');
  return d.ok ? d : {};
}

// ══════════════════════════════════════════════════════════════════
// METAR / TAF
// ══════════════════════════════════════════════════════════════════

const _atisBtn = icao => `<button type="button" class="aw-atis" data-icao="${icao}">D-ATIS</button>`;

function _awCard(icao, role) {
  const c   = store.wxData[icao];
  const now = _catNow(c?.metar, c?.fetchedAt), cat = now.cat || 'UNKN';   // 逾 90 分鐘不顯示分類，與機場按鈕、地圖一致
  const cls = _catClass(cat);

  if (!c || (c.loading && !c.metar && !c.taf)) {
    return `
      <div class="aw-card aw-unkn" style="margin-bottom:10px">
        <div class="aw-stripe"></div>
        <div class="aw-body">
          <div class="aw-header">
            <span class="aw-icao">${icao}</span>
            ${role ? `<span class="aw-role">${role}</span>` : ''}
            <span class="aw-btns">${_atisBtn(icao)}<button class="aw-refr" id="refr-${icao}">↻</button></span>
          </div>
          <div class="aw-raw" style="color:var(--text3);font-size:12px">
            <span class="aw-loading-dot"></span> 查詢中…
          </div>
        </div>
      </div>`;
  }

  if (c.error) {
    return `
      <div class="aw-card aw-unkn" style="margin-bottom:10px">
        <div class="aw-stripe"></div>
        <div class="aw-body">
          <div class="aw-header">
            <span class="aw-icao">${icao}</span>
            ${role ? `<span class="aw-role">${role}</span>` : ''}
            <span class="aw-btns">${_atisBtn(icao)}<button class="aw-refr" id="refr-${icao}">↻</button></span>
          </div>
          <div class="aw-raw" style="color:var(--text3);font-size:12px">${_escHtml(c.error)}</div>
        </div>
      </div>`;
  }

  // 時效以 METAR 觀測時間為準，不是抓取時間
  const obs    = metarObsTime(c.metar, c.fetchedAt);
  const obsMin = obs ? Math.max(0, Math.floor((Date.now() - obs) / 60000)) : null;
  const stale  = obsMin !== null && obsMin > 90;
  const seen = obs ? `<div class="aw-seen"${stale ? ' style="color:#f59e0b;font-weight:700"' : ''}>${stale ? '⚠ ' : ''}${new Date(obs).toISOString().slice(11, 16)}Z · ${ageLabel(obsMin)} 前</div>` : '';
  const offline = c._source === 'cache' && c.fetchedAt ? `<div class="aw-times" style="color:#f59e0b">離線資料 · ${ageLabel((Date.now() - c.fetchedAt) / 60000)} 前取得</div>` : '';
  const tafFormatted = c.taf ? _formatTAF(c.taf) : null;
  const d = store.briefing;
  const pass = role === 'WX' ? _passing(icao) : null;
  const win = d ? flightWindow(/^ALT/.test(role) ? 'ALTN' : role, flightTimes(d.date, d.times?.std, d.times?.sta), pass?.at) : null;
  const m = c.metar ? decodeMetar(c.metar) : null, warn = m ? watchItems(m) : [];
  const cell = (label, val) => `<div><small>${label}</small><b>${val}</b></div>`;
  const cells = m ? `<div class="aw-cells">${cell('風', windText(m.wind))}${cell('雲幕', ceilText(m))}${cell('能見度', visText(m.vis))}${cell('溫度／露點', m.temp == null ? '—' : `${m.temp}／${m.dew ?? '—'}`)}${cell('QNH', m.qnh || '—')}</div>
    ${warn.length ? `<div class="aw-warn">注意：${warn.map(_escHtml).join('・')}</div>` : ''}` : '';
  const us = isUS(icao), rmk = us ? decodeRmk(c.metar) : [], tn = us ? tafNotes(c.taf) : [], rk = `${icao}|RMK`, tk = `${icao}|TAF`;
  const line = c.taf ? tafLineHtml(icao, c.taf, c.fetchedAt, win) : '';

  return `
    <div class="aw-card ${cls}" style="margin-bottom:10px">
      <div class="aw-stripe"></div>
      <div class="aw-body">
        <div class="aw-header">
          <div class="aw-id"><div><span class="aw-icao">${icao}</span>${role ? `<span class="aw-role">${role}</span>` : ''}<span class="aw-fc-badge">${now.stale ? '過時' : cat === 'UNKN' ? '不明' : cat}</span></div>${seen}${pass ? `<div class="aw-pass">約 ${new Date(pass.at).toISOString().slice(11, 16).replace(':', '')}Z 最接近・距航路 ${pass.nm} NM</div>` : ''}</div>
          ${runwayHtml(icao, m?.wind)}
          <span class="aw-btns">${_atisBtn(icao)}<button class="aw-refr" id="refr-${icao}">↻</button></span>
        </div>
        ${offline}
        ${_altnHtml(icao)}
        ${cells}
        <div class="aw-sec">METAR${_notesBtn(rk, rmk)}</div>
        <div class="aw-raw">${colorizeWx(_stripWxType(c.metar) || '—')}</div>
        ${_notesList(rk, rmk)}
        ${tafFormatted ? `<div class="aw-sec">TAF${_notesBtn(tk, tn)}</div>${line}<div class="aw-raw aw-taf">${colorizeWx(_stripWxType(tafFormatted))}</div>${_notesList(tk, tn)}` : ''}
      </div>
    </div>`;
}

// 美式寫法翻譯：預設完全收起，按標題旁的「說明」才展開；認不得的標「未解讀」
const _notesOpen = new Set();
const _notesBtn = (key, items) => (items.length ? `<button type="button" class="aw-note-btn" data-notes="${key}" aria-expanded="${_notesOpen.has(key)}">說明</button>` : '');
const _notesList = (key, items) => (items.length ? `<div class="aw-notes" data-notes-for="${key}" ${_notesOpen.has(key) ? '' : 'hidden'}>${items.map(x => `<div${x.warn ? ' class="warn"' : ''}><b>${_escHtml(x.code)}</b><span${x.text === null ? ' class="unk"' : ''}>${x.text === null ? '未解讀' : _escHtml(x.text)}</span></div>`).join('')}</div>` : '');

// 備降航路（OFP）：距離、時間、高度、油量與航路
function _altnHtml(icao) {
  const a = store.briefing?.altnRoutes?.find(r => toICAO(r.icao) === icao);
  if (!a) return '';
  const facts = [a.dist && `${a.dist} NM`, a.min && hhmm(a.min), a.fl && `FL${a.fl}`, a.fuel && `${a.fuel.toLocaleString()} kg`].filter(Boolean).join('・');
  return `<div class="aw-alt"><div><small>備降航路　${facts}</small>${a.route ? `<p>${_escHtml(a.route)}</p>` : ''}</div>${a.points?.length > 1 ? '<button type="button" data-altmap>看地圖</button>' : ''}</div>`;
}

const _escHtml = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');

const CAT_COLOR = { VFR: '#4ade80', MVFR: '#60a5fa', IFR: '#f87171', LIFR: '#e879f9' };
const STALE_MIN = 90;
let _findText = '';                       // 查詢欄位輸入到一半的內容
let _finding = false;                     // 是否展開手動查詢
let _fleetWx = { at: 0, got: 0, metars: {} };     // 核准機場的 METAR（只供地圖）
let _fleetBusy = false;

// 目前分類：逾 90 分鐘的觀測不當成現況
function _catNow(raw, fetchedAt) {
  if (!raw) return { cat: null };
  const obs = metarObsTime(raw, fetchedAt);
  if (!obs || Date.now() - obs > STALE_MIN * 60000) return { cat: null, stale: true };
  return { cat: _flightCat(raw) };
}
const _rawOf = icao => {
  const c = store.wxData[icao];
  return c?.metar ? { raw: c.metar, at: c.fetchedAt } : { raw: _fleetWx.metars[icao], at: _fleetWx.got };
};
const _llOf = icao => airportLatLon(icao) || opspecs()?.airports[icao]?.slice(0, 2) || null;
const _route = () => { const b = store.briefing; return mainRoute(b?.routePoints, b && _llOf(toICAO(b.dest))); };

// 航路機場大約幾點最接近（依表定時間與航程比例，取整 10 分鐘）
function _passing(icao) {
  const b = store.briefing, at = alongRoute(_route(), _llOf(icao)), ft = b && flightTimes(b.date, b.times?.std, b.times?.sta);
  if (!at || !ft) return null;
  const t = Math.round((ft.off + 15 * 60000 + at.frac * Math.max(0, ft.on - ft.off - 25 * 60000)) / 600000) * 600000;
  return { at: t, nm: at.nm };
}

function _renderMetar(panel) {
  const apts = sortByRoute(_airports(), _route(), _llOf);
  if (apts.length && !_metarActiveIcao) _metarActiveIcao = apts[0].icao;

  // 手動查詢的機場不一定在清單內
  const activeRole = apts.find(a => a.icao === _metarActiveIcao)?.role || '';
  const focused = document.activeElement?.id === 'metar-icao';

  const btn = ({ icao, role }) => {
    const c = store.wxData[icao], { cat, stale } = _catNow(c?.metar, c?.fetchedAt);
    const txt = cat === 'UNKN' ? '不明' : cat || (stale ? '過時' : c?.loading ? '…' : '無');
    const kind = /^(DEP|DEST|ALTN)$/.test(role) ? 'key' : /^ALT/.test(role) ? 'key alt2' : 'way';
    return `<button type="button" class="apt ${kind} c-${(cat || 'none').toLowerCase()}" data-icao="${icao}" aria-pressed="${icao === _metarActiveIcao}" style="--c:${CAT_COLOR[cat] || 'var(--text3)'}">
      <b>${icao}</b><small>${role === 'WX' ? '' : `<span>${role}</span>`}<i>${txt}</i></small></button>`;
  };

  panel.innerHTML = `
    <div class="apt-grid">${apts.map(btn).join('')}
      <button type="button" class="apt apt-tool" data-map>${icon('map', 16)}地圖</button>
      <button type="button" class="apt apt-tool" data-find aria-expanded="${_finding}">${icon('search', 16)}查詢</button></div>
    ${_finding ? `<div class="apt-find"><input class="input input-upper" id="metar-icao" placeholder="ICAO / IATA" aria-label="查詢其他機場"><button type="button" class="btn btn-ghost btn-sm" id="btn-metar-go">查詢</button></div>` : ''}
    <div id="metar-card-wrap">
      ${_metarActiveIcao ? _awCard(_metarActiveIcao, activeRole) : `
        <div class="state-screen" style="min-height:20vh">
          <div class="state-icon">${icon('cloud', 44)}</div>
          <div class="state-sub">查詢航班後自動帶入起、訖、備降機場</div>
        </div>`}
    </div>`;

  panel.querySelectorAll('.apt[data-icao]').forEach(b => { b.onclick = () => _pickAirport(b.dataset.icao); });
  panel.querySelector('[data-map]').onclick = () => _openMap();
  panel.querySelector('[data-altmap]')?.addEventListener('click', () => _openMap(_metarActiveIcao));
  panel.querySelector('[data-find]').onclick = () => { _finding = !_finding; _renderMetar(panel); panel.querySelector('#metar-icao')?.focus(); };

  // 跑道資料第一次用到才載入，載完補畫
  if (!runwaysReady()) loadRunways().then(() => { if (runwaysReady() && panel.isConnected) _renderMetar(panel); });

  apts.forEach(({ icao }) => { if (!store.wxData[icao]) preloadMetarForFlight([icao]).catch(() => {}); });

  if (_metarActiveIcao) _bindCard(panel, _metarActiveIcao);
  if (wxMapOpen()) updateWxMap(_mapState());

  const input = panel.querySelector('#metar-icao');
  if (!input) return;
  input.value = _findText;
  input.oninput = () => { _findText = input.value; };
  if (focused) input.focus();
  const go = () => { const icao = toICAO(input.value.trim().toUpperCase()); if (/^[A-Z]{4}$/.test(icao)) { _finding = false; _findText = ''; input.blur(); _pickAirport(icao); } else showToast('請輸入 ICAO 或 IATA 代碼', true); };
  panel.querySelector('#btn-metar-go').onclick = go;
  input.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
}

// 天氣卡的互動：TAF 時間軸、跑道、D-ATIS、重新整理（天氣頁與 iPad 地圖共用）
function _bindCard(root, icao) {
  const wx = store.wxData[icao];
  if (wx?.taf) bindTafLine(root, wx.taf, wx.fetchedAt);
  bindRunways(root, () => { const raw = store.wxData[icao]?.metar; return raw ? decodeMetar(raw).wind : null; });
  root.querySelectorAll('[data-notes]').forEach(b => {
    b.onclick = () => {
      const key = b.dataset.notes, on = !_notesOpen.has(key);
      _notesOpen[on ? 'add' : 'delete'](key);
      b.setAttribute('aria-expanded', on);
      root.querySelector(`[data-notes-for="${key}"]`).hidden = !on;
    };
  });
  root.querySelector('.aw-atis')?.addEventListener('click', () => _openAtis(icao));
  root.querySelector('.aw-btns .aw-refr')?.addEventListener('click', () => {
    showToast(`更新 ${icao}…`);
    preloadMetarForFlight([icao], { force: true }).then(_refreshMap).catch(() => {});
  });
}
const _refreshMap = () => { if (wxMapOpen()) updateWxMap(_mapState()); };

// iPad 地圖旁的完整天氣。內容沒變就不重畫，保留捲動位置與正在拖的時間軸
function _mapDetail(el, icao, role, tags, brief) {
  const c = store.wxData[icao];
  const key = JSON.stringify([_flightKey, icao, role, tags, c, runwaysReady(), store.briefing?.altnRoutes?.length, c?.metar ? '' : brief, Math.floor(Date.now() / 300000)]);
  if (el._key !== key) {
    const box = el.parentElement, top = el._icao === icao ? box.scrollTop : 0;
    el._key = key;
    el._icao = icao;
    el.innerHTML = `<div class="wx-map-tags">${tags.map(t => `<span>${_escHtml(t)}</span>`).join('')}</div>${_awCard(icao, role)}${!c?.metar && brief ? brief : ''}`;
    box.scrollTop = top;
    _bindCard(el, icao);
    el.querySelector('[data-altmap]')?.addEventListener('click', () => showAltnRoute(icao));
  }
  if (el._asked === icao) return;
  el._asked = icao;
  preloadMetarForFlight([icao]).then(_refreshMap).catch(() => {});   // 核准機場原本只有 METAR，補抓 TAF
}

function _pickAirport(icao) {
  _metarActiveIcao = icao;
  const el = document.getElementById('wx-metar-section');
  if (el) _renderMetar(el);
  else { _wxView = 'metar'; document.querySelector('#fc-subtabs [data-tab=weather]')?.click(); }   // 從 Briefing 的地圖點進來
  if (!store.wxData[icao] || store.wxData[icao].error) preloadMetarForFlight([icao]).catch(() => {});
}

// ── 全螢幕地圖 ───────────────────────────────────────────────────
function _mapState() {
  const b = store.briefing || store.flight, data = opspecs(), fleet = fleetOf(store.briefing), ok = fleetAirports(data, fleet);
  const brief = _airports(), seen = new Set(brief.map(a => a.icao));
  // 手動查詢的機場也畫出來，才知道它在哪裡
  if (_metarActiveIcao && !seen.has(_metarActiveIcao)) { brief.push({ icao: _metarActiveIcao, role: '' }); seen.add(_metarActiveIcao); }
  const cat = icao => { const { raw, at } = _rawOf(icao); return _catNow(raw, at).cat; };
  const airports = [
    ...brief.map(a => ({ ...a, brief: true, ll: _llOf(a.icao) })),
    ...ok.filter(a => !seen.has(a.icao)).map(a => ({ icao: a.icao, role: '', ll: a.ll })),
  ].filter(a => a.ll).map(a => ({ ...a, cat: cat(a.icao) }));
  const codes = Object.fromEntries(ok.map(a => [a.icao, a.code]));
  const roles = Object.fromEntries(brief.map(a => [a.icao, a.role]));
  const approval = icao => (ok.length ? (codes[icao] ? `核准：${codeText(codes[icao])}` : '不在本機型核准名單') : '');
  const rawHtml = icao => { const { raw } = _rawOf(icao); return raw ? `<p>${colorizeWx(_stripWxType(raw))}</p>` : ''; };
  return {
    detail: (el, icao) => _mapDetail(el, icao, roles[icao] || '', [approval(icao) || '顏色不代表公司 minima'], rawHtml(icao)),
    key: _flightKey || '', airports, routePoints: _route(), active: _metarActiveIcao,
    altn: (store.briefing?.altnRoutes || []).filter(a => a.points?.length > 1).map(a => ({ icao: toICAO(a.icao), points: a.points, main: toICAO(a.icao) === mainAltn(store.briefing) })),
    title: [b ? `${toICAO(b.dep)} → ${toICAO(b.dest)}` : '航路天氣', fleetName(fleet)].filter(Boolean).join(' · '),
    note: ok.length ? `核准機場：OpSpecs R${data.rev}（${data.effective} 生效）・顏色不代表公司 minima`
      : `${!fleet ? '沒有本班機型' : '尚未取得核准機場名單'}，只顯示簡報機場・顏色不代表公司 minima`,
    summary: icao => {
      const { raw, at } = _rawOf(icao), { cat: k, stale } = _catNow(raw, at), obs = raw ? metarObsTime(raw, at) : null;
      const role = roles[icao], tags = [role && role !== 'WX' ? role : role === 'WX' ? '航路' : '', approval(icao)].filter(Boolean);
      return `<h3>${icao}<span style="color:${CAT_COLOR[k] || 'var(--text2)'};font-weight:800">${k === 'UNKN' ? '無法判定' : k || (stale ? '資料過時' : '無 METAR')}</span>${tags.map(t => `<span>${t}</span>`).join('')}${obs ? `<span>${ageLabel(Math.max(0, Math.floor((Date.now() - obs) / 60000)))} 前</span>` : ''}</h3>
        ${rawHtml(icao)}`;
    },
    onOpen: _pickAirport,
  };
}

// focusAltn：直接放大到某條備降航路
async function _openMap(focusAltn = '') {
  if (!runwaysReady()) await loadRunways();
  openWxMap({ ..._mapState(), focusAltn, active: focusAltn || _metarActiveIcao });
  await loadOpspecs();
  if (!wxMapOpen()) return;
  updateWxMap(_mapState());
  _loadFleetWx();
}

// 核准機場一次取回，10 分鐘內不重抓；失敗時保留舊資料，逾時會自動變灰
async function _loadFleetWx() {
  const own = new Set(_airports().map(a => a.icao));
  const want = fleetAirports(opspecs(), fleetOf(store.briefing)).map(a => a.icao).filter(i => !own.has(i));
  if (!want.length || _fleetBusy || (Date.now() - _fleetWx.at < 10 * 60000 && want.every(i => i in _fleetWx.metars))) return;
  _fleetBusy = true;
  try {
    const { metars, failed } = await fetchMetars(want);
    // 沒問到的保留舊資料（逾時會變灰），並讓下次開啟地圖時再試
    const kept = failed.filter(i => _fleetWx.metars[i]).map(i => [i, _fleetWx.metars[i]]);
    _fleetWx = { at: failed.length ? 0 : Date.now(), got: Date.now(), metars: Object.fromEntries([...want.filter(i => !failed.includes(i)).map(i => [i, metars[i] || null]), ...kept]) };
    if (failed.length) showToast(`${failed.length} 個核准機場的天氣沒問到，稍後再開地圖會重試`, true);
    if (wxMapOpen()) updateWxMap(_mapState());
  } catch {
    showToast('核准機場天氣暫時無法更新', true);
  }
  _fleetBusy = false;
}

// ══════════════════════════════════════════════════════════════════
// D-ATIS
// ══════════════════════════════════════════════════════════════════

function _openAtis(icao) {
  _atisShown = icao;
  const box = _sheet(`${icao} D-ATIS`, '<button type="button" class="aw-refr" aria-label="重新整理">↻</button>');
  box.querySelector('.wc-body').id = 'atis-result';
  box.querySelector('.aw-refr').onclick = () => _loadAtis(icao);
  const c = _atisCache[icao];
  if (c && !c.error && (c.loading || Date.now() - (c.at || 0) < 5 * 60000)) _updateAtisResult(icao);
  else _loadAtis(icao);
}

async function _loadAtis(icao) {
  if (_atisPending.has(icao)) return _updateAtisResult(icao);   // 已在查詢中，等它
  _atisPending.add(icao);
  _atisCache[icao] = { loading: true };
  _updateAtisResult(icao);

  try {
    const data = await fetchAtis(icao);
    _atisCache[icao] = {
      sections:  data.sections || [],
      at:        Date.now(),
      loading:   false,
      error:     data.error ? `查詢失敗：${data.error}` : null,
    };
  } catch (e) {
    _atisCache[icao] = { loading: false, error: e.message, at: Date.now() };
  }

  _atisPending.delete(icao);
  _updateAtisResult(icao);
}

function _updateAtisResult(icao) {
  const res = document.getElementById('atis-result');
  if (!res || icao !== _atisShown) return;   // 已關閉或改看別的機場，晚到的結果不可蓋過去
  const c = _atisCache[icao];

  if (!c || c.loading) {
    res.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;color:var(--text2);font-size:13px">
        <div class="spinner" style="width:18px;height:18px;border-width:2px"></div>
        查詢 ${icao} ATIS…
      </div>`;
    return;
  }

  if (c.error) {
    res.innerHTML = `<div class="err-msg">${icao} — ${_atisEsc(c.error)}</div>`;
    return;
  }

  // Filter out METAR/TAF — those are shown in the METAR/TAF tab
  const atisOnly = (c.sections || []).filter(s => !/^(metar|taf|speci)$/i.test(s.title.trim()));

  if (!atisOnly.length) {
    res.innerHTML = `
      <div class="card">
        <div style="color:var(--text3);font-size:13px">${icao} 目前無 D-ATIS 資料<br>
          <span style="font-size:12px">請使用 ACARS 或無線電確認</span>
        </div>
      </div>`;
    return;
  }

  const card = s => {
    const age = atisAge(s.receivedAt);
    const ic = s.kind === 'arr' ? 'land' : s.kind === 'dep' ? 'plane' : 'radio';
    return `
    <div class="card" style="margin-bottom:10px">
      <div class="card-title" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <span>${icon(ic, 16)} ${_atisEsc(s.title)}</span>
        <span style="font-size:12px;font-weight:${age.old ? 700 : 400};color:var(${age.old ? '--amber' : '--text3'});margin-left:auto">${age.text}</span>
      </div>
      <div class="route-box" style="color:var(--text);font-size:12px;line-height:1.8;white-space:pre-wrap">${_atisEsc(s.text)}</div>
    </div>`;
  };
  const older = atisOnly.filter(s => s.older);
  res.innerHTML = atisOnly.filter(s => !s.older).map(card).join('') + (older.length ? `
    <details><summary style="min-height:44px;display:flex;align-items:center;cursor:pointer;color:var(--text2);font-size:13px">▸ 較舊版本（${atisAge(older[0].receivedAt).text}）</summary>${older.map(card).join('')}</details>` : '');
}

const _atisEsc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// ══════════════════════════════════════════════════════════════════
// OFP Charts (ported from PlanFlight charts.html)
// TODO: 未來可加入 Windy 嵌入式地圖作為補充天氣視覺化
// ══════════════════════════════════════════════════════════════════

// 所有「看圖」的內容都在這裡：OFP 圖、天氣圖、日本航空圖、颱風，以及 WNI
const CHART_TABS = [['ofp', 'OFP'], ['turb', '亂流'], ['asia', '亞洲地面'], ['near', '日本地面'], ['jp', '日本航空'], ['tc', '颱風']];
let _chartTab = 'ofp';

function _renderCharts(panel) {
  panel.innerHTML = `<div class="chart-tabs">${CHART_TABS.map(([id, t]) => `<button type="button" data-tab-id="${id}" ${id === _chartTab ? 'aria-current="page"' : ''}>${t}</button>`).join('')}
    <button type="button" class="wni" ${store.briefing?.icaoFpl ? '' : 'disabled'}>複製 FPL・開 WNI ↗</button></div><div></div>`;
  panel.querySelectorAll('[data-tab-id]').forEach(b => { b.onclick = () => { _chartTab = b.dataset.tabId; _renderCharts(panel); }; });
  panel.querySelector('.wni').onclick = _openWni;
  const body = panel.lastElementChild;
  if (_chartTab === 'ofp') _renderChart(body);
  else if (_chartTab === 'turb') _renderTurbli(body);
  else if (_chartTab === 'jp') _renderJapan(body);
  else _renderSigwx(body, _chartTab);
}

// 日本氣象廳航空圖：網址固定、內容定時更新，圖上印有有效時間
const JP_CHARTS = [
  ['fbjp/fbjp.png', '日本國內 SIGWX 預報（FBJP）'],
  ['ajpn_cmnt/qyya83.png', '福岡 FIR 亂流・積雨雲・噴流'],
  ['ajpn_cmnt/qyya86-0.png', '日本各機場天氣重點（日文）'],
];
function _renderJapan(panel) {
  const tick = Math.floor(Date.now() / 600000);   // 每 10 分鐘換一次網址，避免看到舊圖
  panel.innerHTML = JP_CHARTS.map(([f, t]) => `<figure class="jp-chart"><figcaption>${t}</figcaption><div><img src="https://www.data.jma.go.jp/airinfo/data/pict/${f}?t=${tick}" alt="${t}" loading="lazy"></div></figure>`).join('') + '<p class="jp-src">來源：日本氣象廳・點圖放大</p>';
  panel.querySelectorAll('img').forEach(img => {
    img.onclick = () => img.classList.toggle('zoom');
    img.onerror = () => { img.parentElement.innerHTML = '<p class="jp-err">圖片無法載入</p>'; };
  });
}

function _renderChart(panel) {
  const b = store.briefing;

  if (!b?.legId) {
    panel.innerHTML = `
      <div class="state-screen" style="min-height:30vh">
        <div class="state-icon">${icon('map', 44)}</div>
        <div class="state-title">尚未載入 OFP</div>
        <div class="state-sub">請先在主畫面查詢航班以載入圖表。</div>
      </div>`;
    return;
  }

  const token = storage.getLidoToken();
  if (!token) {
    panel.innerHTML = `
      <div class="state-screen" style="min-height:30vh">
        <div class="state-icon">${icon('alert', 44)}</div>
        <div class="state-title">LIDO 未連線</div>
        <div class="state-sub">請等待首頁自動連線後再試，或點「重新連線」。</div>
      </div>`;
    return;
  }

  // Build infobar
  const infoHtml = `
    <div style="font-size:12px;color:var(--text2);padding:0 0 8px;display:flex;gap:6px;align-items:center;flex-wrap:wrap">
      <span style="font-size:11px;font-weight:700;padding:2px 6px;border-radius:4px;background:rgba(255,255,255,.1);color:var(--text2)">OFP</span>
      <strong>${b.flightNumber || ''}</strong>
      ${toICAO(b.dep) || ''}→${toICAO(b.dest) || ''}
      <span style="color:var(--text3)">${b.date || ''}</span>
    </div>`;

  panel.innerHTML = infoHtml + `
    <div id="chart-group-tabs" style="display:flex;overflow-x:auto;gap:6px;padding-bottom:6px;scrollbar-width:none;margin-bottom:6px"></div>
    <div id="chart-sub-tabs"   style="display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin-bottom:10px;display:none"></div>
    <div id="chart-wrap" style="background:var(--surface);border:1px solid var(--border);border-radius:12px;overflow:hidden;min-height:200px">
      <div style="display:flex;flex-direction:column;align-items:center;gap:10px;padding:60px 20px;color:var(--text2);font-size:12px">
        <div class="spinner"></div>
        <span>載入圖表清單…</span>
      </div>
    </div>
    <div style="display:flex;justify-content:center;gap:12px;padding:8px 0 4px">
      <button class="btn btn-ghost btn-sm" id="chart-zoom-out">－</button>
      <button class="btn btn-ghost btn-sm" id="chart-zoom-reset">⤢</button>
      <button class="btn btn-ghost btn-sm" id="chart-zoom-in">＋</button>
    </div>`;

  // Zoom controls
  const _doZoom = dir => {
    const img = panel.querySelector('#chart-img');
    if (!img) return;
    if (dir === 0) { _chartZoom = 1.0; img.style.width = '100%'; img.style.cursor = 'zoom-in'; }
    else {
      _chartZoom = dir > 0 ? Math.min(_chartZoom * 1.5, 5) : Math.max(_chartZoom / 1.5, 0.5);
      if (_chartZoom <= 1.0) { _chartZoom = 1.0; img.style.width = '100%'; img.style.cursor = 'zoom-in'; }
      else { img.style.width = (img.naturalWidth * _chartZoom) + 'px'; img.style.cursor = 'zoom-out'; }
    }
  };
  panel.querySelector('#chart-zoom-out').onclick   = () => _doZoom(-1);
  panel.querySelector('#chart-zoom-reset').onclick = () => _doZoom(0);
  panel.querySelector('#chart-zoom-in').onclick    = () => _doZoom(1);

  // Parse flight number + date from legId: JX.725.13May2026.TPE.KUL.
  const m = b.legId.match(/JX\.(\d+)\.(\d+)([A-Za-z]+)(\d+)\./);
  const flight = (b.flightNumber || '').replace(/[^0-9]/g, '');
  const monthMap = {jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12'};
  const date = m ? m[4] + (monthMap[m[3].toLowerCase()] || '00') + m[2].padStart(2,'0') : (b.date || '');

  // Fetch chart list
  workerFetch(`${WORKER}/charts?sessionToken=${encodeURIComponent(token)}&flight=${flight}&date=${date}&legId=${encodeURIComponent(b.legId)}`, { signal: AbortSignal.timeout(30000) })
    .then(async r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      _chartsData  = await r.json();
      _activeGroup = 0;
      _activeSub   = 0;
      _chartZoom   = 1.0;
      // Log available categories for debugging VAA/TCA mismatches
      if (_chartsData.availableCategories?.length) {
        console.log('[Charts] LIDO categories:', _chartsData.availableCategories.join(', '));
      }
      _renderChartGroups(panel, token);
      _selectChartGroup(panel, token, 0);
    })
    .catch(e => {
      panel.querySelector('#chart-wrap').innerHTML =
        `<div style="color:var(--text3);font-size:13px;padding:40px;text-align:center">圖表載入失敗：${e.message}</div>`;
    });
}

function _renderChartGroups(panel, token) {
  const tabs = panel.querySelector('#chart-group-tabs');
  tabs.innerHTML = '';
  (_chartsData?.charts || []).forEach((g, i) => {
    const btn = document.createElement('button');
    btn.className = `chart-group-btn${i === 0 ? ' active' : ''}`;
    btn.textContent = g.group;
    btn.onclick = () => _selectChartGroup(panel, token, i);
    tabs.appendChild(btn);
  });
}

function _selectChartGroup(panel, token, idx) {
  _activeGroup = idx;
  _activeSub   = 0;
  _chartZoom   = 1.0;
  panel.querySelectorAll('.chart-group-btn').forEach((b, i) => b.classList.toggle('active', i === idx));

  const group = _chartsData?.charts?.[idx];
  if (!group) return;

  // Sub-tabs
  const subEl = panel.querySelector('#chart-sub-tabs');
  subEl.innerHTML = '';
  if (group.files.length > 1) {
    subEl.style.display = 'flex';
    group.files.forEach((f, i) => {
      const btn = document.createElement('button');
      btn.className = `chart-sub-btn${i === 0 ? ' active' : ''}`;
      btn.textContent = f.label || `圖${i + 1}`;
      btn.onclick = () => {
        _activeSub = i;
        _chartZoom = 1.0;
        panel.querySelectorAll('.chart-sub-btn').forEach((b, j) => b.classList.toggle('active', j === i));
        _renderChartImage(panel, token, idx, i);
      };
      subEl.appendChild(btn);
    });
  } else {
    subEl.style.display = 'none';
  }

  _renderChartImage(panel, token, idx, 0);
}

function _renderChartImage(panel, token, groupIdx, subIdx) {
  const group = _chartsData?.charts?.[groupIdx];
  const file  = group?.files?.[subIdx];
  const wrap  = panel.querySelector('#chart-wrap');
  if (!file) { wrap.innerHTML = '<div style="padding:40px;text-align:center;color:var(--text3)">無圖表資料</div>'; return; }

  wrap.innerHTML = `
    <div style="display:flex;flex-direction:column;align-items:center;gap:10px;padding:60px 20px;color:var(--text2);font-size:12px">
      <div class="spinner"></div><span>載入圖表…</span>
    </div>`;

  const src = `${WORKER}/chart?sessionToken=${encodeURIComponent(token)}&legId=${encodeURIComponent(_chartsData.legId)}&cat=${encodeURIComponent(file.cat)}&fileId=${encodeURIComponent(file.fileId)}`;
  workerFetch(src, { signal: AbortSignal.timeout(45000) })
    .then(async r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const ct   = r.headers.get('content-type') || '';
      const blob = await r.blob();
      const url  = URL.createObjectURL(blob);
      if (ct.includes('pdf')) {
        wrap.innerHTML = `<div style="height:calc(100vh - 260px);overflow:hidden">
          <object data="${url}" type="application/pdf" width="100%" height="100%" style="border:none;display:block">
            <div style="padding:40px;text-align:center;color:var(--text3)">PDF 無法顯示</div>
          </object></div>`;
      } else {
        wrap.innerHTML = `<div style="overflow:auto;-webkit-overflow-scrolling:touch;background:#1a1f2e">
          <img id="chart-img" src="${url}" alt="${file.label || ''}"
            style="display:block;width:100%;cursor:zoom-in"
            onclick="this.style.width=this.style.width==='100%'?this.naturalWidth*2+'px':'100%'">
        </div>`;
      }
    })
    .catch(e => {
      wrap.innerHTML = `<div style="padding:40px;text-align:center;color:var(--text3)">載入失敗：${e.message}</div>`;
    });
}

// ══════════════════════════════════════════════════════════════════
// SIGWX / Typhoon Charts
// ══════════════════════════════════════════════════════════════════

const JMA_LIST_URL  = 'https://www.jma.go.jp/bosai/weather_map/data/list.json';
const JMA_PNG_BASE  = 'https://www.jma.go.jp/bosai/weather_map/data/png/';
const JMA_MAP_URL   = 'https://www.jma.go.jp/bosai/weather_map/#lang=en';
// CWA typhoon: correct path (V8/C/P, not V8/C/W)
const CWA_TYPHOON   = 'https://www.cwa.gov.tw/V8/C/P/Typhoon/TY_NEWS.html';
const CWA_GIS_URL   = 'https://app.cwa.gov.tw/web/obsmap/typhoon.html';

// Fetch JMA list.json and return {near:{now,ft24,ft48}, asia:{...}}
async function _fetchJmaList() {
  const r = await fetch(JMA_LIST_URL, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`list.json HTTP ${r.status}`);
  return r.json();
}

function _jmaLatestUrl(list, category, timeKey) {
  const files = list?.[category]?.[timeKey] || [];
  if (!files.length) return null;
  return JMA_PNG_BASE + files[files.length - 1];
}

function _jmaImgWrap(id, label) {
  return `
    <div id="${id}-wrap" style="border-radius:8px;overflow:hidden;background:#0a0f18;margin-top:8px;min-height:80px;display:flex;align-items:center;justify-content:center">
      <div class="spinner" style="width:24px;height:24px"></div>
    </div>
    <div style="font-size:12px;color:var(--text3);margin-top:4px">${label}</div>`;
}

function _setJmaImg(panel, wrapId, url, altText) {
  const wrap = panel.querySelector(`#${wrapId}-wrap`);
  if (!wrap) return;
  if (!url) {
    wrap.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text3);font-size:12px">無資料</div>`;
    return;
  }
  const img = document.createElement('img');
  img.src   = url;
  img.alt   = altText;
  img.style.cssText = 'width:100%;display:block;cursor:zoom-in';
  img.onclick = () => { img.style.width = img.style.width === '100%' ? '200%' : '100%'; };
  img.onerror = () => {
    wrap.innerHTML = `<div style="padding:20px;text-align:center;color:var(--text3);font-size:12px">圖片載入失敗 — <a href="${JMA_MAP_URL}" target="_blank" style="color:#c49a3c">JMA ↗</a></div>`;
  };
  wrap.innerHTML = '';
  wrap.appendChild(img);
}

// SIGWX inner sub-tab state
let _jmaActiveNear    = 'now';
let _jmaActiveAsia    = 'now';
let _jmaListCache     = null;   // shared across tab switches

function _timeToggleBar(cls, activeKey) {
  return ['now', 'ft24', 'ft48'].map(k => `
    <button class="btn btn-ghost btn-sm ${cls}" data-key="${k}"
      style="font-size:12px;padding:2px 7px;${k === activeKey ? 'border-color:#c49a3c;color:#c49a3c;' : ''}">
      ${k === 'now' ? 'Current' : k === 'ft24' ? '+24h' : '+48h'}
    </button>`).join('');
}

// ══════════════════════════════════════════════════════════════════
// WNI Flight Plan Editor
// ══════════════════════════════════════════════════════════════════

const WNI_URL = 'https://flight-plan-editor.weathernews.com/flight_plan_editor/';

async function _openWni() {
  try {
    await navigator.clipboard.writeText(store.briefing.icaoFpl);
    showToast('ICAO FPL 已複製 — 在 WNI 貼上後按 Apply');
  } catch {
    showToast('FPL 複製失敗', true);
  }
  // 從 iOS 主畫面開啟時，window.open 只會疊一個暫時視窗，關掉就登出；改跳到真正的 Safari，分頁才能留著
  if (navigator.standalone === true) location.href = `x-safari-${WNI_URL}`;
  else window.open(WNI_URL, '_blank');
}

function _renderSigwx(panel, which) {
  if (which === 'tc') return _renderTyphoon(panel);
  const near = which === 'near';
  let seq = 0;
  const load = async key => {
    const my = ++seq;
    if (near) _jmaActiveNear = key; else _jmaActiveAsia = key;
    panel.querySelectorAll('.jma-t').forEach(b => { const on = b.dataset.key === key; b.style.borderColor = b.style.color = on ? '#c49a3c' : ''; });
    try {
      if (!_jmaListCache || Date.now() - _jmaListCache.at > 10 * 60000) _jmaListCache = { at: Date.now(), list: await _fetchJmaList() };
      if (my === seq) _setJmaImg(panel, 'jma', _jmaLatestUrl(_jmaListCache.list, which, key), `JMA ${which} ${key}`);
    } catch (e) {
      const wrap = panel.querySelector('#jma-wrap');
      if (wrap && my === seq) wrap.innerHTML = `<div style="padding:16px;text-align:center;color:var(--text3);font-size:12px">載入失敗：${e.message}</div>`;
    }
  };
  const now = near ? _jmaActiveNear : _jmaActiveAsia;
  panel.innerHTML = `
    <div class="card">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:6px">
        <span style="font-size:13px;font-weight:700;color:var(--text)">${near ? 'JMA 日本天氣圖' : 'JMA 亞洲地面天氣圖'}</span>
        <div style="display:flex;gap:5px;flex-wrap:wrap">${_timeToggleBar('jma-t', now)}
          <a href="${JMA_MAP_URL}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm" style="font-size:12px;padding:2px 7px">JMA ↗</a>
        </div>
      </div>
      ${_jmaImgWrap('jma', near ? '日本近海分析圖 · 點擊放大' : '日本氣象廳 · 每 6 小時更新 · 點擊放大')}
    </div>`;
  panel.querySelectorAll('.jma-t').forEach(b => { b.onclick = () => load(b.dataset.key); });
  load(now);
}

function _renderTyphoon(panel) {
  panel.innerHTML = `
      <div class="card" style="padding:0;overflow:hidden">
        <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px 8px">
          <span style="font-size:13px;font-weight:700;color:var(--text)">颱風路徑圖 CWA</span>
          <div style="display:flex;gap:5px">
            <a href="${CWA_GIS_URL}" target="_blank" rel="noopener"
               class="btn btn-ghost btn-sm" style="font-size:12px;padding:2px 7px">GIS ↗</a>
            <a href="${CWA_TYPHOON}" target="_blank" rel="noopener"
               class="btn btn-ghost btn-sm" style="font-size:12px;padding:2px 7px">CWA ↗</a>
          </div>
        </div>
        <div style="background:#0a0f18">
          <iframe id="typhoon-iframe"
            src="${CWA_GIS_URL}?_t=${Date.now()}"
            style="width:100%;height:calc(100vh - 260px);min-height:400px;border:none;display:block"
            title="CWA Typhoon GIS" loading="lazy"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups">
          </iframe>
          <div id="typhoon-fallback" style="display:none;padding:32px;text-align:center">
            <div style="font-size:13px;color:var(--text2);margin-bottom:14px">iframe 受限，請外部開啟</div>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
              <a href="${CWA_GIS_URL}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">GIS 颱風圖 ↗</a>
              <a href="${CWA_TYPHOON}" target="_blank" rel="noopener" class="btn btn-ghost  btn-sm">CWA 颱風消息 ↗</a>
            </div>
          </div>
        </div>
        <div style="padding:5px 14px 8px;font-size:12px;color:var(--text3)">中央氣象署 CWA 即時資料（與航班日期無關）· 顯示最新颱風；颱風結束後 CWA 仍會保留最後一次路徑直到新颱風生成</div>
      </div>`;
  const iframe = panel.querySelector('#typhoon-iframe');
  let loaded = false;
  iframe.onload = () => { loaded = true; };
  setTimeout(() => { if (!loaded) { iframe.style.display = 'none'; panel.querySelector('#typhoon-fallback').style.display = 'block'; } }, 8000);
}

// ══════════════════════════════════════════════════════════════════
// Turbli
// ══════════════════════════════════════════════════════════════════

function _buildTurbliUrl(dep, dest, flt, date) {
  if (!dep || !dest) return 'https://turbli.com';
  const day = date || new Date().toISOString().slice(0, 10);
  // 帶上 JX-航班號，外部連結才會直接落在該航班頁（與 worker 抓的網址一致）
  const fltSeg = flt ? `JX-${flt}/` : '';
  return `https://turbli.com/${dep}/${dest}/${day}/${fltSeg}`;
}

async function _renderTurbli(panel) {
  const f = store.flight || {};
  const b = store.briefing;
  const depRaw  = b?.dep  || f?.dep  || '';
  const destRaw = b?.dest || f?.dest || '';
  const depIata  = toIATA(depRaw)  || depRaw;
  const destIata = toIATA(destRaw) || destRaw;
  const fltNo   = (b?.flightNumber || f?.flightNumber || '').replace(/^JX/i, '');
  const date    = _turbliDate();
  const extUrl  = depIata && destIata ? _buildTurbliUrl(depIata, destIata, fltNo, date) : 'https://turbli.com';

  if (!depIata || !destIata) {
    panel.innerHTML = `<div class="card"><div style="font-size:13px;color:var(--text3)">查詢航班後自動帶入亂流圖</div></div>`;
    return;
  }

  // Header + loading state
  panel.innerHTML = `
    <div class="card" style="padding:0;overflow:hidden">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 14px 10px">
        <div>
          <div style="font-size:16px;font-weight:800;color:var(--gold);font-family:'JetBrains Mono',monospace">${depIata} → ${destIata}</div>
          <div style="font-size:12px;color:var(--text3)">亂流預測 · ECMWF · turbli.com${fltNo ? ` · JX-${fltNo}` : ''}</div>
        </div>
        <a href="${extUrl}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm" style="font-size:12px;padding:3px 9px">turbli ↗</a>
      </div>
      <div id="turbli-body" style="padding:0 8px 10px">
        <div class="state-screen" style="min-height:30vh"><div class="state-icon">${icon('wind', 44)}</div><div class="state-title">載入亂流資料…</div></div>
      </div>
    </div>`;

  const body = panel.querySelector('#turbli-body');
  try {
    const key = `${fltNo}-${depIata}-${destIata}-${date}`, kept = _turbliCache[key];
    const d = kept && Date.now() - kept.at < 30 * 60000 ? kept.data : await _fetchTurbli(depIata, destIata, date, fltNo);
    if (d !== kept?.data) _turbliCache[key] = { at: Date.now(), data: d };
    if (!d.line?.length) {
      body.innerHTML = `
        <div class="state-screen" style="min-height:25vh">
          <div class="state-icon">${icon('wind', 44)}</div>
          <div class="state-title">此航班暫無亂流資料</div>
          <div class="state-sub">turbli 僅提供未來約 72 小時內的航班預報</div>
          <a href="${extUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm" style="margin-top:12px">在 turbli 查看 ↗</a>
        </div>`;
      return;
    }
    body.innerHTML = _turbliChartSvg(d) + `
      <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--text3);padding:8px 10px 2px">
        <span><span style="display:inline-block;width:14px;height:2px;background:#2c3e6b;vertical-align:middle;margin-right:4px"></span>沿預期航路亂流</span>
        <span><span style="display:inline-block;width:12px;height:8px;background:rgba(150,160,180,0.4);vertical-align:middle;margin-right:4px"></span>±2000ft / ±40nm 偏航範圍</span>
      </div>
      <div style="font-size:11px;color:var(--text3);line-height:1.5;padding:2px 10px 8px">
        縱軸為亂流強度 EDR（&lt;20 輕度、20–40 中度、&gt;40 中–強）；橫軸為起飛後經過的飛行時數。
        預報沿「相同航線與機型最近一班」的航跡計算，來源 ECMWF · turbli.com。
      </div>`;
  } catch (e) {
    body.innerHTML = `
      <div class="state-screen" style="min-height:25vh">
        <div class="state-icon">⚠️</div>
        <div class="state-title">載入失敗</div>
        <div class="state-sub">${String(e).slice(0,80)}</div>
        <a href="${extUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm" style="margin-top:12px">在 turbli 查看 ↗</a>
      </div>`;
  }
}

// 自繪 turbli 亂流圖（EDR）SVG
function _turbliChartSvg(d) {
  const line = d.line, up = d.upper || [], lo = d.lower || [];
  const n = line.length;
  const W = 900, H = 470;
  const mL = 64, mR = 18, mT = 46, mB = 56;
  const pw = W - mL - mR, ph = H - mT - mB;
  const yMax = 60;
  const X = i => mL + (i / (n - 1)) * pw;
  const Y = v => mT + ph - (Math.min(Math.max(v, 0), yMax) / yMax) * ph;

  // 亂流強度區帶（左側色條 + 全寬淡色背景）
  const zones = [
    { lo: 0,  hi: 20, label: 'light',   col: '#f7e8d2', bar: '#e9c8a0' },
    { lo: 20, hi: 40, label: 'moderate',col: '#f5d6ad', bar: '#e8a85a' },
    { lo: 40, hi: 60, label: 'mod-sev', col: '#f0c08a', bar: '#e08a3c' },
  ];
  let zoneRects = '', zoneBar = '', zoneLabels = '';
  for (const z of zones) {
    const y0 = Y(z.hi), y1 = Y(z.lo);
    zoneRects  += `<rect x="${mL}" y="${y0}" width="${pw}" height="${y1-y0}" fill="${z.col}" opacity="0.35"/>`;
    zoneBar    += `<rect x="${mL-14}" y="${y0}" width="14" height="${y1-y0}" fill="${z.bar}"/>`;
    zoneLabels += `<text x="${mL-7}" y="${(y0+y1)/2}" font-size="10" fill="#5a4a36" text-anchor="middle" transform="rotate(-90 ${mL-7} ${(y0+y1)/2})" font-weight="600">${z.label}</text>`;
  }

  // Y 軸刻度
  let yTicks = '';
  for (let v = 0; v <= 60; v += 10) {
    yTicks += `<line x1="${mL}" y1="${Y(v)}" x2="${W-mR}" y2="${Y(v)}" stroke="#d8dee8" stroke-width="0.7"/>
      <text x="${mL-18}" y="${Y(v)+3}" font-size="10" fill="#888" text-anchor="end">${v}</text>`;
  }

  // 偏航範圍 band（upper→lower 多邊形）
  let band = '';
  if (up.length === n && lo.length === n) {
    let pts = '';
    for (let i = 0; i < n; i++) pts += `${X(i).toFixed(1)},${Y(up[i]).toFixed(1)} `;
    for (let i = n - 1; i >= 0; i--) pts += `${X(i).toFixed(1)},${Y(lo[i]).toFixed(1)} `;
    band = `<polygon points="${pts.trim()}" fill="rgba(150,160,180,0.38)" stroke="none"/>`;
  }

  // 主線
  let linePts = '';
  for (let i = 0; i < n; i++) linePts += `${X(i).toFixed(1)},${Y(line[i]).toFixed(1)} `;
  const mainLine = `<polyline points="${linePts.trim()}" fill="none" stroke="#2c3e6b" stroke-width="2.2"/>`;

  // X 軸：以 time（UNIX 秒）算「經過飛行時數」，每 30 分鐘一刻度、整點加垂直格線與小飛機
  const axisY = mT + ph;
  let xTicks = '';
  const time = d.time;
  if (time && time.length === n && time[n-1] > time[0]) {
    const totalH = (time[n-1] - time[0]) / 3600;
    for (let h = 0; h <= totalH + 1e-6; h += 0.5) {
      const frac = h / totalH;
      if (frac > 1.0001) break;
      const x = mL + frac * pw;
      const isHour = Math.abs(h - Math.round(h)) < 1e-6;
      if (isHour) {
        xTicks += `<line x1="${x.toFixed(1)}" y1="${mT}" x2="${x.toFixed(1)}" y2="${axisY}" stroke="#c8d0dc" stroke-width="0.8" stroke-dasharray="3 3"/>`;
        xTicks += `<text x="${x.toFixed(1)}" y="${axisY-3}" font-size="13" fill="#aeb6c4" text-anchor="middle">✈</text>`;
        xTicks += `<text x="${x.toFixed(1)}" y="${axisY+17}" font-size="12" fill="#555" text-anchor="middle" font-weight="700">${Math.round(h)}</text>`;
      } else {
        xTicks += `<text x="${x.toFixed(1)}" y="${axisY+16}" font-size="9.5" fill="#9aa3b2" text-anchor="middle">:30</text>`;
      }
    }
  }
  // dep / dest 端點 + 軸標題
  const xLabels = `
    <text x="${mL}" y="${axisY+36}" font-size="12.5" fill="#333" text-anchor="start" font-weight="800">${d.dep}</text>
    <text x="${W-mR}" y="${axisY+36}" font-size="12.5" fill="#333" text-anchor="end" font-weight="800">${d.dest}</text>
    <text x="${mL+pw/2}" y="${axisY+36}" font-size="11" fill="#888" text-anchor="middle">Flight hours（飛行經過時數）</text>`;

  // 說明文字（警示）：彩色圓點 + 句子，對齊原圖
  const warn = (d.warning || '').replace(/[<>&]/g, '');
  const warnColor = /smooth|light/i.test(warn) ? '#16a34a' : /moderate/i.test(warn) ? '#e0902c' : /severe|strong/i.test(warn) ? '#dc2626' : '#6b7280';
  const header = warn
    ? `<circle cx="${W/2 - warn.length*3.4 - 14}" cy="22" r="7" fill="${warnColor}"/>
       <text x="${W/2 + 8}" y="27" font-size="15" fill="#333" text-anchor="middle" font-weight="700">${warn}</text>`
    : '';

  return `<div style="background:#fff;border-radius:8px;overflow:hidden">
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">
      <rect x="0" y="0" width="${W}" height="${H}" fill="#fff"/>
      ${zoneRects}${yTicks}${xTicks}${band}${mainLine}${zoneBar}${zoneLabels}${xLabels}${header}
    </svg>
  </div>`;
}

// ══════════════════════════════════════════════════════════════════
// Cold Temp
// ══════════════════════════════════════════════════════════════════

// ICAO Doc 8168 — OAT columns
const _COLD_OAT = [0, -10, -20, -30, -40, -50];
// HAA rows
const _COLD_HAA = [200, 300, 400, 500, 600, 700, 800, 900, 1000, 1500, 2000, 3000, 4000, 5000];
// Table values indexed as [haa_row_index][oat_col_index]
const _COLD_TBL = [
  [ 20,  20,  30,  40,  50,   60],  // 200
  [ 20,  30,  40,  50,  70,   80],  // 300
  [ 30,  40,  50,  70,  90,  100],  // 400
  [ 30,  50,  70,  90, 110,  130],  // 500
  [ 40,  60,  80, 100, 130,  150],  // 600
  [ 40,  70,  90, 120, 150,  180],  // 700
  [ 50,  80, 100, 140, 170,  210],  // 800
  [ 50,  90, 120, 150, 190,  230],  // 900
  [ 60, 100, 130, 170, 210,  260],  // 1000
  [ 90, 140, 190, 250, 310,  380],  // 1500
  [120, 180, 250, 320, 400,  490],  // 2000
  [170, 260, 360, 470, 580,  710],  // 3000
  [220, 340, 470, 610, 760,  920],  // 4000
  [270, 420, 570, 740, 920, 1120],  // 5000
];

// Snap HAA to nearest table row, interpolate OAT, round to nearest 10
// Returns { corr, haaIdx, cLoIdx, cHiIdx } for per-cell table highlighting
function _coldLookup(haa, oat) {
  if (oat >= 0) return { corr: 0, haaIdx: -1, cLoIdx: -1, cHiIdx: -1 };
  const oatC = Math.max(-50, Math.min(0, oat));
  const haaC = Math.max(_COLD_HAA[0], Math.min(_COLD_HAA[_COLD_HAA.length - 1], haa));

  // Snap to nearest HAA row
  let nearestIdx = 0, minDist = Infinity;
  _COLD_HAA.forEach((r, i) => { const d = Math.abs(r - haaC); if (d < minDist) { minDist = d; nearestIdx = i; } });

  // Interpolate between bounding OAT columns (descending: 0, -10, …)
  let cHi = _COLD_OAT.findIndex(c => c <= oatC);
  if (cHi < 0) cHi = _COLD_OAT.length - 1;
  const cLo = (cHi > 0 && _COLD_OAT[cHi] !== oatC) ? cHi - 1 : cHi;

  let corr;
  if (cLo === cHi) {
    corr = _COLD_TBL[nearestIdx][cLo];
  } else {
    const t = (oatC - _COLD_OAT[cLo]) / (_COLD_OAT[cHi] - _COLD_OAT[cLo]);
    corr = _COLD_TBL[nearestIdx][cLo] + t * (_COLD_TBL[nearestIdx][cHi] - _COLD_TBL[nearestIdx][cLo]);
  }
  return { corr: Math.round(corr / 10) * 10, haaIdx: nearestIdx, cLoIdx: cLo, cHiIdx: cHi };
}

// ── RAB 6.10.2 requirements per approach type ──────────────────────
const _RAB_REQ = {
  npa: {
    'MSA':     { txt: '',                            stl: '' },
    'IAF':     { txt: 'Required',                    stl: 'red' },
    'IF':      { txt: 'Required',                    stl: 'red' },
    'FAF/FAP': { txt: 'Required',                    stl: 'red' },
    'DA/MDA':  { txt: 'Required',                    stl: 'red' },
    'MAA':     { txt: '',                            stl: '' },
    'EO ACC':  { txt: '',                            stl: '' },
  },
  apv: {
    'MSA':     { txt: '',                            stl: '' },
    'IAF':     { txt: 'Not Recommended\n(see note)', stl: 'orange' },
    'IF':      { txt: 'Not Recommended\n(see note)', stl: 'orange' },
    'FAF/FAP': { txt: 'Not Required',                stl: 'gray' },
    'DA/MDA':  { txt: 'Not Required',                stl: 'gray' },
    'MAA':     { txt: '',                            stl: '' },
    'EO ACC':  { txt: '',                            stl: '' },
  },
  pa: {
    'MSA':     { txt: '',                            stl: '' },
    'IAF':     { txt: 'Required\n(see note)',         stl: 'red' },
    'IF':      { txt: 'Required\n(see note)',         stl: 'red' },
    'FAF/FAP': { txt: 'Required\n(see note)',         stl: 'red' },
    'DA/MDA':  { txt: 'Required',                    stl: 'red' },
    'MAA':     { txt: '',                            stl: '' },
    'EO ACC':  { txt: '',                            stl: '' },
  },
};

const _RAB_NOTE_TEXT = {
  apv: { cls: 'orange', label: 'Not Recommended', body: 'Not recommended for IF and IAF when FMC coded with "above" to generate a stable CDFA path to FAP.' },
  pa:  { cls: 'red',    label: 'Required',         body: 'Required: If overflying IF/IAF/FAF/FAP, and not being Radar Vectored, unless already descending on G/S.' },
};

const _COLD_FIXES = ['MSA', 'IAF', 'IF', 'FAF/FAP', 'DA/MDA', 'MAA', 'EO ACC'];

function _renderCold(panel) {
  panel._cold = { apType: 'npa', fpaMode: 'direct', customCount: 0, customRows: [] };

  panel.innerHTML = `
    <!-- Combined Card: Settings + Table -->
    <div class="card" style="padding:0;overflow:hidden;margin-bottom:12px">
      <div style="padding:16px">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px">
        <div>
          <div class="form-label">Aerodrome Elevation (ft)</div>
          <input class="input" id="cold-elev" type="number" placeholder="e.g. 70" style="width:100%">
        </div>
        <div>
          <div class="form-label" style="color:#60a5fa">Aerodrome Temp (°C)</div>
          <input class="input" id="cold-oat" type="number" placeholder="e.g. −15" style="width:100%;color:#60a5fa">
        </div>
      </div>

      <div style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap">
        <!-- Approach Type segmented control -->
        <div style="flex:1;min-width:220px">
          <div class="form-label">Approach Type</div>
          <div id="cold-aptype" style="display:flex;background:var(--surface);border-radius:10px;padding:3px;gap:2px">
            <button class="cold-apt-btn" data-apt="npa"
              style="flex:1;padding:7px 4px;border:none;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;
                     transition:all .2s;background:var(--card);color:var(--text);box-shadow:0 1px 3px rgba(0,0,0,.15)">
              NPA(2D)
            </button>
            <button class="cold-apt-btn" data-apt="apv"
              style="flex:1;padding:7px 4px;border:none;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;
                     transition:all .2s;background:transparent;color:var(--text3);box-shadow:none">
              APV-Baro(3D)
            </button>
            <button class="cold-apt-btn" data-apt="pa"
              style="flex:1;padding:7px 4px;border:none;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;
                     transition:all .2s;background:transparent;color:var(--text3);box-shadow:none">
              PA (ILS)
            </button>
          </div>
        </div>

        <!-- FPA / Glide Path section -->
        <div style="min-width:210px">
          <div class="form-label">FPA / Glide Path (°)</div>
          <div style="display:flex;background:var(--surface);border-radius:8px;padding:2px;gap:1px;margin-bottom:8px">
            <button class="cold-fpamode-btn" data-fpamode="direct"
              style="flex:1;padding:4px 6px;border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;
                     transition:all .2s;background:var(--card);color:var(--text);box-shadow:0 1px 2px rgba(0,0,0,.1)">
              Direct FPA
            </button>
            <button class="cold-fpamode-btn" data-fpamode="fafdist"
              style="flex:1;padding:4px 6px;border:none;border-radius:6px;font-size:12px;font-weight:600;cursor:pointer;
                     transition:all .2s;background:transparent;color:var(--text3);box-shadow:none">
              FAF + Dist
            </button>
          </div>
          <!-- Direct FPA mode -->
          <div id="cold-fpa-direct-wrap" style="display:flex;align-items:center;gap:8px">
            <input class="input" id="cold-fpa" type="number" step="0.1" placeholder="3.0"
                   style="width:68px;text-align:center;font-size:14px">
            <span style="color:var(--text3);font-size:14px">→</span>
            <span id="cold-fpa-result" style="font-size:16px;font-weight:700;color:#a78bfa;min-width:55px">—</span>
          </div>
          <!-- FAF + Dist mode -->
          <div id="cold-fpa-fafdist-wrap" style="display:none">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px">
              <div>
                <div style="font-size:11px;color:var(--text3);margin-bottom:2px">FAF (ft MSL)</div>
                <input class="input" id="cold-faf-vda" type="number" placeholder="3000" style="width:100%;font-size:13px">
              </div>
              <div>
                <div style="font-size:11px;color:var(--text3);margin-bottom:2px">Dist to THR (NM)</div>
                <input class="input" id="cold-dist-vda" type="number" step="0.1" placeholder="5.0" style="width:100%;font-size:13px">
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              <span style="font-size:12px;color:var(--text3)">VDA →</span>
              <span id="cold-vda-result" style="font-size:16px;font-weight:700;color:#a78bfa">—</span>
            </div>
          </div>
        </div>
      </div>
      </div><!-- end settings padding -->

      <!-- Altitude Correction Table (same card) -->
      <div style="border-top:1px solid var(--border);overflow-x:auto">
        <table style="width:100%;border-collapse:collapse;min-width:360px">
          <thead>
            <tr style="background:var(--surface)">
              <th style="padding:8px 12px;text-align:left;font-size:12px;font-weight:700;color:var(--text3);
                         border-bottom:1px solid var(--border);white-space:nowrap">FIX</th>
              <th style="padding:8px 12px;text-align:left;font-size:12px;font-weight:700;color:var(--text3);
                         border-bottom:1px solid var(--border);white-space:nowrap">ALTITUDE (FT)</th>
              <th style="padding:8px 14px;text-align:center;font-size:12px;font-weight:700;color:#60a5fa;
                         border-bottom:1px solid var(--border);white-space:nowrap;min-width:100px">CORRECTION</th>
              <th style="padding:8px 12px;text-align:right;font-size:12px;font-weight:700;color:var(--text3);
                         border-bottom:1px solid var(--border);white-space:nowrap;min-width:110px">CORRECTED (FT)</th>
            </tr>
          </thead>
          <tbody id="cold-rows"></tbody>
        </table>
      </div>
      <div style="padding:8px 14px;border-top:1px solid var(--border)">
        <button class="btn btn-ghost btn-sm" id="cold-add-row">+ Add Custom Row</button>
      </div>
    </div>

    <!-- RAB Notes -->
    <div id="cold-rab-notes"></div>

    <!-- Reference tables (collapsible) -->
    <details style="margin-top:12px">
      <summary style="cursor:pointer;font-size:12px;color:var(--text3);padding:4px 0;user-select:none">
        ICAO Doc 8168 Reference Table
      </summary>
      <div class="card" style="padding:0;overflow:hidden;margin-top:8px">
        <div style="padding:8px 14px 6px;font-size:12px;font-weight:700;color:var(--text)">
          ICAO Doc 8168 Cold Temperature Error Table（修正量 ft）
        </div>
        <div id="cold-table-wrap">${_coldTable()}</div>
      </div>
    </details>

    <details id="cold-vda-ref-detail" style="margin-top:8px">
      <summary style="cursor:pointer;font-size:12px;color:var(--text3);padding:4px 0;user-select:none">
        FAF AGL / Dist to THR → VDA 對應表格
      </summary>
      <div class="card" style="padding:0;overflow:hidden;margin-top:8px">
        <div style="padding:8px 14px 6px;font-size:12px;font-weight:700;color:var(--text)">
          VDA 對應表格
          <span style="font-size:11px;font-weight:400;color:var(--text3);margin-left:6px">FAF AGL (ft) × Dist to THR (NM) → 名義進場角 (°) · TCH=50ft</span>
        </div>
        <div id="cold-vda-wrap">${_vdaTable()}</div>
      </div>
    </details>`;

  _wireupCold(panel);
  _refreshColdRows(panel);
  _refreshColdNotes(panel);
}

function _wireupCold(panel) {
  const c = panel._cold;

  // Approach type tabs
  panel.querySelectorAll('.cold-apt-btn').forEach(btn => {
    btn.onclick = () => {
      c.apType = btn.dataset.apt;
      panel.querySelectorAll('.cold-apt-btn').forEach(b => {
        const on = b === btn;
        b.style.background = on ? 'var(--card)' : 'transparent';
        b.style.color      = on ? 'var(--text)'  : 'var(--text3)';
        b.style.boxShadow  = on ? '0 1px 3px rgba(0,0,0,.15)' : 'none';
      });
      _refreshColdRows(panel);
      _refreshColdNotes(panel);
    };
  });

  // FPA mode tabs
  panel.querySelectorAll('.cold-fpamode-btn').forEach(btn => {
    btn.onclick = () => {
      c.fpaMode = btn.dataset.fpamode;
      panel.querySelectorAll('.cold-fpamode-btn').forEach(b => {
        const on = b === btn;
        b.style.background = on ? 'var(--card)' : 'transparent';
        b.style.color      = on ? 'var(--text)'  : 'var(--text3)';
        b.style.boxShadow  = on ? '0 1px 2px rgba(0,0,0,.1)' : 'none';
      });
      panel.querySelector('#cold-fpa-direct-wrap').style.display  = c.fpaMode === 'direct'  ? 'flex'  : 'none';
      panel.querySelector('#cold-fpa-fafdist-wrap').style.display = c.fpaMode === 'fafdist' ? 'block' : 'none';
      _refreshFPAResult(panel);
    };
  });

  // Elevation / OAT → recalc all rows + FPA result
  ['cold-elev', 'cold-oat'].forEach(id => {
    panel.querySelector(`#${id}`)?.addEventListener('input', () => {
      _recalcAllColdRows(panel);
      _refreshFPAResult(panel);
    });
  });

  // Direct FPA input
  panel.querySelector('#cold-fpa')?.addEventListener('input', () => _refreshFPAResult(panel));

  // FAF + Dist inputs
  ['cold-faf-vda', 'cold-dist-vda'].forEach(id => {
    panel.querySelector(`#${id}`)?.addEventListener('input', () => _refreshFPAResult(panel));
  });

  // Add custom row
  panel.querySelector('#cold-add-row').onclick = () => {
    const n = ++c.customCount;
    c.customRows.push({ id: `cr${n}`, name: 'Custom', custom: true });
    _refreshColdRows(panel);
  };
}

function _refreshColdRows(panel) {
  const c = panel._cold;
  const tbody = panel.querySelector('#cold-rows');
  if (!tbody) return;

  // Save current altitude values before re-render
  const saved = {};
  tbody.querySelectorAll('tr[data-rowid]').forEach(tr => {
    const rid = tr.dataset.rowid;
    const altInp = tr.querySelector('.cold-alt-input');
    if (altInp) saved[rid] = altInp.value;
    const nameInp = tr.querySelector('.cold-fix-name');
    if (nameInp) saved[rid + '_n'] = nameInp.value;
  });

  const rows = [
    ..._COLD_FIXES.map(f => ({ id: f, name: f, custom: false })),
    ...c.customRows,
  ];

  tbody.innerHTML = rows.map(row => {
    const safeId   = row.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const req      = _RAB_REQ[c.apType]?.[row.name] || { txt: '', stl: '' };
    const reqColor = req.stl === 'red' ? '#f87171' : req.stl === 'orange' ? '#fb923c' : 'var(--text3)';
    const reqHtml  = req.txt ? req.txt.replace('\n', '<br>') : '';
    const savedAlt  = saved[row.id] || '';
    const savedName = saved[row.id + '_n'] || row.name;

    return `
      <tr data-rowid="${row.id}" style="border-top:1px solid var(--border)">
        <td style="padding:10px 12px;vertical-align:middle">
          ${row.custom
            ? `<input type="text" class="input cold-fix-name" value="${savedName}" placeholder="Name"
                      style="width:76px;font-size:13px;font-weight:700;padding:4px 6px">`
            : `<div style="font-size:13px;font-weight:700;color:var(--text)">${row.name}</div>`}
          ${reqHtml ? `<div style="font-size:11px;font-weight:600;line-height:1.3;margin-top:2px;color:${reqColor}">${reqHtml}</div>` : ''}
        </td>
        <td style="padding:10px 12px;vertical-align:middle">
          <div style="display:flex;align-items:center;gap:4px">
            <input type="number" class="input cold-alt-input" value="${savedAlt}"
                   placeholder="Value" data-rowid="${row.id}" data-safeid="${safeId}"
                   style="width:96px;font-size:13px">
            <span style="font-size:12px;color:var(--text3)">ft</span>
          </div>
        </td>
        <td style="padding:10px 14px;vertical-align:middle;text-align:center">
          <span id="cold-corr-${safeId}"><span style="color:var(--text3)">–</span></span>
        </td>
        <td style="padding:10px 12px;vertical-align:middle;text-align:right">
          <div id="cold-result-${safeId}"
               style="display:inline-block;min-width:70px;border-radius:8px;
                      padding:6px 12px;text-align:center;background:var(--surface)">
            <span style="font-size:13px;color:var(--text3)">—</span>
          </div>
        </td>
      </tr>`;
  }).join('');

  // Attach listeners + immediate calc for rows with saved values
  tbody.querySelectorAll('.cold-alt-input').forEach(inp => {
    inp.addEventListener('input', () => _calcOneRow(panel, inp.dataset.rowid, inp.dataset.safeid));
    if (inp.value) _calcOneRow(panel, inp.dataset.rowid, inp.dataset.safeid);
  });
}

function _calcOneRow(panel, rowId, safeId) {
  const elev = parseFloat(panel.querySelector('#cold-elev')?.value) || 0;
  const oat  = parseFloat(panel.querySelector('#cold-oat')?.value);
  const tr   = panel.querySelector(`[data-rowid="${rowId}"]`);
  if (!tr) return;
  const inp  = tr.querySelector('.cold-alt-input');
  const alt  = parseFloat(inp?.value);

  const corrEl   = panel.querySelector(`#cold-corr-${safeId}`);
  const resultEl = panel.querySelector(`#cold-result-${safeId}`);
  if (!corrEl || !resultEl) return;

  if (isNaN(alt) || alt <= 0) {
    corrEl.innerHTML   = '<span style="color:var(--text3)">–</span>';
    resultEl.style.background = 'var(--surface)';
    resultEl.innerHTML = '<span style="font-size:13px;color:var(--text3)">—</span>';
    return;
  }

  if (isNaN(oat) || oat >= 0) {
    corrEl.innerHTML   = '<span style="color:var(--text3)">–</span>';
    resultEl.style.background = 'rgba(30,41,59,0.85)';
    resultEl.innerHTML = `<span style="font-family:monospace;font-size:14px;font-weight:700;color:#f1f5f9">${Math.round(alt).toLocaleString()}</span>`;
    return;
  }

  const haa = Math.max(0, alt - elev);
  const { corr } = _coldLookup(haa, oat);
  const corrected = alt + corr;

  corrEl.innerHTML = `
    <span style="display:inline-block;background:rgba(96,165,250,0.15);
                 border:1px solid rgba(96,165,250,0.4);color:#60a5fa;
                 border-radius:12px;padding:2px 10px;
                 font-size:12px;font-weight:700;font-family:monospace;white-space:nowrap">
      +${corr}
    </span>`;
  resultEl.style.background = 'rgba(30,41,59,0.85)';
  resultEl.innerHTML = `<span style="font-family:monospace;font-size:15px;font-weight:700;color:#f1f5f9">${Math.round(corrected).toLocaleString()}</span>`;
  _refreshIcaoTable(panel);
}

function _recalcAllColdRows(panel) {
  const tbody = panel.querySelector('#cold-rows');
  if (!tbody) return;
  tbody.querySelectorAll('.cold-alt-input').forEach(inp => {
    _calcOneRow(panel, inp.dataset.rowid, inp.dataset.safeid);
  });
  _refreshIcaoTable(panel);
}

function _getAllActiveCells(panel) {
  const activeCells = new Map();
  const elev = parseFloat(panel.querySelector('#cold-elev')?.value) || 0;
  const oat  = parseFloat(panel.querySelector('#cold-oat')?.value);
  if (isNaN(oat) || oat >= 0) return activeCells;
  const style = { bg: 'rgba(96,165,250,0.15)', border: '#60a5fa' };
  panel.querySelectorAll('.cold-alt-input').forEach(inp => {
    const alt = parseFloat(inp.value);
    if (isNaN(alt) || alt <= 0) return;
    const haa = Math.max(0, alt - elev);
    const { haaIdx, cLoIdx, cHiIdx } = _coldLookup(haa, oat);
    if (haaIdx >= 0) {
      activeCells.set(`${haaIdx},${cLoIdx}`, style);
      if (cHiIdx !== cLoIdx) activeCells.set(`${haaIdx},${cHiIdx}`, style);
    }
  });
  return activeCells;
}

function _refreshIcaoTable(panel) {
  const wrap = panel.querySelector('#cold-table-wrap');
  if (!wrap) return;
  wrap.innerHTML = _coldTable(_getAllActiveCells(panel));
}

function _refreshColdNotes(panel) {
  const c = panel._cold;
  const notesEl = panel.querySelector('#cold-rab-notes');
  if (!notesEl) return;
  const note = _RAB_NOTE_TEXT[c.apType];
  if (!note) { notesEl.innerHTML = ''; return; }
  const labelColor = note.cls === 'red' ? '#f87171' : '#fb923c';
  notesEl.innerHTML = `
    <div style="background:rgba(96,165,250,0.06);border:1px solid rgba(96,165,250,0.2);
                border-radius:10px;padding:10px 14px;font-size:12px;margin-top:4px">
      <div style="font-weight:700;margin-bottom:4px;color:var(--text)">ℹ️ RAB 6.10.2 Notes:</div>
      <span style="color:${labelColor};font-weight:600">${note.label}:</span>
      <span style="color:var(--text2);margin-left:4px">${note.body}</span>
    </div>`;
}

function _refreshFPAResult(panel) {
  const c    = panel._cold;
  const oat  = parseFloat(panel.querySelector('#cold-oat')?.value);
  const elev = parseFloat(panel.querySelector('#cold-elev')?.value) || 0;

  if (c.fpaMode === 'direct') {
    const fpa   = parseFloat(panel.querySelector('#cold-fpa')?.value);
    const resEl = panel.querySelector('#cold-fpa-result');

    if (isNaN(fpa) || fpa <= 0 || isNaN(oat)) {
      if (resEl) resEl.textContent = '—';
      return;
    }
    if (oat >= 0) {
      if (resEl) resEl.textContent = fpa.toFixed(2) + '°';
      return;
    }
    const corrFPA = _coldCorrectedFPA(fpa, oat);
    if (resEl) resEl.textContent = corrFPA.toFixed(2) + '°';

  } else {
    const fafAlt = parseFloat(panel.querySelector('#cold-faf-vda')?.value);
    const dist   = parseFloat(panel.querySelector('#cold-dist-vda')?.value);
    const resEl  = panel.querySelector('#cold-vda-result');

    const vdaWrap = panel.querySelector('#cold-vda-wrap');
    if (isNaN(fafAlt) || isNaN(dist) || dist <= 0 || isNaN(oat) || oat >= 0) {
      if (resEl) resEl.textContent = '—';
      if (vdaWrap) vdaWrap.innerHTML = _vdaTable();
      return;
    }
    const fafHAA = Math.max(0, fafAlt - elev);
    const { corr } = _coldLookup(fafHAA, oat);
    const fafAGL = fafAlt + corr - elev;
    const vda = Math.atan(Math.max(0, fafAGL - 50) / (dist * 6076.115)) * (180 / Math.PI);
    if (resEl) resEl.textContent = vda > 0 ? vda.toFixed(2) + '°' : '—';
    if (vdaWrap) vdaWrap.innerHTML = _vdaTable(fafAGL, dist);
  }
}

// activeCells: Map<"ri,ci", {bg: rgba, border: hex}> for per-cell color highlight
function _coldTable(activeCells = new Map()) {
  // Build column highlight info
  const colStyles = new Map(); // ci → first style found
  activeCells.forEach((style, key) => {
    const ci = parseInt(key.split(',')[1]);
    if (!colStyles.has(ci)) colStyles.set(ci, style);
  });

  return `
    <div style="overflow-x:auto">
      <table style="width:100%;border-collapse:collapse;font-size:12px;text-align:center">
        <thead>
          <tr style="background:var(--surface)">
            <th style="padding:5px 8px;text-align:left;border-bottom:1px solid var(--border);
                       font-size:11px;color:var(--text3);white-space:nowrap;font-weight:600">
              HAA (ft) ↓ / OAT (°C) →
            </th>
            ${_COLD_OAT.map((c, ci) => {
              const cs = colStyles.get(ci);
              return `
              <th style="padding:5px 4px;border-bottom:1px solid var(--border);
                         font-weight:700;font-size:12px;
                         color:${cs ? cs.border : c < 0 ? 'var(--text2)' : 'var(--text3)'};
                         ${cs ? `background:${cs.bg};` : ''}">
                ${c}°
              </th>`;
            }).join('')}
          </tr>
        </thead>
        <tbody>
          ${_COLD_HAA.map((haa, ri) => {
            const rowHasHl = activeCells.size > 0 && [...activeCells.keys()].some(k => k.startsWith(`${ri},`));
            return `
            <tr style="${ri % 2 !== 0 ? 'background:var(--surface)' : ''}">
              <td style="padding:4px 8px;text-align:left;font-weight:700;
                         color:${rowHasHl ? 'var(--text)' : '#c49a3c'};
                         font-family:'JetBrains Mono','SF Mono',monospace;
                         border-right:1px solid var(--border);white-space:nowrap">
                ${haa.toLocaleString()}
              </td>
              ${_COLD_TBL[ri].map((v, ci) => {
                const cs = activeCells.get(`${ri},${ci}`);
                return `
                <td style="padding:4px 3px;
                           font-family:'JetBrains Mono','SF Mono',monospace;
                           font-weight:${cs ? '700' : '400'};
                           color:${cs ? cs.border : ci === 0 ? 'var(--text3)' : 'var(--text2)'};
                           background:${cs ? cs.bg : 'transparent'};
                           outline:${cs ? `1px solid ${cs.border}` : 'none'};
                           border-radius:4px">
                  ${v}
                </td>`;
              }).join('')}
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
    <div style="padding:4px 10px 8px;font-size:11px;color:var(--text3)">
      資料來源：ICAO Doc 8168 PANS-OPS · 僅供參考，以官方 Jeppesen 表格為準
    </div>`;
}

// ══════════════════════════════════════════════════════════════════
// FPA Cold Correction Reference Table
// Nominal FPA × OAT → corrected FPA to set on aircraft
// ══════════════════════════════════════════════════════════════════

const _FPA_NOM = [2.5, 2.6, 2.7, 2.8, 2.9, 3.0, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8];
const _FPA_OAT = [-5, -10, -15, -20, -25, -30, -35, -40, -45, -50];

function _fpaTable(hlFPA = null, hlOAT = null) {
  let hlRow = -1, hlCol = -1;
  if (hlFPA !== null) {
    let minD = Infinity;
    _FPA_NOM.forEach((r, i) => { const d = Math.abs(r - hlFPA); if (d < minD) { minD = d; hlRow = i; } });
  }
  if (hlOAT !== null && hlOAT < 0) {
    let minD = Infinity;
    _FPA_OAT.forEach((c, i) => { const d = Math.abs(c - hlOAT); if (d < minD) { minD = d; hlCol = i; } });
  }

  return `
    <div style="overflow-x:auto">
      <table style="width:100%;border-collapse:collapse;font-size:12px;text-align:center">
        <thead>
          <tr style="background:var(--surface)">
            <th style="padding:5px 8px;text-align:left;border-bottom:1px solid var(--border);
                       font-size:11px;color:var(--text3);white-space:nowrap;font-weight:600">
              FPA↓ / OAT→
            </th>
            ${_FPA_OAT.map((oat, ci) => {
              const hl = ci === hlCol;
              return `<th style="padding:5px 4px;border-bottom:1px solid var(--border);
                                 font-weight:700;font-size:12px;
                                 color:${hl ? '#a78bfa' : 'var(--text2)'};
                                 ${hl ? 'background:rgba(167,139,250,0.15);' : ''}">
                ${oat}°
              </th>`;
            }).join('')}
          </tr>
        </thead>
        <tbody>
          ${_FPA_NOM.map((fpa, ri) => {
            const rowHl = ri === hlRow;
            return `
            <tr style="${ri % 2 !== 0 ? 'background:var(--surface)' : ''}">
              <td style="padding:4px 8px;text-align:left;font-weight:700;
                         color:${rowHl ? '#a78bfa' : '#c49a3c'};
                         font-family:'JetBrains Mono','SF Mono',monospace;
                         border-right:1px solid var(--border);white-space:nowrap;
                         ${rowHl ? 'background:rgba(167,139,250,0.08);' : ''}">
                ${fpa.toFixed(1)}°
              </td>
              ${_FPA_OAT.map((oat, ci) => {
                const corr  = _coldCorrectedFPA(fpa, oat);
                const isHl  = ri === hlRow && ci === hlCol;
                const diff  = corr - fpa;
                return `<td style="padding:4px 3px;
                                   font-family:'JetBrains Mono','SF Mono',monospace;
                                   font-weight:${isHl ? '700' : '400'};
                                   color:${isHl ? '#a78bfa' : 'var(--text2)'};
                                   background:${isHl ? 'rgba(167,139,250,0.35)' : 'transparent'};
                                   outline:${isHl ? '1px solid #a78bfa' : 'none'};
                                   border-radius:${isHl ? '4px' : '0'}">
                  ${corr.toFixed(2)}
                </td>`;
              }).join('')}
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
    <div style="padding:4px 10px 8px;font-size:11px;color:var(--text3)">
      corrected = atan(tan(FPA) × ISA_K / OAT_K) · 紫色 = 當前選取值 · 僅供參考
    </div>`;
}

// ══════════════════════════════════════════════════════════════════
// VDA Reference Table — FAF AGL × Dist to THR → VDA (°), TCH=50ft
// ══════════════════════════════════════════════════════════════════

// Jeppesen-style VDA table: 0.2 NM columns, 50 ft AGL rows, show 2.5°–3.8° only
const _VDA_DIST    = (() => { const a = []; for (let d = 2.8; d <= 6.01; d += 0.2) a.push(Math.round(d * 10) / 10); return a; })();
const _VDA_FAF_AGL = (() => { const a = []; for (let h = 900; h <= 2000; h += 50) a.push(h); return a; })();

function _vdaTable(hlFAF_AGL = null, hlDist = null) {
  let hlRow = -1, hlCol = -1;
  if (hlFAF_AGL !== null && hlFAF_AGL > 0) {
    let minD = Infinity;
    _VDA_FAF_AGL.forEach((r, i) => { const d = Math.abs(r - hlFAF_AGL); if (d < minD) { minD = d; hlRow = i; } });
  }
  if (hlDist !== null && hlDist > 0) {
    let minD = Infinity;
    _VDA_DIST.forEach((c, i) => { const d = Math.abs(c - hlDist); if (d < minD) { minD = d; hlCol = i; } });
  }

  return `
    <div style="overflow-x:auto">
      <table style="width:max-content;border-collapse:collapse;font-size:12px;text-align:center">
        <thead>
          <tr style="background:var(--surface)">
            <th style="padding:5px 8px;text-align:center;border-bottom:1px solid var(--border);
                       border-right:1px solid var(--border);font-size:11px;color:var(--text3);
                       font-weight:600;white-space:nowrap;min-width:54px">
              FAF<br>Height<br>(AGL)
            </th>
            ${_VDA_DIST.map((d, ci) => {
              const hl = ci === hlCol;
              return `<th style="padding:4px 2px;border-bottom:1px solid var(--border);
                                 font-weight:700;font-size:11px;min-width:26px;
                                 color:${hl ? '#a78bfa' : 'var(--text2)'};
                                 ${hl ? 'background:rgba(167,139,250,0.15);' : ''}">
                ${d.toFixed(1)}
              </th>`;
            }).join('')}
          </tr>
        </thead>
        <tbody>
          ${_VDA_FAF_AGL.map((agl, ri) => {
            const rowHl = ri === hlRow;
            return `
            <tr style="${ri % 2 !== 0 ? 'background:var(--surface)' : ''}">
              <td style="padding:3px 8px;text-align:center;font-weight:700;
                         color:${rowHl ? '#a78bfa' : '#c49a3c'};
                         font-family:'JetBrains Mono','SF Mono',monospace;font-size:12px;
                         border-right:1px solid var(--border);
                         ${rowHl ? 'background:rgba(167,139,250,0.08);' : ''}">
                ${agl.toLocaleString()}
              </td>
              ${_VDA_DIST.map((dist, ci) => {
                const vda  = Math.atan(Math.max(0, agl - 50) / (dist * 6076.115)) * (180 / Math.PI);
                const show = vda >= 2.45 && vda < 3.85;
                const isHl = ri === hlRow && ci === hlCol;
                return `<td style="padding:3px 2px;
                                   font-family:'JetBrains Mono','SF Mono',monospace;font-size:12px;
                                   font-weight:${isHl ? '700' : '400'};
                                   color:${isHl ? '#a78bfa' : 'var(--text2)'};
                                   background:${isHl && show ? 'rgba(167,139,250,0.35)' : 'transparent'};
                                   outline:${isHl && show ? '1px solid #a78bfa' : 'none'};
                                   border-radius:${isHl && show ? '3px' : '0'}">
                  ${show ? vda.toFixed(1) : ''}
                </td>`;
              }).join('')}
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
    <div style="padding:4px 10px 8px;font-size:11px;color:var(--text3)">
      DISTANCE FAF TO RUNWAY THRESHOLD (NM) · VDA = atan((FAF AGL − 50ft) ÷ (Dist × 6076ft)) · TCH=50ft · 僅顯示 2.5°–3.8° · 紫色 = 選取值（名義角，不含低溫修正）
    </div>`;
}

// Cold temperature correction to FPA (Jeppesen method)
// corrected = atan(tan(fpa_nom) × ISA_K / OAT_K)
function _coldCorrectedFPA(fpa_nom, oat_c) {
  if (oat_c >= 0) return fpa_nom;
  const ISA_K = 288.15;
  const oat_K = oat_c + 273.15;
  return Math.atan(Math.tan(fpa_nom * Math.PI / 180) * (ISA_K / oat_K)) * (180 / Math.PI);
}

function _updateFPACorr(panel) {
  const fpa = parseFloat(panel.querySelector('#cold-fpa')?.value);
  const oat = parseFloat(panel.querySelector('#cold-oat')?.value);
  const resEl = panel.querySelector('#cold-res-fpa');

  if (isNaN(fpa) || fpa <= 0 || isNaN(oat) || oat >= 0) {
    if (resEl) resEl.innerHTML = '';
    return;
  }

  const corrFPA = _coldCorrectedFPA(fpa, oat);
  if (resEl) resEl.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;
                padding:5px 10px;background:var(--surface);border-radius:6px">
      <span style="font-size:12px;color:#a78bfa;font-weight:700;min-width:72px">FPA corrected</span>
      <span style="font-family:'JetBrains Mono','SF Mono',monospace;font-size:13px;color:var(--text2)">
        ${fpa.toFixed(1)}° →
      </span>
      <span style="font-family:'JetBrains Mono','SF Mono',monospace;font-size:16px;font-weight:700;color:#a78bfa">
        ${corrFPA.toFixed(2)}°
      </span>
    </div>`;
}
