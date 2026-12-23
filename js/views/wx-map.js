// 全螢幕航路天氣地圖：簡報機場＋本班機型核准機場，可疊衛星雲圖與雷達。
// 地圖元素只建一次，關閉後保留視角與疊圖。
/* global L */
import { icon } from '../icons.js';
import { showToast } from '../utils.js';

const HIMAWARI = 'https://www.jma.go.jp/bosai/himawari/data/satimg/';
const RADAR = 'https://api.rainviewer.com/public/weather-maps.json';
const REFRESH = 10 * 60000;
const CATS = ['VFR', 'MVFR', 'IFR', 'LIFR'];
export const CAT_COLOR = { VFR: '#4ade80', MVFR: '#60a5fa', IFR: '#f87171', LIFR: '#e879f9' };
const NONE = '#9ca3af';

let _box = null, _el = null, _map = null, _pins = null, _route = null, _alt = null, _state = null, _fitKey = '', _picked = null, _hits = [];
let _focus = '';   // 開啟時指定的備降航路；版面大小變動重新取景時仍停在它
const _over = {};   // sat／radar → { on, layer, at, label }

// 讓經度沿著前一點連續，跨換日線時不會繞地球一圈
export function unwrap(points) {
  const out = [];
  for (const [lat, lon] of points) {
    let l = lon;
    const prev = out.at(-1)?.[1];
    if (prev !== undefined) { while (l - prev > 180) l -= 360; while (l - prev < -180) l += 360; }
    out.push([lat, l]);
  }
  return out;
}
export const nearLon = (lon, ref) => lon + 360 * Math.round((ref - lon) / 360);

// 向日葵衛星可見圓盤的邊界（中心 0°N 140.7°E）；圓盤外的圖磚是白底，不裁掉會洗白底圖
export function satDisk(ref, radius = 77, n = 72) {
  const c = radius * Math.PI / 180, lon0 = nearLon(140.7, ref);
  return Array.from({ length: n }, (_, i) => {
    const b = i / n * 2 * Math.PI;
    return [Math.asin(Math.sin(c) * Math.cos(b)) * 180 / Math.PI, lon0 + Math.atan2(Math.sin(b) * Math.sin(c), Math.cos(c)) * 180 / Math.PI];
  });
}
function clipSat() {
  const pts = satDisk(_map.getCenter().lng).map(p => { const q = _map.latLngToLayerPoint(p); return `${q.x}px ${q.y}px`; });
  _map.getPane('sat').style.clipPath = `polygon(${pts.join(',')})`;
}

// 依序替每個點找不重疊的標籤位置（右、左、上、下）；放不下就只留圓點。view 為可見範圍 {x,y,w,h}，畫面內的點不讓標籤超出邊緣
export function placeLabels(pts, w = 44, h = 18, gap = 9, view = null) {
  const inside = (x, y) => x >= view.x && x <= view.x + view.w && y >= view.y && y <= view.y + view.h;
  const used = [], hit = r => used.some(u => r.x < u.x + u.w && u.x < r.x + r.w && r.y < u.y + u.h && u.y < r.y + r.h);
  const dots = pts.map(p => ({ x: p.x - 5, y: p.y - 5, w: 10, h: 10 })), size = [w, h];
  return pts.map((p, i) => {
    const w = p.w || size[0], h = p.h || size[1];
    const spots = [[gap, -h / 2], [-gap - w, -h / 2], [-w / 2, -gap - h], [-w / 2, gap]];
    for (const [dx, dy] of spots) {
      const r = { x: p.x + dx, y: p.y + dy, w, h };
      const onDot = dots.some((d, k) => k !== i && r.x < d.x + d.w && d.x < r.x + r.w && r.y < d.y + d.h && d.y < r.y + r.h);
      if (hit(r) || onDot || (view && inside(p.x, p.y) && !(inside(r.x, r.y) && inside(r.x + w, r.y + h)))) continue;
      used.push(r);
      return { dx, dy, w, h };
    }
    return null;
  });
}

// 核准機場太擠時合併成一顆（顯示數量與最差分類）；簡報機場與選中的永遠獨立
export function groupPins(list, gap = 26) {
  const out = [];
  for (const a of list) {
    const g = !a.solo && out.find(o => !o.items[0].solo && Math.hypot(o.x - a.x, o.y - a.y) < gap);
    if (g) g.items.push(a); else out.push({ x: a.x, y: a.y, items: [a] });
  }
  return out.map(g => ({ ...g, cat: CATS[Math.max(...g.items.map(a => CATS.indexOf(a.cat)))] || null }));
}

// 點到哪個機場：標籤和圓點都能按，標籤優先；圓點重疊時偏向簡報機場
export function hitPin(hits, x, y, reach = 28) {
  let best = null;
  for (const g of hits) {
    let d = Math.hypot(g.x - x, g.y - y) - (g.items[0].solo ? 8 : 0);
    const s = g.spot;
    if (s) {
      const l = g.x + s.dx, t = g.y + s.dy, e = Math.hypot(Math.max(l - x, 0, x - l - s.w), Math.max(t - y, 0, y - t - s.h));
      d = Math.min(d, e ? e + 4 : -30);
    }
    if (d < reach && (!best || d < best.d)) best = { d, g };
  }
  return best?.g || null;
}

// 畫面夠大（iPad）：點機場直接在地圖旁顯示完整天氣；手機先給摘要
const roomy = () => window.matchMedia('(min-width:700px) and (min-height:600px)').matches;
// 取景時避開右側或下方的天氣面板
function pad(n) {
  const card = _box?.querySelector('.wx-map-card.full:not([hidden])'), out = { paddingTopLeft: [n, n], paddingBottomRight: [n, n] };
  if (card) out.paddingBottomRight = card.offsetWidth < _map.getSize().x * 0.7 ? [card.offsetWidth + n, n] : [n, card.offsetHeight + n];
  return out;
}

function build() {
  _el = document.createElement('div');
  _el.className = 'wx-map';
  _map = L.map(_el, { zoomControl: false, inertia: false, zoomSnap: 0.25, minZoom: 2, center: [24, 121], zoom: 4 });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>', maxZoom: 14, referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(_map);
  _map.attributionControl.setPrefix(false);
  _map.createPane('sat').style.zIndex = 240;
  _map.createPane('wx').style.zIndex = 250;
  _route = L.layerGroup().addTo(_map);
  _alt = L.layerGroup().addTo(_map);
  _pins = L.layerGroup().addTo(_map);
  _map.on('zoomend', drawPins);
  _map.on('zoomend viewreset moveend', clipSat);
  _map.on('click', e => {
    const g = hitPin(_hits, e.layerPoint.x, e.layerPoint.y);
    if (!g) return pick(null);
    const items = g.items;
    if (items.length === 1) { pick(items[0].icao); return reveal(items[0].icao); }
    pick(null);
    const b = L.latLngBounds(items.map(a => a.at));
    _map.fitBounds(b, { padding: [90, 90], maxZoom: Math.max(_map.getZoom() + 2, 7) });
  });
  new ResizeObserver(() => { if (_state && _el.isConnected && _el.offsetWidth) { _map.invalidateSize({ animate: false }); if (_picked && !_box?.querySelector('.wx-map-card').hidden) pick(_picked); refit(); } }).observe(_el);
}

const placed = () => {
  // 對齊航路中段（沒有航路就對齊起飛地），避免連線繞過地球另一側
  const ref = _state.route.length ? _state.route[_state.route.length >> 1][1] : _state.airports.find(a => a.brief)?.ll[1] ?? 121;
  return _state.airports.map(a => ({ ...a, at: [a.ll[0], nearLon(a.ll[1], ref)] }));
};

// 航班或地圖尺寸改變時才重新取景，保留使用者自己拉過的視角
const fitKey = () => [_state.key, _map.getSize().x, _map.getSize().y].join('|');
function refit() {
  const key = fitKey();
  if ((_focus || key !== _fitKey) && fit()) { _fitKey = key; if (_focus) fitAltn(_focus); } else drawPins();
}
function fit() {
  const brief = placed().filter(a => a.brief).map(a => a.at), pts = [..._state.route, ...brief];
  if (!pts.length) pts.push(...placed().map(a => a.at));
  if (!pts.length || !_map.getSize().x) return false;   // 還沒排版完成；有尺寸後由 ResizeObserver 補上
  _map.fitBounds(L.latLngBounds(pts), { ...pad(60), maxZoom: 7, animate: false });
  drawPins();
  return true;
}

// 放大到備降航路；沒指定就看全部備降
function fitAltn(icao) {
  const pts = _state.altn.filter(a => !icao || a.icao === icao).flatMap(a => a.at);
  if (pts.length) _map.fitBounds(L.latLngBounds(pts), { ...pad(70), maxZoom: 9, animate: false });
}

function drawPins() {
  if (!_state) return;
  _pins.clearLayers();
  const rank = a => (a.icao === _picked ? 0 : { DEP: 1, DEST: 2, ALTN: 3, ALT2: 3.6, ALT3: 3.7, ALT4: 3.8 }[a.role] || (a.brief ? 4 : 9)) - (/IFR$/.test(a.cat) ? 0.5 : 0);
  const list = placed().sort((a, b) => rank(a) - rank(b)).map(a => {
    const p = _map.latLngToLayerPoint(a.at);
    return { ...a, x: p.x, y: p.y, solo: a.brief || a.icao === _picked };
  });
  const big = roomy(), lab = big ? { w: 66, h: 30 } : { w: 54, h: 26 };
  for (const [k, v] of [['--lw', `${lab.w}px`], ['--lh', `${lab.h}px`], ['--lf', big ? '17px' : '14px']]) _el.style.setProperty(k, v);
  _hits = groupPins(list, 30);
  const o = _map.containerPointToLayerPoint([0, 0]), size = _map.getSize();
  // 備降航點放大後才標名稱；同名點（兩條備降共用離場）只畫一次，讓位給機場標籤
  const seen = new Set(list.map(a => a.icao));
  const fixes = _map.getZoom() < 6.5 ? [] : _state.altn.flatMap(a => a.at.map((ll, i) => ({ ll, name: a.points[i][2] }))).filter(f => /^[A-Z]{3,5}$/.test(f.name) && !seen.has(f.name) && seen.add(f.name))
    .map(f => { const p = _map.latLngToLayerPoint(f.ll); return { ...f, x: p.x, y: p.y, w: 48, h: 20 }; });
  const spots = placeLabels([..._hits, ...fixes], lab.w, lab.h, 13, { x: o.x, y: o.y, w: size.x, h: size.y });
  _hits.forEach((g, i) => {
    const a = g.items[0], n = g.items.length, s = g.spot = n === 1 ? spots[i] : null, on = a.icao === _picked;
    const cls = `wx-pin${on ? ' on' : ''}${a.brief ? ' brief' : ''}${n > 1 ? ' many' : ''}`;
    const label = s ? `<b style="left:${s.dx}px;top:${s.dy}px">${a.icao}</b>` : '';
    L.marker(n > 1 ? _map.layerPointToLatLng([g.x, g.y]) : a.at, { interactive: false, keyboard: false, zIndexOffset: on ? 900 : a.brief ? 500 - i : -i,
      icon: L.divIcon({ className: cls, iconSize: [0, 0], html: `<i style="--c:${CAT_COLOR[g.cat] || NONE}">${n > 1 ? n : ''}</i>${label}` }) }).addTo(_pins);
  });
  fixes.forEach((f, i) => {
    const s = spots[_hits.length + i];
    L.marker(f.ll, { interactive: false, keyboard: false, zIndexOffset: -900, icon: L.divIcon({ className: 'wx-fix', iconSize: [0, 0], html: `<i></i>${s ? `<b style="left:${s.dx}px;top:${s.dy}px">${f.name}</b>` : ''}` }) }).addTo(_pins);
  });
}

function drawAltn() {
  _alt.clearLayers();
  // 主備降較亮，其餘較淡；虛線與實線航路區分
  for (const a of [..._state.altn].reverse()) L.polyline(a.at, { color: a.main ? '#ffffff' : '#a9a498', weight: a.main ? 2.5 : 1.8, opacity: a.main ? 0.95 : 0.75, dashArray: '8 7', interactive: false }).addTo(_alt);
}

function pick(icao) {
  _picked = icao;
  drawPins();
  const card = _box?.querySelector('.wx-map-card');
  if (!card) return;
  card.hidden = !icao;
  if (!icao) return;
  const full = roomy();
  if (card.classList.toggle('full', full) !== !!card.querySelector('.wx-map-x')) card.innerHTML = full ? '<button type="button" class="acct-x wx-map-x" aria-label="關閉天氣">✕</button><div class="wx-map-detail"></div>' : '';
  if (full) {
    card.querySelector('.wx-map-x').onclick = () => pick(null);
    _state.detail(card.querySelector('.wx-map-detail'), icao);
    return;
  }
  card.innerHTML = `${_state.summary(icao)}<button type="button" class="wx-map-open">查看天氣</button>`;
  card.querySelector('.wx-map-open').onclick = () => { _box.close(); _state.onOpen(icao); };
}

// 點選後若機場被面板蓋住，把地圖移到看得到的位置
function reveal(icao) {
  const a = placed().find(x => x.icao === icao);
  if (a && _box.querySelector('.wx-map-card.full')) _map.panInside(a.at, pad(100));
}
export function showAltnRoute(icao) { _focus = icao; fitAltn(icao); }

const hhmm = ms => new Date(ms).toISOString().slice(11, 16).replace(':', '') + 'Z';

async function latest(kind) {
  const get = async u => { const r = await fetch(u, { cache: 'no-store', signal: AbortSignal.timeout(12000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
  if (kind === 'sat') {
    const t = (await get(`${HIMAWARI}targetTimes_fd.json`)).at(-1), v = t.validtime;
    return {
      label: `衛星 ${v.slice(8, 12)}Z（西太平洋）`,
      layer: L.tileLayer(`${HIMAWARI}${t.basetime}/fd/${v}/B13/TBB/{z}/{x}/{y}.jpg`, { pane: 'sat', opacity: 0.8, minNativeZoom: 3, maxNativeZoom: 5, attribution: '日本氣象廳' }),
    };
  }
  const d = await get(RADAR), f = d.radar.past.at(-1);
  return {
    label: `雷達 ${hhmm(f.time * 1000)}`,
    layer: L.tileLayer(`${d.host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`, { pane: 'wx', opacity: 0.75, maxNativeZoom: 7, attribution: '<a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a>' }),
  };
}

async function toggle(kind) {
  const o = _over[kind] ||= {};
  o.on = !o.on;
  if (o.on) await load(kind);
  else { o.layer?.remove(); o.layer = null; }
  showTimes();
}

async function load(kind) {
  const o = _over[kind], seq = o.seq = (o.seq || 0) + 1;
  o.at = Date.now();
  showTimes();
  try {
    const n = await latest(kind);
    if (seq !== o.seq || !o.on) return;
    o.layer?.remove();
    Object.assign(o, n);
    if (kind === 'sat') clipSat();
    o.layer.addTo(_map);
  } catch {
    if (seq !== o.seq || !o.on) return;
    if (!o.layer) o.on = false;   // 更新失敗但已有舊圖：保留，時間仍顯示原本的
    showToast(`${kind === 'sat' ? '衛星雲圖' : '雷達'}無法載入`, true);
  }
}

function showTimes() {
  if (!_box) return;
  _box.querySelectorAll('[data-over]').forEach(b => b.setAttribute('aria-pressed', !!_over[b.dataset.over]?.on));
  const on = Object.values(_over).filter(o => o.on), box = _box.querySelector('.wx-map-time');
  box.hidden = !on.length;
  box.innerHTML = on.map(o => (o.layer ? o.label : '載入中…')).join('<br>');
}

function apply(state) {
  _state = { ...state, route: state.routePoints?.length > 1 ? unwrap(state.routePoints) : [] };
  // 備降航路接在主航路末端，經度跟著同一側
  const ref = _state.route.at(-1)?.[1] ?? _state.airports.find(a => a.role === 'DEST')?.ll[1] ?? 121;
  _state.altn = (state.altn || []).map(a => ({ ...a, at: unwrap([[a.points[0][0], nearLon(a.points[0][1], ref)], ...a.points.slice(1)]) }));
  _box.querySelector('[data-alt]').hidden = !_state.altn.length;
  drawAltn();
  _box.querySelector('h2').textContent = state.title;
  _box.querySelector('.wx-map-note').textContent = state.note;
  _route.clearLayers();
  // 沒有 OFP 航路時，直接連起訖
  const line = _state.route.length ? _state.route : placed().filter(a => a.role === 'DEP' || a.role === 'DEST').map(a => a.at);
  if (line.length > 1) L.polyline(line, { color: '#e8e6e1', weight: 2, opacity: 0.75, interactive: false }).addTo(_route);
}

// state：{ key, title, note, airports:[{icao,role,ll,cat,brief}], routePoints, altn:[{icao,points,main}], focusAltn, active, summary(icao), detail(el, icao), onOpen(icao) }
export function openWxMap(state) {
  if (typeof L === 'undefined') { showToast('地圖元件尚未載入', true); return; }
  document.querySelector('dialog.wc')?.remove();
  _box = document.createElement('dialog');
  _box.className = 'wc wx-full';
  _box.innerHTML = `<header><h2 tabindex="-1" autofocus></h2><span class="wx-map-btns"><button type="button" data-over="sat">衛星</button><button type="button" data-over="radar">雷達</button><button type="button" data-fit aria-label="回到整條航路">${icon('map', 18)}全航路</button><button type="button" data-alt hidden>備降</button></span><button type="button" class="acct-x" aria-label="關閉">✕</button></header>
    <div class="wx-map-wrap"><div class="wx-map-time" hidden></div><div class="wx-map-card" hidden></div></div>
    <footer><span class="wx-map-key">${CATS.map(c => `<span><i style="background:${CAT_COLOR[c]}"></i>${c}</span>`).join('')}<span><i style="background:${NONE}"></i>無法判定／逾 90 分</span></span><span class="wx-map-note"></span></footer>`;
  document.body.append(_box);
  const box = _box;
  box.addEventListener('close', () => { box.remove(); if (_box === box) _box = null; });
  box.querySelector('.acct-x').onclick = () => box.close();
  box.querySelector('[data-fit]').onclick = () => { _focus = ''; fit(); };
  box.querySelector('[data-alt]').onclick = () => { _focus = ''; fitAltn(); };
  box.querySelectorAll('[data-over]').forEach(b => { b.onclick = () => toggle(b.dataset.over); });
  if (!_el) build();
  box.querySelector('.wx-map-wrap').prepend(_el);
  box.showModal();
  _map.invalidateSize({ animate: false });
  apply(state);
  _picked = state.active || null;
  _focus = state.focusAltn || '';
  refit();
  showTimes();
  for (const k in _over) if (_over[k].on && Date.now() - _over[k].at > REFRESH) load(k).then(showTimes);
}

// 天氣或核准名單更新時，地圖若開著就重畫，不動視角
export function updateWxMap(state) {
  if (!_box) return;
  const moved = _state?.key !== state.key;   // 換了航班：重新取景，不留前一班的選取
  apply(state);
  if (moved) { _picked = null; _focus = ''; _box.querySelector('.wx-map-card').hidden = true; refit(); return; }
  drawPins();
  if (_picked && !_box.querySelector('.wx-map-card').hidden) pick(_picked);
}
export const wxMapOpen = () => !!_box;
