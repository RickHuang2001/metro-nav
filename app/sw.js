// Stale-while-revalidate cache so that stations opened before entering the
// metro (no signal underground) stay available offline.
const CACHE = 'metronav-v2';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return;
  const isData = u.pathname.includes('/data/');
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(e.request);
    const fresh = fetch(e.request).then((r) => {
      if (r && r.ok) cache.put(e.request, r.clone());
      return r;
    }).catch(() => null);
    if (isData) {            // station packages: cache first, refresh in background
      if (hit) { e.waitUntil(fresh); return hit; }
      return (await fresh) || new Response('offline', { status: 503 });
    }
    // app shell: network first (so updates show up), cache as fallback
    const r = await Promise.race([fresh, new Promise((res) => setTimeout(() => res(null), 10000))]);
    return r || hit || new Response('offline', { status: 503 });
  })());
});
