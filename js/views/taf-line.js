// TAF 時間軸：主要天氣色條、TEMPO／PROB 斜線列、本航班時段、可拖動時刻
import { parseTaf, quietText, tafAt, tafSlices, tafWindow, catIndex, CATS, visText, windText, ceilText } from '../taf.js';

const HOUR = 3600000, STEP = HOUR / 2;
const _cursor = {};                       // ICAO＋航班時刻 → 使用者拖動的時刻（重繪後保留）
const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const dz = t => { const s = new Date(t).toISOString(); return `${s.slice(8, 10)}/${s.slice(11, 16).replace(':', '')}Z`; };
const cat = i => (i === null ? 'unkn' : CATS[i].toLowerCase());

// 依角色決定要看的時段；航路機場用預計最接近的時刻 passAt
export function flightWindow(role, ft, passAt = null) {
  if (!ft) return null;
  if (role === 'DEP')  return { at: ft.off, from: ft.off - HOUR, to: ft.off + HOUR, label: 'ETD', span: 'ETD ±1h' };
  if (role === 'DEST') return { at: ft.on,  from: ft.on - HOUR,  to: ft.on + HOUR,  label: 'ETA', span: 'ETA ±1h' };
  if (role === 'ALTN') return { at: ft.on,  from: ft.on,         to: ft.on + 2 * HOUR, label: 'ETA', span: 'ETA ～ +2h' };
  if (role === 'WX' && passAt) return { at: passAt, from: passAt - HOUR, to: passAt + HOUR, label: '最接近', span: '最接近 ±1h' };
  return null;
}

function readout(taf, t) {
  const { states, over } = tafAt(taf, t);
  const row = (tag, s, cls = '') => `<div class="tl-row ${cls}"><b class="tl-cat tl-${cat(catIndex(s))}">${catIndex(s) === null ? '—' : CATS[catIndex(s)]}</b><span class="tl-tag">${esc(tag)}</span>
    <span><small>風</small>${esc(windText(s.wind))}</span><span><small>雲幕</small>${esc(ceilText(s))}</span><span><small>能見度</small>${esc(visText(s.vis))}</span>${s.wx?.length ? `<em>${esc(s.wx.join(' '))}</em>` : ''}</div>`;
  return `<div class="tl-now">${dz(t)}</div>${states.map((s, i) => row(states.length > 1 ? (i ? '轉變後' : '轉變前') : '主要', s)).join('')}${over.flatMap(o => o.states.map((s, i) => row(o.states.length > 1 ? `${o.type}（轉變${i ? '後' : '前'}）` : o.type, s, 'tl-over'))).join('')}`;
}

export function tafLineHtml(icao, raw, fetchedAt, win) {
  const taf = parseTaf(raw, fetchedAt || Date.now());
  if (!taf) return '';
  const span = taf.to - taf.from, pc = t => Math.min(100, Math.max(0, (t - taf.from) / span * 100)).toFixed(2);
  const slices = tafSlices(taf);
  const inside = t => t >= taf.from && t < taf.to;
  const key = `${icao}|${win?.at || ''}`;
  let cur = _cursor[key];
  if (!inside(cur)) cur = win && inside(win.at) ? win.at : inside(Date.now()) ? Date.now() : taf.from;
  const w = win && tafWindow(taf, win.from, win.to);
  const every = span > 26 * HOUR ? 6 : span > 14 * HOUR ? 4 : 3;
  const ticks = [];
  for (let t = Math.ceil(taf.from / (every * HOUR)) * every * HOUR; t <= taf.to; t += every * HOUR) if (+pc(t) > 2 && +pc(t) < 97) ticks.push(t);
  const summary = !win ? '' : !w
    ? `<div class="tl-sum tl-s-unkn"><b>${win.span}</b><span>TAF 效期未涵蓋</span></div>`
    : `<div class="tl-sum tl-s-${cat(w.cat)}"><b>${win.span}</b><strong class="tl-cat tl-${cat(w.cat)}">${w.cat === null ? '—' : CATS[w.cat]}</strong><span>${w.items.length ? w.items.map(esc).join('・') : quietText(w.cat)}${w.covered ? '' : '（TAF 只涵蓋部分時段）'}</span></div>`;
  return `<div class="tl" data-key="${esc(key)}">
    ${summary}
    <div class="tl-bar">
      ${win && win.to > taf.from && win.from < taf.to ? `<i class="tl-win" style="left:${pc(win.from)}%;width:${(pc(win.to) - pc(win.from)).toFixed(2)}%"></i>` : ''}
      <div class="tl-lane tl-lane-o">${slices.filter(s => s.types.length).map(s => `<i class="tl-${cat(s.over)}" style="left:${pc(s.from)}%;width:${(pc(s.to) - pc(s.from)).toFixed(2)}%"></i>`).join('')}</div>
      <div class="tl-lane">${slices.map(s => `<i class="tl-${cat(s.cat)}" style="left:${pc(s.from)}%;width:${(pc(s.to) - pc(s.from)).toFixed(2)}%"></i>`).join('')}</div>
      ${win && inside(win.at) ? `<b class="tl-mark" style="left:${pc(win.at)}%"><span>${win.label}</span></b>` : ''}
      <b class="tl-cur" style="left:${pc(cur)}%"></b>
      <input type="range" min="${taf.from}" max="${taf.to - 60000}" step="60000" value="${cur}" aria-label="${esc(icao)} TAF 時刻">
    </div>
    <div class="tl-ticks">${ticks.map(t => `<span style="left:${pc(t)}%">${new Date(t).toISOString().slice(11, 13)}Z</span>`).join('')}</div>
    <div class="tl-read" aria-live="polite">${readout(taf, cur)}</div>
    <div class="tl-key"><span><i class="tl-vfr"></i>VFR</span><span><i class="tl-mvfr"></i>MVFR</span><span><i class="tl-ifr"></i>IFR</span><span><i class="tl-lifr"></i>LIFR</span><span><i class="tl-hatch"></i>TEMPO／PROB</span></div>
  </div>`;
}

export function bindTafLine(root, raw, fetchedAt) {
  const el = root.querySelector('.tl'), input = el?.querySelector('input');
  const taf = input && parseTaf(raw, fetchedAt || Date.now());
  if (!taf) return;
  input.addEventListener('input', () => {
    const t = Math.min(taf.to - 60000, Math.max(taf.from, Math.round(+input.value / STEP) * STEP));
    _cursor[el.dataset.key] = t;
    el.querySelector('.tl-cur').style.left = `${(t - taf.from) / (taf.to - taf.from) * 100}%`;
    el.querySelector('.tl-read').innerHTML = readout(taf, t);
  });
}
