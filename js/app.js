import store from './store.js';
import * as Home       from './views/home.js';
import * as FlightCrew from './views/flightcrew.js';
import * as Roster     from './views/roster.js';  // 保留 storage helpers（savePairing / getRoster）
import * as PA         from './views/pa.js';
import * as Tools      from './views/tools.js';
import * as Settings   from './views/settings.js';
import { fetchBriefing, getCachedBriefing, ensureLido, restoreSessions, preloadMetarForFlight, preloadElbForFlight } from './services/api.js';
import { showToast, todayStr, toICAO, ageLabel, APP_VERSION, nightMode, setNightMode } from './utils.js';
import { icon } from './icons.js';
import storage from './services/storage.js';

// Roster tab 已移至 Logbook（個人資料集中管理）
// KneeBoard 僅保留 #roster?fn=XXX&date=YYYYMMDD 深連結機制供 Logbook 跳轉使用
const TABS = [
  { id: 'home',       label: 'Home',         icon: 'home', mod: Home       },
  { id: 'flightcrew', label: 'Flight Crew',  icon: 'plane', mod: FlightCrew },
  { id: 'pa',         label: 'PA',           icon: 'mic', mod: PA         },
  { id: 'tools',      label: 'Tools',        icon: 'wrench', mod: Tools      },
  { id: 'settings',   label: '設定',          icon: 'sliders', mod: Settings   },
];

let activeTabId    = 'home';
let activeView     = null;
let _clockTimer    = null;
let _sbSearching   = false;
let _sbDate        = todayStr().replace(/-/g, '');  // 恆為無破折號 YYYYMMDD
let _isOffline     = !navigator.onLine;
let _sbOpen        = false;   // 查詢面板；沒有航班時一律展開
let subbarEl       = null;
const mainEl       = document.getElementById('main');
const topbarEl     = document.getElementById('topbar');
const searchbarEl  = document.getElementById('searchbar');
const tabbarEl     = document.getElementById('tabbar');
const sidebarEl    = document.getElementById('sidebar');

// ── Bootstrap ─────────────────────────────────────────────────────

function init() {
  // 一次性清除舊版 PegaSys 明文憑證：Roster tab 及其登入 UI 已移除、不可達，
  // 但舊使用者 localStorage 可能仍殘留含明文密碼的 kb_pegasys_creds。
  storage.remove('pegasys_creds');

  // Sunlight 模式已移除，清掉舊裝置殘留的設定
  storage.remove('sunlight_mode');

  // 事件委派綁在 topbar 上：topbar 每次 store emit 會重繪 innerHTML，
  // 委派綁定於容器本身，重繪後仍有效（無需隨每次 _renderTopBar 重掛）。
  topbarEl.addEventListener('click', e => {
    if (e.target.closest('#version-btn')) location.assign(new URL('update.html', document.baseURI));
  });

  setNightMode(nightMode());
  _ensureSubbar();
  _buildTabBar();
  _buildSidebar();
  _renderTopBar();
  _renderSearchBar();
  _renderSubbar();
  _startClock();

  // 冷啟動還原：iOS 殺掉背景 PWA 後重開，把上次的 briefing 從 localStorage 拉回來，
  // 直接停在 Flight Crew，免得使用者每次重開都要重新搜尋（且離線也能還原）。
  const hydrated = store.hydrate();
  if (hydrated) {
    _sbDate = String(store.flight?.date || '').replace(/-/g, '') || todayStr().replace(/-/g, '');
    _renderTopBar();
    _renderSearchBar();
    _renderSubbar();
    const inp = searchbarEl?.querySelector('#sb-flt-input');
    if (inp) inp.value = String(store.flight?.flightNumber || '').replace(/^JX/i, '');
  }
  _switchTab(hydrated ? 'flightcrew' : 'home');

  // 還原到 Flight Crew 時 Home 不會 mount，連線驗證與天氣更新要在這裡啟動
  if (hydrated) {
    restoreSessions();
    _refreshWx();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { _updateFreshChip(); _refreshWx(); }
  });

  store.subscribe(() => {
    _renderTopBar();
    _renderSearchBar();
    _renderSubbar();
  });

  // C2：連線狀態橫幅
  window.addEventListener('offline', () => { _isOffline = true;  _renderSubbar(); });
  window.addEventListener('online',  () => { _isOffline = false; _renderSubbar(); showToast('網路已恢復'); restoreSessions(); });

  if ('serviceWorker' in navigator) {
    _initServiceWorker();
  }

  // Roster import via hash: #roster?fn=703&date=20260608
  const deepLinkConsumed = _handleRosterHash();
  // A2：無 deep link 時，若有今日/生效中的 pairing 則自動載入（停在 Home）
  _autoLoadToday(deepLinkConsumed);
}

// SW 註冊 + 更新檢查。只有「載入時已有 controller」的升級才會在 controllerchange 重載一次；
// 初次安裝（無 controller）的 clients.claim() 不重載，避免初裝重載循環。
// 重載僅由 controllerchange 觸發（不再聽 SW_UPDATED），避免雙重重載競態。
function _initServiceWorker() {
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;
  let reloaded = false;
  let registration = null;
  let checking = false;

  sw.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    showToast('應用程式已更新至最新版本');
    setTimeout(() => window.location.reload(), 800);
  });

  const checkUpdate = async () => {
    if (!registration || checking) return;
    checking = true;
    try { await registration.update(); } catch (_) {} finally { checking = false; }
  };

  sw.register('./sw.js', { updateViaCache: 'none' })
    .then(reg => { registration = reg; checkUpdate(); })
    .catch(() => {});

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkUpdate();
  });
  window.addEventListener('online', checkUpdate);
}

// 在 searchbar 下方建立固定的 subbar 容器（放離線橫幅 + leg 切換 chips）
function _ensureSubbar() {
  subbarEl = document.getElementById('subbar');
  if (!subbarEl && searchbarEl) {
    subbarEl = document.createElement('div');
    subbarEl.id = 'subbar';
    searchbarEl.insertAdjacentElement('afterend', subbarEl);
  }
}

// 回傳 boolean：是否消化了 roster deep link（true 時 _autoLoadToday 不再動作）
function _handleRosterHash() {
  const hash = location.hash;
  if (!hash.startsWith('#roster?')) return false;
  const p = new URLSearchParams(hash.slice('#roster?'.length));

  // Clear hash immediately (avoids re-trigger on SW_UPDATED reload)
  history.replaceState(null, '', location.pathname + location.search);

  // ── Full pairing JSON from iOS Shortcut: #roster?data=BASE64 ──
  const dataB64 = p.get('data');
  if (dataB64) {
    try {
      const pairing = JSON.parse(atob(dataB64));
      if (pairing?.date && pairing?.legs?.length) {
        Roster.savePairing(pairing);
        showToast(`${pairing.date.slice(4,6)}/${pairing.date.slice(6,8)} 班表已匯入`);
        // 匯入後停在 home（Roster tab 已移除）；若當日班表存在，下方 kb-load-flight
        // 流程會自動載入首段 briefing 並切到 flightcrew
        if (Roster.getRoster().find(r => r.date === pairing.date)) {
          const firstLeg = pairing.legs[0];
          if (firstLeg) {
            setTimeout(() => {
              window.dispatchEvent(new CustomEvent('kb-load-flight', {
                detail: { fn: firstLeg.flightNumber.replace(/^JX/i, ''), date: pairing.date }
              }));
            }, 600);
          }
        }
        return true;
      }
    } catch (_) {}
    showToast('⚠ 無法解析班表資料');
    return true;
  }

  // ── Simple fn+date from bookmarklet button: #roster?fn=703&date=20260608 ──
  const fn   = p.get('fn');
  const date = p.get('date');
  if (!fn || !date) return true; // 是 roster hash（已清除），但缺參數，不再 auto-load

  _sbDate = date;
  setTimeout(async () => {
    const inp = searchbarEl?.querySelector('#sb-flt-input');
    if (inp) inp.value = fn;
    _renderSearchBar();
    await _doSbSearch();
    // 停在 home page — 使用者可先看公告欄，再自行切換 tab
  }, 800);
  return true;
}

// A2：App 啟動時自動帶入今日/生效中的航班（停在 Home），供 topbar 直接顯示。
function _autoLoadToday(deepLinkConsumed) {
  if (deepLinkConsumed) return;   // (a) deep link 已處理
  if (store.flight) return;       // (b) 已有航班
  const pairing = Roster.getCurrentPairing();
  if (!pairing?.legs?.length) return; // (c) 沒有生效中的 pairing

  // 選 leg：第一個「預計到達尚未過」的 leg；全過了取最後一腿。
  const now = Date.now();
  let leg = pairing.legs.find(lg => {
    const arr = Roster.estimateLegArrivalUTC(pairing.date, lg);
    return arr && arr > now;
  });
  if (!leg) leg = pairing.legs[pairing.legs.length - 1];

  const fn = String(leg.flightNumber || '').replace(/^JX/i, '');
  if (!fn) return;

  _sbDate = pairing.date;
  const inp = searchbarEl?.querySelector('#sb-flt-input');
  if (inp) inp.value = fn;          // _renderSearchBar 會保留此值
  _renderSearchBar();
  _doSbSearch({ switchTab: false, silent: true });
}

// ── Cross-view: load flight from Roster tab ───────────────────────

window.addEventListener('kb-load-flight', async (e) => {
  const { fn, date } = e.detail;
  _sbDate = date;
  const inp = searchbarEl?.querySelector('#sb-flt-input');
  if (inp) inp.value = fn;
  _renderSearchBar();
  showToast(`Loading JX${fn}…`);
  // _doSbSearch 成功後會自動切到 flightcrew，這裡不需再切換
  await _doSbSearch();
});

// ── Cross-view: switch tab (e.g. Home 今日航班卡 → Flight Crew) ─────
window.addEventListener('kb-switch-tab', (e) => {
  const tab = e.detail?.tab;
  if (tab) _switchTab(tab);
});

// ── UTC Clock ─────────────────────────────────────────────────────

function _utcNow() {
  const n = new Date();
  return n.toISOString().slice(11, 19);
}

function _startClock() {
  if (_clockTimer) clearInterval(_clockTimer);
  _clockTimer = setInterval(() => {
    const el = document.getElementById('topbar-utc-time');
    if (el) el.textContent = _utcNow();
    if (new Date().getUTCSeconds() === 0) _updateFreshChip();
  }, 1000);
}

// ── Top Bar ───────────────────────────────────────────────────────

// Logo 與版本共用原有左欄，避免縮小手機上的航班資訊。
function _topbarBrand() {
  return `<button class="version-btn" id="version-btn"
                  aria-label="檢查更新（目前 ${APP_VERSION}）" title="檢查更新">
    <img class="topbar-logo" src="assets/icons/apple-touch-icon.png" alt="Kneeboard">
    <span>${APP_VERSION} ↻</span>
  </button>`;
}

// Topbar 右側：UTC 時鐘
function _topbarRight() {
  return `<div class="topbar-right">
    ${store.flight ? `<button type="button" class="topbar-btn" id="topbar-search" aria-label="${_sbOpen ? '收合查詢' : '查詢航班'}" aria-expanded="${_sbOpen}">${icon(_sbOpen ? 'close' : 'search', 22)}</button>` : ''}
    <div class="topbar-utc">
      <span class="topbar-utc-label">UTC</span>
      <span id="topbar-utc-time">${_utcNow()}</span>
    </div>
  </div>`;
}

// 查詢面板（查詢列、航段切換、夜間降亮）只在需要時展開，把畫面讓給內容
function _setSearchOpen(open) {
  _sbOpen = open;
  _renderTopBar();
  _renderSearchBar();
  _renderSubbar();
  if (open) searchbarEl.querySelector('#sb-flt-input')?.focus();
}
topbarEl.addEventListener('click', e => { if (e.target.closest('#topbar-search')) _setSearchOpen(!_sbOpen); });

function _dateStr(d) {
  if (!d) return '';
  const s = String(d).replace(/-/g, '');
  if (s.length < 8) return '';
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  const m = parseInt(s.slice(4,6), 10) - 1;
  if (m < 0 || m > 11) return '';
  return `${s.slice(6,8)}${months[m]}${s.slice(2,4)}`;
}

function _renderTopBar() {
  const f = store.flight;
  if (!f) {
    topbarEl.innerHTML = `
      ${_topbarBrand()}
      <div class="topbar-empty">輸入班號查詢航班</div>
      ${_topbarRight()}`;
    return;
  }

  const std = f.std || '';
  const sta = f.sta || '';
  // 表定起訖（Zulu）；STA 早於 STD 表示跨 UTC 日
  const nextDay = std && sta && sta < std ? '<sup>+1</sup>' : '';
  const times = std || sta ? `${std || '—'} → ${sta || '—'}${nextDay}` : '';
  topbarEl.innerHTML = `
    ${_topbarBrand()}
    <div class="topbar-flight">
      <div class="topbar-main-row">
        <span class="topbar-flt-num">${f.flightNumber || ''}</span>
        <span class="topbar-route">
          <span>${toICAO(f.dep) || ''}</span>
          <span class="topbar-arrow">→</span>
          <span>${toICAO(f.dest) || ''}</span>
        </span>
      </div>
      <div class="topbar-sched" title="表定起訖時間（UTC）">
        ${f.date  ? `<span class="topbar-date">${_dateStr(f.date).slice(0, 5)}</span>` : ''}
        ${times   ? `<span class="topbar-times">${times}</span>` : ''}
      </div>
      <div class="topbar-meta">
        <span id="topbar-fresh-slot">${_freshnessChip()}</span>
        ${f.reg   ? `<span class="topbar-reg">${f.reg}</span>` : ''}
      </div>
    </div>
    ${_topbarRight()}`;
}

// 目前航班相關機場（起訖、備降、航路）
function _wxAirports(d) {
  if (!d) return [];
  return [...new Set([d.dep, d.dest,
    d.ofp?.altnApt || d.ofp?.altn || d.altn || d.alternate,
    ...(d.wxAirports || [])].filter(Boolean).map(toICAO))];
}

// 重抓超過 10 分鐘的 METAR/TAF（preload 內部會跳過仍新鮮的）
function _refreshWx() {
  const apts = _wxAirports(store.briefing);
  if (apts.length) preloadMetarForFlight(apts).catch(() => {});
}

function _updateFreshChip() {
  const slot = document.getElementById('topbar-fresh-slot');
  if (slot) slot.innerHTML = _freshnessChip();
}

// C1：資料時效 chip — LIVE HHMMZ（綠，30 分鐘內抓的）/ CACHED Xm（琥珀）。資料來源 store.briefing。
const LIVE_MAX_MIN = 30;
function _freshnessChip() {
  const b = store.briefing;
  if (!b || !b._source || !b._fetchedAt) return '';
  const mins = Math.max(0, Math.floor((Date.now() - b._fetchedAt) / 60000));
  if (b._source === 'live' && mins < LIVE_MAX_MIN) {
    const d  = new Date(b._fetchedAt);
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `<span class="topbar-fresh live">LIVE ${hh}${mm}Z</span>`;
  }
  return `<span class="topbar-fresh cache">CACHED ${ageLabel(mins)}</span>`;
}

// 正規化班號為純數字，供 leg chip 高亮比對（"JX703" / "703" → "703"）
function _normFn(fn) {
  return String(fn || '').toUpperCase().replace(/[^0-9]/g, '');
}

// C2 離線橫幅 + A3 leg 切換 chips（固定於 searchbar 下方的 subbar）
function _renderSubbar() {
  if (!subbarEl) return;
  const parts = [];

  if (_isOffline) {
    parts.push(`<div class="offline-banner">離線：顯示快取資料</div>`);
  }

  const pairing = Roster.getCurrentPairing();
  const open = _sbOpen || !store.flight;
  document.body.classList.toggle('sb-closed', !open);
  if (open && pairing && (pairing.legs?.length || 0) >= 2) {
    const curFn = _normFn(store.flight?.flightNumber);
    const chips = pairing.legs.map(lg => {
      const legFn  = _normFn(lg.flightNumber);
      const loaded = curFn && legFn && curFn === legFn;
      return `<button class="leg-chip${loaded ? ' active' : ''}"
              data-leg-fn="${String(lg.flightNumber || '').replace(/^JX/i, '')}"
              data-leg-date="${pairing.date}"${loaded ? ' disabled' : ''}>
        <span class="leg-chip-fn">${lg.flightNumber}</span>
        <span class="leg-chip-rt">${lg.dep}→${lg.dest}</span>
      </button>`;
    }).join('');
    parts.push(`<div class="leg-chips">${chips}</div>`);
  }

  subbarEl.innerHTML = parts.join('');

  subbarEl.querySelectorAll('.leg-chip:not(.active)').forEach(btn => {
    btn.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('kb-load-flight', {
        detail: { fn: btn.dataset.legFn, date: btn.dataset.legDate }
      }));
    });
  });

  // 依 subbar 實際高度下推 #main，避免內容被遮住；無內容則還原 CSS 預設。
  mainEl.style.top = parts.length ? `${subbarEl.getBoundingClientRect().bottom}px` : '';
}

// ── Tab Bar ───────────────────────────────────────────────────────

function _buildTabBar() {
  tabbarEl.innerHTML = TABS.map(t => `
    <button class="tab-btn ${t.id === activeTabId ? 'active' : ''}" data-tab="${t.id}">
      <span class="tab-icon">${icon(t.icon, 22)}</span>
      <span>${t.label}</span>
    </button>`).join('');

  tabbarEl.querySelectorAll('.tab-btn').forEach(btn => {
    btn.onclick = () => _switchTab(btn.dataset.tab);
  });
}

function _buildSidebar() {
  if (!sidebarEl) return;
  sidebarEl.innerHTML = TABS.map(t => `
    <button class="sidebar-btn ${t.id === activeTabId ? 'active' : ''}" data-tab="${t.id}">
      <span>${icon(t.icon)}</span>
      <span>${t.label}</span>
    </button>`).join('');

  sidebarEl.querySelectorAll('.sidebar-btn').forEach(btn => {
    btn.onclick = () => _switchTab(btn.dataset.tab);
  });
}

function _switchTab(id) {
  if (id === activeTabId && activeView) return;

  // Unmount current
  const prevTab = TABS.find(t => t.id === activeTabId);
  if (prevTab?.mod?.unmount && activeView) prevTab.mod.unmount(activeView);

  activeTabId = id;

  // Update tab button styles
  document.querySelectorAll('.tab-btn, .sidebar-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === id);
  });

  // Mount new view
  mainEl.innerHTML = '';
  mainEl.scrollTop = 0;   // 同一個捲動容器，切頁要回到頂端
  activeView = mainEl;
  const tab = TABS.find(t => t.id === id);
  if (tab?.mod?.mount) tab.mod.mount(activeView);
}

// ── Search Bar ────────────────────────────────────────────────────

function _renderSearchBar() {
  const f = store.flight;

  const prevFlight = searchbarEl.querySelector('#sb-flt-input')?.value || '';

  if (f) {
    // Flight loaded — topbar already shows flight info, just show search form
    searchbarEl.innerHTML = `
      <div class="sb-search-form">
        <input class="sb-input" id="sb-flt-input" placeholder="班號" inputmode="numeric" aria-label="班號" maxlength="4"
               style="width:72px;font-size:13px">
        <button class="sb-nav-btn" id="sb-prev" aria-label="前一天">‹</button>
        <input type="date" id="sb-date-input" class="sb-date-input"
               value="${_sbDate.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')}">
        <button class="sb-nav-btn" id="sb-next" aria-label="後一天">›</button>
        <button class="btn btn-ghost btn-sm" id="sb-btn"
                style="height:44px;padding:0 12px;font-size:13px;white-space:nowrap">查詢</button>
        <button type="button" class="sb-nav-btn sb-night" id="sb-night" aria-label="夜間降亮" aria-pressed="${nightMode()}">${icon('moon')}</button>
      </div>`;
  } else {
    // No flight — show prominent search with date picker
    searchbarEl.innerHTML = `
      <div class="sb-search-form">
        <input class="sb-input" id="sb-flt-input" placeholder="800" inputmode="numeric" aria-label="班號" maxlength="4">
        <button class="sb-nav-btn" id="sb-prev" aria-label="前一天">‹</button>
        <input type="date" id="sb-date-input" class="sb-date-input"
               value="${_sbDate.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')}">
        <button class="sb-nav-btn" id="sb-next" aria-label="後一天">›</button>
        <button class="btn btn-primary btn-sm" id="sb-btn"
                style="height:44px;padding:0 16px;font-size:13px;font-weight:700;white-space:nowrap">
          ${_sbSearching ? '查詢中…' : '查詢'}
        </button>
        ${_sbSearching ? '<div class="spinner" style="width:16px;height:16px;border-width:2px;flex-shrink:0"></div>' : ''}
      </div>`;
  }

  const input     = searchbarEl.querySelector('#sb-flt-input');
  const btn       = searchbarEl.querySelector('#sb-btn');
  const dateInput = searchbarEl.querySelector('#sb-date-input');
  const prevBtn   = searchbarEl.querySelector('#sb-prev');
  const nextBtn   = searchbarEl.querySelector('#sb-next');

  // Restore flight number (prefer what user was typing, then saved last)
  const last = storage.getLastSearch();
  if (input) input.value = prevFlight || (!f && last.flight ? last.flight : '');

  btn?.addEventListener('click', () => _doSbSearch());
  input?.addEventListener('keydown', e => { if (e.key === 'Enter') _doSbSearch(); });

  dateInput?.addEventListener('change', () => {
    _sbDate = dateInput.value.replace(/-/g, '');
  });

  searchbarEl.querySelector('#sb-night')?.addEventListener('click', e => {
    setNightMode(!nightMode());
    e.currentTarget.setAttribute('aria-pressed', String(nightMode()));
  });

  prevBtn?.addEventListener('click', () => _shiftSbDate(-1));
  nextBtn?.addEventListener('click', () => _shiftSbDate(1));
}

// 搜尋列日期位移（±N 天）。全程 UTC 方法，避免時區混用；輸入非 8 位純數字時
// 防呆重置為今日（_sbDate 恆為無破折號 YYYYMMDD 的不變式在此保底）。
function _shiftSbDate(delta) {
  const ds = String(_sbDate || '').replace(/-/g, '');
  if (!/^\d{8}$/.test(ds)) { _sbDate = todayStr().replace(/-/g, ''); _renderSearchBar(); return; }
  const d = new Date(Date.UTC(+ds.slice(0,4), +ds.slice(4,6) - 1, +ds.slice(6,8)));
  d.setUTCDate(d.getUTCDate() + delta);
  _sbDate = d.toISOString().slice(0,10).replace(/-/g,'');
  _renderSearchBar();
}

async function _doSbSearch({ switchTab = true, silent = false } = {}) {
  if (_sbSearching) return;
  const input  = searchbarEl.querySelector('#sb-flt-input');
  // LIDO 班號至少三碼：JX2 要以 002 查詢，否則會查無班表
  const flight = (input?.value || '').trim().replace(/^JX/i, '').replace(/^\d{1,2}$/, n => n.padStart(3, '0'));
  if (!flight) {
    if (!silent) { showToast('請輸入班號'); input?.focus(); }
    return;
  }

  const date = _sbDate;
  _sbSearching = true;
  _renderSearchBar();

  try {
    // ensureLido 無 token 時會自動向 Worker 重新登入（帳密在 secrets）
    const ready = await ensureLido();
    // 登入不了（多半是沒網路）仍可開啟查過的航班
    const data = ready ? await fetchBriefing(flight, date, '', '') : await getCachedBriefing(flight, date);
    if (!data) {
      if (!silent) {
        showToast('⚠ LIDO 連線失敗，且沒有此航班的離線資料，請稍後再查詢');
        _switchTab('home');
      }
      return;
    }
    store.setBriefing(data);
    store.setFlight({
      legId:        data.legId,
      flightNumber: data.flightNumber,
      dep:          data.dep,
      dest:         data.dest,
      std:          data.times?.std || '',
      sta:          data.times?.sta || '',
      stdLocal:     data.times?.stdLocal || '',
      staLocal:     data.times?.staLocal || '',
      ete:          data.times?.ete  || '',
      reg:          data.aircraft?.registration || data.ofp?.reg || '',
      date:         data.date,
    });
    storage.saveLastSearch({ flight, dep: data.dep, dest: data.dest });
    if (data._source === 'cache') showToast(`無法連線，JX${flight} 顯示離線資料`);
    else showToast(silent ? `今日 JX${flight} 已自動載入` : `JX${flight} 已載入`);
    // 查詢成功自動進 Flight Crew（僅在 switchTab 時；silent auto-load 停在 Home）
    if (_sbOpen) _setSearchOpen(false);
    if (switchTab) _switchTab('flightcrew');

    // Background preloads
    const reg = data.aircraft?.registration || data.ofp?.reg || '';
    if (reg) preloadElbForFlight(reg).catch(() => {});
    _refreshWx();
  } catch (e) {
    if (e.message === 'session_expired') {
      // fetchBriefing 已自動重新登入並重試過一次，仍失敗
      if (!silent) {
        showToast('⚠ LIDO 重新登入失敗，請稍後再查詢一次');
        _switchTab('home');
      }
    } else if (!silent) {
      showToast(e.message, true);
    }
  } finally {
    _sbSearching = false;
    _renderSearchBar();
  }
}

// Start
init();
