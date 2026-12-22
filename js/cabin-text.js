// 「INFO TO CABIN」純文字：貼到 LINE 等比例字型也好讀，所以只用標題、換行與編號，不靠空格對齊

// ATA 章節：客艙會遇到的設備（空調、廣播／對講／娛樂、客艙裝備、廁所煙霧、客艙照明、氧氣、水／廢水、客艙系統、客艙門）
const CABIN = /^(?:21|23[34]|25(?!5)|2617|33[25]|35|38|44|52[12])/;
export const isCabinItem = m => CABIN.test(String(m.ataNum || m._melCode || '').replace(/\D/g, ''));

const tidy = s => String(s || '').replace(/\s+/g, ' ').trim();
// 實際故障寫在 comments；faultDescription 多半只是分類或位置
const fault = m => tidy(m.comments).replace(/^(?:PRE-?DEPARTURE|STAY-?OVER|TRANSIT|DAILY|PRE-?FLIGHT) CHECK FOUND\s*/i, '').replace(/\.$/, '');
const place = m => tidy(m.faultDescription).replace(/^\d{2} ?-? ?\d{0,2}\s+(?:- )?/, '').replace(/ ,/g, ',');
const code = m => (m._melCode ? `${m._refType || 'MEL'} ${m._melCode}` : '');

// elb：本航班機號的 ELB 資料；沒有或失敗時一定要講明，不可看起來像「沒有故障」
export function melBlocks(elb) {
  if (!elb || elb.loading || elb.error) return [['MEL', ['Not available - check ELB']]];
  const items = (elb.mel || []).filter(m => m._refType !== 'OTH' || isCabinItem(m)), open = elb.open || [];
  const cabin = items.filter(isCabinItem), other = items.filter(m => !isCabinItem(m));
  const lines = (list, detail) => list.flatMap((m, i) => {
    const f = fault(m), p = place(m);
    const sub = [detail && f ? p : '', code(m)].filter(Boolean).join(' | ');
    return [`${detail && i ? '\n' : ''}${i + 1}. ${f || p || '(no description)'}`, sub && `    ${sub}`];
  }).filter(Boolean);
  const out = [];
  if (open.length) out.push([`OPEN DEFECTS (${open.length})`, lines(open, true)]);
  if (cabin.length) out.push([`CABIN MEL (${cabin.length})`, lines(cabin, true)]);
  else out.push(['CABIN MEL', [elb.missingMel ? 'List incomplete - check ELB' : 'None']]);
  if (other.length) out.push([`OTHER MEL/CDL (${other.length})`, lines(other, false)]);
  const notes = [
    elb._source === 'cache' && `Offline copy${elb._fetchedAt ? ` from ${new Date(elb._fetchedAt).toISOString().slice(0, 16).replace('T', ' ')}Z` : ''} - check ELB`,
    elb.missingMel && `${elb.missingMel} item(s) failed to load - check ELB`,
    [...(elb.mel || []), ...open].some(m => m._incomplete) && 'Some item details failed to load - check ELB',
  ].filter(Boolean);
  if (notes.length) out.push(['MEL NOTE', notes]);
  return out;
}

// d：已整理好的欄位。回傳可直接貼上的文字
export function cabinText(d) {
  const blocks = [
    ['', [`${d.flight} ${d.dep} → ${d.dest}`, [d.date, d.reg].filter(Boolean).join(' '), [d.pic && `PIC ${d.pic}`, d.cic && `CIC ${d.cic}`].filter(Boolean).join('\n')]],
    ['TIME', [`STD ${d.std}`, `STA ${d.sta}`, `Flight ${d.ete} (Block ${d.block})`]],
    ['GATE', [d.depGate && `DEP ${d.depGate}`, d.arrGate && `ARR ${d.arrGate}`]],
    ['WEATHER', [d.depWx, d.destWx, `Enroute: ${d.wx}`]],
    ['OTHER INFO', [`Cruise FL${d.fl}`, d.water && `Water ${d.water}`]],
    ...d.mel,
  ];
  return blocks.map(([title, lines]) => [title, lines.filter(Boolean)]).filter(([, l]) => l.length)
    .map(([title, l]) => (title ? `[${title}]\n` : '') + l.join('\n')).join('\n\n');
}
