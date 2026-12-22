// Tools > 除冰 HOT（FAA Holdover Time Guidelines）
import store from '../store.js';
import storage from '../services/storage.js';
import { preloadMetarForFlight } from '../services/api.js';
import { toICAO, metarObsTime, ageLabel } from '../utils.js';
import { decodeMetar } from '../taf.js';
import { FLUIDS, CONDITIONS, ALLOWANCE, HOT_META, fluidOf, isTypeI, lookupHot, lookupAllowance, suggestCondition, fullTable, bandOf, dilLabel, tighten, hm } from '../hot.js';

const KEY = 'hot_tool';
// 液體、濃度、襟翼會記住；溫度與降水每次依當下 METAR 或手動輸入
let s = null;
let _unsub = null, _timer = null;
let _tableOpen = false;

const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const flightKey = () => (store.flight ? `${store.flight.flightNumber}_${store.flight.date}` : '');

function load() {
  const saved = storage.get(KEY, {}) || {};
  s = { fluid: fluidOf(saved.fluid) ? String(saved.fluid) : '20', dil: [100, 75, 50].includes(saved.dil) ? saved.dil : 100, flaps: !!saved.flaps,
    oat: '', cond: '', plRow: null, night: null, manual: false, start: null };
  // 起算紀錄綁定航班，且只保留 12 小時內的
  const r = saved.run;
  if (r && r.flight === flightKey() && Date.now() - r.at < 12 * 3600000 && r.at <= Date.now() + 60000) s.start = r;
}
const save = () => storage.set(KEY, { fluid: s.fluid, dil: s.dil, flaps: s.flaps, run: s.start });
// 噴灑當下的液體設定；之後改設定就不能沿用同一個起算時間
const spray = () => `${s.fluid}|${s.dil}|${s.flaps}`;

// 起飛機場 METAR → 溫度、能見度、降水建議
function fromMetar() {
  const icao = toICAO(store.flight?.dep || store.briefing?.dep || '');
  const c = icao && store.wxData[icao];
  if (!c?.metar) return { icao };
  const d = decodeMetar(c.metar), obs = metarObsTime(c.metar, c.fetchedAt);
  const age = obs ? Math.floor((Date.now() - obs) / 60000) : null;
  return { icao, metar: c.metar, ...d, age, stale: age === null || age > 90 };
}

// 機場當地 08–16 時視為白天，其餘以夜間計（同能見度下夜間強度較大，較保守）
function defaultNight() {
  const f = store.flight || {}, m = x => { const r = String(x || '').match(/^(\d{2}):?(\d{2})/); return r ? +r[1] * 60 + +r[2] : null; };
  const u = m(f.std), l = m(f.stdLocal);
  if (u === null || l === null) return true;
  const n = new Date(), h = (((n.getUTCHours() * 60 + n.getUTCMinutes() + l - u) % 1440) + 1440) % 1440 / 60;
  return h < 8 || h >= 16;
}

function view() {
  const mx = fromMetar(), night = s.night ?? defaultNight();
  const useMx = !s.manual && mx.metar && !mx.stale && mx.temp != null;
  const oat = s.manual ? (/^-?\d+(\.\d+)?$/.test(s.oat) ? +s.oat : NaN) : useMx ? mx.temp : NaN;
  const sug = useMx ? suggestCondition({ wx: mx.wx, oat, visM: mx.vis, night }) : null;
  const cond = s.cond || sug?.cond || '';
  const plRow = s.plRow ?? (sug?.cond === 'pl' && cond === 'pl' ? sug.row : null);
  const f = fluidOf(s.fluid);
  const r = !cond ? { kind: 'none', reason: sug ? sug.why : '請選擇降水種類' }
    : cond === 'pl' ? lookupAllowance({ fluid: s.fluid, dil: s.dil, oat, row: plRow, flaps: s.flaps })
    : lookupHot({ fluid: s.fluid, dil: s.dil, oat, cond, flaps: s.flaps });
  return { mx, night, useMx, oat, sug, cond, plRow, f, r };
}

const z = t => new Date(t).toISOString().slice(11, 16) + 'Z';

// 計時列。期限取「起算當下」與「目前條件」較短者：天氣好轉不會延長已噴液體的時間
function timerHtml(r) {
  const run = s.start;
  if (!run) return '';
  const el = Math.max(0, Math.floor((Date.now() - run.at) / 60000));
  const row = (st, w, right) => `<div class="hot-run hot-${st}"><i style="width:${w}%"></i><span>起算 ${z(run.at)}・已過 ${hm(el)}</span><b>${right}</b></div>`;
  if (run.spray !== spray()) return row('warn', 0, '液體設定已變更，請重新起算');
  if (run.void) return row('over', 100, '期間曾無 HOT，請重新除冰');
  if (r.kind === 'none') return row('warn', 0, '目前條件無時間可用');
  const { lo, hi } = tighten(run, r);
  const st = el >= hi ? 'over' : el >= lo ? 'warn' : 'ok', at = m => z(run.at + m * 60000);
  return row(st, Math.min(100, hi ? el / hi * 100 : 100), st === 'over' ? '已超過' : lo === hi ? `到 ${at(hi)}` : `${at(lo)} – ${at(hi)}`);
}

function resultHtml(v) {
  const { r, cond } = v;
  if (r.kind === 'none') return `<div class="hot-res hot-none"><b>${Number.isFinite(v.oat) && cond && !(cond === 'pl' && v.plRow === null) ? '無 HOT' : '—'}</b><span>${esc(r.reason)}</span></div>${timerHtml(r)}`;
  const val = r.kind === 'max' ? (cond === 'pl' ? `${r.max}<small>分鐘</small>` : hm(r.max)) : r.lo === r.hi ? hm(r.lo) : `${hm(r.lo)} – ${hm(r.hi)}`;
  return `<div class="hot-res"><small>${cond === 'pl' ? '容許時間 Allowance' : 'Holdover Time'}${s.flaps ? '・76%' : ''}</small><b>${val}</b>
    <span>FAA Table ${s.flaps ? 'Adj-' : ''}${s.flaps && r.table >= 55 ? r.table - 1 : r.table}・${esc(CONDITIONS.find(c => c.id === cond).label)}・${v.oat} °C</span></div>${timerHtml(r)}`;
}

function tableHtml(v) {
  if (!_tableOpen) return '';
  const cols = CONDITIONS.slice(0, 9), hi = Number.isFinite(v.oat) ? bandOf(s.fluid, v.oat) : -1, I = isTypeI(v.f);
  return `<div class="hot-scroll"><table class="hot-table"><thead><tr><th>°C</th>${I ? '' : '<th>濃度</th>'}${cols.map(c => `<th class="${c.id === v.cond ? 'hot-c' : ''}">${c.label}</th>`).join('')}</tr></thead><tbody>
    ${fullTable(s.fluid, s.flaps).map(r => `<tr class="${r.i === hi && (I || r.dil === s.dil) ? 'hot-r' : ''}"><th>${esc(r.label)}</th>${I ? '' : `<td>${dilLabel(r.dil)}</td>`}${r.cells.map((c, j) =>
    `<td class="${cols[j].id === v.cond ? 'hot-c' : ''}">${Array.isArray(c) ? (c[0] === c[1] ? hm(c[0]) : `${hm(c[0])}<br>${hm(c[1])}`) : c === 'X' ? '✕' : 'N/A'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="hot-note">✕＝FAA 未提供。凍毛毛雨／小凍雨低於 -10 °C、雪混雨／冷浸機翼 0 °C 以下皆無 HOT。</p>`;
}

function render(el) {
  const v = view(), { mx, night, f } = v, I = isTypeI(f);
  const seg = (name, items, cur) => `<div class="hot-seg">${items.map(([k, l]) => `<button type="button" data-set="${name}" data-v="${k}" aria-pressed="${String(k) === String(cur)}">${l}</button>`).join('')}</div>`;
  el.innerHTML = `
    <div class="card hot-top">
      <div id="hot-result">${resultHtml(v)}</div>
      <div class="hot-timer"><button type="button" class="btn btn-primary" data-act="start">${s.start ? '重新起算' : '開始計時（最後一道開始噴灑）'}</button>${s.start ? '<button type="button" class="btn btn-ghost" data-act="stop">清除</button>' : ''}</div>
    </div>
    <div class="card">
      <div class="hot-lbl">天氣來源</div>
      ${seg('src', [['metar', `${mx.icao || '起飛機場'} METAR`], ['manual', '手動輸入']], s.manual ? 'manual' : 'metar')}
      ${s.manual
        ? `<label class="hot-row"><span>外界溫度 °C</span><input class="input" id="hot-oat" inputmode="text" maxlength="5" value="${esc(s.oat)}" placeholder="-3"></label>`
        : mx.metar ? `<div class="hot-metar">${esc(mx.metar)}</div><p class="hot-note${mx.stale ? ' hot-amber' : ''}">${mx.age === null ? '觀測時間不明' : `觀測 ${ageLabel(mx.age)} 前`}${mx.stale ? '，已過時，請改用手動輸入或更新天氣' : ''}</p>`
          : '<p class="hot-note">尚無 METAR，請先載入航班或改用手動輸入</p>'}
      ${v.useMx ? `<div class="hot-lbl">日／夜（影響降雪強度）</div>${seg('night', [['0', '白天'], ['1', '夜間']], night ? '1' : '0')}<p class="hot-note">判讀：${esc(v.sug.why)}</p>` : ''}
      <div class="hot-lbl">降水種類${s.cond ? '<button type="button" class="hot-clear" data-act="auto">恢復自動</button>' : ''}</div>
      <div class="hot-conds">${CONDITIONS.map(c => `<button type="button" data-set="cond" data-v="${c.id}" aria-pressed="${c.id === v.cond}"><b>${c.label}</b><small>${c.en}</small></button>`).join('')}</div>
      ${v.cond === 'pl' ? `<label class="hot-row hot-col"><span>冰珠組合</span><select class="input" id="hot-pl"><option value="" ${v.plRow === null ? 'selected' : ''}>請選擇</option>${ALLOWANCE.EG.map((r, i) => `<option value="${i}" ${i === v.plRow ? 'selected' : ''}>${esc(r[0])}</option>`).join('')}</select></label>
        <p class="hot-note">容許時間不可因檢查機翼而延長。VR 低於 100 kt 不適用；PG 液體在 -10 °C 以下，VR 低於 115 kt 也不適用。</p>` : ''}
    </div>
    <div class="card">
      <label class="hot-row hot-col"><span>除冰液</span><select class="input" id="hot-fluid">${FLUIDS.map(x => `<option value="${x.id}" ${String(x.id) === s.fluid ? 'selected' : ''}>${esc(x.name)}${x.kind ? `（${x.kind}）` : ''}</option>`).join('')}</select></label>
      ${I ? '<p class="hot-note">混合液冰點須比外界溫度低至少 10 °C。</p>' : `<div class="hot-lbl">濃度（液體／水）</div>${seg('dil', [[100, '100/0'], [75, '75/25'], [50, '50/50']], s.dil)}`}
      <div class="hot-lbl">除冰時的襟翼／縫翼</div>
      ${seg('flaps', [['0', '收上'], ['1', '已放出（76%）']], s.flaps ? '1' : '0')}
      <p class="hot-note">除冰前已放出襟翼／縫翼時，FAA 規定改用 Appendix A 修正時間。</p>
    </div>
    <div class="card"><button type="button" class="hot-more" data-act="table" aria-expanded="${_tableOpen}"><span>完整表格：${esc(f.name)}</span><span>${_tableOpen ? '收合' : '展開'}</span></button>${tableHtml(v)}</div>
    <div class="hot-foot"><p><b>限制</b>　大雪、中／大凍雨、冰雹無 HOT。強風、噴流、吹雪、高含水量或機翼溫度低於外界溫度都會縮短時間，可能低於下限。須確認液體的 LOUT。</p>
      <p>來源：FAA Holdover Time Guidelines, Winter ${HOT_META.season}（${HOT_META.issue}）。僅供航前參考，以 FAA 最新版、公司手冊與起飛前檢查為準。</p></div>`;
  bind(el);
}

function bind(el) {
  el.querySelectorAll('[data-set]').forEach(b => { b.onclick = () => {
    const { set, v } = b.dataset;
    if (set === 'src') { s.plRow = null; s.manual = v === 'manual'; if (s.manual && s.oat === '') { const t = fromMetar(); if (!t.stale && t.temp != null) s.oat = String(t.temp); } }
    else if (set === 'night') s.night = v === '1';
    else if (set === 'cond') { s.cond = v; s.plRow = null; }
    else if (set === 'dil') s.dil = +v;
    else if (set === 'flaps') s.flaps = v === '1';
    save(); render(el);
  }; });
  el.querySelectorAll('[data-act]').forEach(b => { b.onclick = () => {
    const a = b.dataset.act;
    if (a === 'start') {
      const { r } = view();
      s.start = { at: Date.now(), flight: flightKey(), spray: spray(), lo: r.lo ?? r.max ?? null, hi: r.hi ?? r.max ?? null };
    }
    else if (a === 'stop') s.start = null;
    else if (a === 'auto') { s.cond = ''; s.plRow = null; }
    else if (a === 'table') _tableOpen = !_tableOpen;
    save(); render(el);
  }; });
  const f = el.querySelector('#hot-fluid'); f.onchange = () => { s.fluid = f.value; save(); render(el); };
  const p = el.querySelector('#hot-pl'); if (p) p.onchange = () => { s.plRow = p.value === '' ? null : +p.value; render(el); };
  const o = el.querySelector('#hot-oat');
  // 輸入中只更新結果，避免重繪讓鍵盤收起
  if (o) { o.oninput = () => { s.oat = o.value.trim().replace(/[−–]/, '-').replace(/^M/i, '-'); el.querySelector('#hot-result').innerHTML = resultHtml(view()); }; o.onchange = () => render(el); }
}

let _wxSeen, _fltSeen;
export function mount(el) {
  unmount();
  if (!s || _fltSeen !== flightKey()) load();
  _fltSeen = flightKey();
  const icao = toICAO(store.flight?.dep || '');
  _wxSeen = store.wxData[icao];
  render(el);
  if (icao) preloadMetarForFlight([icao]).catch(() => {});
  // 只有航班或起飛機場天氣更新時才重繪
  _unsub = store.subscribe(() => {
    const now = store.wxData[toICAO(store.flight?.dep || '')];
    if (_fltSeen !== flightKey()) { load(); _fltSeen = flightKey(); } else if (now === _wxSeen) return;
    _wxSeen = now;
    if (!s.cond) s.plRow = null;   // 新 METAR：先前選的冰珠組合不再適用
    if (document.activeElement?.id !== 'hot-oat') render(el);
  });
  let held = '';
  _timer = setInterval(() => {
    const box = el.querySelector('#hot-result');
    if (!box) return;
    const v = view(), key = JSON.stringify(v.r);
    // 同一條件持續兩次檢查才寫入期限，避免誤觸其他降水按鈕就永久縮短
    if (s.start && key === held && s.start.spray === spray()) {
      const next = tighten(s.start, v.r);
      if (next !== s.start) { s.start = next; save(); }
    }
    held = key;
    box.innerHTML = resultHtml(v);
  }, 15000);
}
export function unmount() { _unsub?.(); _unsub = null; clearInterval(_timer); }
