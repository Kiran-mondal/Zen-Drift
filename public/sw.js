/* A tiny service worker: it keeps the shell so a second visit opens without waiting
   for the network, and it never caches the API - a save must always be live. */
const SHELL = 'zendrift-shell-v1';
const SHELL_FILES = ['/', '/index.html', '/shared/style.css', '/main.js', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // never serve a stale save, a stale model or a stale asset slice
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/models/') ||
      url.pathname.startsWith('/vendor/') || event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then((hit) => hit || fetch(event.request).catch(() => hit)),
  );
});
