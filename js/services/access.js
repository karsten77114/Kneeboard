// 後端通行碼：存在本機，隨每次後端請求以標頭送出
import storage from './storage.js';

export const WORKER = 'https://jx-briefing.karsten77114.workers.dev';
const KEY = 'access_key';

export const hasAccessKey = () => !!storage.get(KEY);

function passcodeError() {
  const e = new Error('需要通行碼');
  e.passcode = true;
  globalThis.window?.dispatchEvent?.(new Event('kb-passcode'));   // app.js 會跳出輸入卡
  return e;
}

export async function workerFetch(url, init = {}) {
  const key = storage.get(KEY);
  const resp = await fetch(url, key ? { ...init, headers: { ...init.headers, 'X-App-Key': key } } : init);
  if (resp.status === 401) {
    const data = await resp.clone().json().catch(() => null);
    if (data?.error === 'passcode_required') throw passcodeError();
  }
  return resp;
}

// 查詢後端是否需要通行碼、以及指定（或已存）的通行碼是否正確
export async function checkAccessKey(candidate = storage.get(KEY)) {
  let data;
  try {
    const resp = await fetch(`${WORKER}/api/access`, {
      cache: 'no-store', signal: AbortSignal.timeout(15000), headers: candidate ? { 'X-App-Key': candidate } : {},
    });
    data = resp.ok ? await resp.json() : null;
  } catch { /* 下方統一處理 */ }
  if (typeof data?.required !== 'boolean') throw new Error('暫時無法確認通行碼，請確認網路後再試');
  return data;
}

// 驗證正確才儲存
export async function saveAccessKey(value) {
  const key = String(value || '').trim();
  // 標頭只能放可見 ASCII，其他字元瀏覽器會直接拒送
  if (!/^[\x21-\x7e]+$/.test(key)) throw new Error('通行碼只能是英文、數字或符號，不可含空格');
  const { required, ok } = await checkAccessKey(key);
  if (!required) throw new Error('後端尚未啟用通行碼，目前不需要輸入');
  if (!ok) throw new Error('通行碼不正確');
  storage.set(KEY, key);
}
