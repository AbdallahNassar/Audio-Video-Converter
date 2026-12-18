import { drawFrame, ensureFonts, renderJpeg } from "./frame.js";
import { SIZES } from "./engine.js";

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
const state = {
  audio: null,          // File
  audioDuration: 0,
  imageBlob: null,      // Blob
  image: null,          // ImageBitmap | HTMLImageElement
  textMode: prefs.get("textMode", "both"),
  shape: prefs.get("shape", "landscape"),
  results: [],
};

/* ---------- theme ---------- */
function currentTheme() {
  const t = document.documentElement.dataset.theme;
  if (t) return t;
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}
function paintThemeLabel() {
  $("themeLabel").textContent = currentTheme() === "dark" ? "نهاري" : "ليلي";
  const meta = document.querySelector('meta[name="theme-color"]:not([media])') || (() => {
    const m = document.createElement("meta");
    m.name = "theme-color";
    document.head.append(m);
    return m;
  })();
  meta.content = currentTheme() === "dark" ? "#1c1612" : "#145a3a";
}
$("themeToggle").addEventListener("click", () => {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  prefs.set("theme", next);
  paintThemeLabel();
});
paintThemeLabel();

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
    const done = (v) => { URL.revokeObjectURL(url); res(v); };
    a.preload = "metadata";
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => done(0);
    setTimeout(() => done(0), 5000);
    a.src = url;
  });
}
async function decodeImage(blob) {
  if ("createImageBitmap" in window) {
    try { return await createImageBitmap(blob, { imageOrientation: "from-image" }); } catch {}
  }
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = rej;
    img.src = URL.createObjectURL(blob);
  });
}
// Keep stored images small: an old phone photo can be 12 MP.
async function shrinkImage(blob) {
  const img = await decodeImage(blob);
  const max = 2000;
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  if (scale === 1 && blob.size < 1.5e6) return { blob, img };
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  const small = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
  return { blob: small, img: await decodeImage(small) };
}
function safeName(s) {
  return (s || "درس").replace(/[\\/:*?"<>|\n\r\t]+/g, " ").trim().slice(0, 80) || "درس";
}

/* ---------- preview ---------- */
let previewQueued = false;
function renderPreview() {
  if (previewQueued) return;
  previewQueued = true;
  requestAnimationFrame(async () => {
    previewQueued = false;
    await ensureFonts();
    $("preview").dataset.shape = state.shape;
    const o = {
      image: state.image,
      title: $("title").value || "عنوان الدرس هنا",
      name: $("name").value || "اسم الشيخ",
      textMode: state.textMode,
    };
    drawFrame($("pvLandscape"), o);
    drawFrame($("pvPortrait"), o);
  });
}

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
  const d = await audioDuration(file);
  if (state.audio === file && d) {
    state.audioDuration = d;
    $("audioValue").textContent = `${file.name} · ${fmtDuration(d)}`;
  }
}

$("pickImage").addEventListener("click", () => $("imageInput").click());
$("imageInput").addEventListener("change", async () => {
  const f = $("imageInput").files && $("imageInput").files[0];
  $("imageInput").value = "";
  if (!f) return;
  try {
    const { blob, img } = await shrinkImage(f);
    await setImage(blob, img);
    idb.set("lastImage", blob);
  } catch {
    hint("الصورة دي مافتحتش. جرّب صورة تانية.");
  }
});
$("clearImage").addEventListener("click", () => {
  setImage(null, null);
  idb.set("lastImage", undefined);
});

let thumbURL = null;
async function setImage(blob, img) {
  state.imageBlob = blob;
  state.image = img;
  if (thumbURL) URL.revokeObjectURL(thumbURL);
  thumbURL = blob ? URL.createObjectURL(blob) : null;
  $("imageThumb").style.backgroundImage = thumbURL ? `url("${thumbURL}")` : "";
  $("imageValue").textContent = blob ? "آخر صورة اخترتها" : "من غير صورة";
  $("pickImage").textContent = blob ? "تغيير" : "اختار صورة";
  $("clearImage").hidden = !blob;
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
function buildLattice() {
  const l = $("lattice");
  l.innerHTML = "";
  for (let i = 0; i < CELLS; i++) l.append(document.createElement("i"));
}
function setProgress(ratio) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  const on = Math.round((pct / 100) * CELLS);
  [...$("lattice").children].forEach((c, i) => c.classList.toggle("on", i < on));
  $("lattice").setAttribute("aria-valuenow", String(pct));
  $("percent").textContent = AR.format(pct);
}

function buildSteps(shapes, firstTime) {
  const steps = [];
  if (firstTime) steps.push({ id: "download", label: "تجهيز الأداة (أول مرة بس)", weight: 3 });
  steps.push({ id: "read", label: "قراءة التسجيل", weight: 0.3 });
  steps.push({ id: "audio", label: "تجهيز الصوت", weight: 3 });
  for (const s of shapes) {
    const n = s === "landscape" ? "العرضي" : "الطولي";
    steps.push({ id: `frame-${s}`, label: `رسم صورة الفيديو ${n}`, weight: 3 });
    steps.push({ id: `mux-${s}`, label: `تركيب الفيديو ${n}`, weight: 1 });
  }
  const total = steps.reduce((a, s) => a + s.weight, 0);
  const ol = $("steps");
  ol.innerHTML = "";
  for (const s of steps) {
    const li = document.createElement("li");
    li.textContent = s.label;
    li.dataset.id = s.id;
    ol.append(li);
  }
  const done = new Map();
  return (id, r) => {
    done.set(id, r);
    let acc = 0;
    let reachedCurrent = false;
    for (const s of steps) {
      const v = done.get(s.id) ?? 0;
      acc += s.weight * v;
      const li = ol.querySelector(`[data-id="${s.id}"]`);
      li.classList.toggle("done", v >= 1);
      li.classList.toggle("now", s.id === id && v < 1);
      if (s.id === id) reachedCurrent = true;
      // steps before the current one count as done (e.g. skipped audio work)
      if (!reachedCurrent && v < 1) { li.classList.add("done"); acc += s.weight * (1 - v); done.set(s.id, 1); }
    }
    setProgress(acc / total);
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

/* ---------- make ---------- */
let engine = null;
let running = false;
let cancelled = false;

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
  running = true;
  cancelled = false;
  const shapes = state.shape === "both" ? ["landscape", "portrait"] : [state.shape];
  buildLattice();
  setProgress(0);
  $("workTitle").textContent = "بنعمل الفيديو…";
  show("workView");
  keepAwake(true);

  try {
    engine = engine || (await import("./engine.js"));
    const firstTime = !engine.isLoaded();
    const step = buildSteps(shapes, firstTime);
    if (firstTime) {
      step("download", 0);
      await engine.load((r) => step("download", r * 0.97));
      step("download", 1);
    }
    const frames = {};
    const o = { image: state.image, title, name: $("name").value.trim(), textMode: state.textMode };
    for (const s of shapes) frames[s] = await renderJpeg(o, SIZES[s].w, SIZES[s].h);
    const out = await engine.makeVideos(state.audio, frames, title, (id, r) => step(id, r));
    setProgress(1);
    showResults(out, shapes, title);
  } catch (err) {
    if (!cancelled) showError(err);
  } finally {
    running = false;
    keepAwake(false);
  }
}

$("cancelBtn").addEventListener("click", () => {
  if (!running || !engine) { show("formView"); return; }
  cancelled = true;
  engine.cancel();
  running = false;
  keepAwake(false);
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

function showResults(out, shapes, title) {
  for (const r of state.results) URL.revokeObjectURL(r.url);
  state.results = [];
  const box = $("results");
  box.innerHTML = "";
  for (const s of shapes) {
    const blob = out[s];
    if (!blob) continue;
    const suffix = shapes.length > 1 ? (s === "landscape" ? " - عرضي" : " - طولي") : "";
    const fileName = `${safeName(title)}${suffix}.mp4`;
    const url = URL.createObjectURL(blob);
    state.results.push({ url });
    const file = new File([blob], fileName, { type: "video/mp4" });

    const card = document.createElement("article");
    card.className = "result";
    const h = document.createElement("h3");
    h.innerHTML = `${s === "landscape" ? "الفيديو العرضي" : "الفيديو الطولي"} <small>(${fmtSize(blob.size)})</small>`;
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
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      const share = document.createElement("button");
      share.type = "button";
      share.className = "btn btn-quiet";
      share.textContent = "مشاركة";
      share.addEventListener("click", () => navigator.share({ files: [file], title }).catch(() => {}));
      actions.append(share);
    }
    card.append(h, v, actions);
    box.append(card);
  }
  show("doneView");
}

$("newBtn").addEventListener("click", () => {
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
  try {
    const blob = await idb.get("lastImage");
    if (blob) await setImage(blob, await decodeImage(blob));
    else setImage(null, null);
  } catch {
    setImage(null, null);
  }
  renderPreview();
  // A recording shared from WhatsApp or the recorder app (Android share sheet).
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
    } catch {}
    history.replaceState(null, "", location.pathname);
  }
  // Offline support. Skipped on the local dev server so edits show up at once.
  const dev = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  if ("serviceWorker" in navigator && !dev) navigator.serviceWorker.register("sw.js").catch(() => {});
}
init();
