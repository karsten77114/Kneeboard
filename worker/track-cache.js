/** FR24 航跡快取秒數：實際到達滿 30 分鐘才視為完整 */
export function trackCacheTtl(realArrival, nowSec) {
  return realArrival && nowSec - realArrival > 1800 ? 7 * 86400 : 600;
}
