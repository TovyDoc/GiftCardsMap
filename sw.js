// Service worker: own files network-first (always fresh), cached copy when offline.
const CACHE = "giftcards-v5";
const APP_FILES = [
  "./", "index.html", "app.js", "style.css", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css",
  "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js",
];

self.addEventListener("install", (e) => {
  // cache: "reload" bypasses the browser HTTP cache, so a new version never stores old files
  e.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(APP_FILES.map((u) => new Request(u, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.hostname.endsWith("tile.openstreetmap.org")) return;
  if (url.origin !== location.origin) {
    // Leaflet from unpkg: versioned URL, cache-first is safe
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
    return;
  }
  // "no-cache" revalidates with the server, so a new version shows on the next open
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((r) => {
    if (r.ok) {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
