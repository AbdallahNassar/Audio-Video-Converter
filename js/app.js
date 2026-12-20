import { drawFrame, ensureFonts, renderJpeg } from "./frame.js";

// Output sizes. Kept here (not imported from engine.js) so the first paint
// does not pull in ffmpeg's loader before it is needed.
const SIZES = {
  landscape: { w: 1920, h: 1080 },
  portrait: { w: 1080, h: 1920 },
};

const AUDIO_EXT = /\.(m4a|mp3|ogg|opus|amr|wav|aac|wma|flac|webm|mp4|mpeg|mpga|oga|3gp)$/i;
const M4A_EXT = /\.(m4a|mp4)$/i;
const STAGE_LABELS = {
  read: "قراءة التسجيل",
  audio: "تجهيز الصوت",
  "frame-landscape": "رسم العرضي",
  "frame-portrait": "رسم الطولي",
  "mux-landscape": "تركيب العرضي",
  "mux-portrait": "تركيب الطولي",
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
  audios: [],           // [{ file: File, title: string }]
  audio: null,          // File (first selected file, kept in sync with audios[0])
  audioDuration: 0,
  imageBlob: null,      // Blob (the whole picture; the crop is applied when drawing)
  image: null,          // ImageBitmap | HTMLImageElement
  crop: null,           // {x, y, w, h} fractions of the image, or null for all of it
  textMode: oneOf(prefs.get("textMode", "both"), ["both", "title", "none"], "both"),
  shape: oneOf(prefs.get("shape", "landscape"), ["landscape", "portrait", "both"], "landscape"),
  pos: readPos(),       // text block center per shape, fractions; null = default spot
  results: [],          // [{ url, fileName }]
};
// Where the text actually landed in the last preview (after clamping).
const shownPos = { landscape: null, portrait: null };

const POS_KEY = "posV2";
function readPos() {
  const ok = (p) => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null);
  try {
    const p = JSON.parse(prefs.get(POS_KEY, "{}")) || {};
    return { landscape: ok(p.landscape), portrait: ok(p.portrait) };
  } catch {
    return { landscape: null, portrait: null };
  }
}
function savePos() {
  prefs.set(POS_KEY, JSON.stringify(state.pos));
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
function isAudioFile(file) {
  if (!file || !file.name) return false;
  if (file.name.startsWith(".")) return false;
  if (file.type && file.type.startsWith("audio/")) return true;
  return AUDIO_EXT.test(file.name);
}
function titleFromFile(file) {
  return file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "درس";
}
function sortFilesNaturally(files) {
  return [...files].sort((a, b) => a.name.localeCompare(b.name, "ar", { numeric: true, sensitivity: "base" }));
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
function errorMessage(err) {
  const kind = err && err.kind;
  if (kind === "not-audio") return "الملف ده مش تسجيل صوت، أو التسجيل بايظ.";
  if (kind === "download") return "محتاجين نت أول مرة بس عشان الأداة تتجهز.";
  if (err && /memory|OOM|allocation/i.test(String(err.message || err))) {
    return "الموبايل مش مكفّي الملف ده. اقفل التطبيقات التانية وجرّب.";
  }
  return "حصلت مشكلة وإحنا بنعمل الفيديو.";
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
    const sampleTitle = state.audios.length > 1
      ? state.audios[0].title
      : ($("title").value || "عنوان الدرس هنا");
    const o = frameOptions(sampleTitle, $("name").value || "اسم الشيخ");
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
const DRAG_THRESHOLD = 8;
const CENTER_SNAP = 0.03;
const snapCenterX = (x) => (Math.abs(x - 0.5) < CENTER_SNAP ? 0.5 : x);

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
      x: snapCenterX(drag.from.x + (e.clientX - drag.x) / drag.rect.width),
      y: drag.from.y + (e.clientY - drag.y) / drag.rect.height,
    };
    renderPreview();
  });
  const end = async (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const s = drag.shape;
    const moved = Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > DRAG_THRESHOLD;
    const finalPos = drag.pos;
    drag = null;
    if (!moved) { renderPreview(); return; }
    // Keep the clamped spot the user actually saw, snapping near-center drags to exact 0.5.
    const landed = shownPos[s] || finalPos;
    state.pos[s] = landed ? { x: snapCenterX(landed.x), y: landed.y } : null;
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

$("pickAudio").addEventListener("click", () => {
  $("audioInput").value = "";
  $("audioInput").click();
});
$("audioInput").addEventListener("change", async () => {
  const files = $("audioInput").files ? [...$("audioInput").files] : [];
  if (files.length) await setAudios(files);
});
$("pickFolder").addEventListener("click", () => {
  $("folderInput").value = "";
  $("folderInput").click();
});
$("folderInput").addEventListener("change", async () => {
  const files = $("folderInput").files ? [...$("folderInput").files] : [];
  if (files.length) await setAudios(files, { fromFolder: true });
});
$("clearAudios").addEventListener("click", () => {
  state.audios = [];
  state.audio = null;
  state.audioDuration = 0;
  renderAudioState();
});

async function setAudios(files, { fromFolder = false } = {}) {
  const valid = files.filter(isAudioFile);
  if (!valid.length) {
    hint(fromFolder ? "المجلد ده مافيهوش ملفات صوت." : "اختار ملف صوت واحد أو أكتر.");
    return;
  }
  const ordered = valid.length > 1 ? sortFilesNaturally(valid) : valid;
  state.audios = ordered.map((file) => ({ file, title: titleFromFile(file), shape: null }));
  state.audio = state.audios[0].file;
  state.audioDuration = 0;
  hint("");
  await renderAudioState();
  warmEngine();
}

async function renderAudioState() {
  const count = state.audios.length;
  state.audio = count ? state.audios[0].file : null;
  $("pickAudio").classList.toggle("is-set", count > 0);
  $("pickAudio").classList.remove("is-missing");
  $("audioAction").textContent = count > 0 ? "تغيير" : "اختار";
  $("clearAudios").hidden = count <= 1;

  if (count === 0) {
    $("audioValue").textContent = "اضغط واختار تسجيل أو أكتر";
    $("batchBox").hidden = true;
    $("batchList").textContent = "";
    $("titleField").hidden = false;
    $("makeBtnLabel").textContent = "اعمل الفيديو";
    renderPreview();
    return;
  }

  if (count === 1) {
    const file = state.audios[0].file;
    $("audioValue").textContent = file.name;
    $("batchBox").hidden = true;
    $("batchList").textContent = "";
    $("titleField").hidden = false;
    $("makeBtnLabel").textContent = "اعمل الفيديو";
    if (!$("title").value) {
      const base = titleFromFile(file);
      if (base && base !== "درس" && !/^(rec|record|audio|voice|ptt|aud)[\s\d-]*/i.test(base) && !/^\d[\d\s]*$/.test(base)) {
        $("title").value = base;
      }
    }
    renderPreview();
    const d = await audioDuration(file);
    if (state.audios.length === 1 && state.audios[0].file === file && d) {
      state.audioDuration = d;
      $("audioValue").textContent = `${file.name} · ${fmtDuration(d)}`;
    }
    return;
  }

  // Multi-file / folder batch mode
  $("audioValue").textContent = `${AR.format(count)} تسجيلات جاهزة للتحويل`;
  $("batchCount").textContent = `التسجيلات المختارة (${AR.format(count)})`;
  $("batchBox").hidden = false;
  $("titleField").hidden = true;
  $("makeBtnLabel").textContent = `اعمل ${AR.format(count)} فيديوهات`;

  const SHAPE_NAMES = { landscape: "عرضي", portrait: "طولي", both: "الاتنين" };
  const PENCIL_SVG = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
  const CHECK_SVG = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>';
  const SHAPE_SVG = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="12" height="10" rx="2"/><rect x="14" y="9" width="7" height="11" rx="1.5"/></svg>';

  const list = $("batchList");
  list.textContent = "";
  let openPanel = null;
  let openBtn = null;

  state.audios.forEach((entry, idx) => {
    const li = document.createElement("li");
    li.className = "batch-item";

    const row = document.createElement("div");
    row.className = "batch-row";

    const num = document.createElement("span");
    num.className = "batch-idx";
    num.textContent = AR.format(idx + 1);

    const name = document.createElement("span");
    name.className = "batch-name";
    name.textContent = entry.title;
    name.title = entry.file.name;

    const tag = document.createElement("span");
    tag.className = "batch-shape-tag";
    tag.hidden = !entry.shape;
    tag.textContent = entry.shape ? SHAPE_NAMES[entry.shape] : "";

    const actions = document.createElement("div");
    actions.className = "batch-actions";

    // Inline pencil edit button
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "batch-icon-btn";
    editBtn.setAttribute("aria-label", `تعديل اسم ${entry.title}`);
    editBtn.innerHTML = PENCIL_SVG;
    let editing = false;
    editBtn.addEventListener("click", () => {
      if (editing) return;
      editing = true;
      editBtn.innerHTML = CHECK_SVG;
      editBtn.classList.add("is-active");
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "batch-input";
      inp.value = entry.title;
      inp.enterKeyHint = "done";
      inp.setAttribute("aria-label", "اسم الفيديو الناتج");
      name.replaceWith(inp);
      inp.focus();
      inp.select();
      const commit = () => {
        if (!editing) return;
        editing = false;
        const val = inp.value.trim();
        if (val) entry.title = val;
        name.textContent = entry.title;
        editBtn.setAttribute("aria-label", `تعديل اسم ${entry.title}`);
        editBtn.innerHTML = PENCIL_SVG;
        editBtn.classList.remove("is-active");
        inp.replaceWith(name);
        if (idx === 0) renderPreview();
      };
      inp.addEventListener("blur", commit);
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); commit(); }
        else if (e.key === "Escape") { inp.value = entry.title; commit(); }
      });
    });

    // Per-item shape override toggle button + collapsible drawer
    const shapeBtn = document.createElement("button");
    shapeBtn.type = "button";
    shapeBtn.className = "batch-icon-btn" + (entry.shape ? " is-active" : "");
    shapeBtn.setAttribute("aria-label", `شكل فيديو ${entry.title}`);
    shapeBtn.setAttribute("aria-expanded", "false");
    shapeBtn.innerHTML = SHAPE_SVG;

    const panel = document.createElement("div");
    panel.className = "batch-shape-panel";
    panel.hidden = true;
    const seg = document.createElement("div");
    seg.className = "batch-seg";
    const opts = [
      { v: null, label: "الأساسي" },
      { v: "landscape", label: "عرضي" },
      { v: "portrait", label: "طولي" },
      { v: "both", label: "الاتنين" },
    ];
    const segBtns = opts.map((o) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = o.label;
      b.classList.toggle("is-on", entry.shape === o.v);
      b.addEventListener("click", () => {
        entry.shape = o.v;
        for (const sb of segBtns) sb.classList.toggle("is-on", sb === b);
        tag.hidden = !entry.shape;
        tag.textContent = entry.shape ? SHAPE_NAMES[entry.shape] : "";
        shapeBtn.classList.toggle("is-active", !panel.hidden || !!entry.shape);
      });
      return b;
    });
    seg.append(...segBtns);
    panel.append(seg);

    shapeBtn.addEventListener("click", () => {
      const willOpen = panel.hidden;
      if (openPanel && openPanel !== panel) {
        openPanel.hidden = true;
        if (openBtn) {
          openBtn.setAttribute("aria-expanded", "false");
          const prevIdx = Number(openBtn.dataset.idx);
          openBtn.classList.toggle("is-active", !!(state.audios[prevIdx] && state.audios[prevIdx].shape));
        }
      }
      panel.hidden = !willOpen;
      shapeBtn.setAttribute("aria-expanded", String(willOpen));
      shapeBtn.classList.toggle("is-active", willOpen || !!entry.shape);
      openPanel = willOpen ? panel : null;
      openBtn = willOpen ? shapeBtn : null;
    });
    shapeBtn.dataset.idx = String(idx);

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "batch-rm";
    rm.setAttribute("aria-label", `شيل ${entry.title}`);
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      state.audios.splice(idx, 1);
      renderAudioState();
    });

    actions.append(editBtn, shapeBtn, rm);
    row.append(num, name, tag, actions);
    li.append(row, panel);
    list.append(li);
  });
  renderPreview();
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

const PREFIX_STEPS = new Set(["download", "read", "audio"]);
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
      // Auto-complete only sequential prefix steps (download/read/audio) so parallel
      // landscape + portrait shapes never prematurely mark each other done.
      if (!reachedCurrent && PREFIX_STEPS.has(s.id) && v < 1) {
        v = 1;
        done.set(s.id, 1);
      }
      acc += s.weight * v;
      s.li.classList.toggle("done", v >= 1);
      s.li.classList.toggle("now", v < 1 && (s.id === current || v > 0));
    }
    setProgress(acc / total);
  };
  return (id, r) => {
    done.set(id, Math.max(done.get(id) ?? 0, r));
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
let wcModPromise = null;
const activeAborts = new Set();
let running = false;
let job = 0; // bumps on every start and cancel, so a stale run cannot touch the screen

function setRunning(v) {
  running = v;
  $("homeBtn").disabled = v;
}

function getEngine() {
  engineModPromise = engineModPromise || import("./engine.js").then((m) => { engine = m; return m; });
  return engineModPromise;
}
function getWebCodecs() {
  wcModPromise = wcModPromise || import("./engine-webcodecs.js");
  return wcModPromise;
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
  if (!state.audios.length) {
    $("pickAudio").classList.add("is-missing");
    hint("اختار تسجيل الدرس الأول.");
    $("pickAudio").focus();
    return;
  }
  const isBatch = state.audios.length > 1;
  const title = $("title").value.trim();
  if (!isBatch && !title && state.textMode !== "none") {
    hint("اكتب عنوان الدرس.");
    $("title").focus();
    return;
  }
  hint("");
  clearResults();
  setRunning(true);
  const my = ++job;
  const shapes = visibleShapes();
  buildLattice();
  setProgress(0);
  $("workResults").hidden = true;
  $("saveAllBtn").hidden = true;
  show("workView");
  keepAwake(true);

  try {
    if (isBatch) {
      await runBatch(my, shapes);
    } else {
      await runSingle(my, shapes, title);
    }
  } catch (err) {
    if (my === job) showError(err);
  } finally {
    if (my === job) {
      setRunning(false);
      keepAwake(false);
    }
  }
}

async function runSingle(my, shapes, title) {
  $("workTitle").textContent = "بنعمل الفيديو…";
  $("batchStatus").hidden = true;
  $("batchQueue").hidden = true;
  $("steps").hidden = false;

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

  const frames = {};
  const o = frameOptions(title, $("name").value.trim());
  for (const s of shapes) frames[s] = await renderJpeg({ ...o, pos: state.pos[s] }, SIZES[s].w, SIZES[s].h);
  if (my !== job) return;

  // Fast path: hardware WebCodecs + pure-JS mp4-muxer (zero 32 MB WASM load for M4A/AAC-LC).
  let usedWebCodecs = false;
  if (typeof VideoEncoder !== "undefined") {
    const ac = new AbortController();
    activeAborts.add(ac);
    try {
      const wcStep = buildSteps(shapes, false);
      const { tryMakeVideosWebCodecs } = await getWebCodecs();
      const wcOut = await tryMakeVideosWebCodecs(
        state.audios[0].file,
        frames,
        (id, r) => { if (my === job) wcStep(id, r); },
        { onResult, signal: ac.signal },
      );
      usedWebCodecs = !!wcOut;
    } catch (wcErr) {
      if (my !== job || ac.signal.aborted) return;
      console.warn("[webcodecs] falling back to ffmpeg.wasm:", wcErr);
      clearResults();
      cards.clear();
    } finally {
      activeAborts.delete(ac);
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
      state.audios[0].file,
      frames,
      title,
      (id, r) => { if (my === job) step(id, r); },
      { onResult },
    );
  }
  if (my !== job) return;
  setProgress(1);
  $("doneTitle").textContent = shapes.length > 1 ? "الفيديوهين جاهزين" : "الفيديو جاهز";
  showResultCards(cards, shapes);
}

/* ---------- batch conversion with parallelism & live queue ---------- */
function calcItemProgress(stageMap, shapes) {
  const weights = { read: 0.05, audio: 0.45 };
  const frameW = 0.4 / shapes.length;
  const muxW = 0.1 / shapes.length;
  for (const s of shapes) {
    weights[`frame-${s}`] = frameW;
    weights[`mux-${s}`] = muxW;
  }
  let acc = 0;
  for (const [k, w] of Object.entries(weights)) acc += (stageMap.get(k) ?? 0) * w;
  return Math.min(1, acc);
}

function buildQueueCard(item) {
  const li = document.createElement("li");
  li.className = "q-item is-queued";

  const head = document.createElement("div");
  head.className = "q-head";
  const titleEl = document.createElement("span");
  titleEl.className = "q-title";
  titleEl.textContent = item.title;
  const badge = document.createElement("span");
  badge.className = "q-badge";
  badge.textContent = "في الدور";
  head.append(titleEl, badge);

  const meta = document.createElement("div");
  meta.className = "q-meta";
  meta.hidden = true;
  const stageEl = document.createElement("span");
  const pctEl = document.createElement("span");
  meta.append(stageEl, pctEl);

  const bar = document.createElement("div");
  bar.className = "q-bar";
  bar.hidden = true;
  const fill = document.createElement("div");
  fill.className = "q-fill";
  bar.append(fill);

  const actions = document.createElement("div");
  actions.className = "q-actions";
  actions.hidden = true;

  const errEl = document.createElement("p");
  errEl.className = "q-err";
  errEl.hidden = true;

  li.append(head, meta, bar, actions, errEl);
  item.el = { li, badge, meta, stageEl, pctEl, bar, fill, actions, errEl };
  return li;
}

function appendQuickSaveButtons(item, shape, blob, shapes) {
  const suffix = shapes.length > 1 ? (shape === "landscape" ? " - عرضي" : " - طولي") : "";
  const fileName = `${safeName(item.title)}${suffix}.mp4`;
  const url = URL.createObjectURL(blob);
  const rec = { shape, blob, fileName, url };
  item.outputs.push(rec);
  state.results.push({ url, fileName });

  const save = document.createElement("a");
  save.className = "btn btn-primary";
  save.href = url;
  save.download = fileName;
  save.textContent = shapes.length > 1
    ? (shape === "landscape" ? `حفظ العرضي (${fmtSize(blob.size)})` : `حفظ الطولي (${fmtSize(blob.size)})`)
    : `حفظ (${fmtSize(blob.size)})`;
  item.el.actions.append(save);

  if (typeof navigator.canShare === "function") {
    const file = new File([blob], fileName, { type: "video/mp4" });
    if (navigator.canShare({ files: [file] })) {
      const share = document.createElement("button");
      share.type = "button";
      share.className = "btn btn-quiet";
      share.textContent = "مشاركة";
      share.addEventListener("click", () => navigator.share({ files: [file], title: item.title }).catch(() => {}));
      item.el.actions.append(share);
    }
  }
  item.el.actions.hidden = false;
}

async function runBatch(my, shapes) {
  const total = state.audios.length;
  $("workTitle").textContent = `بنعمل ${AR.format(total)} فيديوهات…`;
  $("steps").hidden = true;
  $("batchStatus").hidden = false;
  $("batchQueue").hidden = false;
  $("batchQueue").textContent = "";

  const items = state.audios.map((entry, idx) => {
    const itemShapes = entry.shape
      ? (entry.shape === "both" ? ["landscape", "portrait"] : [entry.shape])
      : shapes;
    const item = {
      idx,
      file: entry.file,
      title: entry.title,
      shapes: itemShapes,
      status: "queued",
      progress: 0,
      stage: "",
      stages: new Map(),
      outputs: [],
      error: "",
      el: null,
    };
    $("batchQueue").append(buildQueueCard(item));
    return item;
  });

  // Paint overall progress + status at most once per animation frame.
  let uiQueued = false;
  const paintBatch = () => {
    uiQueued = false;
    if (my !== job) return;
    let sum = 0;
    let doneCount = 0;
    let activeCount = 0;
    for (const it of items) {
      sum += it.progress;
      if (it.status === "done") doneCount++;
      else if (it.status === "working") activeCount++;
    }
    setProgress(sum / items.length);
    const statusEl = $("batchStatus");
    statusEl.textContent = "";
    if (activeCount) {
      const l1 = document.createElement("span");
      l1.textContent = `شغّال دلوقتي على ${AR.format(activeCount)} من ${AR.format(total)}`;
      statusEl.append(l1);
    }
    const l2 = document.createElement("span");
    l2.textContent = `خلص ${AR.format(doneCount)} من ${AR.format(total)}`;
    statusEl.append(l2);
  };
  const schedulePaint = () => {
    if (!uiQueued) {
      uiQueued = true;
      requestAnimationFrame(paintBatch);
    }
  };
  paintBatch();

  // Share rendered JPEG frames by shape across the whole batch when there is no text on the image.
  const speakerName = $("name").value.trim();
  const sharedFrameCache = {};
  const getSharedFrames = async (itemShapes) => {
    const out = {};
    const o = frameOptions("", "");
    for (const sh of itemShapes) {
      if (!sharedFrameCache[sh]) {
        sharedFrameCache[sh] = await renderJpeg({ ...o, pos: state.pos[sh] }, SIZES[sh].w, SIZES[sh].h);
      }
      out[sh] = sharedFrameCache[sh];
    }
    return out;
  };

  const hasWebCodecs = typeof VideoEncoder !== "undefined";
  const allM4a = items.every((it) => M4A_EXT.test(it.file.name));
  let mod = null;
  if (!hasWebCodecs || !allM4a) {
    mod = await getEngine();
    if (!mod.isLoaded()) {
      $("batchStatus").textContent = "بنجهّز الأداة أول مرة…";
      await mod.load((r) => {
        if (my === job) setProgress(r * 0.08);
      });
      if (my !== job) return;
    }
  }

  // Parallelism: up to 3 concurrent hardware WebCodecs jobs for M4A, or 2 WASM workers on >= 6 GB RAM.
  const concurrency = hasWebCodecs && allM4a
    ? Math.min(3, items.length)
    : (mod && mod.canRunParallelWorkers() ? Math.min(2, items.length) : 1);

  let nextIdx = 0;
  const workerLoop = async () => {
    while (my === job) {
      const i = nextIdx++;
      if (i >= items.length) return;
      const item = items[i];
      item.status = "working";
      item.el.li.className = "q-item is-working";
      item.el.badge.textContent = "شغّال";
      item.el.meta.hidden = false;
      item.el.bar.hidden = false;
      item.el.stageEl.textContent = "بنجهّز الصورة…";
      item.el.pctEl.textContent = "٠٪";
      schedulePaint();

      try {
        let frames;
        if (state.textMode === "none") {
          frames = await getSharedFrames(item.shapes);
        } else {
          frames = {};
          const o = frameOptions(item.title, speakerName);
          for (const sh of item.shapes) {
            frames[sh] = await renderJpeg({ ...o, pos: state.pos[sh] }, SIZES[sh].w, SIZES[sh].h);
          }
        }
        if (my !== job) return;

        const onStage = (stageId, r) => {
          if (my !== job) return;
          if (stageId === "audio" || stageId.startsWith("frame-") || stageId.startsWith("mux-")) {
            item.stages.set("read", 1);
          }
          if (stageId.startsWith("frame-") || stageId.startsWith("mux-")) {
            item.stages.set("audio", 1);
          }
          item.stages.set(stageId, Math.max(item.stages.get(stageId) ?? 0, r));
          item.progress = calcItemProgress(item.stages, item.shapes);
          const pct = Math.round(item.progress * 100);
          item.el.stageEl.textContent = STAGE_LABELS[stageId] || "شغّال…";
          item.el.pctEl.textContent = `${AR.format(pct)}٪`;
          item.el.fill.style.width = `${pct}%`;
          schedulePaint();
        };

        const onItemResult = (shape, blob) => {
          if (my !== job) return;
          appendQuickSaveButtons(item, shape, blob, item.shapes);
        };

        let usedWebCodecs = false;
        if (hasWebCodecs && M4A_EXT.test(item.file.name)) {
          const ac = new AbortController();
          activeAborts.add(ac);
          try {
            const { tryMakeVideosWebCodecs } = await getWebCodecs();
            const wcOut = await tryMakeVideosWebCodecs(item.file, frames, onStage, {
              onResult: onItemResult,
              signal: ac.signal,
            });
            usedWebCodecs = !!wcOut;
          } catch (wcErr) {
            if (my !== job || ac.signal.aborted) return;
            console.warn("[webcodecs] batch item falling back to ffmpeg.wasm:", wcErr);
            // Reset any partial buttons from a failed WebCodecs attempt before FFmpeg fallback.
            item.outputs.length = 0;
            item.el.actions.textContent = "";
            item.el.actions.hidden = true;
            item.stages.clear();
          } finally {
            activeAborts.delete(ac);
          }
        }
        if (my !== job) return;

        if (!usedWebCodecs) {
          mod = mod || (await getEngine());
          if (!mod.isLoaded()) await mod.load();
          if (my !== job) return;
          await mod.makeVideos(item.file, frames, item.title, onStage, {
            onResult: onItemResult,
            // Avoid spawning extra workers inside a parallel batch.
            allowParallelSubtasks: concurrency === 1,
          });
        }
        if (my !== job) return;

        item.status = "done";
        item.progress = 1;
        item.el.li.className = "q-item is-done";
        item.el.badge.textContent = "جاهز";
        item.el.meta.hidden = true;
        item.el.bar.hidden = true;
        schedulePaint();
      } catch (err) {
        if (my !== job) return;
        console.error("[batch] item failed:", item.file.name, err);
        item.status = "error";
        item.progress = 1;
        item.error = errorMessage(err);
        item.el.li.className = "q-item is-error";
        item.el.badge.textContent = "ماتعملش";
        item.el.meta.hidden = true;
        item.el.bar.hidden = true;
        item.el.errEl.textContent = item.error;
        item.el.errEl.hidden = false;
        schedulePaint();
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => workerLoop()));
  if (my !== job) return;

  setProgress(1);
  const succeeded = items.filter((it) => it.status === "done" && it.outputs.length > 0);
  if (!succeeded.length) {
    showError(new Error("batch-all-failed"));
    return;
  }

  // Build final Done screen with full video preview cards + "Save All" button.
  const box = $("results");
  box.textContent = "";
  const allDownloads = [];
  for (const it of succeeded) {
    for (const out of it.outputs) {
      allDownloads.push({ url: out.url, fileName: out.fileName });
      box.append(buildResultCard(out.shape, out.blob, it.shapes, it.title, {
        existingUrl: out.url,
        showTitle: true,
      }));
    }
  }
  $("doneTitle").textContent = succeeded.length === total
    ? `جاهز ${AR.format(succeeded.length)} فيديوهات`
    : `خلص ${AR.format(succeeded.length)} من ${AR.format(total)}`;

  const saveAll = $("saveAllBtn");
  if (allDownloads.length > 1) {
    saveAll.hidden = false;
    saveAll.textContent = `حفظ كل الفيديوهات (${AR.format(allDownloads.length)})`;
    saveAll.onclick = () => triggerBatchDownload(allDownloads);
  } else {
    saveAll.hidden = true;
  }
  show("doneView");
}

function triggerBatchDownload(list) {
  list.forEach((item, idx) => {
    setTimeout(() => {
      const a = document.createElement("a");
      a.href = item.url;
      a.download = item.fileName;
      a.style.display = "none";
      document.body.append(a);
      a.click();
      a.remove();
    }, idx * 350);
  });
}

$("cancelBtn").addEventListener("click", () => {
  if (!running) { show("formView"); return; }
  job++;
  for (const ac of activeAborts) ac.abort();
  activeAborts.clear();
  if (engine) engine.cancel();
  setRunning(false);
  keepAwake(false);
  clearResults();
  show("formView");
  hint("اتلغى. تقدر تبدأ تاني وقت ما تحب.");
});

function showError(err) {
  console.error(err);
  $("errorText").textContent = errorMessage(err);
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
  $("batchQueue").textContent = "";
  for (const r of state.results) URL.revokeObjectURL(r.url);
  state.results = [];
}

function buildResultCard(s, blob, shapes, title, { existingUrl = null, showTitle = false } = {}) {
  const suffix = shapes.length > 1 ? (s === "landscape" ? " - عرضي" : " - طولي") : "";
  const fileName = `${safeName(title)}${suffix}.mp4`;
  const url = existingUrl || URL.createObjectURL(blob);
  if (!existingUrl) state.results.push({ url, fileName });

  const card = document.createElement("article");
  card.className = "result";
  const h = document.createElement("h3");
  const size = document.createElement("small");
  size.textContent = ` (${fmtSize(blob.size)})`;
  const shapeLabel = s === "landscape" ? "عرضي" : "طولي";
  const heading = showTitle
    ? (shapes.length > 1 ? `${title} — ${shapeLabel}` : title)
    : (s === "landscape" ? "الفيديو العرضي" : "الفيديو الطولي");
  h.append(heading, size);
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
  state.audios = [];
  state.audio = null;
  state.audioDuration = 0;
  $("title").value = "";
  renderAudioState();
  show("formView");
});


/* ---------- PWA install prompt ---------- */
let deferredInstall = null;
const isStandalone = () =>
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

function setupInstallPrompt() {
  if (isStandalone()) return;
  const card = $("installCard");
  const btn = $("installBtn");
  const iosTip = $("installIosTip");

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstall = e;
    iosTip.hidden = true;
    btn.hidden = false;
    card.hidden = false;
  });

  btn.addEventListener("click", async () => {
    if (!deferredInstall) return;
    btn.disabled = true;
    try {
      deferredInstall.prompt();
      const choice = await deferredInstall.userChoice;
      if (choice && choice.outcome === "accepted") {
        deferredInstall = null;
        card.hidden = true;
      }
    } finally {
      btn.disabled = false;
    }
  });

  window.addEventListener("appinstalled", () => {
    deferredInstall = null;
    card.hidden = true;
  });

  // iOS Safari has no beforeinstallprompt; show a quiet one-line Add to Home Screen guide.
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  if (isIos) {
    btn.hidden = true;
    iosTip.hidden = false;
    card.hidden = false;
  }
}
setupInstallPrompt();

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
        await setAudios([new File([blob], name, { type: blob.type })]);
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
