// Offline app shell. Exchange data never passes through here.
const CACHE = "filings-desk-v1";
const SHELL = [
  "./", "index.html", "css/app.css", "icon.svg", "manifest.webmanifest",
  "js/app.js", "js/db.js", "js/util.js", "js/sources.js", "js/classify.js", "js/extract.js",
];
const CDN = /^https:\/\/cdn\.jsdelivr\.net\//;

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    // network first (so updates show), cache fallback (offline)
    e.respondWith(
      fetch(req).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return r; })
        .catch(() => caches.match(req).then((r) => r || caches.match("index.html")))
    );
  } else if (CDN.test(req.url)) {
    // pdf.js / tesseract libraries: cache first
    e.respondWith(caches.match(req).then((r) => r || fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res; })));
  }
});
