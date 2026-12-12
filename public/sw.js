/* A small service worker: it keeps the shell so a second visit opens without waiting
   for the network, and it never caches the API - a save must always be live.

   The shell is network-first. It used to be cache-first, which meant a new build sat
   behind the old one until the cache happened to change - a fix could ship and never
   reach the player who reported the bug. */
const SHELL = 'zendrift-shell-v2';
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
    fetch(event.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(SHELL).then((c) => c.put(event.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(event.request)),
  );
});
