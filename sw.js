// Offline app shell + separate WASM core cache + Android "share to" target.
const SHELL_CACHE = "dv-v6";
const CORE_CACHE = "dv-core-0.12.9";
const SHARE_CACHE = "dv-share";

const SHELL = [
  "./", "index.html", "css/app.css", "js/app.js", "js/frame.js", "js/engine.js", "js/engine-webcodecs.js", "js/crop.js", "vendor/mp4-muxer/mp4-muxer.mjs",
  "vendor/ffmpeg/index.js", "vendor/ffmpeg/classes.js", "vendor/ffmpeg/const.js",
  "vendor/ffmpeg/errors.js", "vendor/ffmpeg/types.js", "vendor/ffmpeg/utils.js", "vendor/ffmpeg/worker.js",
  "vendor/core/ffmpeg-core.js",
  "assets/fonts/almarai-400-arabic.woff2", "assets/fonts/almarai-700-arabic.woff2",
  "assets/fonts/almarai-800-arabic.woff2", "assets/fonts/nastaliq-arabic.woff2",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, CORE_CACHE, SHARE_CACHE]);
    for (const k of await caches.keys()) if (!keep.has(k)) await caches.delete(k);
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
        const cache = await caches.open(SHARE_CACHE);
        // A recording (or a picture) shared from another app: no file picker needed.
        for (const kind of ["audio", "image"]) {
          const file = form.get(kind);
          if (file && typeof file !== "string") {
            await cache.put(`shared-${kind}`, new Response(file, {
              headers: { "content-type": file.type || `${kind}/*`, "x-name": encodeURIComponent(file.name || (kind === "audio" ? "تسجيل" : "صورة")) },
            }));
          }
        }
      } catch {}
      return Response.redirect(new URL("./?shared=1", self.registration.scope).href, 303);
    })());
    return;
  }

  if (e.request.method !== "GET" || url.pathname.includes("samples-dev")) return;

  // Keep the 32 MB ffmpeg wasm core in its own versioned cache so shell updates never wipe it.
  if (url.pathname.includes("/vendor/core/")) {
    e.respondWith((async () => {
      const cache = await caches.open(CORE_CACHE);
      const hit = await cache.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok && res.type === "basic") cache.put(e.request, res.clone());
      return res;
    })());
    return;
  }

  // App HTML, JS, and CSS: network first so HTML and JS never skew on deploy; fall back to cache offline.
  const isAppCode = e.request.mode === "navigate" || /\/(js|css)\//.test(url.pathname);
  if (isAppCode) {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      try {
        const res = await fetch(e.request);
        if (res.ok && res.type === "basic") {
          cache.put(e.request.mode === "navigate" ? "./" : e.request, res.clone());
        }
        return res;
      } catch {
        return cache.match(e.request.mode === "navigate" ? "./" : e.request, { ignoreSearch: true });
      }
    })());
    return;
  }

  // Static assets (fonts, icons, vendor wrappers): cache first.
  e.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    const hit = await cache.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(e.request);
    if (res.ok && res.type === "basic") cache.put(e.request, res.clone());
    return res;
  })());
});
