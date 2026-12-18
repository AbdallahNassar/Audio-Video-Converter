// Offline app shell + Android "share to" target.
const VERSION = "dv-v1";
const SHELL = [
  "./", "index.html", "css/app.css", "js/app.js", "js/frame.js", "js/engine.js",
  "vendor/ffmpeg/index.js", "vendor/ffmpeg/classes.js", "vendor/ffmpeg/const.js",
  "vendor/ffmpeg/errors.js", "vendor/ffmpeg/types.js", "vendor/ffmpeg/utils.js", "vendor/ffmpeg/worker.js",
  "vendor/core/ffmpeg-core.js",
  "assets/fonts/almarai-400-arabic.woff2", "assets/fonts/almarai-700-arabic.woff2",
  "assets/fonts/almarai-800-arabic.woff2", "assets/fonts/nastaliq-arabic.woff2",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION && k !== "dv-share") await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;

  if (e.request.method === "POST" && url.pathname.endsWith("/share")) {
    e.respondWith((async () => {
      try {
        const form = await e.request.formData();
        const file = form.get("audio");
        if (file && typeof file !== "string") {
          const cache = await caches.open("dv-share");
          await cache.put("shared-audio", new Response(file, {
            headers: { "content-type": file.type || "audio/*", "x-name": encodeURIComponent(file.name || "تسجيل") },
          }));
        }
      } catch {}
      return Response.redirect(new URL("./?shared=1", self.registration.scope).href, 303);
    })());
    return;
  }

  if (e.request.method !== "GET" || url.pathname.includes("samples-dev")) return;
  // Pages: network first so updates arrive; fall back to cache offline.
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put("./", copy));
      return res;
    }).catch(() => caches.match("./")));
    return;
  }
  // Everything else: cache first; the big ffmpeg wasm is cached the first time it is used.
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(e.request);
    if (res.ok && res.type === "basic") cache.put(e.request, res.clone());
    return res;
  })());
});
