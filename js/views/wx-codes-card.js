// 氣象電碼速查：從任何天氣子頁跳出，關閉後留在原頁
import { searchCodes } from '../wx-codes.js';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const card = (title, en, html) => `<section class="wc-card"><h3>${title}<small>${en}</small></h3>${html}</section>`;
const NAV = [['wx', 'Weather'], ['terms', 'Terms'], ['cat', 'Categories'], ['sym', 'Symbols']];

const wxTable = groups => `<div class="wc-table">${groups.map(([name, rows]) => `<div><h4>${name}</h4>${rows.map(([c, zh, en]) => `<div class="wc-row"><b>${c === '-' ? '−' : c}</b><span>${zh}<small>${en}</small></span></div>`).join('')}</div>`).join('')}</div>`;
const termTable = groups => groups.map(([name, rows]) => `<h4>${name}</h4>${rows.map(([c, t, note]) => `<div class="wc-term"><b>${c}</b><p>${t}${note ? `<small>${note}</small>` : ''}</p></div>`).join('')}`).join('');
const catTable = rows => `<div class="wc-cat wc-cat-h"><span></span><span>雲幕</span><span>能見度</span></div>${rows.map(([c, ceil, sm, m]) => `<div class="wc-cat"><span><b class="c-${c}">${c}</b></span><span>${ceil}</span><span>${sm}<small>${m}</small></span></div>`).join('')}
  <p class="wc-note">雲幕與能見度取較差者。雲幕是最低的 BKN、OVC 或 VV，FEW、SCT 不算。不是公司 minima。</p>`;
const symTable = groups => groups.map(([name, rows]) => `<h4>${name}</h4><div class="wc-syms">${rows.map(([zh, en, svg, note]) => `<div><svg viewBox="0 0 64 40" aria-hidden="true">${svg}</svg><span>${zh}<small>${en}</small>${note ? `<small class="wc-hint">${note}</small>` : ''}</span></div>`).join('')}</div>`).join('');

const limits = (head, rows) => `<div class="wc-lim wc-cat-h">${head.map(h => `<span>${h}</span>`).join('')}</div>${rows.map(([a, b, c, note]) => `<div class="wc-lim"><b>${a}</b><span>${b}</span><span>${c}${note ? `<small>${note}</small>` : ''}</span></div>`).join('')}`;
const VMC_NOTE = '<p class="wc-note">ICAO 沒有 VFR／MVFR／IFR／LIFR 四級分類，只用 VMC minima 區分 VMC 與 IMC。3000 ft 指 AMSL，或離地 1000 ft，取較高者。各國與空域可能不同，以當地 AIP 為準。</p>';
const APP_NOTE = '<p class="wc-note">這是進場類型的分類，不是本班可用的 minima。</p>';

// 每個分類各自的內容；沒有符合搜尋的回空字串
function pages(q) {
  const r = searchCodes(q);
  return {
    decoded: r.decoded ? `<div class="wc-decoded"><b>${esc(q.trim().toUpperCase())}</b>${r.decoded}</div>` : '',
    wx: r.wx.length ? card('天氣現象', '依強度、特徵、現象的順序組合', wxTable(r.wx)) : '',
    terms: r.terms.length ? card('名詞定義', 'METAR／TAF／SIGWX', termTable(r.terms)) : '',
    cat: (r.categories.length ? card('美國 Flight Category', '本 App 的顏色採用這個分類', catTable(r.categories)) : '')
      + (r.vmc.length ? card('ICAO VMC Minima', 'Annex 2', limits(['高度', '能見度', '離雲距離'], r.vmc) + VMC_NOTE) : '')
      + (r.approach.length ? card('ICAO 儀器進場分類', 'Annex 6', limits(['類型', 'DH', 'RVR'], r.approach) + APP_NOTE) : ''),
    sym: r.symbols.length ? card('圖例符號', 'SIGWX，依 ICAO Annex 3 重繪', symTable(r.symbols)) : '',
  };
}

let _tab = 'wx';   // 記住上次看的分類

export function openWxCodes() {
  document.querySelector('dialog.wc')?.remove();
  const box = document.createElement('dialog');
  box.className = 'wc wc-codes';
  box.setAttribute('aria-label', 'Weather codes');
  box.innerHTML = `<header><input class="input" type="search" placeholder="搜尋，或輸入 +TSRA、VCSH" aria-label="搜尋氣象電碼" autocapitalize="characters" autocomplete="off" spellcheck="false"><button type="button" class="acct-x" aria-label="關閉">✕</button></header><nav>${NAV.map(([id, t]) => `<button type="button" data-go="${id}">${t}</button>`).join('')}</nav><div class="wc-body"></div>`;
  document.body.append(box);
  const input = box.querySelector('input'), view = box.querySelector('.wc-body');
  const show = () => {
    const p = pages(input.value), has = NAV.map(n => n[0]).filter(id => p[id]);
    const cur = has.includes(_tab) ? _tab : has[0];   // 搜尋結果不在目前分類時，先看有結果的
    view.innerHTML = p.decoded + (p[cur] || (p.decoded ? '' : '<p class="wc-none">找不到這個電碼</p>'));
    view.scrollTop = 0;
    box.querySelectorAll('[data-go]').forEach(b => {
      const on = b.dataset.go === cur;
      b.classList.toggle('on', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      b.disabled = !has.includes(b.dataset.go);
    });
  };
  box.addEventListener('close', () => box.remove());
  box.addEventListener('pointerdown', e => { if (e.target === box) box.close(); });
  box.querySelector('.acct-x').onclick = () => box.close();
  box.querySelector('nav').onclick = e => { const b = e.target.closest('[data-go]'); if (b) { _tab = b.dataset.go; show(); } };
  input.oninput = show;
  show();
  box.showModal();
  box.querySelector('.acct-x').focus();   // 不自動跳出鍵盤
}
