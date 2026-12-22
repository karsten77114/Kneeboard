// Flight Crew > Briefing
import store from '../store.js';
import storage from '../services/storage.js';
import { preloadElbForFlight, preloadMetarForFlight, fetchGate, fetchAirportWeather } from '../services/api.js';
import { flightTimes, RANK } from '../notam-time.js';
import { digestNotams, quickTags, navaidImpact } from '../notam-digest.js';
import { fuelStr, weightPct, weightClass, weightColor, showToast, toICAO, localDepDate, metarObsTime, elbWarningHtml, normalizeReg, shouldLoadElb } from '../utils.js';
import * as Gate from './fc-gate.js';

// Gate Info is reached from a Briefing entry point (demoted from a top-level tab).
let _view = 'briefing';   // 'briefing' | 'gate'

export function mount(container) {
  _view = 'briefing';
  _render(container);
  container._unsub = store.subscribe(() => _render(container));
  // Trigger ELB load on mount — same as ELB tab, so MEL shows without needing to visit ELB first
  _ensureElbLoaded(true);
  // Auto-fill gate from TDX if dep/dest is a TW airport
  _autoFillGate();
}

export function unmount(container) {
  if (_view === 'gate') Gate.unmount(container.querySelector('#brief-gate-panel'));
  if (container._unsub) container._unsub();
}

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
    const gateData = await fetchGate(fno, dateApi);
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
      if (depAuto && gateData.departure?.gate) depAuto.textContent = depSrc === 'TDX' ? '✓ TDX' : '✓ ADB';
      if (arrAuto && gateData.arrival?.gate)   arrAuto.textContent = arrSrc === 'TDX' ? '✓ TDX' : '✓ ADB';
    }
  } catch {
    // 靜默失敗，不影響簡報頁其他功能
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
  if (_view === 'gate') { _renderGate(container); return; }

  const d = store.briefing;
  if (!d) {
    container.innerHTML = `
      <div class="state-screen">
        <div class="state-icon">📋</div>
        <div class="state-title">尚未載入簡報</div>
        <div class="state-sub">請先在主畫面查詢航班。</div>
      </div>`;
    return;
  }
  _ensureElbLoaded();
  _autoFillGate();

  const o      = d.ofp      || {};
  const t      = d.times    || {};
  const ac     = d.aircraft || {};
  const reg    = ac.registration || o.reg || '—';
  const dep    = d.dep  || '—';
  const dest   = d.dest || '—';
  const fltNo  = d.flightNumber || '—';

  const { block, remaining } = _computeBlock(t.std, t.sta, t.ete);
  const rawFL    = o.cruiseFl || o.flightLevel || _extractFL(d.atsRoute || d.flightRoute || '');
  const cruiseFL = rawFL ? String(rawFL).replace(/^FL/i, '') : null;

  const crewKey = `crew_${fltNo}_${d.date || ''}`;
  const crew    = storage.get(crewKey, {});

  // Auto-fill PIC from LIDO if not already set by user
  if (d.pic && !crew.pic) {
    crew.pic = d.pic;
    storage.set(crewKey, crew);
    // Sync to PA view's captain field
    localStorage.setItem('kb_captain', d.pic);
  }

  // Auto-fill OFP No. from LIDO data (read-only, overwrite if changed)
  const lidoOfpNo = d.ofpNumber || '';
  if (lidoOfpNo && crew.ofp_no !== lidoOfpNo) {
    crew.ofp_no = lidoOfpNo;
    storage.set(crewKey, crew);
  }

  container.innerHTML = `
    <div class="view-content">

      ${_arcCard(dep, dest, fltNo, t, cruiseFL, block, remaining, reg, d.date, crew, o)}

      <!-- Gate Info entry (full Gate page opens in-panel) -->
      <button class="brief-gate-entry" id="brief-gate-btn">
        <span style="font-size:18px">🚪</span>
        <span>Gate Info</span>
        <span style="margin-left:auto;color:var(--text3);font-size:12px">Gate · Terminal · ADS-B ›</span>
      </button>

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

      <!-- Fuel + Weight -->
      <div class="grid2" style="margin-bottom:10px">
        <div class="card">
          <div class="card-title">Fuel Plan</div>
          ${_fuelRows(o)}
        </div>
        <div class="card">
          <div class="card-title">Weight</div>
          ${_weightBars(d.weight, o)}
        </div>
      </div>

    </div>`;

  _applyStyles();
  _renderMEL();
  _loadWeather(dep, dest);
  _loadAirportWeather(dep, dest);
  _bindFuel(o);
  // 展開狀態記在模組內，背景更新重繪時才不會自己收起來
  container.querySelectorAll('.nd-tabs button').forEach(btn => btn.addEventListener('click', () => {
    _ndTab = btn.dataset.tab;
    container.querySelectorAll('.nd-tabs button').forEach(b => b.setAttribute('aria-selected', String(b === btn)));
    container.querySelectorAll('.nd-pane').forEach(p => { p.hidden = p.dataset.pane !== _ndTab; });
  }));
  container.querySelectorAll('.nd-card details').forEach(el =>
    el.addEventListener('toggle', () => { el.open ? _ndOpen.add(el.dataset.k) : _ndOpen.delete(el.dataset.k); }));
  document.getElementById('brief-gate-btn')?.addEventListener('click', () => {
    _view = 'gate';
    _render(container);
  });
  setTimeout(() => _bindCrew(crewKey, fltNo, dep, dest, t, cruiseFL, block), 0);
}

// ── Gate Info full page (mounted in-panel with a back bar) ───────
function _renderGate(container) {
  container.innerHTML = `
    <div class="wx-backbar">
      <button class="wx-back-btn" id="brief-back">← Briefing</button>
      <span class="wx-subpage-title">🚪 Gate Info</span>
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

function _arcCard(dep, dest, fltNo, t, cruiseFL, block, remaining, reg, date, crew, o) {
  const std  = t.std  || '—';
  const sta  = t.sta  || '—';
  const stdL = t.stdLocal ? t.stdLocal + 'L' : '';
  const staL = t.staLocal ? t.staLocal + 'L' : '';
  const stdTZ = _utcOffset(t.stdLocal, t.std);
  const staTZ = _utcOffset(t.staLocal, t.sta);
  const ete  = t.ete  || '—';
  const blockStr = block !== null ? _fmtMins(block) : '—';
  const remStr   = (remaining !== null && remaining >= 0) ? _fmtMins(remaining) : '—';

  const dist     = o?.dist     != null ? `${Math.round(o.dist)} NM`            : null;
  const wcRaw    = o?.wc       != null ? Number(o.wc)                           : null;
  const wcStr    = wcRaw != null ? (wcRaw >= 0 ? `+${wcRaw}` : `${wcRaw}`) + ' kt' : null;
  const ciStr    = o?.ci       != null ? `CI ${o.ci}`                           : null;
  const altnApt  = o?.altnApt  || null;
  const altnFuel = o?.altnFuel != null ? fuelStr(o.altnFuel)                   : null;
  const mxshCode = o?.maxShearCode || null;
  const mxshWpt  = o?.maxShearWpt  || null;
  const mxshTime = o?.maxShearTime || null;
  // Main label: "06/NANNO"; second line: "09:25"
  const mxshVal  = mxshCode && mxshWpt ? `${mxshCode}/${mxshWpt}` : (mxshWpt || null);

  const statsItems = [
    wcStr   ? { label:'WIND COMP', val: wcStr, cls: wcRaw < 0 ? 'neg' : 'pos' }            : null,
    mxshVal ? { label:'MAX SHEAR', val: mxshVal, val2: mxshTime || null }                    : null,
    ciStr   ? { label:'COST INDEX', val: ciStr }                                   : null,
    altnApt ? { label:'ALTN',        val: altnApt }                                 : null,
  ].filter(Boolean);
  const statsHtml = statsItems.length ? `
    <div class="arc-stats">
      ${statsItems.map(s => `
        <div class="arc-stat">
          <div class="arc-stat-lbl">${s.label}</div>
          <div class="arc-stat-val${s.cls ? ' arc-stat-' + s.cls : ''}">${s.val}</div>
          ${s.val2 ? `<div class="arc-stat-val2">${s.val2}</div>` : ''}
        </div>`).join('')}
    </div>` : '';

  const statusChip = _elbStatusChip();

  // ── SVG coordinate space: 500 × 200 (aspect 5:2, matches container)
  //  Left panel:  x = 0 → 90   (18%)  — slopes start at x=90, giving side text more room
  //  Center:      x = 90 → 410
  //  Right panel: x = 410 → 500 (18%)
  //  JX label:    y = 0 → 30
  //  Cruise line: y = 45
  //  Cruise zone: y = 45 → 148
  //  Ground line: y = 148   (74%)
  //  Gate zone:   y = 148 → 200
  //
  //  Bezier: M 90,148 C 125,148 165,45 200,45 L 300,45 C 335,45 375,148 410,148
  //  Plateau x=200–300 (flat cruise zone), 35px symmetric bezier arms both ends

  return `
    <div class="card arc-wrap" style="margin-bottom:10px">

      <!-- ── Fixed-aspect-ratio container (5:2) — all text absolutely positioned
           Relative positions NEVER change regardless of screen width.
           Font sizes scale with viewport via clamp() but positions stay fixed. ── -->
      <div class="arc-va">

        <!-- Background SVG: preserveAspectRatio=none fills container exactly -->
        <svg class="arc-svg" viewBox="0 0 500 200" preserveAspectRatio="none">
          <defs>
            <linearGradient id="fpGrad" x1="0" y1="0" x2="500" y2="0" gradientUnits="userSpaceOnUse">
              <stop offset="0%"   stop-color="#c49a3c" stop-opacity="0.55"/>
              <stop offset="24%"  stop-color="#c49a3c" stop-opacity="0.88"/>
              <stop offset="50%"  stop-color="#f0d080" stop-opacity="1"/>
              <stop offset="76%"  stop-color="#c49a3c" stop-opacity="0.88"/>
              <stop offset="100%" stop-color="#c49a3c" stop-opacity="0.55"/>
            </linearGradient>
            <linearGradient id="fpFill" x1="0" y1="0" x2="0" y2="200" gradientUnits="userSpaceOnUse">
              <stop offset="0%"   stop-color="#c49a3c" stop-opacity="0.14"/>
              <stop offset="100%" stop-color="#c49a3c" stop-opacity="0"/>
            </linearGradient>
            <filter id="fpGlow" x="-5%" y="-60%" width="110%" height="220%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="4"/>
            </filter>
          </defs>
          <!-- Fill inside profile -->
          <path d="M 90,148 C 125,148 165,45 200,45 L 300,45 C 335,45 375,148 410,148 L 410,200 L 90,200 Z"
            fill="url(#fpFill)"/>
          <!-- Glow -->
          <path d="M 90,148 C 125,148 165,45 200,45 L 300,45 C 335,45 375,148 410,148"
            stroke="#f0d080" stroke-width="5" fill="none" opacity="0.15"
            filter="url(#fpGlow)" stroke-linecap="round" stroke-linejoin="round"/>
          <!-- Ground dashes within side panels (x=0→90, x=410→500) -->
          <line x1="0"   y1="148" x2="90"  y2="148"
            stroke="url(#fpGrad)" stroke-width="2.5" stroke-dasharray="10 6"
            stroke-linecap="round" opacity="0.65"/>
          <line x1="410" y1="148" x2="500" y2="148"
            stroke="url(#fpGrad)" stroke-width="2.5" stroke-dasharray="10 6"
            stroke-linecap="round" opacity="0.65"/>
          <!-- Main bezier profile -->
          <path d="M 90,148 C 125,148 165,45 200,45 L 300,45 C 335,45 375,148 410,148"
            stroke="url(#fpGrad)" stroke-width="3" fill="none"
            stroke-linecap="round" stroke-linejoin="round"/>
          <!-- Endpoint dots -->
          <circle cx="90"  cy="148" r="5.5" fill="#c49a3c" opacity="0.9"/>
          <circle cx="410" cy="148" r="5.5" fill="#c49a3c" opacity="0.62"/>
        </svg>

        <!-- ── Left side: DEP info (top=5%, width=22%) ── -->
        <div class="arc-side-l">
          <div class="arc-icao">${toICAO(dep)}</div>
          <div class="arc-utc">${std}</div>
          ${stdL ? `<div class="arc-loc">${stdL}${stdTZ ? `<span class="arc-tz-chip">${stdTZ}</span>` : ''}</div>` : ''}
          <div id="awx-${toICAO(dep)}">${_wxWidgetHtml(toICAO(dep), store.airportWeather?.[toICAO(dep)], 'l')}</div>
        </div>

        <!-- ── Right side: ARR info (top=5%, right=2%) ── -->
        <div class="arc-side-r">
          <div class="arc-icao">${toICAO(dest)}</div>
          <div class="arc-utc">${sta}</div>
          ${staL ? `<div class="arc-loc">${staTZ ? `<span class="arc-tz-chip">${staTZ}</span>` : ''}${staL}</div>` : ''}
          <div id="awx-${toICAO(dest)}">${_wxWidgetHtml(toICAO(dest), store.airportWeather?.[toICAO(dest)], 'r')}</div>
        </div>

        <!-- ── Flight number: top center ── -->
        <div class="arc-abs-c arc-flt-pos">${fltNo}</div>

        <!-- ── FL label: just above cruise line (cruise at 22.5% of height) ── -->
        ${cruiseFL ? `<div class="arc-abs-c arc-fl-pos">FL${cruiseFL}${o?.cruiseTemp ? `<span class="arc-fl-temp">/${o.cruiseTemp.replace('°C','')}</span>` : ''}</div>` : ''}

        <!-- ── ETE + info: inside cruise zone (center ~48%) ── -->
        <div class="arc-abs-c arc-ete-pos">
          <div class="arc-ete">${ete}</div>
          <div class="arc-ete-sub">Block <strong>${blockStr}</strong> · Remain <strong>${remStr}</strong></div>
          ${dist ? `<div class="arc-ete-sub" style="margin-top:1px;color:var(--text3)">${dist}</div>` : ''}
          ${statusChip ? `<div style="margin-top:4px;display:flex;justify-content:center">${statusChip}</div>` : ''}
        </div>

        <!-- ── Gate left: bottom of left panel ── -->
        <div class="arc-gate-l">
          <span id="c-dep-term" class="arc-term-chip"
            style="display:${crew.dep_term ? 'inline' : 'none'}">T${_esc(crew.dep_term||'')}</span>
          <span class="arc-glbl">GATE</span>
          <input id="c-dep" class="input arc-gi" type="text"
            value="${_esc(crew.dep_gate||'')}" placeholder="B3"/>
          <span id="c-dep-auto" style="font-size:10px;color:var(--green)"></span>
        </div>

        <!-- ── Gate right: bottom of right panel ── -->
        <div class="arc-gate-r">
          <span id="c-arr-auto" style="font-size:10px;color:var(--green)"></span>
          <span class="arc-glbl">GATE</span>
          <input id="c-arr" class="input arc-gi" type="text"
            value="${_esc(crew.arr_gate||'')}" placeholder="A8"/>
          <span id="c-arr-term" class="arc-term-chip"
            style="display:${crew.arr_term ? 'inline' : 'none'}">T${_esc(crew.arr_term||'')}</span>
        </div>

      </div><!-- end arc-va -->

      <!-- ── PIC / CIC row ── -->
      <div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap">
        <span class="brief-lbl" style="margin:0;white-space:nowrap">PIC</span>
        <input id="c-pic" class="input" type="text" placeholder="姓名"
          value="${_esc(crew.pic||'')}" style="flex:1;min-width:80px;height:32px;padding:4px 8px;font-size:13px"/>
        <span class="brief-lbl" style="margin:0;white-space:nowrap">CIC</span>
        <input id="c-cic" class="input" type="text" placeholder="姓名"
          value="${_esc(crew.cic||'')}" style="flex:1;min-width:80px;height:32px;padding:4px 8px;font-size:13px"/>
      </div>

      <!-- ── Below visual area: WATER row + WX NOTE (full-width auto-resize) ── -->
      <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
        <span class="brief-lbl" style="margin:0;white-space:nowrap">WATER</span>
        <input id="c-water" class="input" type="number" min="0" max="100"
          value="${crew.water_pct ?? ''}"
          style="width:64px;height:36px;padding:6px 8px;text-align:center"/>
        <span class="brief-lbl" style="margin:0">%</span>
        <div style="flex:1"></div>
        <button id="c-copy" class="btn-copy-sm" title="Copy crew brief">📋 INFO TO CABIN</button>
      </div>
      <textarea id="c-wx" class="input arc-wx-ta" placeholder="wx note…"
        rows="2">${_esc(crew.wx_note||'')}</textarea>

      ${statsHtml}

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
  if (c.error) return `<div style="color:var(--text3);font-size:10px">—</div>`;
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
  if (!items.length) return `<div style="color:var(--text3);font-size:10px">—</div>`;

  const mono = "font-family:'JetBrains Mono','SF Mono',monospace";
  // Line 1: wind + temp, Line 2: cloud — each fits in narrow side panel
  const line1 = [wind, temp].filter(Boolean).map(_esc).join(' ');
  const line2 = cloud ? _esc(cloud) : '';
  const html  = line2 ? `${line1}<br>${line2}` : line1;
  return `<div style="${mono};font-size:clamp(11px,1.8vw,14px);color:var(--text);line-height:1.5">${html}${_staleObs(c) ? `<br><span style="color:#f59e0b;font-size:10px">⚠ ${_staleObs(c)} 觀測</span>` : ''}</div>`;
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

  const rowHtml = items.map(f => {
    const dim = f.val === 0 ? 'opacity:.35;' : '';
    return `<div class="data-row" style="${dim}">
      <span class="data-label">${f.label}</span>
      <span class="data-val">${fuelStr(f.val)}</span>
    </div>`;
  }).join('');

  // ── Top section: Total Fuel (editable via Pilot Extra) ──
  const blockFuelHtml = `
    <div id="fuel-block-row" style="background:var(--surface);border-radius:8px;padding:8px 12px;display:flex;justify-content:space-between;align-items:center">
      <span style="font-weight:700">Total Fuel</span>
      <span id="fuel-block-val" style="color:var(--gold);font-size:17px;font-weight:800;font-family:'JetBrains Mono','SF Mono',monospace">${fuelStr(blockFuel)}</span>
    </div>`;

  const captainHtml = `
    <div class="data-row">
      <span class="data-label" style="color:var(--text2)">+ Pilot Extra Request</span>
      <div style="display:flex;align-items:center;gap:6px">
        <input id="fuel-captain-extra" type="number" min="0" step="100" value="0"
          class="input" style="width:90px;height:32px;text-align:right;padding:4px 8px;font-size:13px">
        <span style="color:var(--text3);font-size:13px">kg</span>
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
      <span style="color:var(--gold);font-size:17px;font-weight:800;font-family:'JetBrains Mono','SF Mono',monospace">${fuelStr(toFuel)}</span>
    </div>` : '';

  // Order: Total → Pilot Extra → Taxi → Takeoff → detail rows
  return blockFuelHtml + captainHtml + taxiHtml + toFuelHtml + rowHtml;
}

function _bindFuel(o) {
  const input = document.getElementById('fuel-captain-extra');
  const display = document.getElementById('fuel-block-val');
  if (!input || !display) return;
  const base = (o.toFuel ?? 0) + (o.taxiFuel ?? 0);
  input.addEventListener('input', () => {
    const extra = parseInt(input.value) || 0;
    display.textContent = fuelStr(base + extra);
  });
}

// ── Weight ───────────────────────────────────────────────────────

function _weightBars(weight, o) {
  const rows = [
    { label: 'ZFW', pln: weight?.zfw?.planned,    lim: weight?.zfw?.limit },
    { label: 'TOW', pln: weight?.takeoff?.planned, lim: weight?.takeoff?.limit },
    { label: 'LDW', pln: weight?.landing?.planned, lim: weight?.landing?.limit },
  ];
  const ofp = [
    { label: 'ZFW', pln: o.zfwPln, lim: o.zfwLim },
    { label: 'TOW', pln: o.towPln, lim: o.towLim },
    { label: 'LDW', pln: o.ldwPln, lim: o.ldwLim },
  ];
  const eff   = rows.some(r => r.pln && r.lim) ? rows : ofp;
  const valid = eff.filter(w => w.pln && w.lim);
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
        <span>MAX ${w.lim.toFixed(1)} MT</span>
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

  // Gate format: "DEP T4 Gate 57 · ARR T1 Gate B6"
  const depGateStr = crew.dep_gate
    ? `DEP${crew.dep_term ? ' T' + crew.dep_term : ''} Gate ${crew.dep_gate}` : '';
  const arrGateStr = crew.arr_gate
    ? `ARR${crew.arr_term ? ' T' + crew.arr_term : ''} Gate ${crew.arr_gate}` : '';
  const gates = [depGateStr, arrGateStr].filter(Boolean).join(' · ');

  // Prefer Open-Meteo human-readable weather; fall back to METAR parse
  const _awxDep  = store.airportWeather?.[toICAO(dep)];
  const _awxDest = store.airportWeather?.[toICAO(dest)];
  const depWx  = (_awxDep?.condition  ? `${_awxDep.temp}°C  ${_awxDep.condition}`  : null)
              || _wxSummaryText(store.wxData[toICAO(dep)],  { noWind: true });
  const destWx = (_awxDest?.condition ? `${_awxDest.temp}°C  ${_awxDest.condition}` : null)
              || _wxSummaryText(store.wxData[toICAO(dest)], { noWind: true });
  const obsNote = ap => { const z = _staleObs(toICAO(ap)); return z ? ` (obs ${z})` : ''; };
  const wxAirports = [
    depWx  ? `${dep}  ${depWx}${obsNote(dep)}`  : null,
    destWx ? `${dest}  ${destWx}${obsNote(dest)}` : null,
  ].filter(Boolean).join('\n');

  return [
    `${fltNo}  ${dep} → ${dest}`,
    crew.pic ? `PIC ${crew.pic}` : null,
    `STD ${t.std||'—'}  STA ${t.sta||'—'}`,
    `ETE ${ete}  Block ${blk}`,
    `Cruise FL${fl}`,
    gates,
    water ? `Water ${water}` : null,
    wxAirports,
    `Wx: ${wx}`,
  ].filter(Boolean).join('\n');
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
  if (elb.inFlight) {
    // Aircraft is currently airborne on a previous sector
    const prev = elb.flights?.[0];
    const offT = prev?.oooiOff?.actual || prev?.oooiOut?.actual;
    const callHint = offT
      ? ` · OFF ${new Date(offT).toLocaleTimeString('zh-TW',{ hour:'2-digit', minute:'2-digit', hour12:false, timeZone:'Asia/Taipei' })}L`
      : '';
    return `<span style="font-size:10px;font-weight:700;color:var(--gold);
      background:rgba(196,154,60,.15);border:1px solid rgba(196,154,60,.3);
      border-radius:10px;padding:1px 8px;white-space:nowrap">
      ✈ 在空中${callHint}
    </span>`;
  }
  // On ground — show last landing time if available
  const prev = elb.flights?.[0];
  const inT  = prev?.oooiIn?.actual || prev?.oooiOn?.actual;
  const inHint = inT
    ? ` · IN ${new Date(inT).toLocaleTimeString('zh-TW',{ hour:'2-digit', minute:'2-digit', hour12:false, timeZone:'Asia/Taipei' })}L`
    : '';
  return `<span style="font-size:10px;font-weight:700;color:var(--green);
    background:rgba(34,197,94,.1);border:1px solid rgba(34,197,94,.2);
    border-radius:10px;padding:1px 8px;white-space:nowrap">
    🛬 在地面${inHint}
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
      <div style="color:var(--red);font-size:13px;margin-bottom:8px">查詢失敗：${elb.error}</div>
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

  const logs = elb.mel || [];

  // Separate true MEL/CDL items from OTH (MP tasks / inspections / no MEL ref)
  const melItems = logs.filter(m => m._refType !== 'OTH');
  const othItems = logs.filter(m => m._refType === 'OTH');

  if (badge) {
    badge.style.display = 'inline-block';
    if (elb.missingMel) {
      badge.style.cssText = 'display:inline-block;font-size:12px;font-weight:700;padding:2px 10px;border-radius:12px;background:rgba(245,158,11,.2);color:var(--gold)';
      badge.textContent = '⚠ 不完整';
    } else if (!melItems.length) {
      badge.style.cssText = 'display:inline-block;font-size:12px;font-weight:700;padding:2px 10px;border-radius:12px;background:rgba(34,197,94,.2);color:var(--green)';
      badge.textContent = othItems.length ? `0 MEL · ${othItems.length} OTH` : '0 MEL';
    } else {
      badge.style.cssText = 'display:inline-block;font-size:12px;font-weight:700;padding:2px 10px;border-radius:12px;background:rgba(245,158,11,.2);color:var(--gold)';
      badge.textContent = othItems.length ? `${melItems.length} MEL · ${othItems.length} OTH` : `${melItems.length} MEL`;
    }
  }

  const warn = elbWarningHtml(elb);
  if (!logs.length) {
    body.innerHTML = warn + (elb.missingMel ? '' : '<div style="color:var(--green);font-size:13px;padding:8px 0">✓ 無暫緩故障</div>');
    return;
  }

  const catMap = {
    A:   'rgba(239,68,68,.3);color:var(--red)',
    B:   'rgba(245,158,11,.3);color:var(--gold)',
    C:   'rgba(250,204,21,.3);color:#fbbf24',
    D:   'rgba(148,163,184,.2);color:var(--text2)',
  };

  function _melRow(m, prefix) {
    const desc    = m.faultDescription || m.defectDescription || '（無描述）';
    const cat     = m._category || '';
    const days    = m._expireDays;
    const limit   = m._expireLimit;
    const expCls  = days != null ? (days <= 7 ? 'urgent' : days <= 30 ? 'warn' : 'ok') : '';
    const expHtml = days != null
      ? `<span style="font-size:11px;padding:1px 7px;border-radius:10px;${_expStyle(expCls)}">到期 ${days} 天</span>`
      : limit
        ? `<span style="font-size:11px;padding:1px 7px;border-radius:10px;background:rgba(148,163,184,.15);color:var(--text3)">到期 ${limit}</span>`
        : '';
    const catHtml = cat
      ? `<span style="font-size:11px;font-weight:700;padding:1px 7px;border-radius:10px;background:${catMap[cat]||'rgba(148,163,184,.2);color:var(--text2)'}">Cat ${cat}</span>` : '';
    const headerHtml = m._melCode
      ? `<div style="font-size:12px;font-weight:700;color:var(--gold);margin-bottom:3px">${prefix} ${m._melCode}</div>`
      : '';
    return `<div style="padding:10px 0;border-bottom:1px solid var(--border)">
      ${headerHtml}
      <div style="font-size:13px;color:var(--text)">${_esc(desc)}</div>
      <div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin-top:4px">
        ${m.deferralRefNum ? `<span style="font-size:11px;color:var(--text3)">REF ${m.deferralRefNum}</span>` : ''}
        ${catHtml}${expHtml}
      </div>
    </div>`;
  }

  const sortedMel = [...melItems].sort((a,b) => (a._expireDays ?? Infinity) - (b._expireDays ?? Infinity));
  const sortedOth = [...othItems].sort((a,b) => (a._expireDays ?? Infinity) - (b._expireDays ?? Infinity));

  let html = sortedMel.map(m => _melRow(m, 'MEL')).join('');

  if (sortedOth.length) {
    html += `<div style="font-size:11px;font-weight:700;color:var(--text3);letter-spacing:0.6px;
      text-transform:uppercase;margin-top:14px;margin-bottom:4px;padding-top:10px;
      border-top:1px solid var(--border)">OTH — Non-MEL Deferred Tasks</div>`;
    html += sortedOth.map(m => _melRow(m, 'OTH')).join('');
  }

  body.innerHTML = warn + html;
}

// ── ATC route ────────────────────────────────────────────────────

function _extractRoute(raw) {
  if (!raw) return '<span style="color:var(--text3)">暫無 ATS 資料</span>';
  // Extract route field from ICAO FPL block: keeps speed/FL prefix (e.g. M078F330)
  const m = raw.match(/-[A-Z]{4}\d{4}\s+-([NMK]\d{3,4}[FA]\d{3,5}[\s\S]+?)\s+-[A-Z]{4}\d/);
  return (m ? m[1] : raw).trim();
}

// ── Shared helpers ───────────────────────────────────────────────

function _expStyle(cls) {
  const map = {
    urgent: 'background:rgba(239,68,68,.2);color:var(--red)',
    warn:   'background:rgba(245,158,11,.2);color:var(--gold)',
    ok:     'background:rgba(148,163,184,.15);color:var(--text2)',
  };
  return map[cls] || map.ok;
}

function _dateLabel(yyyymmdd) {
  if (!yyyymmdd || yyyymmdd.length < 8) return '';
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  return `${yyyymmdd.slice(6,8)}${months[parseInt(yyyymmdd.slice(4,6),10)-1]}${yyyymmdd.slice(0,4)}`;
}

function _esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;');
}

// ── Styles ───────────────────────────────────────────────────────

const _STYLE_VER = 'briefing-style-v47';
function _applyStyles() {
  if (document.getElementById(_STYLE_VER)) return;
  // Remove any old version of the style element so updated CSS always wins
  document.querySelectorAll('[id^="briefing-style"]').forEach(el => el.remove());
  const s = document.createElement('style');
  s.id = _STYLE_VER;
  s.textContent = `
    :root { --gold:#c49a3c; --gold-lt:#f0d080; --gold-glow:rgba(196,154,60,.25); }
    .grid2f { display:grid; grid-template-columns:1fr 1fr; gap:10px; }

    /* ══════════════════════════════════════════════════════════════
       Arc Visual Area — fixed-aspect-ratio container (5:2)
       ALL text absolutely positioned so relative layout NEVER changes.
       Minimum 170 px, maximum 280 px.  Font sizes scale via clamp().
       ══════════════════════════════════════════════════════════════ */
    .arc-va {
      position: relative;
      width: 100%;
      aspect-ratio: 5 / 2;
      min-height: 170px;
      max-height: 280px;
      overflow: hidden;
    }

    /* SVG background — stretched to fill container exactly */
    .arc-svg {
      position: absolute;
      top: 0; left: 0; width: 100%; height: 100%;
    }

    /* Shared absolute-center helper (horizontal only) */
    .arc-abs-c {
      position: absolute;
      left: 50%;
      transform: translateX(-50%);
      white-space: nowrap;
      text-align: center;
      z-index: 2;
    }

    /* ── Side panels: top-anchored, clipped to own width ── */
    .arc-side-l, .arc-side-r {
      position: absolute;
      top: 5%; width: 22%; z-index: 2;
      overflow: visible;
    }
    .arc-side-l { left: 2%; }
    .arc-side-r { right: 2%; text-align: right; }

    /* ICAO code — largest text in side panel */
    .arc-icao {
      font-size: clamp(17px, 3.5vw, 22px);
      font-weight: 800; letter-spacing: -.5px; line-height: 1.1;
      color: var(--text);
    }
    /* UTC time */
    .arc-utc {
      font-family: 'JetBrains Mono','SF Mono',monospace;
      font-size: clamp(14px, 2.8vw, 19px);
      font-weight: 800; line-height: 1.2; color: var(--text);
    }
    /* Local time */
    .arc-loc { font-size: clamp(9px, 1.4vw, 12px); color: var(--text2);
               display:flex; align-items:center; gap:3px; flex-wrap:wrap; }
    .arc-side-r .arc-loc { justify-content: flex-end; }
    /* UTC offset chip — e.g. UTC-7, UTC+8 */
    .arc-tz-chip {
      font-family: 'JetBrains Mono','SF Mono',monospace;
      font-size: clamp(8px, 1.1vw, 10px);
      font-weight: 700; line-height: 1;
      color: var(--text3);
      background: rgba(255,255,255,0.07);
      border: 0.5px solid rgba(255,255,255,0.13);
      border-radius: 3px;
      padding: 1px 4px;
      white-space: nowrap; flex-shrink: 0;
    }
    /* WX data — allow wrapping within panel, break at spaces */
    .arc-wx  { font-size: clamp(11px, 1.8vw, 14px); color: var(--text); margin-top:4px; line-height:1.4;
               white-space: normal; word-break: break-word; overflow-wrap: break-word; }
    .arc-wx-r { text-align: right; }
    .wx-spin-sm { display:inline-block; width:12px; height:12px;
                  border:2px solid var(--border); border-top-color:var(--gold);
                  border-radius:50%; animation:spin .8s linear infinite; }

    /* ── Flight number: top centre (top=2%) ── */
    .arc-flt-pos {
      top: 2%;
      font-size: clamp(11px, 1.8vw, 15px); font-weight: 900; color: var(--gold);
      letter-spacing: 3px; text-transform: uppercase;
      text-shadow: 0 0 18px rgba(196,154,60,.45);
    }

    /* ── FL label: top=12% (cruise line at 22.5% of container) ── */
    .arc-fl-pos {
      top: 12%;
      font-family: 'JetBrains Mono','SF Mono',monospace;
      font-size: clamp(13px, 2.2vw, 17px); font-weight: 700; letter-spacing: 1px;
      color: rgba(184,193,236,0.95);
    }
    .arc-fl-temp {
      font-size: clamp(11px, 1.8vw, 14px); font-weight: 600;
      color: rgba(184,193,236,0.65); letter-spacing: 0.5px;
    }

    /* ── ETE box: top=30% (top-anchored below cruise line at 22.5%) ── */
    /* Bottom of pill stays well above S-curve walls (~118px on 170px card) */
    .arc-ete-pos {
      top: 30%;
      transform: translateX(-50%);
      width: 52%;
    }
    .arc-ete-pos .arc-ete {
      font-family: 'JetBrains Mono','SF Mono',monospace;
      font-size: clamp(16px, 3.5vw, 26px); font-weight: 800; line-height: 1.1;
      color: var(--text);
    }
    .arc-ete-pos .arc-ete-sub {
      font-size: clamp(9px, 1.4vw, 13px); color: var(--text2); font-weight: 600; margin-top: 2px;
    }
    .arc-ete-pos .arc-ete-sub strong { color: var(--text); font-weight: 800; }

    /* ── Gate rows: bottom-anchored (below ground line at 74%) ── */
    .arc-gate-l, .arc-gate-r {
      position: absolute;
      bottom: 4%;
      display: flex; align-items: center; gap: 3px; flex-wrap: wrap;
      z-index: 2;
    }
    .arc-gate-l { left: 2%; }
    .arc-gate-r { right: 2%; justify-content: flex-end; }
    .arc-glbl   { font-size: 10px; font-weight: 700; color: var(--text2);
                  text-transform: uppercase; letter-spacing: .06em; }
    .arc-gi     { width: 50px !important; height: 24px !important;
                  padding: 2px 5px !important; font-size: 13px !important;
                  text-align: center; font-weight: 700; }
    .arc-term-chip { font-family:'JetBrains Mono','SF Mono',monospace;
                     font-size:11px; color:var(--text2); font-weight:700;
                     background:rgba(148,163,184,.15); border-radius:4px; padding:1px 5px; }

    /* ── Weather Widget ── */
    /* display:block + width:100% ensures it fills the side panel on ALL screen sizes.
       No float — float in narrow absolute-positioned panels is unreliable on mobile. */
    .wx-widget {
      display: block;
      box-sizing: border-box;
      width: 100%;
      background: rgba(0,0,0,0.30);
      border: 0.5px solid rgba(255,255,255,0.12);
      border-radius: 8px;
      padding: 5px 7px;
      margin-top: 5px;
    }
    .wx-widget-r {
      text-align: right;
      /* No float — use text-align only, block layout handles positioning */
    }
    .wx-widget-main {
      display: flex; align-items: baseline; gap: 4px;
    }
    .wx-widget-r .wx-widget-main { flex-direction: row-reverse; }
    .wx-widget-emoji { font-size: clamp(15px, 2.4vw, 19px); line-height: 1; }
    .wx-widget-temp  {
      font-family: 'JetBrains Mono','SF Mono',monospace;
      font-size: clamp(13px, 2vw, 16px); font-weight: 800; color: var(--text);
    }
    .wx-widget-cond  {
      font-size: clamp(9px, 1.3vw, 11px); color: var(--text2);
      line-height: 1.3; margin-top: 1px;
      white-space: normal; word-break: break-word;
    }

    /* ── WX note textarea ── */
    .arc-wx-ta {
      display: block; width: 100%; margin-top: 8px;
      min-height: 40px; resize: none; overflow: hidden;
      line-height: 1.6; padding: 8px 10px;
      font-size: 14px; font-family: inherit;
    }

    /* ── Stats strip ── */
    .arc-stats    { display:grid; grid-template-columns:repeat(auto-fit,minmax(80px,1fr));
                    gap:0; border-top:1px solid var(--border); margin-top:10px; padding-top:8px; }
    .arc-stat     { text-align:center; padding:4px 6px; }
    .arc-stat-lbl { font-size:11px; color:var(--text2); text-transform:uppercase;
                    letter-spacing:.05em; margin-bottom:2px; }
    .arc-stat-val  { font-family:'JetBrains Mono','SF Mono',monospace;
                     font-size:14px; font-weight:700; color:var(--text); }
    .arc-stat-val2 { font-family:'JetBrains Mono','SF Mono',monospace;
                     font-size:11px; font-weight:600; color:var(--text3); margin-top:1px; }
    .arc-stat-neg  { color:var(--red) !important; }
    .arc-stat-pos  { color:var(--green) !important; }

    /* ── Crew form ── */
    .brief-lbl   { font-size:12px; color:var(--text2); text-transform:uppercase;
                   letter-spacing:.06em; margin-bottom:4px; font-weight:700; }
    .btn-copy-sm { background:rgba(196,154,60,.12); border:1px solid rgba(196,154,60,.25);
                   color:var(--gold); border-radius:8px; cursor:pointer;
                   font-size:14px; font-weight:700; padding:6px 14px;
                   white-space:nowrap; flex-shrink:0; font-family:inherit; }
    .btn-copy-sm:active { opacity:.7; }

    /* ── Gate Info entry point ── */
    .brief-gate-entry {
      display:flex; align-items:center; gap:8px; width:100%;
      min-height:44px; margin-bottom:10px; padding:10px 14px;
      background:var(--card); border:1px solid var(--border); border-radius:12px;
      color:var(--text); font-size:14px; font-weight:600; font-family:inherit;
      cursor:pointer; text-align:left;
    }
    .brief-gate-entry:active { opacity:.75; }
  `;
  document.head.appendChild(s);
}
