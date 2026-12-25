import store from '../store.js';
import { elbWarningHtml, liveRender, normalizeReg } from '../utils.js';
import { esc, defectText, defectBadge, defectListHtml, expireChip, phaseText } from '../elb-format.js';
import { preloadElbForFlight } from '../services/api.js';

export function mount(container) {
  _render(container);
  container._unsub = liveRender(store, container, _render, 'elb-reg');
}

export function unmount(container) {
  if (container._unsub) container._unsub();
}

function _render(container) {
  // 登入由 preloadElbForFlight 自動處理；登入不了時仍要能看離線快取，所以這裡不擋
  // Preserve user-typed reg across store re-renders（換航班時改用新機號）
  const storeReg = store.flight?.reg || store.briefing?.aircraft?.registration || store.briefing?.ofp?.reg || '';
  const flightChanged = container._elbStoreReg !== storeReg;
  container._elbStoreReg = storeReg;
  const savedInputVal = flightChanged ? null : (document.getElementById('elb-reg')?.value?.trim() || null);
  const reg = savedInputVal || storeReg;

  container.innerHTML = `
    <div class="view-content">

      <div class="section-title">飛機查詢</div>
      <div class="card">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input class="input input-upper" id="elb-reg" placeholder="機號 B-XXXXX" style="width:150px"
                 value="${esc(reg)}" maxlength="8">
          <button class="btn btn-primary btn-sm" id="btn-elb-query">查詢 MEL</button>
        </div>
      </div>

      <div id="elb-loading" style="display:none;align-items:center;gap:10px;padding:20px 0;color:var(--text2);font-size:13px">
        <div class="spinner" style="width:20px;height:20px;border-width:2px"></div>
        <span id="elb-loading-msg">查詢中…</span>
      </div>

      <div id="elb-err-msg" class="err-msg hidden" style="margin-top:12px"></div>

      <div id="elb-result" class="hidden">

        <!-- 飛機資訊 -->
        <div class="card" style="margin-top:0">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
            <div>
              <div style="font-size:22px;font-weight:800;color:var(--blue)" id="elb-ac-reg">—</div>
              <div style="font-size:12px;color:var(--text2);margin-top:2px" id="elb-ac-type">—</div>
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">
              <div id="elb-mel-badge" class="elb-badge">—</div>
              <div id="elb-inflight" class="hidden" style="font-size:12px;padding:3px 8px;border-radius:12px;background:rgba(34,197,94,.2);color:var(--green);font-weight:700"></div>
            </div>
          </div>

          <div id="elb-warnings"></div>
          <div class="section-title" style="margin-top:4px">MEL／CDL 暫緩故障</div>
          <div id="elb-mel-list">
            <div style="color:var(--text3);font-size:13px;padding:12px 0;text-align:center">載入中…</div>
          </div>
        </div>

        <!-- Notices to Crew -->
        <div class="card">
          <div class="section-title" style="margin-top:0">Notices to Crew</div>
          <div id="elb-ntc-list">
            <div style="color:var(--text3);font-size:13px;padding:8px 0;text-align:center">載入中…</div>
          </div>
        </div>

        <!-- 最近飛行記錄 -->
        <div class="card">
          <div class="section-title" style="margin-top:0">最近飛行記錄</div>
          <div id="elb-history">
            <div style="color:var(--text3);font-size:13px;padding:8px 0;text-align:center">載入中…</div>
          </div>
        </div>

      </div>

    </div>`;

  // If store already has data for this reg, render immediately
  const cached = store.elbData;
  // 使用者正在輸入機號時，畫面保留上一筆結果（結果卡有標示機號），不拿半截機號去查
  if (cached && (savedInputVal || cached.reg === normalizeReg(reg))) {
    if (cached.loading) {
      _setLoading(true, `載入 ${cached.reg} 中…`);
    } else if (cached.error) {
      _showErr(`查詢失敗：${cached.error}`);
    } else {
      _renderData(cached);
    }
  } else if (reg && !savedInputVal) {
    // 延後到事件綁定完成後：查詢會同步 emit 並重繪，否則按鈕會重複綁定
    queueMicrotask(() => _query(normalizeReg(reg)));
  }

  document.getElementById('btn-elb-query')?.addEventListener('click', () => {
    const input = document.getElementById('elb-reg'), r = normalizeReg(input?.value);
    if (r) { input.blur(); _query(r); }   // 離開欄位，結果才會重畫出來
  });

  document.getElementById('elb-reg')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const r = normalizeReg(e.target.value); e.target.blur(); _query(r); }
  });
}

// ── Query ──────────────────────────────────────────────────────────

async function _query(reg) {
  reg = normalizeReg(reg);
  const regInput = document.getElementById('elb-reg');
  if (regInput) regInput.value = reg;

  _setLoading(true, `查詢 ${reg}…`);
  _showResult(false);
  _showErr('');

  // 結果與錯誤都寫進 store.elbData，由 subscribe → _render 顯示
  await preloadElbForFlight(reg);
}

function _renderData(d) {
  _setLoading(false);
  _showResult(true);
  document.getElementById('elb-ac-reg').textContent  = d.reg;
  document.getElementById('elb-ac-type').textContent = `${d.fleetType || 'STARLUX'} · STARLUX`;
  // 飛行中是即時狀態，快取資料不顯示
  const phase = d._source === 'cache' ? '' : phaseText(d.current), pEl = document.getElementById('elb-inflight');
  pEl.classList.toggle('hidden', !phase);
  pEl.textContent = phase;
  document.getElementById('elb-warnings').innerHTML = elbWarningHtml(d);
  const b = defectBadge(d), badge = document.getElementById('elb-mel-badge');
  badge.className = `elb-badge elb-badge-${b.level}`;
  badge.textContent = b.text;
  document.getElementById('elb-mel-list').innerHTML = defectListHtml(d);
  _renderNTC(d.ntc || [], d.missingNtc);
  _renderFlights(d.flights || [], d.missingFlights);
}

// ── Render ─────────────────────────────────────────────────────────

function _renderNTC(ntcs, missing = 0) {
  const el = document.getElementById('elb-ntc-list');
  if (!el) return;
  if (!ntcs.length) {
    el.innerHTML = '<div style="color:var(--text3);font-size:13px;padding:8px 0;text-align:center">' + (missing ? '⚠ 讀取失敗，請重新查詢' : '無 Notices to Crew') + '</div>';
    return;
  }
  el.innerHTML = ntcs.map(n => `
      <div class="elb-row">
        <div class="elb-chips" style="justify-content:space-between;margin:0 0 4px"><span class="elb-code">${esc(n._title)}${n._updated ? `<small>　${esc(n._updated)} 更新</small>` : ''}</span>${expireChip(n, 3, 14)}</div>
        <div class="elb-main" style="font-size:13px;white-space:pre-wrap">${esc(n._text) || '（ELB 未填寫內容）'}</div>
      </div>`).join('');
}

function _renderFlights(flights, missing = 0) {
  const el = document.getElementById('elb-history');
  if (!el) return;
  if (!flights.length) {
    el.innerHTML = '<div style="color:var(--text3);font-size:13px;padding:8px 0;text-align:center">' + (missing ? '⚠ 飛行記錄讀取失敗，請重新查詢' : '無飛行記錄') + '</div>';
    return;
  }
  el.innerHTML = (missing ? `<div class="elb-more">⚠ 有 ${missing} 個航段讀取失敗，清單不完整</div>` : '') + flights.map(f => {
    const off = f.oooiOff?.actual || f.oooiOut?.actual || f.actualDepartureTime;
    const logs = (f._defects || []).map(d => {
      const { main, sub } = defectText(d), name = d.recordName || '';
      return `<div class="elb-log elb-log-${esc(name.slice(0, 2))}"><b>${esc(name)}</b>${d.maintLogState === 'DEFERRED' ? '<span class="elb-chip elb-warn">已暫緩</span> ' : ''}${esc(main)}
        ${sub ? `<div class="elb-sub">${esc(sub)}</div>` : ''}${d._actionDesc ? `<div class="elb-act">▶ ${esc(d._actionDesc)}</div>` : ''}${d._actionMissing ? '<div class="elb-act">⚠ 維修處置讀取失敗</div>' : ''}</div>`;
    }).join('');
    const notes = [f._routine && `另有 ${f._routine} 項排定維修工作`, f._missing && `⚠ 有 ${f._missing} 筆記錄讀取失敗`].filter(Boolean).join('；');
    return `
      <div style="display:flex;gap:10px;padding:9px 0;border-bottom:1px solid var(--border)">
        <div style="font-size:13px;font-weight:700;color:var(--gold-lt);width:56px;flex-shrink:0">${esc(f.flightNum || '—')}</div>
        <div style="flex:1;min-width:0">
          <div style="font-size:14px;color:var(--text);display:flex;align-items:center;gap:6px">${esc(f.originStationCode || '???')} → ${esc(f.destinationStationCode || '???')} ${f._autoland ? '<span class="elb-chip" style="color:var(--blue)">AUTOLAND</span>' : ''}</div>
          <div style="font-size:12px;color:var(--text2)">${off ? esc(_fmtDate(off)) : '無起飛記錄（可能未飛或重開航段）'}</div>
          ${logs}${notes ? `<div class="elb-more">${notes}</div>` : ''}
        </div>
      </div>`;
  }).join('');
}

function _setLoading(on, msg = '') {
  const el  = document.getElementById('elb-loading');
  const txt = document.getElementById('elb-loading-msg');
  if (!el) return;
  el.style.display = on ? 'flex' : 'none';
  if (txt && msg) txt.textContent = msg;
}

function _showResult(on) {
  document.getElementById('elb-result')?.classList.toggle('hidden', !on);
}

function _showErr(msg) {
  const el = document.getElementById('elb-err-msg');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('hidden', !msg);
}

function _fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth()+1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}Z`;
}
