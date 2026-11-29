// Offline support. The whole app is saved on the phone the first time it is
// opened, so it starts with no signal. When there is signal the newest copy
// of each file is fetched; when there is not (or it is slow) the saved copy
// is used. The list of files comes from version.json, the same list the app
// itself uses when it updates.

const CACHE = 'seeley-trail-tracker';
const OPTIONAL = [];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const { files } = await (await fetch('version.json', { cache: 'no-store' })).json();
    const cache = await caches.open(CACHE);
    await cache.addAll(files.map((f) => new Request(f, { cache: 'reload' })));
    await Promise.all(OPTIONAL.map((url) => cache.add(url).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

// The alarm shown when the app is pushed off the screen during a recording (see leaveAlarm in js/app.js): a tap brings
// the app back to the front.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (open.length) await open[0].focus();
    else await self.clients.openWindow('./');
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // The update check must see what is really published, never a saved copy.
  if (url.pathname.endsWith('/version.json')) return;
  // The cloud database is never answered from a saved copy.
  if (url.pathname.includes('/api/')) return;
  url.search = '';
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(url.href);
    const fresh = fetch(req).then((res) => {
      if (res.ok) cache.put(url.href, res.clone());
      return res;
    });
    if (!saved) return fresh;
    const giveUp = new Promise((resolve) => setTimeout(() => resolve(saved), 2500));
    return Promise.race([fresh.catch(() => saved), giveUp]);
  })());
});
