const CACHE = 'sprig-standalone-v1';
const PRECACHE = [];
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const response = await fetch('./', { cache: 'reload' });
      if (!response.ok) throw new Error('App shell unavailable');
      const html = await response.clone().text();
      const urls = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)]
        .map((m) => m[1])
        .filter((url) => url.includes('/assets/'));
      const unique = [...new Set([...urls, ...PRECACHE].map((url) => new URL(url, self.location.href).href))];
      await cache.addAll(unique);
      await cache.put('./', response);
    })(),
  );
});
// No skipWaiting: an update cannot replace code beneath an unsaved editor.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached =
        (await cache.match(event.request, { ignoreVary: true })) ||
        (event.request.mode === 'navigate' && (await cache.match('./')));
      if (cached) return cached;
      return fetch(event.request);
    })(),
  );
});
