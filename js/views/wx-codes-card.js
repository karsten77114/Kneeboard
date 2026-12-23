// 氣象電碼速查：從任何天氣子頁跳出，關閉後留在原頁
import { searchCodes } from '../wx-codes.js';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const card = (id, title, en, html) => `<section class="wc-card" data-sec="${id}"><h3>${title}<small>${en}</small></h3>${html}</section>`;
const NAV = [['wx', '天氣現象'], ['terms', '名詞定義'], ['cat', '飛行分類'], ['sym', '圖例符號']];

const wxTable = groups => `<div class="wc-table">${groups.map(([name, rows]) => `<div><h4>${name}</h4>${rows.map(([c, zh, en]) => `<div class="wc-row"><b>${c === '-' ? '−' : c}</b><span>${zh}<small>${en}</small></span></div>`).join('')}</div>`).join('')}</div>`;
const termTable = groups => groups.map(([name, rows]) => `<h4>${name}</h4>${rows.map(([c, t, note]) => `<div class="wc-term"><b>${c}</b><p>${t}${note ? `<small>${note}</small>` : ''}</p></div>`).join('')}`).join('');
const catTable = rows => `<div class="wc-cat wc-cat-h"><span></span><span>雲幕</span><span>能見度</span></div>${rows.map(([c, ceil, sm, m]) => `<div class="wc-cat"><span><b class="c-${c}">${c}</b></span><span>${ceil}</span><span>${sm}<small>${m}</small></span></div>`).join('')}
  <p class="wc-note">雲幕與能見度取較差者。雲幕是最低的 BKN、OVC 或 VV，FEW、SCT 不算。這是美國的分類，不是 ICAO 標準，也不是公司 minima。</p>`;
const symTable = groups => groups.map(([name, rows]) => `<h4>${name}</h4><div class="wc-syms">${rows.map(([zh, en, svg, note]) => `<div><svg viewBox="0 0 64 40" aria-hidden="true">${svg}</svg><span>${zh}<small>${en}</small>${note ? `<small class="wc-hint">${note}</small>` : ''}</span></div>`).join('')}</div>`).join('');

function body(q) {
  const r = searchCodes(q);
  return (r.decoded ? `<div class="wc-decoded"><b>${esc(q.trim().toUpperCase())}</b>${r.decoded}</div>` : '')
    + (r.wx.length ? card('wx', '天氣現象', '依強度、特徵、現象的順序組合', wxTable(r.wx)) : '')
    + (r.terms.length ? card('terms', '名詞定義', 'METAR／TAF／SIGWX', termTable(r.terms)) : '')
    + (r.categories.length ? card('cat', '飛行分類', 'Flight category', catTable(r.categories)) : '')
    + (r.symbols.length ? card('sym', '圖例符號', 'SIGWX，依 ICAO Annex 3 重繪', symTable(r.symbols)) : '')
    || '<p class="wc-none">找不到這個電碼</p>';
}

export function openWxCodes() {
  document.querySelector('dialog.wc')?.remove();
  const box = document.createElement('dialog');
  box.className = 'wc wc-codes';
  box.setAttribute('aria-label', '氣象電碼速查');
  box.innerHTML = `<header><input class="input" type="search" placeholder="搜尋，或輸入 +TSRA、VCSH" aria-label="搜尋氣象電碼" autocapitalize="characters" autocomplete="off" spellcheck="false"><button type="button" class="acct-x" aria-label="關閉">✕</button></header><nav>${NAV.map(([id, t]) => `<button type="button" data-go="${id}">${t}</button>`).join('')}</nav><div class="wc-body">${body('')}</div>`;
  document.body.append(box);
  const input = box.querySelector('input'), view = box.querySelector('.wc-body');
  const secs = () => [...view.querySelectorAll('[data-sec]')];
  const mark = () => {
    const list = secs(), top = view.getBoundingClientRect().top + 60;
    const end = view.scrollTop + view.clientHeight >= view.scrollHeight - 2;
    const cur = end && view.scrollTop > 0 ? list.at(-1) : list.filter(s => s.getBoundingClientRect().top <= top).at(-1) || list[0];
    box.querySelectorAll('[data-go]').forEach(b => {
      b.classList.toggle('on', b.dataset.go === cur?.dataset.sec);
      b.disabled = !list.some(s => s.dataset.sec === b.dataset.go);
    });
  };
  box.addEventListener('close', () => box.remove());
  box.addEventListener('pointerdown', e => { if (e.target === box) box.close(); });
  box.querySelector('.acct-x').onclick = () => box.close();
  box.querySelector('nav').onclick = e => {
    const sec = secs().find(s => s.dataset.sec === e.target.dataset.go);
    if (sec) view.scrollTop += sec.getBoundingClientRect().top - view.getBoundingClientRect().top - 12;
  };
  view.onscroll = mark;
  input.oninput = () => { view.innerHTML = body(input.value); view.scrollTop = 0; mark(); };
  box.showModal();
  mark();
  box.querySelector('.acct-x').focus();   // 不自動跳出鍵盤
}
