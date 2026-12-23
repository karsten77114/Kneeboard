const CACHE = 'kneeboard-v83'; // 升版時同步更新 js/utils.js 的 APP_VERSION
const PRECACHE = [
  './',
  './index.html',
  './css/base.css',
  './css/layout.css',
  './css/flight.css',
  // Self-hosted vendor（離線關鍵）— Leaflet + Plus Jakarta Sans
  './assets/vendor/leaflet/leaflet.js',
  './assets/vendor/leaflet/leaflet.css',
  './assets/vendor/leaflet/images/layers.png',
  './assets/vendor/leaflet/images/layers-2x.png',
  './assets/vendor/leaflet/images/marker-icon.png',
  './assets/vendor/leaflet/images/marker-icon-2x.png',
  './assets/vendor/leaflet/images/marker-shadow.png',
  './assets/fonts/plus-jakarta-sans-latin.woff2',
  './js/app.js',
  './js/store.js',
  './js/utils.js',
  './js/icons.js',
  './js/elb-format.js',
  './js/cabin-text.js',
  './js/taf.js',
  './js/rmk.js',
  './js/wx-codes.js',
  './js/runways.js',
  './js/opspecs.js',
  './js/views/wx-map.js',
  './js/notam-search.js',
  './js/hot.js',
  './js/hot-data.js',
  './js/notam-parse.js',
  './js/notam-digest.js',
  './js/notam-time.js',
  './js/services/access.js',
  './js/services/api.js',
  './js/services/storage.js',
  './js/services/cache.js',
  './js/views/home.js',
  './js/views/notice-board.js',
  './js/views/flightcrew.js',
  './js/views/fc-briefing.js',
  './js/views/fc-elb.js',
  './js/views/fc-weather.js',
  './js/views/fc-notam.js',
  './js/views/fc-gate.js',
  './js/views/roster.js',
  './js/views/pa.js',
  './js/views/taf-line.js',
  './js/views/hot.js',
  './js/views/tools.js',
  './js/views/account-card.js',
  './js/views/wx-codes-card.js',
  './assets/airports.json',
  './assets/runways.json',
  './manifest.json',
  './update.html',
];

// ── Dev mode：localhost / 127.0.0.1 完全不快取 ──────────────────
const IS_DEV = self.location.hostname === 'localhost'
            || self.location.hostname === '127.0.0.1';

self.addEventListener('install', e => {
  console.log(`[SW] Installing ${CACHE}${IS_DEV ? ' (DEV — no cache)' : ''}...`);
  if (IS_DEV) {
    self.skipWaiting();
    return;
  }
  e.waitUntil(
    // cache:'reload' 繞過 HTTP cache，避免把舊資源寫進新版 cache
    caches.open(CACHE)
      .then(c => c.addAll(PRECACHE.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

// 頁面（update.html）以 MessageChannel 查詢目前 SW 的 cache 版本
self.addEventListener('message', e => {
  if (e.data?.type === 'GET_VERSION' && e.ports?.[0]) {
    e.ports[0].postMessage({ type: 'VERSION', version: CACHE });
  }
});

self.addEventListener('activate', e => {
  console.log(`[SW] Activating ${CACHE}...`);
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k.startsWith('kneeboard-') && k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim()).then(() => {
      // 新版 SW 接管後，通知所有開啟的頁面重新整理
      return self.clients.matchAll({ type: 'window' }).then(clients => {
        clients.forEach(client => client.postMessage({ type: 'SW_UPDATED', version: CACHE }));
      });
    })
  );
});

self.addEventListener('fetch', e => {
  // Dev mode：所有請求走 network，不經 cache
  if (IS_DEV) {
    e.respondWith(fetch(e.request));
    return;
  }

  const url = new URL(e.request.url);

  // Always network-first for API calls
  if (url.hostname.endsWith('.workers.dev')) {
    e.respondWith(
      fetch(e.request).catch(() =>
        caches.match(e.request).then(r => r || new Response('{"error":"offline"}', {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'application/json' }
        }))
      )
    );
    return;
  }

  // 其他網站的資料（天氣圖清單、雷達、航機位置）不經快取，避免先看到舊的
  if (url.origin !== self.location.origin) return;

  // Stale-while-revalidate：先回傳快取（快），同時背景更新快取（保持最新）
  // 下次開啟頁面就是新版，並透過 SW_UPDATED 訊息提示使用者
  e.respondWith(
    caches.open(CACHE).then(cache =>
      cache.match(e.request).then(cached => {
        const fetchPromise = fetch(e.request).then(response => {
          if (response.ok && e.request.method === 'GET') {
            cache.put(e.request, response.clone());
          }
          return response;
        }).catch(() => cached);
        return cached || fetchPromise;
      })
    )
  );
});
