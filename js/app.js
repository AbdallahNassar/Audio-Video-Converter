import { drawFrame, ensureFonts, renderJpeg } from "./frame.js";

// Output sizes. Kept here (not imported from engine.js) so the first paint
// does not pull in ffmpeg's loader before it is needed.
const SIZES = {
  landscape: { w: 1920, h: 1080 },
  portrait: { w: 1080, h: 1920 },
};

const $ = (id) => document.getElementById(id);
const AR = new Intl.NumberFormat("ar-EG");

/* ---------- saved choices ---------- */
const prefs = {
  get(k, d) {
    try { return localStorage.getItem(`dv.${k}`) ?? d; } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem(`dv.${k}`, v); } catch {}
  },
};

// Last image lives in IndexedDB so it survives closing the app.
const idb = {
  db: null,
  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((res, rej) => {
      const r = indexedDB.open("dars-video", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("kv");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return this.db;
  },
  async get(key) {
    const db = await this.open();
    return new Promise((res) => {
      const q = db.transaction("kv").objectStore("kv").get(key);
      q.onsuccess = () => res(q.result);
      q.onerror = () => res(undefined);
    });
  },
  async set(key, val) {
    const db = await this.open();
    return new Promise((res) => {
      const t = db.transaction("kv", "readwrite");
      if (val === undefined) t.objectStore("kv").delete(key);
      else t.objectStore("kv").put(val, key);
      t.oncomplete = () => res();
      t.onerror = () => res();
    });
  },
};

/* ---------- state ---------- */
// A bad value in storage must never break the form.
const oneOf = (v, allowed, d) => (allowed.includes(v) ? v : d);
const state = {
  audio: null,          // File
  audioDuration: 0,
  imageBlob: null,      // Blob (the whole picture; the crop is applied when drawing)
  image: null,          // ImageBitmap | HTMLImageElement
  crop: null,           // {x, y, w, h} fractions of the image, or null for all of it
  textMode: oneOf(prefs.get("textMode", "both"), ["both", "title", "none"], "both"),
  shape: oneOf(prefs.get("shape", "landscape"), ["landscape", "portrait", "both"], "landscape"),
  pos: readPos(),       // text block center per shape, fractions; null = default spot
  results: [],
};
// Where the text actually landed in the last preview (after clamping).
const shownPos = { landscape: null, portrait: null };

function readPos() {
  const ok = (p) => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null);
  try {
    const p = JSON.parse(prefs.get("pos", "{}")) || {};
    return { landscape: ok(p.landscape), portrait: ok(p.portrait) };
  } catch {
    return { landscape: null, portrait: null };
  }
}
function savePos() {
  prefs.set("pos", JSON.stringify(state.pos));
}

/* ---------- theme ---------- */
function currentTheme() {
  const t = document.documentElement.dataset.theme;
  if (t) return t;
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}
function paintTheme() {
  const theme = currentTheme();
  $("themeLabel").textContent = theme === "dark" ? "نهاري" : "ليلي";
  // A manual choice wins over the system one in the browser bar too.
  if (document.documentElement.dataset.theme) {
    for (const m of document.querySelectorAll('meta[name="theme-color"]')) {
      m.content = theme === "dark" ? "#1c1612" : "#145a3a";
    }
  }
  renderPreview();
}
$("themeToggle").addEventListener("click", () => {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  prefs.set("theme", next);
  paintTheme();
});
matchMedia("(prefers-color-scheme: light)").addEventListener?.("change", () => {
  if (!document.documentElement.dataset.theme) paintTheme();
});
$("homeBtn").addEventListener("click", () => {
  // Never interrupt an active encode on an accidental title tap; use Cancel for that.
  if (running) return;
  show("formView");
});

/* ---------- helpers ---------- */
function fmtDuration(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const two = (n) => AR.format(n).padStart(2, "٠");
  return h ? `${AR.format(h)}:${two(m)}:${two(s)}` : `${AR.format(m)}:${two(s)}`;
}
function fmtSize(bytes) {
  const mb = bytes / 1048576;
  return `${AR.format(mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb))} ميجا`;
}
function audioDuration(file) {
  return new Promise((res) => {
    const a = document.createElement("audio");
    const url = URL.createObjectURL(file);
    let timer = 0;
    const done = (v) => {
      if (!timer) return;
      clearTimeout(timer);
      timer = 0;
      a.removeAttribute("src");
      URL.revokeObjectURL(url);
      res(v);
    };
    timer = setTimeout(() => done(0), 5000);
    a.preload = "metadata";
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => done(0);
    a.src = url;
  });
}
async function decodeImage(blob) {
  if ("createImageBitmap" in window) {
    try { return await createImageBitmap(blob, { imageOrientation: "from-image" }); } catch {}
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}
const release = (img) => { if (img && typeof img.close === "function") img.close(); };
// Keep stored images small: an old phone photo can be 12 MP (48 MB decoded).
async function shrinkImage(blob) {
  const img = await decodeImage(blob);
  const max = 2000;
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  if (scale === 1 && blob.size < 1.5e6) return { blob, img };
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  release(img);
  const small = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
  c.width = c.height = 0;
  return { blob: small, img: await decodeImage(small) };
}
function safeName(s) {
  return (s || "درس").replace(/[\\/:*?"<>|\n\r\t]+/g, " ").trim().slice(0, 80) || "درس";
}

/* ---------- preview ---------- */
const CANVAS = { landscape: "pvLandscape", portrait: "pvPortrait" };
const visibleShapes = () => (state.shape === "both" ? ["landscape", "portrait"] : [state.shape]);
const frameOptions = (title, name) => ({
  image: state.image,
  crop: state.crop,
  title,
  name,
  textMode: state.textMode,
  theme: currentTheme(),
});

// Match each preview canvas to its on-screen size so it is sharp but not oversized.
function sizePreview(shape) {
  const c = $(CANVAS[shape]);
  const cssW = c.parentElement.clientWidth;
  if (!cssW) return false;
  const { w, h } = SIZES[shape];
  const pw = Math.min(w, Math.round(cssW * Math.min(2, window.devicePixelRatio || 1)));
  const ph = Math.round((pw * h) / w);
  if (c.width === pw && c.height === ph) return false;
  c.width = pw;
  c.height = ph;
  return true;
}

let previewQueued = false;
function renderPreview() {
  if (previewQueued) return;
  previewQueued = true;
  requestAnimationFrame(async () => {
    await ensureFonts();
    previewQueued = false;
    $("preview").dataset.shape = state.shape;
    const textOn = state.textMode !== "none";
    $("preview").classList.toggle("can-move", textOn);
    $("moveBox").hidden = !textOn;
    $("previewNote").textContent = textOn ? "اسحب الكلام على الصورة عشان تحركه" : "ده شكل الفيديو";
    const o = frameOptions($("title").value || "عنوان الدرس هنا", $("name").value || "اسم الشيخ");
    // Only draw what is on screen; the background is cached, so typing redraws just the text.
    for (const s of visibleShapes()) {
      sizePreview(s);
      shownPos[s] = drawFrame($(CANVAS[s]), { ...o, pos: drag && drag.shape === s ? drag.pos : state.pos[s] });
    }
  });
}
if ("ResizeObserver" in window) {
  const ro = new ResizeObserver(() => renderPreview());
  for (const s of Object.keys(CANVAS)) ro.observe($(CANVAS[s]).parentElement);
} else {
  addEventListener("resize", () => renderPreview());
}

/* ---------- moving the text on the picture ---------- */
let drag = null;
for (const shape of Object.keys(CANVAS)) {
  const c = $(CANVAS[shape]);
  c.addEventListener("pointerdown", (e) => {
    if (state.textMode === "none" || !shownPos[shape]) return;
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    const rect = c.getBoundingClientRect();
    drag = { shape, id: e.pointerId, x: e.clientX, y: e.clientY, rect, from: shownPos[shape], pos: shownPos[shape] };
  });
  c.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    drag.pos = {
      x: drag.from.x + (e.clientX - drag.x) / drag.rect.width,
      y: drag.from.y + (e.clientY - drag.y) / drag.rect.height,
    };
    renderPreview();
  });
  const end = async (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const s = drag.shape;
    const moved = Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3;
    drag = null;
    if (!moved) { renderPreview(); return; }
    // Keep the clamped spot the user actually saw, not where the finger went.
    state.pos[s] = shownPos[s];
    savePos();
    renderPreview();
  };
  c.addEventListener("pointerup", end);
  c.addEventListener("pointercancel", end);
}

const STEP = 0.04;
for (const b of document.querySelectorAll(".move-btn")) {
  b.addEventListener("click", () => {
    const dx = Number(b.dataset.dx) * STEP;
    const dy = Number(b.dataset.dy) * STEP;
    for (const s of visibleShapes()) {
      const base = shownPos[s] || state.pos[s];
      if (!base) continue;
      state.pos[s] = { x: Math.min(1, Math.max(0, base.x + dx)), y: Math.min(1, Math.max(0, base.y + dy)) };
    }
    savePos();
    renderPreview();
  });
}
$("resetPos").addEventListener("click", () => {
  state.pos = { landscape: null, portrait: null };
  savePos();
  renderPreview();
});

/* ---------- form wiring ---------- */
function syncRadios() {
  for (const r of document.querySelectorAll('input[name="textMode"]')) r.checked = r.value === state.textMode;
  for (const r of document.querySelectorAll('input[name="shape"]')) r.checked = r.value === state.shape;
  $("nameField").hidden = state.textMode !== "both";
}
document.querySelectorAll('input[name="textMode"]').forEach((r) =>
  r.addEventListener("change", () => {
    state.textMode = r.value;
    prefs.set("textMode", r.value);
    syncRadios();
    renderPreview();
  }));
document.querySelectorAll('input[name="shape"]').forEach((r) =>
  r.addEventListener("change", () => {
    state.shape = r.value;
    prefs.set("shape", r.value);
    $("preview").dataset.shape = state.shape; // lay out first so the canvases get their size
    renderPreview();
  }));

$("name").value = prefs.get("name", "");
$("name").addEventListener("input", () => { prefs.set("name", $("name").value); renderPreview(); });
$("title").addEventListener("input", () => { renderPreview(); hint(""); });

$("pickAudio").addEventListener("click", () => $("audioInput").click());
$("audioInput").addEventListener("change", async () => {
  const f = $("audioInput").files && $("audioInput").files[0];
  $("audioInput").value = "";
  if (f) await setAudio(f);
});

async function setAudio(file) {
  state.audio = file;
  state.audioDuration = 0;
  $("pickAudio").classList.add("is-set");
  $("pickAudio").classList.remove("is-missing");
  $("audioAction").textContent = "تغيير";
  $("audioValue").textContent = file.name;
  hint("");
  // Suggest a title from the file name when the title is still empty.
  if (!$("title").value) {
    const base = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    if (base && !/^(rec|record|audio|voice|ptt|aud)[\s\d-]*/i.test(base) && !/^\d[\d\s]*$/.test(base)) {
      $("title").value = base;
      renderPreview();
    }
  }
  warmEngine();
  const d = await audioDuration(file);
  if (state.audio === file && d) {
    state.audioDuration = d;
    $("audioValue").textContent = `${file.name} · ${fmtDuration(d)}`;
  }
}

// The crop box starts in the video's shape, so the picture fills it with no blurred edges.
const cropRatio = () => (state.shape === "both" ? "free" : state.shape);
let cropMod = null;
async function askCrop(img, start) {
  cropMod = cropMod || (await import("./crop.js"));
  return cropMod.openCrop(img, start, start ? "free" : cropRatio());
}

$("pickImage").addEventListener("click", () => $("imageInput").click());
// Shared by the file input and by a picture shared to the app from another app.
async function adoptImage(blob) {
  const picked = await shrinkImage(blob);
  // Cancelling the crop keeps the whole new picture.
  const crop = await askCrop(picked.img, null);
  setImage(picked.blob, picked.img, crop || null);
  idb.set("lastImage", picked.blob);
  idb.set("lastCrop", crop || undefined);
}
$("imageInput").addEventListener("change", async () => {
  const f = $("imageInput").files && $("imageInput").files[0];
  $("imageInput").value = "";
  if (!f) return;
  try {
    await adoptImage(f);
  } catch {
    hint("الصورة دي مافتحتش. جرّب صورة تانية.");
  }
});
$("cropImage").addEventListener("click", async () => {
  if (!state.image) return;
  const crop = await askCrop(state.image, state.crop);
  if (crop === undefined) return; // cancelled
  state.crop = crop;
  idb.set("lastCrop", crop || undefined);
  paintThumb();
  renderPreview();
});
$("clearImage").addEventListener("click", () => {
  setImage(null, null, null);
  idb.set("lastImage", undefined);
  idb.set("lastCrop", undefined);
});

function paintThumb() {
  const c = $("imageThumb");
  const g = c.getContext("2d");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = Math.round(56 * dpr);
  c.height = Math.round(42 * dpr);
  g.clearRect(0, 0, c.width, c.height);
  const img = state.image;
  if (!img) return;
  const cr = state.crop || { x: 0, y: 0, w: 1, h: 1 };
  const sw = cr.w * img.width;
  const sh = cr.h * img.height;
  const s = Math.max(c.width / sw, c.height / sh);
  g.drawImage(img, cr.x * img.width, cr.y * img.height, sw, sh,
    (c.width - sw * s) / 2, (c.height - sh * s) / 2, sw * s, sh * s);
}

function setImage(blob, img, crop) {
  if (state.image && state.image !== img) release(state.image);
  state.imageBlob = blob;
  state.image = img;
  state.crop = img ? crop : null;
  paintThumb();
  $("imageValue").textContent = blob ? "آخر صورة اخترتها" : "من غير صورة";
  $("pickImage").textContent = blob ? "تغيير" : "اختار صورة";
  $("cropImage").hidden = !blob;
  $("clearImage").hidden = !blob;
  $("imageRow").classList.toggle("has-image", !!blob);
  renderPreview();
}

function hint(msg) {
  $("formHint").textContent = msg;
}

/* ---------- views ---------- */
function show(view) {
  for (const v of ["formView", "workView", "doneView", "errorView"]) $(v).hidden = v !== view;
  $("dock").hidden = view !== "formView";
  window.scrollTo({ top: 0 });
}

/* ---------- progress: the lattice fills with light ---------- */
const CELLS = 40;
let cells = [];
let cellsOn = 0;
let shownPct = -1;
function buildLattice() {
  const l = $("lattice");
  l.textContent = "";
  cells = Array.from({ length: CELLS }, () => document.createElement("i"));
  l.append(...cells);
  cellsOn = 0;
  shownPct = -1;
}
function setProgress(ratio) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  if (pct === shownPct) return;
  shownPct = pct;
  // touch only the cells that change
  const on = Math.round((pct / 100) * CELLS);
  for (let i = Math.min(on, cellsOn); i < Math.max(on, cellsOn); i++) cells[i].classList.toggle("on", i < on);
  cellsOn = on;
  $("lattice").setAttribute("aria-valuenow", String(pct));
  $("percent").textContent = AR.format(pct);
}

function buildSteps(shapes, firstTime) {
  const steps = [];
  if (firstTime) steps.push({ id: "download", label: "تجهيز الأداة", weight: 3 });
  steps.push({ id: "read", label: "قراءة التسجيل", weight: 0.3 });
  steps.push({ id: "audio", label: "تجهيز الصوت", weight: 4 });
  for (const s of shapes) {
    const n = s === "landscape" ? "العرضي" : "الطولي";
    steps.push({ id: `frame-${s}`, label: `رسم صورة الفيديو ${n}`, weight: 2.5 });
    steps.push({ id: `mux-${s}`, label: `تركيب الفيديو ${n}`, weight: 0.5 });
  }
  const total = steps.reduce((a, s) => a + s.weight, 0);
  const ol = $("steps");
  ol.textContent = "";
  for (const s of steps) {
    s.li = document.createElement("li");
    s.li.textContent = s.label;
    ol.append(s.li);
  }
  const done = new Map();
  let current = null;
  let queued = false;
  // ffmpeg reports progress many times a second; paint at most once per frame.
  const paint = () => {
    queued = false;
    let acc = 0;
    let reachedCurrent = false;
    for (const s of steps) {
      let v = done.get(s.id) ?? 0;
      if (s.id === current) reachedCurrent = true;
      // steps before the current one count as done (e.g. skipped audio work)
      if (!reachedCurrent && v < 1) { v = 1; done.set(s.id, 1); }
      acc += s.weight * v;
      s.li.classList.toggle("done", v >= 1);
      s.li.classList.toggle("now", s.id === current && v < 1);
    }
    setProgress(acc / total);
  };
  return (id, r) => {
    done.set(id, r);
    current = id;
    if (!queued) {
      queued = true;
      requestAnimationFrame(paint);
    }
  };
}

/* ---------- keep the screen on while working ---------- */
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && "wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen");
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && running) keepAwake(true);
});

/* ---------- make ---------- */
let engine = null;
let engineModPromise = null;
let wcAbort = null;
let running = false;
let job = 0; // bumps on every start and cancel, so a stale run cannot touch the screen

function getEngine() {
  engineModPromise = engineModPromise || import("./engine.js").then((m) => { engine = m; return m; });
  return engineModPromise;
}

// Preload/compile the WASM core in the background while the user fills out the form.
async function warmEngine({ onlyIfCached = false } = {}) {
  try {
    const mod = await getEngine();
    if (mod.isLoaded()) return;
    if (onlyIfCached && !(await mod.isWasmCached())) return;
    mod.load().catch(() => {});
  } catch {}
}

$("makeBtn").addEventListener("click", make);
async function make() {
  if (running) return;
  if (!state.audio) {
    $("pickAudio").classList.add("is-missing");
    hint("اختار تسجيل الدرس الأول.");
    $("pickAudio").focus();
    return;
  }
  const title = $("title").value.trim();
  if (!title && state.textMode !== "none") {
    hint("اكتب عنوان الدرس.");
    $("title").focus();
    return;
  }
  hint("");
  clearResults();
  running = true;
  const my = ++job;
  const shapes = visibleShapes();
  buildLattice();
  setProgress(0);
  $("workTitle").textContent = "بنعمل الفيديو…";
  $("workResults").hidden = true;
  show("workView");
  keepAwake(true);

  const cards = new Map();
  const onResult = (shape, blob) => {
    if (my !== job) return;
    const card = buildResultCard(shape, blob, shapes, title);
    cards.set(shape, card);
    // In "both" mode, let the user save/share shape 1 immediately while shape 2 encodes.
    if (shapes.length > 1 && cards.size < shapes.length) {
      $("workResults").append(card);
      $("workResults").hidden = false;
      $("workTitle").textContent = shape === "landscape"
        ? "الفيديو العرضي جاهز — بنكمّل الطولي…"
        : "الفيديو الطولي جاهز — بنكمّل العرضي…";
    }
  };

  try {
    const frames = {};
    const o = frameOptions(title, $("name").value.trim());
    for (const s of shapes) frames[s] = await renderJpeg({ ...o, pos: state.pos[s] }, SIZES[s].w, SIZES[s].h);
    if (my !== job) return;

    // Fast path: hardware WebCodecs + pure-JS mp4-muxer (zero 32 MB WASM load for M4A/AAC-LC).
    let usedWebCodecs = false;
    if (typeof VideoEncoder !== "undefined") {
      try {
        wcAbort = new AbortController();
        const wcStep = buildSteps(shapes, false);
        const { tryMakeVideosWebCodecs } = await import("./engine-webcodecs.js");
        const wcOut = await tryMakeVideosWebCodecs(
          state.audio,
          frames,
          (id, r) => { if (my === job) wcStep(id, r); },
          { onResult, signal: wcAbort.signal },
        );
        usedWebCodecs = !!wcOut;
      } catch (wcErr) {
        if (my !== job || (wcAbort && wcAbort.signal.aborted)) return;
        console.warn("[webcodecs] falling back to ffmpeg.wasm:", wcErr);
        clearResults();
        cards.clear();
      } finally {
        wcAbort = null;
      }
    }
    if (my !== job) return;

    if (!usedWebCodecs) {
      const mod = await getEngine();
      const firstTime = !mod.isLoaded();
      const step = buildSteps(shapes, firstTime);
      if (firstTime) {
        step("download", 0);
        await mod.load((r) => { if (my === job) step("download", r * 0.97); });
        if (my !== job) return;
        step("download", 1);
      }
      if (my !== job) return;
      await mod.makeVideos(
        state.audio,
        frames,
        title,
        (id, r) => { if (my === job) step(id, r); },
        { onResult },
      );
    }
    if (my !== job) return;
    setProgress(1);
    showResultCards(cards, shapes);
  } catch (err) {
    if (my === job) showError(err);
  } finally {
    if (my === job) {
      running = false;
      keepAwake(false);
    }
  }
}

$("cancelBtn").addEventListener("click", () => {
  if (!running) { show("formView"); return; }
  job++;
  if (wcAbort) { wcAbort.abort(); wcAbort = null; }
  if (engine) engine.cancel();
  running = false;
  keepAwake(false);
  clearResults();
  show("formView");
  hint("اتلغى. تقدر تبدأ تاني وقت ما تحب.");
});

function showError(err) {
  console.error(err);
  const kind = err && err.kind;
  let msg = "حصلت مشكلة وإحنا بنعمل الفيديو. اقفل الصفحة وافتحها تاني وجرّب.";
  if (kind === "not-audio") msg = "الملف ده مش تسجيل صوت، أو التسجيل بايظ. اختار ملف التسجيل تاني.";
  else if (kind === "download") msg = "محتاجين نت أول مرة بس عشان الأداة تتجهز. اتأكد إن النت شغال وجرّب تاني.";
  else if (err && /memory|OOM|allocation/i.test(String(err.message || err))) msg = "الموبايل مش مكفّي الملف ده. اقفل التطبيقات التانية واختار «عرضي» أو «طولي» بس، مش الاتنين.";
  $("errorText").textContent = msg;
  show("errorView");
}
$("retryBtn").addEventListener("click", () => show("formView"));

// Finished videos can be 100+ MB each; let them go before the next one is made.
function clearResults() {
  for (const box of [$("results"), $("workResults")]) {
    for (const v of box.querySelectorAll("video")) { v.removeAttribute("src"); v.load(); }
    box.textContent = "";
  }
  $("workResults").hidden = true;
  for (const r of state.results) URL.revokeObjectURL(r.url);
  state.results = [];
}

function buildResultCard(s, blob, shapes, title) {
  const suffix = shapes.length > 1 ? (s === "landscape" ? " - عرضي" : " - طولي") : "";
  const fileName = `${safeName(title)}${suffix}.mp4`;
  const url = URL.createObjectURL(blob);
  state.results.push({ url });

  const card = document.createElement("article");
  card.className = "result";
  const h = document.createElement("h3");
  const size = document.createElement("small");
  size.textContent = ` (${fmtSize(blob.size)})`;
  h.append(s === "landscape" ? "الفيديو العرضي" : "الفيديو الطولي", size);
  const v = document.createElement("video");
  v.src = url;
  v.controls = true;
  v.preload = "metadata";
  v.playsInline = true;
  const actions = document.createElement("div");
  actions.className = "actions";
  const save = document.createElement("a");
  save.className = "btn btn-primary";
  save.href = url;
  save.download = fileName;
  save.textContent = "حفظ على الموبايل";
  actions.append(save);
  if (typeof navigator.canShare === "function") {
    const file = new File([blob], fileName, { type: "video/mp4" });
    if (navigator.canShare({ files: [file] })) {
      const share = document.createElement("button");
      share.type = "button";
      share.className = "btn btn-quiet";
      share.textContent = "مشاركة";
      share.addEventListener("click", () => navigator.share({ files: [file], title }).catch(() => {}));
      actions.append(share);
    }
  }
  card.append(h, v, actions);
  return card;
}

function showResultCards(cards, shapes) {
  const box = $("results");
  box.textContent = "";
  for (const s of shapes) {
    const card = cards.get(s);
    if (card) box.append(card);
  }
  $("workResults").hidden = true;
  show("doneView");
}

$("newBtn").addEventListener("click", () => {
  clearResults();
  state.audio = null;
  $("title").value = "";
  $("audioValue").textContent = "اضغط واختار تسجيل الدرس";
  $("audioAction").textContent = "اختار";
  $("pickAudio").classList.remove("is-set");
  renderPreview();
  show("formView");
});

/* ---------- start ---------- */
async function init() {
  syncRadios();
  paintTheme();
  try {
    const blob = await idb.get("lastImage");
    if (blob) setImage(blob, await decodeImage(blob), (await idb.get("lastCrop")) || null);
    else setImage(null, null, null);
  } catch {
    setImage(null, null, null);
  }
  // A recording or a picture shared from another app (Android share sheet).
  if (new URLSearchParams(location.search).has("shared") && "caches" in window) {
    try {
      const cache = await caches.open("dv-share");
      const res = await cache.match("shared-audio");
      if (res) {
        const name = decodeURIComponent(res.headers.get("x-name") || "تسجيل");
        const blob = await res.blob();
        await setAudio(new File([blob], name, { type: blob.type }));
        await cache.delete("shared-audio");
      }
      const imgRes = await cache.match("shared-image");
      if (imgRes) {
        const blob = await imgRes.blob();
        await cache.delete("shared-image");
        await adoptImage(blob);
      }
    } catch {}
    history.replaceState(null, "", location.pathname);
  }
  // Offline support. Skipped on the local dev server so edits show up at once.
  const dev = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  if ("serviceWorker" in navigator && !dev) navigator.serviceWorker.register("sw.js").catch(() => {});
  // Compile already-cached WASM on idle (uses zero mobile data on first visit).
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 800));
  idle(() => warmEngine({ onlyIfCached: true }));
}
init();
