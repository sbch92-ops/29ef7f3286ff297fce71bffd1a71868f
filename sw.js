/* Momo Interior client intake — offline cache for the Home Screen app. */
const CACHE_NAME = "momo-intake-offline-v2";
const ASSET_PATHS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icon-180.png",
  "./icon-192.png",
  "./icon-512.png",
  "./vendor/jspdf.umd.min.js",
  "./media.js",
  "./robots.txt",
  "./sw.js"
];

function assetUrls() {
  return ASSET_PATHS.map((path) => new URL(path, self.registration.scope).href);
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(assetUrls());
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cached = await caches.match(event.request, { ignoreSearch: true });
    if (cached) return cached;
    try {
      const fresh = await fetch(event.request);
      return fresh;
    } catch (err) {
      if (event.request.mode === "navigate") {
        const fallback = await caches.match(new URL("./index.html", self.registration.scope).href);
        if (fallback) return fallback;
      }
      throw err;
    }
  })());
});
