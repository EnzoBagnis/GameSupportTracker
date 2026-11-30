// Service worker — makes the app installable and usable offline.
//
//  • App shell (HTML/CSS/JS/lang/icons): precached, served cache-first.
//    The deploy workflow injects a hash of the app shell into BUILD, so every
//    deploy installs a fresh cache and the page shows "Reload" toast.
//  • data/*.json: network-first (always fresh when online), cached copy when
//    offline. NB: this cache is only a convenience — the user's *reference*
//    snapshot lives in IndexedDB (js/db.js), never here.

const BUILD = "__BUILD__";
const SHELL_CACHE = `gst-shell-${BUILD}`;
const DATA_CACHE = "gst-data";

const SHELL = [
  "./", "index.html", "manifest.webmanifest",
  "css/app.css",
  "js/app.js", "js/config.js", "js/db.js", "js/diff.js", "js/i18n.js", "js/matching.js", "js/playnite.js",
  "lang/en.json", "lang/fr.json", "lang/sv.json",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("gst-shell-") && key !== SHELL_CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "skipWaiting") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;

  if (url.pathname.includes("/data/")) {
    event.respondWith(networkFirst(req, url));
    return;
  }
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).catch(() =>
      req.mode === "navigate" ? caches.match("index.html") : Response.error()))
  );
});

async function networkFirst(req, url) {
  const cache = await caches.open(DATA_CACHE);
  const key = url.origin + url.pathname;           // drop ?t= cache-busters
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(key, res.clone());
    return res;
  } catch {
    const hit = await cache.match(key);
    return hit || Response.error();
  }
}
