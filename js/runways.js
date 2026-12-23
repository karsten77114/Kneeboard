// 跑道小圖：依實際相對位置繪製，標出 METAR 風向下逆風的那一端；也可手動指定跑道換算風分量。
// 資料由 scripts/build_runways.py 產生；METAR 風向與跑道方位都是真方位，可直接比較。
let _data = null, _loading = null;

export function loadRunways() {
  return _loading ||= fetch('./assets/runways.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(d => { _data = d; }).catch(() => { _loading = null; });   // 失敗時下次再試
}
export const runwaysReady = () => !!_data;

// 機場座標 [緯度, 經度]；查無回 null
export function airportLatLon(icao) {
  const s = _data?.[icao];
  return s ? s.split('|')[0].split(',').map(Number) : null;
}

export function parseRunways(str) {
  return String(str || '').split('|').pop().split(';').filter(Boolean).map(s => {
    const [name, h, ...xy] = s.split(','), [le, he] = name.split('/'), [x1, y1, x2, y2] = xy.map(Number);
    return [{ id: le, hdg: +h, from: [x1, y1], to: [x2, y2] }, { id: he, hdg: (+h + 180) % 360, from: [x2, y2], to: [x1, y1] }];
  });
}

const rad = d => d * Math.PI / 180;
const head = (hdg, dir, spd) => spd * Math.cos(rad(dir - hdg));
const cross = (hdg, dir, spd) => Math.abs(spd * Math.sin(rad(dir - hdg)));

// 逆風分量最大的跑道端；平行跑道一起列（依方位判斷，KLAX 24／25 也算平行）。靜風、風向不定或微風時不判斷
export function windEnds(pairs, wind) {
  if (!wind || wind.dir === 'VRB' || wind.spd < 3) return [];
  const ends = pairs.flat().map(e => ({ ...e, hw: head(e.hdg, +wind.dir, wind.spd) })).filter(e => e.hw > 0);
  if (!ends.length) return [];
  const best = ends.reduce((a, b) => (b.hw > a.hw ? b : a));
  const gap = h => Math.abs(((h - best.hdg + 540) % 360) - 180);
  return [best, ...ends.filter(e => e !== best && gap(e.hdg) <= 5)];
}

// 某一跑道端的風分量：{ along:'H'|'T', a, aG, c, cG }；G 為陣風。風向不定時無法計算，回 null
export function windParts(end, wind) {
  if (!end || !wind || (wind.dir === 'VRB' && wind.spd > 0)) return null;
  const dir = +wind.dir || 0, g = wind.gust, h = Math.round(Math.abs(head(end.hdg, dir, wind.spd))), hG = g ? Math.round(Math.abs(head(end.hdg, dir, g))) : null;
  return {
    along: head(end.hdg, dir, 1) < 0 && (h || hG) ? 'T' : 'H', a: h,   // 正負用未取整的值判斷
    c: Math.round(cross(end.hdg, dir, wind.spd)),
    aG: hG, cG: g ? Math.round(cross(end.hdg, dir, g)) : null,
  };
}

const _picked = new Map();   // ICAO → 使用者指定的跑道端

function diagram(icao, pairs, on, wind) {
  const lit = pairs.flat().filter(e => on.includes(e.id));
  const dark = pairs.map(([a]) => `<path d="M${a.from}L${a.to}" class="rw"/><path d="M${a.from}L${a.to}" class="rw-c"/>`).join('');
  // 亮起的跑道由落地端指向前方，箭頭在遠端
  const gold = lit.map(e => {
    const dx = e.to[0] - e.from[0], dy = e.to[1] - e.from[1], len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
    const p = (f, s) => `${(e.to[0] - ux * f - uy * s).toFixed(1)},${(e.to[1] - uy * f + ux * s).toFixed(1)}`;
    return `<path d="M${e.from}L${p(8, 0)}" class="rw-on"/><path d="M${p(-4, 0)}L${p(14, 10)}L${p(14, -10)}Z" class="rw-tip"/>`;
  }).join('');
  const blow = wind && wind.dir !== 'VRB' && wind.spd > 0
    ? `<g transform="rotate(${+wind.dir} 50 50)"><path d="M50 -24L40 -47L50 -41L60 -47Z" class="rw-wind"/></g>` : '';
  return `<svg viewBox="-50 -50 200 200" role="img" aria-label="${icao} 跑道配置">
    <circle cx="50" cy="50" r="78" class="rw-ring"/><path d="M50 -28v8M50 120v8M-28 50h8M120 50h8" class="rw-tick"/>${dark}${gold}${blow}</svg>`;
}

const val = (k, v, g) => `<span class="rwy-v rwy-${k}"><i>${k}</i>${v}${g !== null && g !== v ? `<small>G${g}</small>` : ''}</span>`;

export function runwayHtml(icao, wind) {
  const pairs = _data && parseRunways(_data[icao]);
  if (!pairs?.length) return '';
  const auto = windEnds(pairs, wind), ends = pairs.flat(), picked = ends.find(e => e.id === _picked.get(icao));
  const on = picked ? [picked.id] : auto.map(e => e.id), cur = picked || auto[0], w = windParts(cur, wind);
  const info = w ? `${val(w.along, w.a, w.aG)}${val('C', w.c, w.cG)}<em>kt</em>`
    : `<em>${!wind ? '沒有風的資料' : picked ? '風向不定' : '風弱或不定'}</em>`;
  const chip = e => `<button type="button" data-rwy="${e.id}" aria-pressed="${on.includes(e.id)}">${e.id}</button>`;
  return `<div class="aw-rwy" data-icao="${icao}">${diagram(icao, pairs, on, wind)}<div class="rwy-side">
    <div class="rwy-chips">${pairs.map(p => `<span>${p.map(chip).join('/')}</span>`).join('')}</div>
    <div class="rwy-info">${info}${picked ? '<button type="button" class="rwy-auto" data-rwy="">依風向</button>' : ''}</div></div></div>`;
}

// 點跑道號 → 指定；再點一次或按「依風向」→ 恢復自動
export function bindRunways(root, getWind) {
  const box = root.querySelector('.aw-rwy');
  if (!box) return;
  box.onclick = e => {
    const btn = e.target.closest('[data-rwy]'), icao = box.dataset.icao;
    if (!btn) return;
    if (!btn.dataset.rwy || _picked.get(icao) === btn.dataset.rwy) _picked.delete(icao);
    else _picked.set(icao, btn.dataset.rwy);
    box.outerHTML = runwayHtml(icao, getWind());
    bindRunways(root, getWind);
  };
}
