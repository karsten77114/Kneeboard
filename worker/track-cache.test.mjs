import test from 'node:test';
import assert from 'node:assert/strict';
import { trackCacheTtl } from './track-cache.js';

test('半段航跡只短暫快取，完整航跡快取 7 天', () => {
  assert.equal(trackCacheTtl(null, 10000), 600);
  assert.equal(trackCacheTtl(9000, 10000), 600);
  assert.equal(trackCacheTtl(8000, 10000), 7 * 86400);
});
