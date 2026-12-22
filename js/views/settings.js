import store from '../store.js';
import { nightMode, setNightMode } from '../utils.js';
import { fetchAccountStatus, updateAccountCredentials, reconnectAccount, restoreSessions } from '../services/api.js';
import { checkAccessKey, saveAccessKey, hasAccessKey } from '../services/access.js';

let unsubscribe;
const pending = new Set();
const STATUS = { idle: '尚未驗證', connecting: '連線中…', ok: '已連線', error: '連線失敗', expired: '連線已過期', passcode: '需要通行碼', offline: '離線' };
function timestamp(value) { return value ? new Date(value).toLocaleString('zh-TW', { hour12: false }) : '尚未透過設定頁更新'; }

export function mount(container) {
  if (!document.getElementById('account-settings-css')) {
    const link = document.createElement('link');
    link.id = 'account-settings-css'; link.rel = 'stylesheet';
    link.href = new URL('../../css/settings.css', import.meta.url).href;
    document.head.append(link);
  }
  container.innerHTML = `<section class="account-settings">
    <article class="account-card settings-night"><header><h2>夜間降亮</h2><button type="button" id="night-toggle" class="btn btn-ghost" aria-pressed="${nightMode()}">${nightMode() ? '已開啟' : '已關閉'}</button></header>
      <p class="field-hint">整個畫面壓暗並改用暖色文字，供夜間駕駛艙使用。上方放大鏡面板也有月亮按鈕。</p></article>
    <div class="settings-eyebrow">設定</div>
    <h1>帳號與連線</h1>
    <p class="settings-intro">管理 Kneeboard 使用的 LIDO 與 ELB 帳密。</p>
    <div class="settings-note">先在官方系統更改密碼，再在此更新 Kneeboard。這裡不會變更官方密碼。<br>新帳密驗證成功才會儲存；驗證失敗時，原設定保持不變。</div>
    <article class="account-card" id="access-card">
      <header><h2>通行碼</h2><span class="account-connection" role="status">確認中…</span></header>
      <form autocomplete="off">
        <label for="access-key">後端通行碼</label>
        <div class="account-password"><input id="access-key" type="password" autocomplete="off" autocapitalize="none" spellcheck="false" required maxlength="128"></div>
        <p class="field-hint">每台裝置輸入一次，會存在這台裝置。</p>
        <div class="account-actions"><button type="submit" class="btn btn-primary">驗證並儲存</button></div>
        <p class="account-result" role="status" aria-live="polite"></p>
      </form>
    </article>
    <p id="account-status-message" role="status"></p>
    ${['lido', 'elb'].map(service => `<article class="account-card" data-service="${service}">
      <header><h2>${service.toUpperCase()}</h2><span class="account-connection" role="status">尚未驗證</span></header>
      <p class="account-updated">正在讀取設定…</p>
      <form autocomplete="on">
        <label for="${service}-current">目前儲存的舊密碼</label>
        <div class="account-password"><input id="${service}-current" name="currentPassword" type="password" autocomplete="current-password" required maxlength="256"><button type="button" class="reveal" aria-controls="${service}-current" aria-label="顯示 ${service.toUpperCase()} 舊密碼" aria-pressed="false">顯示</button></div>
        <p class="field-hint">上次儲存在 Kneeboard 的密碼，即使已在官網失效仍可用來驗證。</p>
        <label for="${service}-username">帳號 <span>（留空沿用）</span></label>
        <input id="${service}-username" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="128" placeholder="留空沿用目前帳號">
        <label for="${service}-password">新密碼</label>
        <div class="account-password"><input id="${service}-password" name="password" type="password" autocomplete="new-password" required maxlength="256"><button type="button" class="reveal" aria-controls="${service}-password" aria-label="顯示 ${service.toUpperCase()} 新密碼" aria-pressed="false">顯示</button></div>
        <label for="${service}-confirm">確認新密碼</label>
        <input id="${service}-confirm" name="confirmPassword" type="password" autocomplete="new-password" required maxlength="256">
        <div class="account-actions"><button type="submit" class="btn btn-primary">驗證並儲存</button><button type="button" class="btn btn-ghost reconnect">重新連線</button></div>
        <p class="account-result" role="status" aria-live="polite"></p>
      </form>
    </article>`).join('')}
    <p class="settings-footer">忘記上次儲存的密碼？請聯絡維護者協助重設。<br>密碼只用於本次更新，不會儲存在瀏覽器；成功後，各裝置重新連線即可使用新設定。</p>
  </section>`;
  container.scrollTop = 0;
  container.querySelector('#night-toggle').onclick = e => {
    setNightMode(!nightMode());
    e.currentTarget.setAttribute('aria-pressed', String(nightMode()));
    e.currentTarget.textContent = nightMode() ? '已開啟' : '已關閉';
  };
  const updateStatus = () => {
    for (const card of container.querySelectorAll('.account-card[data-service]')) {
      const status = store.auth[card.dataset.service]?.status || 'idle';
      const label = card.querySelector('.account-connection');
      label.textContent = STATUS[status] || STATUS.idle;
      label.dataset.status = status;
    }
  };
  unsubscribe = store.subscribe(updateStatus);
  updateStatus();
  _mountAccess(container.querySelector('#access-card'));
  const loadStatus = () => fetchAccountStatus().then(data => {
    if (!container.querySelector('.account-settings')) return;
    for (const card of container.querySelectorAll('.account-card[data-service]')) {
      const status = data[card.dataset.service];
      card.querySelector('.account-updated').textContent = status?.configured ? `上次更新：${timestamp(status.updatedAt)}` : '尚未設定，請聯絡維護者';
    }
    const message = container.querySelector('#account-status-message');
    if (message) message.textContent = '';
  }).catch(error => {
    const message = container.querySelector('#account-status-message');
    if (message) message.textContent = error.passcode ? '請先輸入通行碼，才能讀取帳號設定。' : '暫時無法讀取設定狀態，請確認網路後再試。';
  });
  loadStatus();
  container.querySelector('#access-card').addEventListener('access-saved', () => { loadStatus(); restoreSessions(); });
  for (const card of container.querySelectorAll('.account-card[data-service]')) {
    const service = card.dataset.service;
    const form = card.querySelector('form');
    const result = card.querySelector('.account-result');
    const busy = value => {
      form.querySelectorAll('input,button').forEach(control => { control.disabled = value; });
      form.setAttribute('aria-busy', String(value));
      form.querySelector('[type=submit]').textContent = value ? '處理中…' : '驗證並儲存';
    };
    busy(pending.has(service));
    form.querySelectorAll('.reveal').forEach(button => {
      button.onclick = () => {
        const input = form.querySelector(`#${button.getAttribute('aria-controls')}`);
        const visible = input.type === 'password';
        input.type = visible ? 'text' : 'password';
        button.textContent = visible ? '隱藏' : '顯示';
        button.setAttribute('aria-pressed', String(visible));
        button.setAttribute('aria-label', `${visible ? '隱藏' : '顯示'} ${service.toUpperCase()} ${input.name === 'currentPassword' ? '舊密碼' : '新密碼'}`);
      };
    });
    const run = async (action, success) => {
      if (pending.has(service)) return;
      pending.add(service); busy(true); result.textContent = ''; result.dataset.kind = '';
      try {
        const data = await action();
        if (!card.isConnected) return;
        success(data); result.dataset.kind = 'success';
      } catch (error) {
        if (card.isConnected) { result.textContent = error.message; result.dataset.kind = 'error'; }
      } finally {
        pending.delete(service);
        // A remounted view may have been waiting for this operation too.
        document.querySelectorAll(`.account-card[data-service="${service}"] form`).forEach(current => {
          current.querySelectorAll('input,button').forEach(control => { control.disabled = false; });
          current.setAttribute('aria-busy', 'false');
          current.querySelector('[type=submit]').textContent = '驗證並儲存';
        });
      }
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (!form.reportValidity() || pending.has(service)) return;
      if (form.elements.password.value !== form.elements.confirmPassword.value) {
        result.textContent = '兩次輸入的新密碼不一致'; result.dataset.kind = 'error';
        form.elements.confirmPassword.focus(); return;
      }
      const credentials = { currentPassword: form.elements.currentPassword.value, username: form.elements.username.value, password: form.elements.password.value };
      run(() => updateAccountCredentials(service, credentials), data => {
        form.reset();
        form.querySelectorAll('.account-password input').forEach(input => { input.type = 'password'; });
        form.querySelectorAll('.reveal').forEach(button => { button.textContent = '顯示'; button.setAttribute('aria-pressed', 'false'); button.setAttribute('aria-label', `顯示 ${service.toUpperCase()} ${button.getAttribute('aria-controls').endsWith('-current') ? '舊密碼' : '新密碼'}`); });
        card.querySelector('.account-updated').textContent = `上次更新：${timestamp(data.updatedAt)}`;
        result.textContent = '已驗證並儲存，新帳密已連線成功。';
      }).finally(() => { credentials.currentPassword = ''; credentials.password = ''; credentials.username = ''; });
    };
    card.querySelector('.reconnect').onclick = () => run(() => reconnectAccount(service), () => { result.textContent = '已使用後端儲存的帳密重新連線。'; });
  }
}
function _mountAccess(card) {
  const label = card.querySelector('.account-connection'), result = card.querySelector('.account-result');
  const form = card.querySelector('form'), input = card.querySelector('input'), button = card.querySelector('button');
  const show = ({ required, ok }) => {
    label.textContent = !required ? '後端未啟用' : ok ? '已通過' : hasAccessKey() ? '通行碼已失效' : '需要輸入';
    label.dataset.status = !required ? 'idle' : ok ? 'ok' : 'error';
  };
  checkAccessKey().then(show).catch(() => { label.textContent = '無法確認'; });
  form.onsubmit = async event => {
    event.preventDefault();
    button.disabled = true; result.textContent = '';
    try {
      await saveAccessKey(input.value);
      input.value = '';
      show({ required: true, ok: true });
      result.textContent = '已儲存在這台裝置。'; result.dataset.kind = 'success';
      card.dispatchEvent(new Event('access-saved'));
    } catch (error) { result.textContent = error.message; result.dataset.kind = 'error'; }
    finally { button.disabled = false; }
  };
}
export function unmount(container) {
  unsubscribe?.(); unsubscribe = null;
  container.querySelectorAll('form').forEach(form => form.reset());
  container.querySelectorAll('input').forEach(input => { input.value = ''; });
}
