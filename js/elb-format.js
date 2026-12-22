// ELB 故障的顯示內容：Briefing 與 ELB 頁共用，避免兩邊寫得不一樣
export const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tidy = s => String(s || '').replace(/[ \t]+/g, ' ').trim();

// comments 是實際填寫的故障；faultDescription 只是故障樹的分類，可能與實際不同，兩者都要看得到
export function defectText(m) {
  const real = tidy(m.comments), cls = tidy(m.faultDescription || m.defectDescription);
  const generic = /^ITEM NOT FOUND IN FAULT TREE$/i.test(cls);
  return { main: real || (generic ? '（ELB 未填寫內容）' : cls) || '（無描述）', sub: real && !generic && cls.toUpperCase() !== real.toUpperCase() ? cls : '' };
}

const mmdd = at => new Date(at).toISOString().slice(5, 10).replace('-', '/');
export const expireText = (days, at) => (days < 0 ? '已過期' : days === 0 ? '今天到期' : `到期 ${days} 天`) + (Number.isFinite(at) ? `（${mmdd(at)}）` : '');

const chip = (cls, text) => `<span class="elb-chip elb-${cls}">${esc(text)}</span>`;
export function expireChip(x, urgent = 7, warn = 30) {
  const date = x._expireDays != null ? chip(x._expireDays <= urgent ? 'urgent' : x._expireDays <= warn ? 'warn' : 'ok', expireText(x._expireDays, x._expireAt)) : '';
  // 次數／時數限制是核准總額度，不是剩餘量
  return date + (x._expireLimit ? chip('warn', `限 ${x._expireLimit} 內${x._limitFrom ? `（${x._limitFrom} 起算）` : ''}`) : '');
}

export function defectRow(m) {
  const { main, sub } = defectText(m), type = m._refType || '';
  const head = m._melCode ? `${type} ${m._melCode}` : type === 'OTH' ? `OTH ${m._refDoc || ''}` : '';
  return `<div class="elb-row">
    ${head ? `<div class="elb-code">${esc(head)}</div>` : ''}
    <div class="elb-main">${esc(main)}</div>
    ${sub ? `<div class="elb-sub">${esc(sub)}</div>` : ''}
    <div class="elb-chips">${m.deferralRefNum ? `<span class="elb-ref">REF ${esc(m.deferralRefNum)}</span>` : ''}${m._category ? chip(`cat-${/^[ABCD]$/.test(m._category) ? m._category : 'D'}`, `Cat ${m._category}`) : ''}${expireChip(m)}${m._restricted ? chip('warn', '有使用限制，請查 ELB') : ''}</div>
  </div>`;
}

const byExpiry = list => [...list].sort((a, b) => (a._expireDays ?? Infinity) - (b._expireDays ?? Infinity));
// 未處理故障 → MEL／CDL → OTH
export function defectListHtml(elb) {
  const mel = elb.mel || [], open = elb.open || [], main = mel.filter(m => m._refType !== 'OTH'), oth = mel.filter(m => m._refType === 'OTH');
  const group = (title, list, cls = '') => (list.length ? `<div class="elb-group ${cls}">${title}</div>${byExpiry(list).map(defectRow).join('')}` : '');
  if (!mel.length && !open.length) return elb.missingMel ? '' : '<div class="elb-none">✓ 無暫緩故障</div>';
  return group('未處理故障（尚未暫緩或結案）', open, 'elb-open') + byExpiry(main).map(defectRow).join('') + group('OTH：非 MEL 的暫緩工作', oth);
}

// 「1 未處理 · 2 MEL · 1 CDL」；level：ok／warn
export function defectBadge(elb) {
  const mel = elb.mel || [], n = t => mel.filter(m => (m._refType || 'MEL') === t).length;
  const parts = [(elb.open || []).length && `${elb.open.length} 未處理`, ...['MEL', 'CDL', 'OTH'].map(t => n(t) && `${n(t)} ${t}`)].filter(Boolean);
  if (elb.missingMel) parts.push('不完整');
  return { text: parts.join(' · ') || '0 MEL', level: elb.missingMel || elb.open?.length || n('MEL') || n('CDL') ? 'warn' : 'ok' };
}

const z = iso => ` ${new Date(iso).toISOString().slice(11, 16)}Z`;
// 飛機目前狀態；cur 為 null 代表沒有進行中的航班
export function phaseText(cur) {
  if (!cur) return '';
  if (cur.phase === 'unknown') return '目前航班讀取失敗';
  const leg = `${cur.flightNum} ${cur.dep}→${cur.dest}`.trim();
  return { air: `飛行中 ${leg} · OFF${cur.at ? z(cur.at) : ''}`, out: `已推出 ${leg} · OUT${cur.at ? z(cur.at) : ''}`, on: `已落地 ${leg} · ON${cur.at ? z(cur.at) : ''}`, in: `已到達 ${leg} · IN${cur.at ? z(cur.at) : ''}`, open: `地面 · ${leg} 尚未推出` }[cur.phase];
}
