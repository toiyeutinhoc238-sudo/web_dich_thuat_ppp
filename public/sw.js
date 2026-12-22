/**
 * PPP Translate PWA Service Worker (Safe, Non-Blocking Asset Cache + Clean Updates)
 * Only caches immutable vendor/asset files; HTML/JS/CSS & API always bypass straight to the network
 * so Render redeploys never serve mismatched modules or hang on stale fetches.
 */

const CACHE_VERSION = 'ppp-translate-v2026-12-22-r2';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Only cache immutable vendor libraries (KaTeX/MathJax) & static brand assets — NEVER intercept HTML, JS, CSS, or /api/!
  if (url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_VERSION).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
  }
});
