// 帳密與通行碼：平常不佔版面，需要時才跳出的小卡
import store from '../store.js';
import { updateAccountCredentials, reconnectAccount } from '../services/api.js';
import { saveAccessKey } from '../services/access.js';
import { showToast } from '../utils.js';

export const SERVICE_NAME = { lido: 'LIDO', elb: 'ELB' };

function open(html) {
  document.querySelector('dialog.acct')?.remove();
  const box = document.createElement('dialog');
  box.className = 'acct';
  box.innerHTML = `<form>${html}<p class="acct-msg" role="alert"></p></form>`;
  document.body.append(box);
  box.addEventListener('close', () => box.remove());   // 關閉即移除，輸入過的密碼不留在頁面上
  // 按到卡片外面就關閉；處理中不關，避免看不到結果
  box.addEventListener('pointerdown', e => { if (e.target === box && !box.dataset.busy) box.close(); });
  box.addEventListener('cancel', e => { if (box.dataset.busy) e.preventDefault(); });
  box.querySelector('.acct-x').onclick = () => { if (!box.dataset.busy) box.close(); };
  box.showModal();
  return box;
}

async function run(box, action, done) {
  if (box.dataset.busy) return;
  const msg = box.querySelector('.acct-msg');
  const controls = [...box.querySelectorAll('input,button')];
  box.dataset.busy = '1'; msg.textContent = '';
  controls.forEach(c => { c.disabled = true; });
  try {
    await action();
    box.close();
    done();
  } catch (e) { msg.textContent = e.message; }
  finally {
    delete box.dataset.busy;
    controls.forEach(c => { c.disabled = false; });
  }
}

const head = title => `<header><h2>${title}</h2><button type="button" class="acct-x" aria-label="關閉">✕</button></header>`;
const field = (name, label, type, auto) => `<input class="input" name="${name}" type="${type}" placeholder="${label}" aria-label="${label}" autocomplete="${auto}" autocapitalize="none" spellcheck="false" maxlength="128" required>`;

export function openPasscode() {
  const box = open(`${head('通行碼')}${field('key', '通行碼', 'password', 'off')}
    <div class="acct-btns"><button class="btn btn-primary">確定</button></div>`);
  box.querySelector('form').onsubmit = e => {
    e.preventDefault();
    // 重新載入，讓公告、航班、連線一次全部重試
    run(box, () => saveAccessKey(e.target.elements.key.value), () => location.reload());
  };
}

export function openAccount(service) {
  if (store.auth[service]?.status === 'passcode') return openPasscode();
  const name = SERVICE_NAME[service];
  const box = open(`${head(name)}
    ${field('currentPassword', '舊密碼', 'password', 'current-password')}
    ${field('password', '新密碼', 'password', 'new-password')}
    <div class="acct-btns"><button type="button" class="btn btn-ghost" data-act="reconnect">重新連線</button><button class="btn btn-primary">儲存</button></div>`);
  box.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const f = e.target.elements;
    run(box, () => updateAccountCredentials(service, { currentPassword: f.currentPassword.value, username: '', password: f.password.value }),
      () => showToast(`${name} 已更新`));
  };
  box.querySelector('[data-act=reconnect]').onclick = () => run(box, () => reconnectAccount(service), () => showToast(`${name} 已重新連線`));
}
