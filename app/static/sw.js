// 폰에 설치된 앱용. 늘 인터넷의 최신 것을 먼저 쓰고, 연결이 안 될 때만 저장해 둔 것을 보여준다.
const BOX = 'dart-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(clients.claim()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith((async () => {
    const box = await caches.open(BOX), font = u.pathname.endsWith('.woff2');
    const saved = await box.match(e.request, { ignoreSearch: true });
    if (font && saved) return saved;
    try {
      const r = await fetch(e.request.url, { cache: 'no-cache' });
      if (r.ok) await box.put(e.request, r.clone());
      return r;
    } catch (err) {
      if (saved) return saved;
      throw err;
    }
  })());
});
