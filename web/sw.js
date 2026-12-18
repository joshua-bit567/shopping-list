// Keeps the app itself available with no signal. Data never goes through here:
// requests to Supabase are left alone. Bump VERSION when releasing a new version.
const VERSION = 'v10';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'config.js', 'catalog.js', 'manifest.webmanifest',
  'vendor/supabase-2.120.1.js', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/lime.svg', 'icons/jar-spice.svg', 'icons/jar-herb.svg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Network first (so updates arrive), falling back to the saved copy after 3 seconds or when offline.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const network = fetch(req).then((res) => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    });
    const timeout = new Promise((resolve) => setTimeout(resolve, 3000));
    const first = await Promise.race([network.catch(() => null), timeout]);
    if (first) return first;
    const cached = await cache.match(req, { ignoreSearch: true });
    return cached || network;
  })());
});
