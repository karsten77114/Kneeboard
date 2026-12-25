import test from 'node:test';
import assert from 'node:assert/strict';

test('輸入中不重畫，離開欄位後補畫；取消後不再重畫', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.window ??= { addEventListener() {}, dispatchEvent() {} };
  globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
  const doc = {};
  globalThis.document = { activeElement: null, addEventListener: (k, f) => { doc[k] = f; }, removeEventListener: k => { delete doc[k]; }, getElementById: () => null };
  const { liveRender } = await import('../js/utils.js');
  const subs = new Set(), on = {}, store = { subscribe: f => { subs.add(f); return () => subs.delete(f); } };
  const box = { addEventListener: (k, f) => { on[k] = f; }, removeEventListener: k => { delete on[k]; } };
  let n = 0;
  const emit = () => subs.forEach(f => f()), off = liveRender(store, box, () => n++, 'x');
  emit(); assert.equal(n, 1);
  document.activeElement = { id: 'x' };
  emit(); emit(); assert.equal(n, 1);
  document.activeElement = null; on.focusout(); assert.equal(n, 1);
  t.mock.timers.tick(300); assert.equal(n, 2);
  on.focusout(); t.mock.timers.tick(300); assert.equal(n, 2);      // 沒有新資料就不重畫
  on.focusout(); emit(); assert.equal(n, 2);                       // 剛離開欄位：等點擊送達
  t.mock.timers.tick(300); assert.equal(n, 3);
  on.pointerdown(); emit(); t.mock.timers.tick(5000); assert.equal(n, 3);   // 按住多久都不重畫
  doc.pointerup(); t.mock.timers.tick(300); assert.equal(n, 4);
  off(); emit(); assert.equal(n, 4); assert.deepEqual([on, doc], [{}, {}]);
});
