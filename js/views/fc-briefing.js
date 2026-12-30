// Flight Crew > Briefing
import store from '../store.js';
import storage from '../services/storage.js';
import { preloadElbForFlight, preloadMetarForFlight, fetchGate, fetchCic, fetchAirportWeather } from '../services/api.js';
import { flightTimes, RANK } from '../notam-time.js';
import { digestNotams, quickTags, navaidImpact } from '../notam-digest.js';
import { cabinText, melBlocks } from '../cabin-text.js';
import { formatDateDisplay, fuelStr, fuelTon, weightPct, weightClass, weightColor, showToast, toICAO, localDepDate, metarObsTime, elbWarningHtml, normalizeReg, shouldLoadElb, altnList, hhmm, stepFuel } from '../utils.js';
import * as Gate from './fc-gate.js';
import { openAltnMap } from './fc-weather.js';
import { icon } from '../icons.js';
import { defectBadge, defectListHtml, phaseText } from '../elb-format.js';

// Gate Info is reached from a Briefing entry point (demoted from a top-level tab).
let _view = 'briefing';   // 'briefing' | 'gate'
let _panel = null;         // 目前掛載的 Briefing 面板；左欄的門圖示要在這裡開 Gate
let _split = false;        // iPad 橫向：航班卡移到左欄，由 mountSummary 負責
let _crewOpen = false;     // 客艙簡報是否展開
let _extra = { key: '', kg: 0 };   // Pilot extra fuel，只屬於目前這份 OFP

// 訂閱 store 重繪；正在輸入時先不重繪，離開欄位後再補，避免鍵盤收起、游標跳掉
function _live(container, render) {
  let pending = false;
  const typing = () => container.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName);
  const run = () => { if (typing()) { pending = true; return; } pending = false; render(container); };
  const onOut = () => setTimeout(() => { if (pending) run(); }, 0);
  const off = store.subscribe(run);
  container.addEventListener('focusout', onOut);
  render(container);
  return () => { pending = false; off(); container.removeEventListener('focusout', onOut); };
}

export function mount(container, { split = false } = {}) {
  _view = 'briefing';
  _split = split;
  _panel = container;
  container._unsub = _live(container, _render);
  // Trigger ELB load on mount — same as ELB tab, so MEL shows without needing to visit ELB first
  _ensureElbLoaded(true);
}

export function unmount(container) {
  if (_view === 'gate') Gate.unmount(container.querySelector('#brief-gate-panel'));
  if (container._unsub) container._unsub();
  _panel = null;
}

// 門圖示：iPad 左欄在其他頁籤也按得到，先切回 Briefing 再開
function _openGate() {
  if (!_panel) document.querySelector('#fc-subtabs [data-tab=briefing]')?.click();
  if (!_panel || _view === 'gate') return;
  _view = 'gate';
  _render(_panel);
}

// iPad 橫向左欄：航班與 FMS 輸入
export function mountSummary(el)   { _split = true; el._unsub = _live(el, _renderSide); }
export function unmountSummary(el) { el._unsub?.(); }

function _briefingReg() {
  const d = store.briefing;
  return normalizeReg(d?.aircraft?.registration || d?.ofp?.reg || '');
}

function _ensureElbLoaded(retryError = false) {
  const reg = _briefingReg();
  if (shouldLoadElb(store.elbData, reg, retryError)) preloadElbForFlight(reg);
}

// ── Auto Gate Fill ───────────────────────────────────────────────
let _gateFillKey = null; // 防止同一航班重複觸發

async function _autoFillGate() {
  const d = store.briefing;
  if (!d) return;
  const fno = d.flightNumber || '';
  if (!fno) return;

  // 同一航班只 fetch 一次
  const fillKey = `${fno}_${d.date || ''}`;
  if (_gateFillKey === fillKey) return;
  _gateFillKey = fillKey;

  try {
    // 登機門以起飛地「當地」日期查詢（d.date 是 UTC）
    const dateApi = localDepDate(d);
    const gateData = await fetchGate(fno, dateApi, false, d);
    if (gateData.error) return;

    const crewKey = `crew_${fno}_${d.date || ''}`;
    const crew    = storage.get(crewKey, {});
    let changed   = false;

    const depInput = document.getElementById('c-dep');
    const arrInput = document.getElementById('c-arr');
    const depAuto  = document.getElementById('c-dep-auto');
    const arrAuto  = document.getElementById('c-arr-auto');
    const depTerm  = document.getElementById('c-dep-term');
    const arrTerm  = document.getElementById('c-arr-term');

    // DEP gate + terminal
    if (gateData.departure?.gate && depInput && !depInput.value) {
      depInput.value = gateData.departure.gate;
      crew.dep_gate  = gateData.departure.gate;
      changed = true;
    }
    if (gateData.departure?.terminal) {
      crew.dep_term = gateData.departure.terminal;
      if (depTerm) { depTerm.textContent = 'T' + gateData.departure.terminal; depTerm.style.display = 'inline'; }
      changed = true;
    }

    // ARR gate + terminal
    if (gateData.arrival?.gate && arrInput && !arrInput.value) {
      arrInput.value = gateData.arrival.gate;
      crew.arr_gate  = gateData.arrival.gate;
      changed = true;
    }
    if (gateData.arrival?.terminal) {
      crew.arr_term = gateData.arrival.terminal;
      if (arrTerm) { arrTerm.textContent = 'T' + gateData.arrival.terminal; arrTerm.style.display = 'inline'; }
      changed = true;
    }

    if (changed) {
      storage.set(crewKey, crew);
      const depSrc = gateData.departure?.source || '';
      const arrSrc = gateData.arrival?.source   || '';
      if (depAuto && gateData.departure?.gate) depAuto.textContent = depSrc === 'TDX' ? 'TDX' : 'ADB';
      if (arrAuto && gateData.arrival?.gate)   arrAuto.textContent = arrSrc === 'TDX' ? 'TDX' : 'ADB';
    }
  } catch {
    // 靜默失敗，不影響簡報頁其他功能
  }
}

// 自動填入 CIC（只有自己班表上的航班查得到）。已有內容就不查，也不覆蓋手動輸入
const _cicTried = new Map();   // 航班 → 上次查詢時間，避免每次重繪都查

async function _autoFillCic(crewKey) {
  const d = store.briefing, date = d && localDepDate(d);
  if (!date || storage.get(crewKey, {}).cic || Date.now() - (_cicTried.get(crewKey) || 0) < 15 * 60000) return;
  _cicTried.set(crewKey, Date.now());
  try {
    const { cic } = await fetchCic(d.flightNumber, date.replace(/-/g, ''));
    const crew = storage.get(crewKey, {});
    if (!cic || crew.cic) return;
    const input = document.querySelector(`#c-cic[data-key="${CSS.escape(crewKey)}"]`);
    if (input?.value || (input && input === document.activeElement)) return;   // 查詢期間使用者正在輸入
    storage.set(crewKey, { ...crew, cic });
    if (input) input.value = cic;
  } catch (e) {
    if (e.offline) _cicTried.delete(crewKey);   // 恢復連線後可再查
  }
}

// ── NOTAM 停用設施摘要 ───────────────────────────────────────────
const _ndOpen = new Set();
let _ndTab = '';
let _ndCache = { text: null, digest: null };

function _digest(text) {
  if (_ndCache.text !== text) { _ndCache = { text, digest: digestNotams(text) }; _ndOpen.clear(); _ndTab = ''; }
  return _ndCache.digest;
}

function _outageCard(d) {
  const title = extra => `<div class="card-title" style="display:flex;justify-content:space-between;gap:8px"><span>停用設施 NOTAM</span>${extra}</div>`;
  if (!d.notamText) {
    return `<div class="card nd-card">${title('')}<div class="nd-none">此簡報沒有 NOTAM 資料，無法整理（不代表沒有停用設施）</div></div>`;
  }
  let g;
  try { g = _digest(d.notamText); } catch { g = null; }
  if (!g || !g.total) {
    return `<div class="card nd-card">${title('')}<div class="nd-none">⚠️ NOTAM 無法解析，請直接查看原文</div></div>`;
  }

  const det = (k, summary, body) => `<details data-k="${_esc(k)}" ${_ndOpen.has(k) ? 'open' : ''}><summary>${summary}</summary>${body}</details>`;
  // 在跳脫後的文字上標色：停用字眼、設施、時間
  const mark = t => _esc(t).replace(
    /(\bU\/S\b|\b(?:CLSD|CLOSED|CLOSURE|UNSERVICEABLE|UNSERVICEABILITY|OUT OF SERVICE|SUSPENDED|WITHDRAWN|DECOMMISSIONED|DOWNGRADED|NOT (?:AVBL|AVAILABLE)|UNAVAILABLE)\b)|(\b(?:RWYS?|RUNWAYS?|TWYS?) ?[A-Z]{0,2}\d{1,2}[LCR]?(?:\/\d{2}[LCR]?)?\b|\bTWY [A-Z]\b|\b(?:ILS|LOC|GP|PAPI|ALS|VORTAC|VOR\/DME|VOR|DME|NDB|TACAN)\b)|(\b\d{4} ?- ?\d{4}(?: ?UTC)?)/g,
    (m, out, fac) => `<b class="${out ? 'nd-hl-out' : fac ? 'nd-hl-fac' : 'nd-hl-time'}">${m}</b>`);
  const raw = e => `<div class="nd-raw"><b class="nd-rawid">${_esc(e.id)}</b>${mark(e.raw)}</div>`;
  const perm = e => e.permanent ? '<span class="nd-perm">永久</span>' : '';

  // 第一層：只放可直接輸入 FMS 的重點；第二層：各項敘述；第三層：NOTAM 原文
  const flight = flightTimes(d.date, d.times?.std, d.times?.sta);
  const VNAME = { direct: '直接影響', near: '間接影響', check: '待確認', none: '不影響' };
  const navs = g.navaids.map(n => ({ ...n, r: navaidImpact(n, flight) })).sort((a, b) => RANK[b.r.v] - RANK[a.r.v]);
  const chips = navs.map(n => `<span class="nd-chip nd-v-${n.r.v}" title="${VNAME[n.r.v]}"><b>${_esc(n.ident || '代碼？')}</b><small>${_esc(n.type)}${
    n.partial ? '・部分' : ''}${n.items.some(e => e.permanent) ? '・永久' : ''}</small>${n.r.time ? `<small class="nd-t">${_esc(n.r.time)}</small>` : ''}</span>`).join('');
  const navRows = g.navaids.map(n => det(`nav|${n.ident}|${n.items[0].id}`,
    `<b class="nd-navid">${_esc(n.ident || '代碼不明')}</b><span class="nd-src">${_esc(n.type)}</span><span class="nd-src">${_esc(n.place)}</span>`,
    n.items.map(raw).join(''))).join('');

  // 同類設施合併成一行：「ILS  34L 34C 34R」；影響大的排前面
  const groups = (tags, kind) => {
    const by = new Map();
    for (const t of tags) {
      const [, type, id] = kind === 'runway' ? [, '跑道', t.label] : t.label.match(/^(.+) (\S+)$/);
      by.set(type, [...(by.get(type) || []), `<b class="nd-tag nd-v-${t.v}" title="${VNAME[t.v]}">${_esc(id)}${t.time || t.v === 'check' ? `<small>${_esc(t.time || '待確認')}</small>` : ''}</b>`]);
    }
    return [...by].map(([type, ids]) => `<div class="nd-g nd-${kind}"><span>${_esc(type)}</span><div>${ids.join('')}</div></div>`).join('');
  };
  const KIND = [['runway', '跑道'], ['approach', '進場導引／燈光'], ['taxiway', '滑行道']];
  const rows = a => KIND.filter(([k]) => a[k].length).map(([k, label]) => `
    <div class="nd-kind nd-${k}">${label}</div>
    ${a[k].map(e => det(`${a.role}|${a.icao}|${k}|${e.id}`,
      `<span class="nd-text nd-clamp">${mark(e.text)}</span>${perm(e)}${e.when ? `<span class="nd-when">${_esc(e.when)}</span>` : ''}`,
      raw(e))).join('')}`).join('');
  const ROLE = { dep: 'DEP', dest: 'DEST', altn: 'ALTN', enr: 'ENR' };
  const count = a => a.runway.length + a.approach.length + a.taxiway.length;
  // 頁籤圓點：實心＝有直接影響，空心＝間接或待確認，沒有＝不影響
  const worst = o => Math.max(o.more ? RANK.check : 0, 0, ...o.tags.map(t => RANK[t.v]));
  const quick = a => {
    const q = quickTags(a, flight), more = q.runway.more + q.approach.more;
    const html = groups(q.runway.tags, 'runway') + groups(q.approach.tags, 'approach')
      + (more ? `<div class="nd-src">另有 ${more} 項，請看細節</div>` : '');
    return { html: html || '<div class="nd-src">跑道／進場未偵測到停用</div>', rwy: worst(q.runway), app: worst(q.approach) };
  };
  const more = (k, n, body) => n ? det(k, `<span class="nd-src">細節與原文（${n}）</span><span class="nd-n">›</span>`, body) : '';

  const main = ['dep', 'dest', 'altn'].flatMap(r => g.airports.filter(a => a.role === r));
  const shown = new Set(main.map(a => a.icao));
  const enr = g.airports.filter(a => a.role === 'enr' && !shown.has(a.icao) && count(a));

  const tabs = [{
    k: 'nav', top: 'NAVAID', label: '導航台', nav: Math.max(0, ...navs.map(n => RANK[n.r.v])),
    body: g.navaids.length ? `<div class="nd-chips">${chips}</div>${more('nav', g.navaids.length, navRows)}` : '<div class="nd-src">未偵測到停用導航台</div>',
  }, ...main.map(a => {
    const q = quick(a);
    return { k: `${a.role}|${a.icao}`, top: ROLE[a.role], label: a.icao, rwy: q.rwy, app: q.app,
      body: `<div class="nd-groups">${q.html}</div>${more(`ap|${a.role}|${a.icao}`, count(a), rows(a))}` };
  })];
  if (enr.length) {
    const qs = enr.map(a => [a, quick(a)]);
    tabs.push({ k: 'enr', top: 'ENR', label: '航路', rwy: Math.max(...qs.map(([, q]) => q.rwy)), app: Math.max(...qs.map(([, q]) => q.app)),
      body: qs.map(([a, q]) => `<div class="nd-enr"><b>${_esc(a.icao)}</b><div class="nd-groups">${q.html}${more(`ap|enr|${a.icao}`, count(a), rows(a))}</div></div>`).join('') });
  }
  if (!tabs.some(t => t.k === _ndTab)) _ndTab = tabs[0].k;
  const dot = (on, c, name) => on ? `<i class="nd-dot nd-dot-${c}${on === RANK.direct ? '' : ' nd-hollow'}" title="${name}"></i>` : '';

  return `<div class="card nd-card">
    ${title('<span class="nd-legend"><b class="nd-key nd-v-direct">直接</b><b class="nd-key nd-v-near">間接</b><b class="nd-key nd-v-none">不影響</b></span>')}
    <div class="nd-tabs" role="tablist">${tabs.map(t => `
      <button type="button" role="tab" data-tab="${_esc(t.k)}" aria-selected="${t.k === _ndTab}">
        <small>${t.top}</small><b>${_esc(t.label)}</b>
        <span class="nd-dots">${dot(t.nav, 'nav', '導航台停用')}${dot(t.rwy, 'rwy', '跑道停用')}${dot(t.app, 'app', '進場停用')}</span>
      </button>`).join('')}</div>
    ${tabs.map(t => `<div class="nd-pane" role="tabpanel" data-pane="${_esc(t.k)}" ${t.k === _ndTab ? '' : 'hidden'}>${t.body}</div>`).join('')}
    <div class="nd-foot">${flight ? `依表定 ${_esc(d.times.std)} → ${_esc(d.times.sta)} 判讀` : '缺少航班時間，無法判讀時段'}・以 NOTAM 原文為準</div>
  </div>`;
}

// ── Main render ──────────────────────────────────────────────────

function _render(container) {
  if (_view === 'gate') { if (!container.querySelector('#brief-gate-panel')) _renderGate(container); return; }

  const d = store.briefing;
  if (!d) {
    container.innerHTML = `
      <div class="state-screen">
        <div class="state-icon">${icon('clipboard', 44)}</div>
        <div class="state-title">尚未載入簡報</div>
        <div class="state-sub">請先在主畫面查詢航班。</div>
      </div>`;
    return;
  }
  _ensureElbLoaded();

  const lidoOfpNo = d.ofpNumber || '';

  container.innerHTML = `
    <div class="view-content">

      ${_split ? '' : '<div id="brief-summary"></div>'}

      <!-- NOTAM 停用設施摘要 -->
      ${_outageCard(d)}

      <!-- ATC Route + MEL -->
      <div class="grid2" style="margin-bottom:10px">
        <div class="card">
          <div class="card-title" style="display:flex;align-items:center;justify-content:space-between;gap:8px">
            <span>ATC Clearance Route</span>
            ${lidoOfpNo ? `<span style="font-family:'JetBrains Mono','SF Mono',monospace;font-size:12px;color:var(--text2);font-weight:700;white-space:nowrap;background:rgba(255,255,255,0.05);padding:2px 8px;border-radius:5px">OFP ${_esc(lidoOfpNo)}</span>` : ''}
          </div>
          <div class="route-box" id="atc-route-box" data-raw="${(d.atsRoute || d.flightRoute || '').replace(/"/g,'&quot;')}">${_extractRoute(d.atsRoute || d.flightRoute)}</div>
          ${_altnHtml(d)}
        </div>
        <div class="card" id="mel-card">
          <div class="card-title"
               style="display:flex;align-items:center;justify-content:space-between">
            <span>MEL Deferred Defects</span>
            <span id="mel-badge"
                  style="display:none;font-size:12px;font-weight:700;padding:2px 10px;border-radius:12px"></span>
          </div>
          <div id="mel-body"></div>
        </div>
      </div>

      ${_split ? '' : _fuelWeight(d)}

    </div>`;

  if (!_split) _renderSummary(container.querySelector('#brief-summary'));
  _renderMEL();
  if (!_split) _bindFuel(d.ofp || {});
  container.querySelectorAll('.alt-r').forEach(el => el.addEventListener('toggle', () => _altOpen.set(el.dataset.k, el.open)));
  container.querySelectorAll('[data-altmap]').forEach(b => { b.onclick = () => openAltnMap(b.dataset.altmap); });
  // 展開狀態記在模組內，背景更新重繪時才不會自己收起來
  container.querySelectorAll('.nd-tabs button').forEach(btn => btn.addEventListener('click', () => {
    _ndTab = btn.dataset.tab;
    container.querySelectorAll('.nd-tabs button').forEach(b => b.setAttribute('aria-selected', String(b === btn)));
    container.querySelectorAll('.nd-pane').forEach(p => { p.hidden = p.dataset.pane !== _ndTab; });
  }));
  container.querySelectorAll('.nd-card details').forEach(el =>
    el.addEventListener('toggle', () => { el.open ? _ndOpen.add(el.dataset.k) : _ndOpen.delete(el.dataset.k); }));
}

// 備降航路：主備降展開，其餘收成一行
const _altOpen = new Map();
function _altnHtml(d) {
  const list = altnList(d);
  if (!list.length) return '';
  const note = !d.altnRoutes ? (d._source === 'live' ? '伺服器尚未更新，暫時沒有備降航路' : '這是較早的快取，重新抓取航班後會顯示航路') : 'OFP 未列出航路';
  return `<div class="alt"><div class="card-title">Alternate Routes</div>${list.map((a, i) => {
    const k = `${_extraKey(d)}|${a.icao}`, open = _altOpen.get(k) ?? i === 0;
    const facts = [a.dist && `${a.dist} NM`, a.min && hhmm(a.min), a.fuel && `${_kg(a.fuel)} kg`].filter(Boolean).join(' · ');
    return `<details class="alt-r${i ? '' : ' alt-main'}" data-k="${_esc(k)}" ${open ? 'open' : ''}>
      <summary><b>${_esc(a.icao)}</b><span>${a.role}</span><small>${facts}</small></summary>
      <div class="alt-b"><p>${a.route ? `${a.fl ? `<i>FL${a.fl}</i>` : ''}${_esc(a.route)}` : `<em>${note}</em>`}</p>
        ${a.points?.length > 1 ? `<button type="button" data-altmap="${_esc(a.icao)}" aria-label="在地圖上看 ${_esc(a.icao)} 備降航路">${icon('map', 20)}</button>` : ''}</div>
    </details>`;
  }).join('')}</div>`;
}

const _fuelWeight = d => `<div class="grid2" style="margin-bottom:10px">
    <div class="card"><div class="card-title">Fuel Plan</div>${_fuelRows(d.ofp || {})}</div>
    <div class="card"><div class="card-title">Weight</div><div id="wt-bars">${_weightBars(d.weight, d.ofp || {}, _extraKg(d))}</div></div>
  </div>`;

// iPad 左欄：航班卡＋油量與重量
function _renderSide(el) {
  _renderSummary(el);
  const d = store.briefing;
  if (!d) return;
  el.insertAdjacentHTML('beforeend', _fuelWeight(d));
  _bindFuel(d.ofp || {});
}

// 航班卡：路線、時間、登機門、FMS 輸入、客艙簡報
function _renderSummary(el) {
  const d = store.briefing;
  if (!d) { el.innerHTML = ''; return; }
  const o = d.ofp || {}, t = d.times || {};
  const dep = d.dep || '—', dest = d.dest || '—', fltNo = d.flightNumber || '—';
  const { block, remaining } = _computeBlock(t.std, t.sta, t.ete);
  const rawFL    = o.cruiseFl || o.flightLevel || _extractFL(d.atsRoute || d.flightRoute || '');
  const cruiseFL = rawFL ? String(rawFL).replace(/^FL/i, '') : null;

  const crewKey = `crew_${fltNo}_${d.date || ''}`;
  const crew    = storage.get(crewKey, {});
  // Auto-fill PIC from LIDO if not already set by user
  if (d.pic && !crew.pic) {
    crew.pic = d.pic;
    storage.set(crewKey, crew);
    localStorage.setItem('kb_captain', d.pic);   // Sync to PA view's captain field
  }
  // Auto-fill OFP No. from LIDO data (read-only, overwrite if changed)
  if (d.ofpNumber && crew.ofp_no !== d.ofpNumber) {
    crew.ofp_no = d.ofpNumber;
    storage.set(crewKey, crew);
  }

  el.innerHTML = _flightCard(d, { dep, dest, t, o, cruiseFL, block, remaining, crew });
  el.querySelector('#brief-gate-btn').onclick = _openGate;
  el.querySelector('#crew-box').addEventListener('toggle', e => { _crewOpen = e.target.open; });
  _loadWeather(dep, dest);
  _loadAirportWeather(dep, dest);
  _bindCrew(crewKey, fltNo, dep, dest, t, cruiseFL, block);
  _autoFillGate();
  _autoFillCic(crewKey);
}

// ── Gate Info full page (mounted in-panel with a back bar) ───────
function _renderGate(container) {
  container.innerHTML = `
    <div class="wx-backbar">
      <button class="wx-back-btn" id="brief-back">← Briefing</button>
      <span class="wx-subpage-title">Gate Info</span>
    </div>
    <div id="brief-gate-panel"></div>`;

  const panel = container.querySelector('#brief-gate-panel');
  container.querySelector('#brief-back').onclick = () => {
    Gate.unmount(panel);
    _view = 'briefing';
    _render(container);
  };
  Gate.mount(panel);
}

// ── Arc card ─────────────────────────────────────────────────────

// Returns "UTC+8", "UTC-7", "UTC+5:30" etc. from local HHMM + UTC string
function _utcOffset(localHHMM, utcStr) {
  if (!localHHMM || !utcStr) return null;
  const clean = utcStr.replace('Z','').replace(':','');
  if (clean.length < 4) return null;
  const lMins = parseInt(localHHMM.slice(0,2),10) * 60 + parseInt(localHHMM.slice(2,4),10);
  const uMins = parseInt(clean.slice(0,2),10) * 60 + parseInt(clean.slice(2,4),10);
  let diff = lMins - uMins;
  if (diff > 720)  diff -= 1440;
  if (diff < -720) diff += 1440;
  const sign = diff >= 0 ? '+' : '−';
  const h = Math.floor(Math.abs(diff) / 60);
  const m = Math.abs(diff) % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2,'0')}` : ''}`;
}

const _kg = v => (v == null || v === '' ? null : Math.round(v).toLocaleString());
const _mt = v => (v ? Number(v).toFixed(1) : null);
const _plusT = t => (t ? `t +${+t.toFixed(2)}` : 't');
const _extraKey = d => `${d.flightNumber}_${d.date}_${d.ofpNumber || ''}`;
const _extraKg = d => (_extra.key === _extraKey(d) ? _extra.kg : 0);

// 航線弧：依表定時間顯示飛行進度
function _routeArc(ft) {
  const k = ft ? Math.min(1, Math.max(0, (Date.now() - ft.off) / (ft.on - ft.off))) : 0;
  // 二次貝茲 (6,34) (90,-8) (174,34)
  const at = u => [(1 - u) ** 2 * 6 + 2 * (1 - u) * u * 90 + u * u * 174, (1 - u) ** 2 * 34 - 2 * (1 - u) * u * 8 + u * u * 34];
  const u = Math.min(.95, Math.max(.05, k)), [x, y] = at(u), [x2, y2] = at(u + .01);
  const deg = Math.atan2(y2 - y, x2 - x) * 180 / Math.PI;
  return `<svg class="fp-arc" viewBox="0 0 180 42" aria-hidden="true">
    <defs><linearGradient id="fpG" x1="0" x2="1"><stop offset="0" stop-color="#a07c2e"/><stop offset=".5" stop-color="#f0d080"/><stop offset="1" stop-color="#a07c2e"/></linearGradient>
      <linearGradient id="fpF" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d4b46a" stop-opacity=".22"/><stop offset="1" stop-color="#d4b46a" stop-opacity="0"/></linearGradient></defs>
    <path d="M6 34Q90-8 174 34V42H6z" fill="url(#fpF)"/>
    <path d="M6 34Q90-8 174 34" fill="none" stroke="url(#fpG)" stroke-width="1.6" stroke-dasharray="2 4" stroke-linecap="round"/>
    <path d="M6 34Q90-8 174 34" fill="none" stroke="#f0d080" stroke-width="2" pathLength="100" stroke-dasharray="${(k * 100).toFixed(1)} 200" ${k ? '' : 'opacity="0"'}/>
    <circle cx="6" cy="34" r="3.500" fill="#d4b46a"/><circle cx="174" cy="34" r="3" fill="var(--card)" stroke="#d4b46a" stroke-width="1.6"/>
    <path d="M9 0L-6-6-3 0-6 6z" fill="#fff" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${deg.toFixed(1)})"/>
  </svg>`;
}

function _flightCard(d, { dep, dest, t, o, cruiseFL, block, remaining, crew }) {
  const side = (ap, z, loc, r) => {
    const icao = toICAO(ap), tz = _utcOffset(loc, z);
    return `<div class="fp-side${r ? ' fp-r' : ''}">
      <div class="fp-icao">${_esc(icao)}</div>
      <div class="fp-utc">${_esc(z || '—')}</div>
      ${loc ? `<div class="fp-loc">${_esc(loc)}L${tz ? `<span>${tz}</span>` : ''}</div>` : ''}
      <div id="awx-${_esc(icao)}">${_wxWidgetHtml(icao, store.airportWeather?.[icao], r ? 'r' : 'l')}</div>
    </div>`;
  };
  const gate = (k, ph) => `<div class="fp-gate"><span id="c-${k}-term" class="fp-term" style="display:${crew[`${k}_term`] ? 'inline' : 'none'}">T${_esc(crew[`${k}_term`] || '')}</span>
      <label for="c-${k}">GATE</label><input id="c-${k}" class="input" type="text" value="${_esc(crew[`${k}_gate`] || '')}" placeholder="${ph}"/><span id="c-${k}-auto" class="fp-auto"></span></div>`;

  // FMS 輸入：依 INIT A／INIT B 的順序，重量 t、油量 kg
  const extra = _extraKg(d), wt = _weights(d.weight, o, extra);
  const over = k => (wt[k].lim && wt[k].pln > wt[k].lim ? 'fms-over' : '');
  const total = o.toFuel != null ? o.toFuel + (o.taxiFuel ?? 0) + extra : null;
  const wc = o.wc != null ? Number(o.wc) : null;
  const cell = (label, val, sub = '', cls = '', id = '') => `<div class="fms-c ${cls}"><span>${label}${sub ? ` <small>${sub}</small>` : ''}</span><b${id ? ` id="${id}"` : ''}>${val ?? '—'}</b></div>`;
  const temp = o.cruiseTemp ? _esc(String(o.cruiseTemp).replace('°C', '')) : '';
  const shear = o.maxShearWpt ? `<div class="fms-line"><span>MAX SHEAR</span><b>${o.maxShearCode ? `${_esc(o.maxShearCode)} / ` : ''}${_esc(o.maxShearWpt)}</b>${o.maxShearTime ? `<small>${_esc(o.maxShearTime)}</small>` : ''}</div>` : '';

  return `<div class="card fp">
    <div class="fp-top">
      ${side(dep, t.std, t.stdLocal, false)}
      <div class="fp-mid">
        ${_routeArc(flightTimes(d.date, t.std, t.sta))}
        <div class="fp-ete">${_esc(t.ete || '—')}</div>
        <div class="fp-sub">Block <b>${block !== null ? _fmtMins(block) : '—'}</b>・餘 <b>${remaining !== null ? _fmtMins(remaining) : '—'}</b></div>
        ${o.dist != null ? `<div class="fp-sub">${Math.round(o.dist).toLocaleString()} NM</div>` : ''}
        ${_elbStatusChip()}
      </div>
      ${side(dest, t.sta, t.staLocal, true)}
    </div>
    <div class="fp-gates">${gate('dep', 'B3')}<button type="button" class="fp-gatebtn" id="brief-gate-btn" aria-label="Gate Info">${icon('door')}</button>${gate('arr', 'A8')}</div>

    <div class="fms">
      ${cell('CI', o.ci != null ? _esc(o.ci) : null, '', 'fms-k')}
      ${cell('CRZ FL', cruiseFL ? `${_esc(cruiseFL)}${temp ? `<i>/${temp}</i>` : ''}` : null, '', 'fms-k')}
      ${cell('TRIP WIND', wc !== null ? (wc >= 0 ? `+${wc}` : `${wc}`) : null, 'kt', wc < 0 ? 'fms-neg' : 'fms-pos')}
      ${cell('ALTN', o.altnApt ? _esc(toICAO(o.altnApt)) : null)}
      ${cell('ZFW', _mt(wt.zfw.pln), 't', 'fms-k')}
      ${cell('BLOCK', total === null ? null : fuelTon(total), _plusT(extra / 1000), 'fms-k', 'fms-block')}
      ${cell('TAXI', _kg(o.taxiFuel), 'kg')}
      ${cell('RTE RSV', _kg(o.contFuel), 'kg')}
      ${cell('TOW', _mt(wt.tow.pln), _plusT(wt.tow.pln && extra / 1000), over('tow'), 'fms-tow')}
      ${cell('LDW', _mt(wt.ldw.pln), 't', over('ldw'))}
      ${cell('ALTN FUEL', _kg(o.altnFuel), 'kg')}
      ${cell('FINAL', _kg(o.finalFuel), 'kg')}
    </div>
    ${shear}

    <details id="crew-box" class="fp-crew" ${_crewOpen ? 'open' : ''}>
      <summary>${icon('clipboard', 18)}<span>客艙簡報</span><small>${crew.pic ? `PIC ${_esc(crew.pic)}` : ''}</small></summary>
      <div class="fp-form">
        <label>PIC<input id="c-pic" class="input" type="text" placeholder="姓名" value="${_esc(crew.pic||'')}"/></label>
        <label>CIC<input id="c-cic" data-key="${_esc(`crew_${d.flightNumber || '—'}_${d.date || ''}`)}" class="input" type="text" placeholder="姓名" value="${_esc(crew.cic||'')}"/></label>
        <label class="fp-water">WATER %<input id="c-water" class="input" type="number" min="0" max="100" value="${crew.water_pct ?? ''}"/></label>
      </div>
      <textarea id="c-wx" class="input fp-note" placeholder="wx note…" rows="2">${_esc(crew.wx_note||'')}</textarea>
      <button id="c-copy" class="btn btn-ghost btn-sm btn-full">複製 INFO TO CABIN</button>
    </details>
  </div>`;
}

// ── Block time helpers ───────────────────────────────────────────

function _computeBlock(std, sta, ete) {
  const toMins = s => {
    if (!s) return null;
    const str = String(s).replace(/[^0-9]/g, '');
    if (str.length < 3) return null;
    const h = parseInt(str.slice(0, -2), 10);
    const m = parseInt(str.slice(-2),    10);
    if (isNaN(h) || isNaN(m) || m > 59) return null;
    return h * 60 + m;
  };
  const stdM = toMins(std);
  const staM = toMins(sta);
  if (stdM === null || staM === null) return { block: null, remaining: null };
  let block = staM - stdM;
  if (block <= 0) block += 1440;
  if (block <= 0 || block > 1440) return { block: null, remaining: null };
  const eteM = toMins(ete);
  return { block, remaining: eteM !== null ? block - eteM : null };
}

function _fmtMins(mins) {
  const h = Math.floor(Math.abs(mins) / 60);
  const m = Math.abs(mins) % 60;
  return `${mins < 0 ? '-' : ''}${h}:${String(m).padStart(2, '0')}`;
}

function _extractFL(route) {
  if (!route) return null;
  const m = route.match(/[NMK]\d{3,4}[FA](\d{3,5})/);
  return m ? m[1] : null;
}

// ── Airport Weather Widget (Open-Meteo) ──────────────────────────

function _wxWidgetHtml(icao, wx, side) {
  const isR = side === 'r';
  if (!wx || wx.loading) {
    return `<div class="wx-widget${isR ? ' wx-widget-r' : ''}">
      <div class="wx-spin-sm" style="${isR ? 'margin-left:auto' : ''}"></div>
    </div>`;
  }
  if (wx.error || (!wx.condition && wx.temp == null)) {
    return '';  // silent fail — don't show widget if no data
  }
  return `<div class="wx-widget${isR ? ' wx-widget-r' : ''}">
    <div class="wx-widget-main">
      <span class="wx-widget-emoji">${wx.emoji || '🌡️'}</span>
      <span class="wx-widget-temp">${wx.temp != null ? wx.temp + '°' : '—'}</span>
    </div>
    <div class="wx-widget-cond">${_esc(wx.condition || '')}</div>
  </div>`;
}

function _loadAirportWeather(dep, dest) {
  const pairs = [
    [toICAO(dep),  'l'],
    [toICAO(dest), 'r'],
  ].filter(([ic]) => ic && ic !== '—');

  for (const [icao, side] of pairs) {
    fetchAirportWeather(icao).then(wx => {
      const el = document.getElementById(`awx-${icao}`);
      if (el) el.innerHTML = _wxWidgetHtml(icao, wx, side);
    }).catch(() => {});
  }
}

// ── Inline weather (reads from shared store.wxData) ──────────────

function _loadWeather(dep, dest) {
  const icaos = [dep, dest].filter(c => c && c !== '—').map(toICAO);
  const missing = icaos.filter(ic => !store.wxData[ic]);
  if (missing.length) preloadMetarForFlight(missing).catch(() => {});
  icaos.forEach(ic => {
    const el = document.getElementById(`wx-${ic}-inline`);
    if (el) el.innerHTML = _wxInlineHtml(store.wxData[ic]);
  });
}

// METAR 觀測超過 90 分鐘時回傳「HHMMZ」供標示；仍新鮮回空字串
function _staleObs(icaoOrEntry) {
  const c   = typeof icaoOrEntry === 'string' ? store.wxData[icaoOrEntry] : icaoOrEntry;
  const obs = metarObsTime(c?.metar, c?.fetchedAt);
  return obs && Date.now() - obs > 90 * 60000 ? new Date(obs).toISOString().slice(11, 16).replace(':', '') + 'Z' : '';
}

function _wxInlineHtml(c) {
  if (!c || c.loading) return '<div class="wx-spin-sm"></div>';
  if (c.error) return `<div style="color:var(--text3);font-size:11px">—</div>`;
  const metar = c.metar || '';

  const windM = metar.match(/\b(VRB|\d{3})(\d{2,3})(G\d{2,3})?KT\b/);
  const wind = windM ? `${windM[1]}/${windM[2]}${windM[3] || ''}kt` : null;

  const tempM = metar.match(/\b(M?\d{2})\/(M?\d{2})\b/);
  const temp = tempM ? `${tempM[1].replace('M', '-')}°C` : null;

  let cloud = null;
  if (/\bCAVOK\b/.test(metar)) {
    cloud = 'CAVOK';
  } else {
    const cloudM = metar.match(/\b(FEW|SCT|BKN|OVC)(\d{3})(CB|TCU)?\b/);
    if (cloudM) cloud = cloudM[0];
  }

  const items = [wind, temp, cloud].filter(Boolean);
  if (!items.length) return `<div style="color:var(--text3);font-size:11px">—</div>`;

  const mono = "font-family:'JetBrains Mono','SF Mono',monospace";
  // Line 1: wind + temp, Line 2: cloud — each fits in narrow side panel
  const line1 = [wind, temp].filter(Boolean).map(_esc).join(' ');
  const line2 = cloud ? _esc(cloud) : '';
  const html  = line2 ? `${line1}<br>${line2}` : line1;
  return `<div style="${mono};font-size:clamp(11px,1.8vw,14px);color:var(--text);line-height:1.5">${html}${_staleObs(c) ? `<br><span style="color:#f59e0b;font-size:11px">⚠ ${_staleObs(c)} 觀測</span>` : ''}</div>`;
}

// ── Weather text summary (for copy output) ───────────────────────

function _wxSummaryText(c, opts = {}) {
  if (!c || c.loading || c.error) return null;
  const metar = c.metar || '';
  const windM = metar.match(/\b(VRB|\d{3})(\d{2,3})(G\d{2,3})?KT\b/);
  const wind  = windM ? `${windM[1]}/${windM[2]}${windM[3]||''}kt` : null;
  const tempM = metar.match(/\b(M?\d{2})\/(M?\d{2})\b/);
  const temp  = tempM ? `${tempM[1].replace('M', '-')}°C` : null;
  let cond = null;
  if (/\bCAVOK\b/.test(metar)) {
    cond = 'CAVOK';
  } else {
    const cloudM = metar.match(/\b(FEW|SCT|BKN|OVC)(\d{3})(CB|TCU)?\b/);
    if (cloudM) cond = cloudM[0];
  }
  const parts = opts.noWind ? [temp, cond] : [wind, temp, cond];
  return parts.filter(Boolean).join(' ') || null;
}

// ── Fuel ─────────────────────────────────────────────────────────

function _fuelRows(o) {
  const has = v => v !== undefined && v !== null;
  const items = [
    { label: 'Trip Fuel',     val: o.tripFuel },
    { label: 'Dest Hold',     val: o.destHoldFuel },
    { label: 'Alternate',     val: o.altnFuel },
    { label: 'Final Reserve', val: o.finalFuel },
    { label: 'ADD WXX',       val: o.wxxFuel },
    { label: 'ADD OPN',       val: o.opnFuel },
    { label: 'ADD ATC',       val: o.atcFuel },
    { label: 'ADD DEV',       val: o.devFuel },
    { label: 'Contingency',   val: o.contFuel },
    { label: 'Crit Fuel',     val: o.critFuel },
    { label: 'Extra',         val: o.extraFuel },
    { label: 'Tankering',     val: o.tankerFuel },
  ].filter(x => has(x.val));

  if (!items.length && !has(o.toFuel)) return '<div style="color:var(--text3);font-size:13px">暫無燃油資料</div>';

  const toFuel  = o.toFuel  ?? 0;
  const taxiFuel = o.taxiFuel ?? 0;
  const blockFuel = toFuel + taxiFuel;

  const zero = items.filter(f => !f.val).map(f => f.label);
  const rowHtml = items.filter(f => f.val).map(f => `<div class="data-row">
      <span class="data-label">${f.label}</span>
      <span class="data-val">${fuelStr(f.val)}</span>
    </div>`).join('') + (zero.length ? `<div class="fuel-zero">0 kg：${zero.join('、')}</div>` : '');

  // ── Top section: Total Fuel (editable via Pilot Extra) ──
  const blockFuelHtml = `
    <div id="fuel-block-row" style="background:var(--surface);border-radius:8px;padding:8px 12px;display:flex;justify-content:space-between;align-items:center">
      <span style="font-weight:700">Total Fuel</span>
      <span id="fuel-block-val" style="color:var(--gold);font-size:17px;font-weight:800;font-family:'JetBrains Mono','SF Mono',monospace">${fuelStr(blockFuel + _extraKg(store.briefing))}</span>
    </div>`;

  const extra = _extraKg(store.briefing);
  const captainHtml = `
    <div class="xf">
      <label for="fuel-captain-extra">Pilot Extra Request</label>
      <div class="xf-step${extra ? ' on' : ''}" role="group" aria-label="Pilot Extra Request">
        <button type="button" data-dir="-1" aria-label="減 100 kg" ${extra ? '' : 'disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12"/></svg></button>
        <span><input id="fuel-captain-extra" type="number" inputmode="numeric" min="0" step="100" value="${extra || ''}" placeholder="0"><small>kg</small></span>
        <button type="button" data-dir="1" aria-label="加 100 kg"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12M12 6v12"/></svg></button>
      </div>
    </div>`;

  const taxiHtml = has(o.taxiFuel) ? `
    <div class="data-row">
      <span class="data-label">Taxi</span>
      <span class="data-val">${fuelStr(taxiFuel)}</span>
    </div>` : '';

  const toFuelHtml = has(o.toFuel) ? `
    <div style="background:var(--surface);border-radius:8px;padding:8px 12px;margin-bottom:6px;display:flex;justify-content:space-between;align-items:center">
      <span style="font-weight:700">Takeoff Fuel</span>
      <span style="color:var(--gold);font-size:17px;font-weight:800;font-family:'JetBrains Mono','SF Mono',monospace" id="fuel-to-val">${fuelStr(toFuel + _extraKg(store.briefing))}</span>
    </div>` : '';

  // Order: Total → Pilot Extra → Taxi → Takeoff → detail rows
  return blockFuelHtml + captainHtml + taxiHtml + toFuelHtml + rowHtml;
}

function _bindFuel(o) {
  const input = document.getElementById('fuel-captain-extra');
  const display = document.getElementById('fuel-block-val');
  if (!input || !display) return;
  const base = (o.toFuel ?? 0) + (o.taxiFuel ?? 0);
  const box = input.closest('.xf-step'), [minus, plus] = box.querySelectorAll('button');
  const key = _extraKey(store.briefing);
  const set = extra => {
    // 輸入途中背景換了 OFP：不可把這個數字記到新 OFP，離開欄位讓畫面重繪
    if (_extraKey(store.briefing) !== key) { input.blur(); return; }
    _extra = { key, kg: extra };
    box.classList.toggle('on', extra > 0);
    minus.disabled = !extra;
    display.textContent = fuelStr(base + extra);
    // 起飛油量、首卡 BLOCK／TOW 與 TOW 餘裕一起更新；LDW 維持 OFP 計畫值
    const to = document.getElementById('fuel-to-val'), bars = document.getElementById('wt-bars');
    if (to) to.textContent = fuelStr((o.toFuel ?? 0) + extra);
    const weight = store.briefing?.weight, { tow } = _weights(weight, o, extra);
    if (bars) bars.innerHTML = _weightBars(weight, o, extra);
    const put = (id, val, plus, over) => {
      const cell = document.getElementById(id);
      if (!cell || val == null) return;
      cell.textContent = val;
      cell.parentElement.querySelector('small').textContent = _plusT(plus);
      cell.parentElement.classList.toggle('fms-over', !!over);
    };
    if (o.toFuel != null) put('fms-block', fuelTon(base + extra), extra / 1000);
    put('fms-tow', _mt(tow.pln), extra / 1000, tow.lim && tow.pln > tow.lim);
  };
  input.addEventListener('input', () => set(Math.max(0, parseInt(input.value, 10) || 0)));
  const step = dir => { const kg = stepFuel(_extraKg(store.briefing), dir); set(kg); input.value = kg || ''; };
  for (const btn of [minus, plus]) {
    // 點一下走 click（捲動時碰到不會誤改）；按住 0.45 秒後連續加減，放開或畫面重繪就停
    const dir = +btn.dataset.dir;
    let timer = 0, held = false;
    const stop = () => { clearTimeout(timer); timer = 0; };
    const run = () => { if (!btn.isConnected || btn.disabled || document.hidden) return stop(); held = true; step(dir); timer = setTimeout(run, 130); };
    btn.addEventListener('pointerdown', e => { if (e.button) return; held = false; stop(); timer = setTimeout(run, 450); window.addEventListener('blur', stop, { once: true }); });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(ev, stop);
    btn.addEventListener('contextmenu', e => e.preventDefault());
    btn.addEventListener('click', e => { if (held && e.detail) held = false; else step(dir); });   // detail 0＝鍵盤
  }
}

// ── Weight ───────────────────────────────────────────────────────

// 計畫重量與限重（t），Pilot Extra 只加在 TOW；LIDO 與 OFP 擇一來源
function _weights(weight, o, extra = 0) {
  const one = (w, pln, lim, plus = 0) => { const p = w?.planned || pln; return { pln: p ? p + plus : null, lim: (w?.planned && w?.limit) || lim || w?.limit || null }; };
  return {
    zfw: one(weight?.zfw, o.zfwPln, o.zfwLim),
    tow: one(weight?.takeoff, o.towPln, o.towLim, extra / 1000),
    ldw: one(weight?.landing, o.ldwPln, o.ldwLim),
  };
}

function _weightBars(weight, o, extra = 0) {
  const w = _weights(weight, o, extra);
  const valid = [['ZFW', w.zfw], ['TOW', w.tow], ['LDW', w.ldw]].map(([label, v]) => ({ label, ...v })).filter(v => v.pln && v.lim);
  if (!valid.length) return '<div style="color:var(--text3);font-size:13px">暫無重量資料</div>';
  return valid.map(w => {
    const pct = weightPct(w.pln, w.lim);
    const cls = weightClass(pct);
    return `<div class="w-bar-wrap">
      <div class="w-bar-labels">
        <span style="color:var(--text2)">${w.label}</span>
        <span style="font-weight:700;color:${weightColor(pct)}">${pct}%</span>
      </div>
      <div class="w-bar-track"><div class="w-bar-fill ${cls}" style="width:${pct}%"></div></div>
      <div class="w-bar-nums">
        <span>${w.pln.toFixed(1)}</span>
        <span${w.pln > w.lim ? ' class="w-over"' : ''}>MAX ${w.lim.toFixed(1)} t・${w.pln > w.lim ? `超過 ${Math.max(0.1, w.pln - w.lim).toFixed(1)}` : `餘裕 ${(w.lim - w.pln).toFixed(1)}`}</span>
      </div>
    </div>`;
  }).join('');
}

// ── Crew brief copy ───────────────────────────────────────────────

function _crewText(fltNo, dep, dest, t, cruiseFL, crew, block) {
  const fl    = crew.cruise_fl || cruiseFL || '—';
  const ete   = t.ete || '—';
  const blk   = block !== null ? _fmtMins(block) : '—';
  const water = (crew.water_pct != null) ? crew.water_pct + '%' : null;
  const wx    = crew.wx_note || 'smooth flight expected';

  const gate = (term, g) => (g ? [term && `T${term}`, `Gate ${g}`].filter(Boolean).join(' ') : '');

  // Prefer Open-Meteo human-readable weather; fall back to METAR parse
  const _awxDep  = store.airportWeather?.[toICAO(dep)];
  const _awxDest = store.airportWeather?.[toICAO(dest)];
  const depWx  = (_awxDep?.condition  ? `${_awxDep.temp}°C  ${_awxDep.condition}`  : null)
              || _wxSummaryText(store.wxData[toICAO(dep)],  { noWind: true });
  const destWx = (_awxDest?.condition ? `${_awxDest.temp}°C  ${_awxDest.condition}` : null)
              || _wxSummaryText(store.wxData[toICAO(dest)], { noWind: true });
  const obsNote = ap => { const z = _staleObs(toICAO(ap)); return z ? ` (obs ${z})` : ''; };
  const d = store.briefing || {};
  const elb = store.elbData?.reg === _briefingReg() ? store.elbData : null;   // 別架飛機的 MEL 不可用
  const at = (utc, loc) => `${utc || '—'}${loc ? ` (${loc}L)` : ''}`;
  return cabinText({
    flight: fltNo, dep, dest, date: formatDateDisplay(d.date), reg: _briefingReg(), pic: crew.pic, cic: crew.cic,
    std: at(t.std, t.stdLocal), sta: at(t.sta, t.staLocal), ete, block: blk, fl, water, wx,
    depGate: gate(crew.dep_term, crew.dep_gate), arrGate: gate(crew.arr_term, crew.arr_gate),
    depWx:  depWx  && `${dep}: ${depWx}${obsNote(dep)}`,
    destWx: destWx && `${dest}: ${destWx}${obsNote(dest)}`,
    mel: melBlocks(elb),
  });
}

function _bindCrew(crewKey, fltNo, dep, dest, t, cruiseFL, block) {
  const copyBtn = document.getElementById('c-copy');
  if (!copyBtn) return;

  function _save() {
    const crew = storage.get(crewKey, {});
    crew.dep_gate  = document.getElementById('c-dep')?.value    || '';
    crew.arr_gate  = document.getElementById('c-arr')?.value    || '';
    const _wv = document.getElementById('c-water')?.value;
    crew.water_pct = _wv !== '' && _wv != null ? parseInt(_wv, 10) : null;
    crew.wx_note   = document.getElementById('c-wx')?.value     || '';
    crew.pic       = document.getElementById('c-pic')?.value    || '';
    crew.cic       = document.getElementById('c-cic')?.value    || '';
    storage.set(crewKey, crew);
    // Sync PIC to PA view
    if (crew.pic) localStorage.setItem('kb_captain', crew.pic);
  }

  ['c-dep','c-arr','c-water','c-wx','c-pic','c-cic'].forEach(id => {
    document.getElementById(id)?.addEventListener('input', _save);
  });

  // Auto-resize WX note textarea
  const wxEl = document.getElementById('c-wx');
  if (wxEl) {
    const _resize = () => { wxEl.style.height = 'auto'; wxEl.style.height = wxEl.scrollHeight + 'px'; };
    wxEl.addEventListener('input', _resize);
    _resize(); // initial sizing if pre-filled
  }

  copyBtn.addEventListener('click', async () => {
    _save();
    const crew = storage.get(crewKey, {});
    const text = _crewText(fltNo, dep, dest, t, cruiseFL, crew, block);
    try {
      await navigator.clipboard.writeText(text);
      showToast('已複製客艙簡報');
    } catch {
      showToast('複製失敗', true);
    }
  });
}

// ── ELB Aircraft Status Chip ─────────────────────────────────────

function _elbStatusChip() {
  const elb = store.elbData;
  // 飛機位置是即時狀態：快取、錯誤或別架飛機的資料都不顯示
  if (!elb || elb.loading || elb.error || elb._source === 'cache' || elb.reg !== _briefingReg()) return '';
  if (elb.current) {
    const flying = elb.current.phase !== 'open';
    return `<span class="fp-chip" style="color:var(--${flying ? 'gold' : 'green'});border:1px solid currentColor;
      border-radius:10px;padding:1px 8px">${_esc(phaseText(elb.current))}</span>`;
  }
  // On ground — show last landing time if available
  const prev = elb.flights?.[0];
  const inT  = prev?.oooiIn?.actual || prev?.oooiOn?.actual;
  const inHint = inT
    ? ` · ${prev.oooiIn?.actual ? 'IN' : 'ON'} ${new Date(inT).toLocaleTimeString('zh-TW',{ hour:'2-digit', minute:'2-digit', hour12:false, timeZone:'Asia/Taipei' })}L`
    : '';
  return `<span class="fp-chip" style="color:var(--green);
    background:rgba(34,197,94,.1);border:1px solid rgba(34,197,94,.2);
    border-radius:10px;padding:1px 8px;white-space:nowrap">
    在地面${inHint}
  </span>`;
}

// ── MEL ──────────────────────────────────────────────────────────

function _renderMEL() {
  const body  = document.getElementById('mel-body');
  const badge = document.getElementById('mel-badge');
  if (!body) return;
  const elb = store.elbData;

  // 在 ELB 分頁查過別架飛機時，不可把它的 MEL 當成本航班的
  if (!elb || elb.reg !== _briefingReg()) {
    body.innerHTML = '<div style="color:var(--text3);font-size:13px">等待 ELB 資料…</div>';
    return;
  }
  if (elb.loading) {
    body.innerHTML = '<div style="display:flex;align-items:center;gap:8px;color:var(--text2);font-size:13px;padding:8px 0"><div class="spinner" style="width:16px;height:16px;border-width:2px"></div>載入中…</div>';
    return;
  }
  if (elb.error) {
    body.innerHTML = `
      <div style="color:var(--red);font-size:13px;margin-bottom:8px">查詢失敗：${_esc(elb.error)}</div>
      <button id="mel-retry" style="font-size:12px;font-weight:700;padding:5px 14px;border-radius:8px;
        background:rgba(196,154,60,.12);border:1px solid rgba(196,154,60,.25);color:var(--gold);cursor:pointer">
        重試 Retry
      </button>`;
    setTimeout(() => {
      document.getElementById('mel-retry')?.addEventListener('click', () => {
      const raw = store.briefing?.aircraft?.registration || store.briefing?.ofp?.reg;
      if (raw) preloadElbForFlight(normalizeReg(raw));
    });
    }, 0);
    return;
  }

  if (badge) {
    const b = defectBadge(elb);
    badge.style.display = 'inline-block';
    badge.className = `elb-badge elb-badge-${b.level}`;
    badge.textContent = b.text;
  }
  body.innerHTML = elbWarningHtml(elb) + defectListHtml(elb);
}

// ── ATC route ────────────────────────────────────────────────────

function _extractRoute(raw) {
  if (!raw) return '<span style="color:var(--text3)">暫無 ATS 資料</span>';
  // Extract route field from ICAO FPL block: keeps speed/FL prefix (e.g. M078F330)
  const m = raw.match(/-[A-Z]{4}\d{4}\s+-([NMK]\d{3,4}[FA]\d{3,5}[\s\S]+?)\s+-[A-Z]{4}\d/);
  return (m ? m[1] : raw).trim();
}

// ── Shared helpers ───────────────────────────────────────────────

function _dateLabel(yyyymmdd) {
  if (!yyyymmdd || yyyymmdd.length < 8) return '';
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  return `${yyyymmdd.slice(6,8)}${months[parseInt(yyyymmdd.slice(4,6),10)-1]}${yyyymmdd.slice(0,4)}`;
}

function _esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
}
