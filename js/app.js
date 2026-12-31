import { bindTimelineView } from "./timeline-view.js";
import { findSaved, readSaved, writeSaved, packLog, unpackLog } from "./autosave.js";
import { DEFAULT_FRAMING, mediaRect } from "./framing.js";
import { drawFrame, ensureFonts, renderJpeg, resolveTitlePos } from "./frame.js";
import { t, getLang, setLang, fmtNum, applyTranslations } from "./i18n.js";
import {
  AUDIO_FORMATS,
  AUDIO_QUALITIES,
  suggestedAudioFilename,
  extractAudioFromVideo,
  summarizeBatchExtractErrors,
} from "./audio-extract.js";
import {
  CAPTION_STYLES,
  HIGHLIGHT_SWATCHES,
  POSITION_PRESETS,
  makeSampleCues,
  hasSampleCues,
  ensureCaptionFonts,
  ensureWordTimings,
  drawCaptionOverlay,
  parseCaptionInput,
  mergeEnglishSrt,
  toSrt,
  fmtTimecodeShort,
  parseTimecode,
  makeCueId,
} from "./captions.js";
import { generateAutoCaptions, getExternalAiPrompt } from "./ai-captions.js";
import {
  createTimeline,
  editedDuration,
  hasEdits,
  getSegmentRanges,
  mapEditedToSource,
  splitAtEditTime,
  getTrim,
  hasTrim,
  setTrim,
  trimmedTimeline,
  reserveSegmentIds,
  deleteSegment,
  moveSegment,
  moveCuesWithSegments,
  shiftCue,
  undoTimeline,
  resetTimeline,
  canUndo,
  applyCutToCues,
  pushCaptionLog,
  neutralizeCaptionLog,
  undoCuesWithLog,
  resetCuesWithLog,
} from "./timeline.js";

// Output sizes. Kept here so first paint does not pull in ffmpeg's loader.
const SIZES = {
  landscape: { w: 1920, h: 1080 },
  portrait: { w: 1080, h: 1920 },
};

const AUDIO_EXT = /\.(m4a|mp3|ogg|opus|amr|wav|aac|wma|flac|webm|mp4|mpeg|mpga|oga|3gp)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i;
const M4A_EXT = /\.(m4a|mp4)$/i;

const $ = (id) => document.getElementById(id);

/* ---------- saved choices ---------- */
const prefs = {
  get(k, d) {
    try { return localStorage.getItem(`dv.${k}`) ?? d; } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem(`dv.${k}`, v); } catch {}
  },
};

function readNumPref(key, fallback) {
  const raw = prefs.get(key, null);
  if (raw === null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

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
const POS_KEY = "posV2";
const CAP_POS_KEY = "capPosV1";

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
function readCapPos() {
  try {
    const p = JSON.parse(prefs.get(CAP_POS_KEY, "null"));
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return { x: p.x, y: p.y };
  } catch {}
  return { ...POSITION_PRESETS.bottom };
}
function saveCapPos() {
  prefs.set(CAP_POS_KEY, JSON.stringify(state.captionPos));
}

const savedExtractFormat = prefs.get("extractFormat", "mp3");
const savedExtractQuality = prefs.get("extractQuality", "medium");

const state = {
  sourceMode: "audio",      // "audio" | "video" | "extract"
  audios: [],               // [{ file: File, title: string, shape: null|"landscape"|"portrait"|"both" }]
  extractVideos: [],        // [File]
  extractFormat: AUDIO_FORMATS.includes(savedExtractFormat) ? savedExtractFormat : AUDIO_FORMATS[0],
  extractQuality: AUDIO_QUALITIES.includes(savedExtractQuality) ? savedExtractQuality : (AUDIO_QUALITIES[1] || AUDIO_QUALITIES[0]),
  audio: null,
  audioDuration: 0,
  videoFile: null,
  videoPlayableFile: null,
  videoStatus: "",
  videoDuration: 0,
  videoWidth: 1080,
  videoHeight: 1920,
  videoShape: "original",   // "original" | "portrait" | "landscape"

  imageBlob: null,
  image: null,
  crop: null,
  textMode: "both",
  shape: "landscape",
  pos: readPos(),
  framing: { audio: {}, video: {} },
  framingShape: "landscape",
  results: [],

  // Non-destructive timeline (for single video or single audio)
  timeline: null,
  capLog: [],

  // Automated Captions
  captionsEnabled: false,
  cues: [],
  captionStyle: prefs.get("capStyle", "cinematic"),
  highlightColor: prefs.get("capHlColor", "#f5c55a"),
  captionFont: prefs.get("capFont", "auto"),
  captionLangMode: prefs.get("capLangMode", "both"),
  captionSize: readNumPref("capSize", 100),
  captionPos: readCapPos(),
  moveTarget: "caption",    // "caption" | "title" | "media"

  // Background Audio
  bgAudioFile: null,
  bgAudioDuration: 0,
  bgStart: 0,
  bgVolume: readNumPref("bgVol", 20),
  origVolume: readNumPref("origVol", 100),
  bgLoop: prefs.get("bgLoop", "loop") !== "once",
  bgFadeOut: prefs.get("bgFade", "1") !== "0",

  // Live preview playback state
  playTime: 0,
  playing: false,
};

// Per-mode caption & timeline state so switching modes never leaks captions
const modeStore = {
  audio: { enabled: false, cues: [], capLog: [], fileSig: null, timeline: null, aiStatus: "", aiStatusErr: false, aiWarning: "" },
  video: { enabled: false, cues: [], capLog: [], fileSig: null, timeline: null, aiStatus: "", aiStatusErr: false, aiWarning: "" },
};

function fileSig(file) {
  return file ? `${file.name}|${file.size}|${file.lastModified}` : null;
}
function timelineSig(tl) {
  if (!tl || !Array.isArray(tl.segments) || !tl.segments.length) return "none";
  return tl.segments.map((s) => `${s.srcStart}-${s.srcEnd}`).join(",");
}
function currentActiveFileSig(mode = state.sourceMode) {
  if (mode === "extract") return null;
  if (mode === "video") return fileSig(state.videoFile);
  if (state.audios.length === 1) return fileSig(state.audios[0].file);
  return null;
}
function saveActiveModeState() {
  const slot = modeStore[state.sourceMode];
  if (!slot) return;
  slot.enabled = state.captionsEnabled;
  slot.cues = state.cues;
  slot.capLog = state.capLog;
  slot.timeline = state.timeline;
  const stEl = $("aiStatus");
  const wEl = $("aiWarning");
  slot.aiStatus = stEl && !stEl.hidden ? stEl.textContent : "";
  slot.aiStatusErr = Boolean(stEl && stEl.classList.contains("is-error"));
  slot.aiWarning = wEl && !wEl.hidden ? wEl.textContent : "";
}
function loadModeState(mode) {
  const slot = modeStore[mode];
  if (!slot) {
    state.captionsEnabled = false;
    state.cues = [];
    state.capLog = [];
    state.timeline = null;
    setAiStatus("", false);
    setAiWarning("");
    return;
  }
  state.captionsEnabled = slot.enabled;
  state.cues = slot.cues;
  state.capLog = slot.capLog;
  state.timeline = slot.timeline;
  setAiStatus(slot.aiStatus || "", Boolean(slot.aiStatusErr));
  setAiWarning(slot.aiWarning || "");
}
function clearModeCaptions(mode) {
  const slot = modeStore[mode];
  slot.enabled = false;
  slot.cues = [];
  slot.capLog = [];
  slot.fileSig = null;
  slot.aiStatus = "";
  slot.aiStatusErr = false;
  slot.aiWarning = "";
  if (mode === state.sourceMode) {
    state.captionsEnabled = false;
    state.cues = [];
    state.capLog = [];
    setAiStatus("", false);
    setAiWarning("");
    renderCaptionPill();
    renderCueList();
  }
}
function handleModeFileChange(mode, nextSig, { isBatch = false } = {}) {
  // Batch mode neither prompts nor deletes captions; keep old fileSig so re-picking original restores them.
  if (isBatch) return;
  if (mode === state.sourceMode) saveActiveModeState();
  const slot = modeStore[mode];
  if (slot.fileSig && slot.fileSig !== nextSig) {
    const hasReal = slot.cues.some((c) => !c.sample);
    if (!hasReal || window.confirm(t("capConfirmFileChange"))) {
      slot.enabled = false;
      slot.cues = [];
      slot.capLog = [];
      slot.aiStatus = "";
      slot.aiStatusErr = false;
      slot.aiWarning = "";
      if (mode === state.sourceMode) {
        state.captionsEnabled = false;
        state.cues = [];
        state.capLog = [];
        setAiStatus("", false);
        setAiWarning("");
      }
    } else {
      // User chose Cancel -> keep existing captions on the new file, reset timeline log
      slot.capLog = [];
      if (mode === state.sourceMode) state.capLog = [];
    }
  } else if (!slot.fileSig && nextSig) {
    // Adopt captions imported before any file was picked; reset timeline log for the new media
    slot.capLog = [];
    if (mode === state.sourceMode) state.capLog = [];
  }
  slot.fileSig = nextSig;
  if (mode === state.sourceMode) {
    renderCaptionPill();
    renderCueList();
  }
}

/* ---------- automatic saving of captions and cuts ---------- */
// The media each mode has already been checked against the saved copies.
const autosaveArmed = { audio: null, video: null };
let autosaveTimer = 0;
let lastSavedJson = "";

function autosaveId() {
  const mode = state.sourceMode;
  if (mode === "extract") return null;
  const file = mode === "video"
    ? state.videoPlayableFile && state.videoFile
    : state.audios.length === 1 && state.audios[0].file;
  const duration = state.timeline?.sourceDuration;
  if (!file || !duration) return null;
  return { mode, size: file.size, duration: +duration.toFixed(2) };
}

const realCues = () => state.cues.filter((cue) => !cue.sample);

function autosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = 0;
  const id = autosaveId();
  if (id) {
    const key = `${id.size}|${id.duration}`;
    if (autosaveArmed[id.mode] !== key) {
      autosaveArmed[id.mode] = key;
      lastSavedJson = "";
      if (restoreSaved(findSaved(id))) return;
    }
    const tl = state.timeline;
    const cues = realCues();
    const data = cues.length || hasEdits(tl) || hasTrim(tl) ? {
      name: (id.mode === "video" ? state.videoFile : state.audios[0].file).name,
      enabled: state.captionsEnabled,
      cues,
      segments: tl.segments,
      history: tl.history,
      trimIn: tl.trimIn,
      trimOut: tl.trimOut,
      transition: tl.transition,
      capLog: packLog(state.capLog),
    } : null;
    const json = JSON.stringify([id, data]);
    if (json !== lastSavedJson && writeSaved(id, data)) lastSavedJson = json;
  }
  syncSavedUi(Boolean(id));
}

function queueAutosave() {
  if (!autosaveTimer) autosaveTimer = setTimeout(autosave, 300);
}

function restoreSaved(entry) {
  if (!entry) return false;
  // Never replace different captions that are already on screen.
  const cues = realCues();
  if (cues.length && JSON.stringify(cues) !== JSON.stringify(entry.cues)) return false;
  const tl = state.timeline;
  const fits = entry.segments?.length && entry.segments.every((s) => s.srcEnd <= tl.sourceDuration + 0.2);
  if (fits) {
    reserveSegmentIds([entry.segments, ...entry.history.map((h) => h.segments || h)].flat());
    tl.segments = entry.segments;
    tl.history = entry.history;
    tl.trimIn = entry.trimIn ?? null;
    tl.trimOut = entry.trimOut ?? null;
    state.capLog = unpackLog(entry.capLog);
  }
  tl.transition = entry.transition;
  if (entry.cues.length) applySavedCues(entry);
  refreshAfterRestore();
  return true;
}

function applySavedCues(entry) {
  state.cues = entry.cues;
  state.captionsEnabled = entry.enabled;
}

function refreshAfterRestore() {
  renderCueList();
  renderCaptionPill();
  renderTimelineUi();
  renderBgAudioState();
  renderPreview();
  hint(t("capRestored"));
}

function syncSavedUi(active) {
  const hasCues = realCues().length > 0;
  $("capSaved").hidden = !active || !hasCues;
  const last = hasCues ? null : readSaved().find((e) => e.cues.length);
  $("capRestoreBtn").hidden = !last;
  if (last) $("capRestoreBtn").textContent = `${t("capRestoreLast")} (${fmtNum(last.cues.length)})`;
}

$("capRestoreBtn").addEventListener("click", () => {
  const last = readSaved().find((e) => e.cues.length);
  if (!last) return;
  applySavedCues({ cues: last.cues, enabled: true });
  state.capLog = neutralizeCaptionLog(state.capLog);
  refreshAfterRestore();
});

for (const type of ["input", "change", "click"]) document.addEventListener(type, queueAutosave);
window.addEventListener("pagehide", autosave);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") autosave();
});

const shownPos = { landscape: null, portrait: null };
const shownCapPos = { landscape: null, portrait: null, video: null };

/* ---------- media elements for live preview ---------- */
const previewVideoEl = $("previewVideo");
let previewVideoUrl = "";
let videoLoad = null;

const previewAudioEl = document.createElement("audio");
previewAudioEl.preload = "auto";
let previewAudioUrl = "";

const previewBgEl = document.createElement("audio");
previewBgEl.preload = "auto";
let previewBgUrl = "";

// Web Audio graph for live volume boost (>100%) and clean mixing in preview
let audioCtx = null;
const gainNodes = new WeakMap();
function ensureGain(el) {
  try {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    if (!gainNodes.has(el)) {
      const src = audioCtx.createMediaElementSource(el);
      const gain = audioCtx.createGain();
      src.connect(gain);
      gain.connect(audioCtx.destination);
      gainNodes.set(el, gain);
    }
    return gainNodes.get(el);
  } catch {
    return null;
  }
}

function effectiveOrigVolume() {
  return state.bgAudioFile ? state.origVolume / 100 : 1;
}

function syncPreviewVolumes(bgFade = 1) {
  const orig = effectiveOrigVolume();
  const bg = (state.bgVolume / 100) * bgFade;
  const mainEl = state.sourceMode === "video" ? previewVideoEl : previewAudioEl;
  const mainGain = gainNodes.get(mainEl);
  if (mainGain) mainGain.gain.value = orig;
  else if (mainEl.volume !== Math.min(1, orig)) mainEl.volume = Math.min(1, orig);

  const bgGain = gainNodes.get(previewBgEl);
  if (bgGain) bgGain.gain.value = bg;
  else if (previewBgEl.volume !== Math.min(1, bg)) previewBgEl.volume = Math.min(1, bg);
}

/* ---------- theme & language ---------- */
function currentTheme() {
  const tMode = document.documentElement.dataset.theme;
  if (tMode) return tMode;
  return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}
function paintTheme() {
  const theme = currentTheme();
  $("themeLabel").textContent = theme === "dark" ? t("themeLight") : t("themeDark");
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

$("langToggle").addEventListener("click", () => {
  const next = getLang() === "ar" ? "en" : "ar";
  setLang(next);
  hint("");
  refreshDynamicText();
});

$("homeBtn").addEventListener("click", () => {
  if (running) return;
  pausePreview();
  show("formView");
});

function refreshDynamicText() {
  applyTranslations();
  $("groupTitleShapeText").textContent = state.sourceMode === "video" ? t("groupShapeOnly") : t("groupTitleShape");
  paintTheme();
  buildStyleCards();
  renderAudioState();
  renderVideoState();
  renderExtractState();
  renderBgAudioState();
  renderTimelineUi();
  renderCaptionPill();
  renderCueList();
  renderPreview();
}

/* ---------- helpers ---------- */
function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const pad = getLang() === "ar" ? "٠" : "0";
  const two = (n) => fmtNum(n).padStart(2, pad);
  return h ? `${fmtNum(h)}:${two(m)}:${two(s)}` : `${fmtNum(m)}:${two(s)}`;
}
function fmtSize(bytes) {
  const mb = bytes / 1048576;
  return `${fmtNum(mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb))} ${t("mb")}`;
}
function isAudioFile(file) {
  if (!file || !file.name) return false;
  if (file.name.startsWith(".")) return false;
  if (file.type && file.type.startsWith("audio/")) return true;
  return AUDIO_EXT.test(file.name);
}
function isVideoFile(file) {
  if (!file || !file.name) return false;
  if (file.name.startsWith(".")) return false;
  if (file.type && file.type.startsWith("video/")) return true;
  return VIDEO_EXT.test(file.name);
}
function titleFromFile(file) {
  return file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || (getLang() === "en" ? "Video" : "فيديو");
}
function sortFilesNaturally(files) {
  return [...files].sort((a, b) => a.name.localeCompare(b.name, "ar", { numeric: true, sensitivity: "base" }));
}
function probeMediaDuration(file, tag = "audio") {
  return new Promise((res) => {
    const el = document.createElement(tag);
    const url = URL.createObjectURL(file);
    let timer = 0;
    const done = (v) => {
      if (!timer) return;
      clearTimeout(timer);
      timer = 0;
      el.removeAttribute("src");
      URL.revokeObjectURL(url);
      res(v);
    };
    timer = setTimeout(() => done(0), 6000);
    el.preload = "metadata";
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? el.duration : 0);
    el.onerror = () => done(0);
    el.src = url;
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
  return (s || "video").replace(/[\\/:*?"<>|\n\r\t]+/g, " ").trim().slice(0, 80) || "video";
}
function errorMessage(err) {
  const kind = err && err.kind;
  const code = err && err.code;
  const msg = String((err && err.message) || err || "");
  if (kind === "no-audio-track" || code === "NO_AUDIO_TRACK") return t("videoNoAudio");
  if (kind === "not-audio") return getLang() === "en" ? "This file is not a valid audio/video recording." : "الملف ده مش تسجيل صوت أو فيديو سليم.";
  if (kind === "download") return getLang() === "en" ? "Internet is required once to load the video engine." : "محتاجين نت أول مرة بس عشان الأداة تتجهز.";
  if (/webcodecs-unsupported|h264-unsupported/i.test(msg)) {
    return getLang() === "en"
      ? "Your browser does not support WebCodecs H.264 export for animated captions/video editing. Try Chrome, Edge, or Safari 16.4+."
      : "المتصفح ده مش بيدعم WebCodecs لتصدير الفيديو بالكابشنز. جرّب Chrome أو Safari الحديث.";
  }
  if (/memory|OOM|allocation/i.test(msg)) {
    return getLang() === "en" ? "Not enough device memory for this file. Close other apps and try again." : "الموبايل مش مكفّي الملف ده. اقفل التطبيقات التانية وجرّب.";
  }
  if (state.sourceMode === "extract") return t("extractFailed");
  return getLang() === "en" ? "Something went wrong while creating the video." : "حصلت مشكلة وإحنا بنعمل الفيديو.";
}

function stageLabel(id) {
  const map = {
    download: t("stageDownload"),
    read: t("stageRead"),
    audio: t("stageAudio"),
    "frame-landscape": t("stageFrameLandscape"),
    "frame-portrait": t("stageFramePortrait"),
    "frame-original": t("stageFrameOriginal"),
    "mux-landscape": t("stageMuxLandscape"),
    "mux-portrait": t("stageMuxPortrait"),
    "mux-original": t("stageMuxOriginal"),
  };
  return map[id] || id;
}

function currentCaptionOpts(posOverride = null, forceShowFirst = false) {
  return {
    styleId: state.captionStyle,
    highlightColor: state.highlightColor,
    fontOverride: state.captionFont,
    langMode: state.captionLangMode,
    sizeScale: state.captionSize / 100,
    pos: posOverride || state.captionPos,
    forceShowFirst,
  };
}

function activeMediaDuration() {
  if (state.timeline) return editedDuration(state.timeline);
  if (state.sourceMode === "video") return state.videoDuration || 0;
  if (state.audios.length === 1) return state.audioDuration || 0;
  return 0;
}

function isBatchAudio() {
  return state.sourceMode === "audio" && state.audios.length > 1;
}

function isCaptionsActive() {
  return !isBatchAudio() && state.captionsEnabled && state.cues.length > 0;
}

function hasRealCaptions() {
  return state.cues.some((c) => !c.sample);
}

/* ---------- preview rendering ---------- */
const CANVAS = { landscape: "pvLandscape", portrait: "pvPortrait" };
const visibleShapes = () => (state.shape === "both" ? ["landscape", "portrait"] : [state.shape]);
function activeFramingShape() {
  return state.sourceMode === "video" ? state.videoShape
    : state.shape === "both" ? state.framingShape : state.shape;
}

function getFraming(shape = activeFramingShape()) {
  return (state.framing[state.sourceMode] && state.framing[state.sourceMode][shape]) || DEFAULT_FRAMING;
}

function updateFraming(changes, shape = activeFramingShape()) {
  if (!state.framing[state.sourceMode]) return;
  state.framing[state.sourceMode][shape] = { ...getFraming(shape), ...changes };
  renderPreview();
}

function setFramePan(x, y, shape) {
  updateFraming({ x, y }, shape);
}

const frameOptions = (title, name) => ({
  image: state.image,
  crop: state.crop,
  title,
  name,
  textMode: state.textMode,
  theme: currentTheme(),
});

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

function sizeVideoPreview() {
  const c = $("pvVideo");
  let w = state.videoWidth || 1080;
  let h = state.videoHeight || 1920;
  if (state.videoShape === "landscape") { w = 1920; h = 1080; }
  else if (state.videoShape === "portrait") { w = 1080; h = 1920; }
  const maxDim = 720;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const pw = Math.max(2, Math.round(w * scale));
  const ph = Math.max(2, Math.round(h * scale));
  if (c.width !== pw || c.height !== ph) {
    c.parentElement.style.setProperty("--frame-ratio", String(pw / ph));
    c.width = pw;
    c.height = ph;
  }
}

function drawVideoPreviewCanvas(capPosOverride = null) {
  const c = $("pvVideo");
  sizeVideoPreview();
  const ctx = c.getContext("2d");
  const w = c.width;
  const h = c.height;
  ctx.clearRect(0, 0, w, h);
  if (state.videoPlayableFile) {
    const frame = drag?.target === "media" ? { ...getFraming(), ...drag.pos } : getFraming();
    const rect = mediaRect(w, h, state.videoWidth, state.videoHeight, frame);
    previewVideoEl.style.left = `${100 * rect.x / w}%`;
    previewVideoEl.style.top = `${100 * rect.y / h}%`;
    previewVideoEl.style.width = `${100 * rect.w / w}%`;
    previewVideoEl.style.height = `${100 * rect.h / h}%`;
  } else {
    // Calm placeholder before picking a video
    ctx.fillStyle = "#191410";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "rgba(212, 162, 89, 0.25)";
    ctx.strokeStyle = "rgba(212, 162, 89, 0.4)";
    ctx.lineWidth = 2;
    ctx.strokeRect(16, 16, w - 32, h - 32);
    ctx.fillStyle = "#b9a68e";
    ctx.font = `700 ${Math.round(Math.min(w, h) * 0.055)}px "Poppins", "Almarai", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(t("videoEmpty"), w / 2, h / 2, w * 0.85);
  }

  if (state.timeline) {
    const mapped = mapEditedToSource(state.timeline, state.playTime);
    if (mapped.fadeAlpha < 0.995) {
      ctx.fillStyle = `rgba(0,0,0,${(1 - mapped.fadeAlpha).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }
  }

  if (isCaptionsActive()) {
    const forceFirst = !state.playing && (!state.videoFile || state.playTime === 0);
    shownCapPos.video = drawCaptionOverlay(
      ctx,
      w,
      h,
      state.cues,
      state.playTime,
      currentCaptionOpts(capPosOverride, forceFirst),
    );
  } else {
    shownCapPos.video = null;
  }
}

let previewQueued = false;
function renderPreview() {
  if (state.sourceMode === "extract") return;
  queueAutosave();
  if (previewQueued) return;
  previewQueued = true;
  requestAnimationFrame(async () => {
    await Promise.all([ensureFonts(), ensureCaptionFonts()]);
    previewQueued = false;

    const isVid = state.sourceMode === "video";
    const capOn = isCaptionsActive();
    const titleTextOn = !isVid && state.textMode !== "none";
    const mediaOn = isVid ? Boolean(state.videoPlayableFile) : Boolean(state.image);
    const targets = [];
    if (mediaOn) targets.push("media");
    if (titleTextOn) targets.push("title");
    if (capOn) targets.push("caption");
    if (!targets.includes(state.moveTarget)) state.moveTarget = targets[0] || "title";

    $("preview").dataset.shape = isVid ? "video" : state.shape;
    $("preview").querySelector(".pv-video").hidden = !isVid;
    $("preview").classList.toggle("can-move", targets.length > 0);
    $("moveBox").hidden = !targets.length;
    $("moveTargetSeg").hidden = targets.length < 2;
    for (const b of document.querySelectorAll("#moveTargetSeg .chip-btn")) {
      b.hidden = !targets.includes(b.dataset.moveTarget);
      b.classList.toggle("is-on", b.dataset.moveTarget === state.moveTarget);
      b.setAttribute("aria-pressed", String(b.dataset.moveTarget === state.moveTarget));
    }

    const movingMedia = state.moveTarget === "media";
    const movingCaption = state.moveTarget === "caption";
    $("moveLabel").textContent = t(movingMedia ? "moveMediaLabel" : movingCaption ? "moveCaptionLabel" : "moveLabel");
    $("previewNote").textContent = t(!targets.length ? "previewIdle"
      : movingMedia ? "previewDragMedia" : movingCaption ? "previewDragCaption" : "previewDragText");
    $("framingControls").hidden = !movingMedia;
    if (movingMedia) {
      const frame = getFraming();
      $("frameContain").setAttribute("aria-pressed", String(frame.fit === "contain"));
      $("frameCover").setAttribute("aria-pressed", String(frame.fit === "cover"));
      // Extra slider travel around 100% keeps smaller framing changes easy on touch screens.
      const zoom = (frame.zoom - 1) * 100;
      $("frameZoom").value = String(Math.round(Math.cbrt(zoom / (zoom < 0 ? 90 : 500)) * 100));
      $("frameZoomValue").value = `${Math.round(frame.zoom * 100)}%`;
      $("frameShapeSwitch").hidden = isVid || state.shape !== "both";
      $("frameShapeSwitch").textContent = t(state.framingShape === "portrait" ? "shapePortrait" : "shapeLandscape");
    }

    // Show transport bar whenever single media or sample captions are active
    const dur = previewDuration();
    const showPlayer = (isVid && !!state.videoPlayableFile)
      || (!isVid && state.audios.length === 1 && (dur > 0 || capOn || !!state.bgAudioFile))
      || capOn;
    $("playerBar").hidden = !showPlayer;
    if (showPlayer) syncScrubberDisplay(dur);

    if (isVid) {
      const capOverride = drag && drag.target === "caption" ? drag.pos : null;
      drawVideoPreviewCanvas(capOverride);
      return;
    }

    const sampleTitle = state.audios.length > 1
      ? state.audios[0].title
      : ($("title").value || (getLang() === "en" ? "Lesson Title Here" : "عنوان الدرس هنا"));
    const o = frameOptions(sampleTitle, $("name").value || (getLang() === "en" ? "Speaker Name" : "اسم الشيخ"));

    for (const s of visibleShapes()) {
      sizePreview(s);
      const canvas = $(CANVAS[s]);
      const titlePos = drag && drag.target === "title" && drag.shape === s
        ? drag.pos
        : resolveTitlePos(s, state.pos[s], capOn, state.captionPos);
      const framing = drag?.target === "media" && drag.shape === s
        ? { ...getFraming(s), ...drag.pos }
        : state.framing.audio[s];
      shownPos[s] = drawFrame(canvas, { ...o, framing, pos: titlePos });

      if (state.timeline) {
        const mapped = mapEditedToSource(state.timeline, state.playTime);
        if (mapped.fadeAlpha < 0.995) {
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = `rgba(0,0,0,${(1 - mapped.fadeAlpha).toFixed(3)})`;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      }

      if (capOn) {
        const capPos = drag && drag.target === "caption" ? drag.pos : null;
        const forceFirst = !state.playing && state.playTime === 0;
        shownCapPos[s] = drawCaptionOverlay(
          canvas.getContext("2d"),
          canvas.width,
          canvas.height,
          state.cues,
          state.playTime,
          currentCaptionOpts(capPos, forceFirst),
        );
      } else {
        shownCapPos[s] = null;
      }
    }
  });
}

if ("ResizeObserver" in window) {
  const ro = new ResizeObserver(() => renderPreview());
  for (const s of Object.keys(CANVAS)) ro.observe($(CANVAS[s]).parentElement);
} else {
  addEventListener("resize", () => renderPreview());
}

/* ---------- live playback loop (with cuts, fades, captions, and background audio!) ---------- */
let playRaf = 0;
let previewRun = 0;

function syncScrubberDisplay(dur = previewDuration()) {
  const scrub = $("playScrub");
  scrub.max = String(Math.max(0.1, dur));
  scrub.value = String(Math.min(state.playTime, dur));
  $("timeReadout").textContent = `${fmtTimecodeShort(state.playTime)} / ${fmtTimecodeShort(dur)}`;

  // Highlight active cue in editor list
  if (isCaptionsActive()) {
    const items = $("cueList").children;
    for (let i = 0; i < state.cues.length; i++) {
      const c = state.cues[i];
      const active = state.playTime >= c.start && state.playTime <= c.end;
      if (items[i]) items[i].classList.toggle("is-active", active);
    }
  }
  syncTimelinePlayhead();
}

function previewMainElement() {
  if (state.sourceMode === "video") return state.videoPlayableFile ? previewVideoEl : null;
  return state.audios.length === 1 ? previewAudioEl : null;
}

function previewDuration() {
  return activeMediaDuration() || (isCaptionsActive() ? state.cues.reduce((end, cue) => Math.max(end, cue.end), 0) : 0);
}

// Dragging asks for many seeks; Safari shows no picture if each one interrupts the last,
// so only the newest is kept while one is in flight.
const queuedSeeks = new WeakMap();
function setMediaTime(media, time) {
  if (!media.seeking) {
    queuedSeeks.delete(media);
    media.currentTime = time;
    return;
  }
  if (!queuedSeeks.has(media)) {
    media.addEventListener("seeked", () => {
      const next = queuedSeeks.get(media);
      queuedSeeks.delete(media);
      if (next !== undefined) setMediaTime(media, next);
    }, { once: true });
  }
  queuedSeeks.set(media, time);
}

function seekMediaToEditedTime(editTime) {
  if (state.playing) pausePreview();
  const dur = previewDuration();
  state.playTime = Math.max(0, Math.min(editTime, dur));
  const mapped = state.timeline ? mapEditedToSource(state.timeline, state.playTime) : { srcTime: state.playTime };
  const media = previewMainElement();
  if (media?.readyState >= 1 && Math.abs(media.currentTime - mapped.srcTime) > 0.005) {
    setMediaTime(media, mapped.srcTime);
  }
  syncScrubberDisplay(dur);
  renderPreview();
}

function startPreviewPlayback() {
  if (state.playing) return;
  const duration = previewDuration();
  if (duration <= 0) return;
  const kept = state.timeline ? getTrim(state.timeline) : { start: 0, end: duration };
  if (state.playTime >= kept.end - 0.02 || state.playTime < kept.start - 0.02) state.playTime = kept.start;

  const main = previewMainElement();
  if (main) queuedSeeks.delete(main);
  const clips = state.timeline ? getSegmentRanges(state.timeline) : [];
  const mapped = clips.length ? mapEditedToSource(state.timeline, state.playTime) : null;
  let clipIndex = mapped?.segIndex ?? -1;
  let lastNow = performance.now();
  let bgActive = false;
  let bgBlocked = false;
  const background = Boolean(state.bgAudioFile && state.bgAudioDuration > 0);
  // Sound placed before the trimmed start begins with the video, as it does in the export.
  const bgStart = Math.max(kept.start, backgroundStart(duration));
  const run = ++previewRun;
  state.playing = true;
  $("playToggle").classList.add("is-playing");
  $("playToggle").setAttribute("aria-label", t("pausePreview"));

  if (main && effectiveOrigVolume() !== 1) ensureGain(main);
  if (background) ensureGain(previewBgEl);
  if (audioCtx?.state === "suspended") audioCtx.resume().catch(() => {});
  syncPreviewVolumes();

  const playMain = () => main.play().catch(() => {
    if (!state.playing || run !== previewRun) return;
    pausePreview();
    hint(t("previewPlayError"));
    renderPreview();
  });
  if (main) {
    const position = mapped?.srcTime ?? state.playTime;
    if (Math.abs(main.currentTime - position) > 0.005) main.currentTime = position;
    playMain();
  }

  function updateBackground(waiting) {
    if (!background || bgBlocked || previewBgEl.readyState < 1) return;
    const local = state.playTime - bgStart;
    const audible = local >= 0 && (state.bgLoop || local < state.bgAudioDuration);
    const active = audible && !waiting;
    if (active !== bgActive) {
      bgActive = active;
      if (active) {
        previewBgEl.loop = state.bgLoop;
        previewBgEl.currentTime = state.bgLoop ? local % state.bgAudioDuration : local;
        previewBgEl.play().catch((error) => {
          if (error.name !== "AbortError" && run === previewRun) bgBlocked = true;
        });
      } else {
        previewBgEl.pause();
      }
    }
    const fade = state.bgFadeOut && kept.end - bgStart > 2.6
      ? Math.min(1, Math.max(0, (kept.end - state.playTime) / 2)) : 1;
    syncPreviewVolumes(fade);
  }

  // Start together when both tracks begin at the playhead. Later clip boundaries seek once.
  updateBackground(false);
  const tick = (now) => {
    if (!state.playing || run !== previewRun) return;
    const elapsed = (now - lastNow) / 1000;
    lastNow = now;
    if (!main) {
      state.playTime += elapsed;
    } else if (!main.seeking && (main.readyState >= 2 || main.ended)) {
      const clip = clips[clipIndex];
      if (clip) {
        state.playTime = clip.editStart + Math.max(0, Math.min(clip.dur, main.currentTime - clip.srcStart));
        if (main.currentTime >= clip.srcEnd - 0.002 || main.ended) {
          const next = clips[clipIndex + 1];
          if (!next) state.playTime = duration;
          else {
            clipIndex += 1;
            state.playTime = next.editStart;
            if (main.ended || Math.abs(clip.srcEnd - next.srcStart) > 0.005) {
              main.currentTime = next.srcStart;
              if (main.paused) playMain();
            }
          }
        }
      } else {
        state.playTime = main.ended ? duration : main.currentTime;
      }
    }
    if (state.playTime >= kept.end) {
      state.playTime = kept.end;
      pausePreview();
    } else {
      updateBackground(Boolean(main && (main.seeking || main.readyState < 3)));
      playRaf = requestAnimationFrame(tick);
    }
    renderPreview();
  };
  playRaf = requestAnimationFrame(tick);
}

function pausePreview() {
  previewRun += 1;
  state.playing = false;
  if (playRaf) { cancelAnimationFrame(playRaf); playRaf = 0; }
  $("playToggle").classList.remove("is-playing");
  $("playToggle").setAttribute("aria-label", t("playPreview"));
  if (!previewVideoEl.paused) previewVideoEl.pause();
  if (!previewAudioEl.paused) previewAudioEl.pause();
  if (!previewBgEl.paused) previewBgEl.pause();
}

$("playToggle").addEventListener("click", () => {
  if (state.playing) pausePreview();
  else startPreviewPlayback();
});
$("playScrub").addEventListener("input", () => {
  seekMediaToEditedTime(Number($("playScrub").value) || 0);
});
previewVideoEl.addEventListener("seeked", () => {
  if (!state.playing) renderPreview();
});

/* ---------- dragging & nudging text / captions on preview ---------- */
const DRAG_THRESHOLD = 6;
const CENTER_SNAP = 0.03;
const snapCenterX = (x) => (Math.abs(x - 0.5) < CENTER_SNAP ? 0.5 : x);

let drag = null;
function bindDragCanvas(canvasId, shape) {
  const c = $(canvasId);
  c.addEventListener("pointerdown", (e) => {
    const target = state.moveTarget;
    const frameShape = shape === "video" ? state.videoShape : shape;
    if (target === "media" && !(shape === "video" ? state.videoPlayableFile : state.image)) return;
    const startPos = target === "media" ? getFraming(frameShape)
      : target === "caption" ? (shownCapPos[shape] || state.captionPos) : shownPos[shape];
    if (!startPos) return;
    e.preventDefault();
    c.setPointerCapture(e.pointerId);
    const rect = c.getBoundingClientRect();
    drag = { target, shape, frameShape, id: e.pointerId, x: e.clientX, y: e.clientY, rect, from: { ...startPos }, pos: { ...startPos } };
  });
  c.addEventListener("pointermove", (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const x = drag.from.x + (e.clientX - drag.x) / drag.rect.width;
    const y = drag.from.y + (e.clientY - drag.y) / drag.rect.height;
    drag.pos = drag.target === "media"
      ? { x, y }
      : { x: Math.min(0.96, Math.max(0.04, snapCenterX(x))), y: Math.min(0.95, Math.max(0.05, y)) };
    renderPreview();
  });
  const end = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const d = drag;
    const moved = Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > DRAG_THRESHOLD;
    drag = null;
    if (!moved || e.type === "pointercancel") { renderPreview(); return; }
    if (d.target === "media") {
      state.framingShape = d.frameShape;
      setFramePan(d.pos.x, d.pos.y, d.frameShape);
    } else if (d.target === "caption") {
      const landed = shownCapPos[d.shape] || d.pos;
      state.captionPos = { x: snapCenterX(landed.x), y: landed.y };
      saveCapPos();
      syncPosPresetChips();
    } else {
      const landed = shownPos[d.shape] || d.pos;
      state.pos[d.shape] = landed ? { x: snapCenterX(landed.x), y: landed.y } : null;
      savePos();
    }
    renderPreview();
  };
  c.addEventListener("pointerup", end);
  c.addEventListener("pointercancel", end);
}
bindDragCanvas("pvLandscape", "landscape");
bindDragCanvas("pvPortrait", "portrait");
bindDragCanvas("pvVideo", "video");

for (const b of document.querySelectorAll("#moveTargetSeg .chip-btn")) {
  b.addEventListener("click", () => {
    state.moveTarget = b.dataset.moveTarget;
    renderPreview();
  });
}

const STEP = 0.04;
for (const b of document.querySelectorAll(".move-btn")) {
  b.addEventListener("click", () => {
    const dx = Number(b.dataset.dx) * STEP;
    const dy = Number(b.dataset.dy) * STEP;
    if (state.moveTarget === "media") {
      const frame = getFraming();
      setFramePan(frame.x + dx, frame.y + dy);
    } else if (state.moveTarget === "caption") {
      const base = state.captionPos || POSITION_PRESETS.bottom;
      state.captionPos = { x: Math.min(0.95, Math.max(0.05, base.x + dx)), y: Math.min(0.95, Math.max(0.05, base.y + dy)) };
      saveCapPos();
      syncPosPresetChips();
    } else {
      for (const s of visibleShapes()) {
        const base = shownPos[s] || state.pos[s];
        if (!base) continue;
        state.pos[s] = { x: Math.min(1, Math.max(0, base.x + dx)), y: Math.min(1, Math.max(0, base.y + dy)) };
      }
      savePos();
    }
    renderPreview();
  });
}
$("resetPos").addEventListener("click", () => {
  if (state.moveTarget === "media") {
    delete state.framing[state.sourceMode][activeFramingShape()];
  } else if (state.moveTarget === "caption") {
    state.captionPos = { ...POSITION_PRESETS.bottom };
    saveCapPos();
    syncPosPresetChips();
  } else {
    state.pos = { landscape: null, portrait: null };
    savePos();
  }
  renderPreview();
});

$("frameContain").addEventListener("click", () => updateFraming({ fit: "contain", zoom: 1, x: 0, y: 0 }));
$("frameCover").addEventListener("click", () => updateFraming({ fit: "cover", zoom: 1, x: 0, y: 0 }));
$("frameZoom").addEventListener("input", (e) => {
  const value = Number(e.target.value) / 100;
  updateFraming({ zoom: 1 + value ** 3 * (value < 0 ? 0.9 : 5) });
});
$("frameShapeSwitch").addEventListener("click", () => {
  state.framingShape = state.framingShape === "landscape" ? "portrait" : "landscape";
  renderPreview();
});

/* ---------- source mode switching ---------- */
function syncBatchCaptionsUi() {
  const batch = isBatchAudio();
  $("captionsCard").hidden = batch;
  $("batchCapNote").hidden = !batch;
}

function syncSourceMode() {
  const mode = state.sourceMode;
  const isAudio = mode === "audio";
  const isVid = mode === "video";
  const isExtract = mode === "extract";
  $("formView").dataset.mode = mode;
  $("audioSourceBlock").hidden = !isAudio;
  $("videoSourceBlock").hidden = !isVid;
  $("extractSourceBlock").hidden = !isExtract;
  $("groupExtractOptions").hidden = !isExtract;
  $("groupPreview").hidden = isExtract;
  $("groupTitleShape").hidden = isExtract;
  $("groupExtras").hidden = isExtract;
  $("imageRowBlock").hidden = !isAudio;
  $("textFieldsBlock").hidden = !isAudio;
  $("shapeChoiceAudio").hidden = !isAudio;
  $("shapeChoiceVideo").hidden = !isVid;
  $("groupTitleShapeText").textContent = isVid ? t("groupShapeOnly") : t("groupTitleShape");
  for (const r of document.querySelectorAll('input[name="sourceMode"]')) {
    r.checked = r.value === mode;
  }
  if (isExtract) {
    renderExtractState();
    updateMakeButtonLabel();
    return;
  }
  syncBatchCaptionsUi();
  updateMakeButtonLabel();
  renderTimelineUi();
  renderCaptionPill();
  renderCueList();
  renderBgAudioState();
  renderPreview();
}

document.querySelectorAll('input[name="sourceMode"]').forEach((r) =>
  r.addEventListener("change", () => {
    pausePreview();
    saveActiveModeState();
    state.sourceMode = r.value;
    state.playTime = 0;
    loadModeState(state.sourceMode);
    if (state.sourceMode !== "extract" && !state.timeline) {
      const d = state.sourceMode === "video" ? state.videoDuration : (state.audios.length === 1 ? state.audioDuration : 0);
      state.timeline = d > 0 ? createTimeline(d) : null;
      state.capLog = [];
    }
    hint("");
    syncSourceMode();
  }));

document.querySelectorAll('input[name="videoShape"]').forEach((r) =>
  r.addEventListener("change", () => {
    state.videoShape = r.value;
    renderPreview();
  }));

/* ---------- video file picker ---------- */
$("pickVideo").addEventListener("click", () => {
  $("videoInput").value = "";
  $("videoInput").click();
});
$("videoInput").addEventListener("change", async () => {
  const f = $("videoInput").files && $("videoInput").files[0];
  if (f) await setVideoFile(f);
});

async function setVideoFile(file) {
  if (!isVideoFile(file)) {
    hint(getLang() === "en" ? "Please choose an MP4, MOV, or WebM video file." : "اختار ملف فيديو MP4 أو MOV أو WebM.");
    return;
  }
  pausePreview();
  autosave();
  autosaveArmed.video = null;
  handleModeFileChange("video", fileSig(file));
  state.videoFile = file;
  state.videoDuration = 0;
  state.playTime = 0;
  modeStore.video.timeline = null;
  if (state.sourceMode === "video") {
    state.timeline = null;
    state.capLog = [];
  }
  videoLoad?.abort();
  const request = new AbortController();
  videoLoad = request;
  state.videoPlayableFile = null;
  state.videoStatus = "";
  state.framing.video = {};
  state.moveTarget = "media";
  selectedClip = null;
  hint("");
  renderVideoState();
  renderTimelineUi();
  renderPreview();
  let playable;
  try {
    playable = await openPreviewVideo(file, request.signal);
  } catch {
    if (request.signal.aborted) return;
    state.videoStatus = "videoPreparing";
    renderVideoState();
    try {
      const mod = await getEngine();
      const compatible = await mod.makeBrowserVideo(file, request.signal);
      if (request.signal.aborted) return;
      playable = await openPreviewVideo(compatible, request.signal);
    } catch {
      if (request.signal.aborted) return;
      state.videoStatus = "videoLoadError";
      renderVideoState();
      return;
    }
  }

  if (request.signal.aborted) return;
  state.videoPlayableFile = playable;
  state.videoStatus = "";
  state.videoDuration = previewVideoEl.duration;
  state.videoWidth = previewVideoEl.videoWidth;
  state.videoHeight = previewVideoEl.videoHeight;
  const tl = state.videoDuration > 0 ? createTimeline(state.videoDuration) : null;
  modeStore.video.timeline = tl;
  modeStore.video.capLog = [];
  if (state.sourceMode === "video") {
    state.timeline = tl;
    state.capLog = [];
  }
  renderVideoState();
  renderTimelineUi();
  renderBgAudioState();
  renderPreview();
}

function openPreviewVideo(file, signal) {
  return new Promise((resolve, reject) => {
    const video = previewVideoEl;
    if (previewVideoUrl) URL.revokeObjectURL(previewVideoUrl);
    previewVideoUrl = URL.createObjectURL(file);
    const finish = (file) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", failed);
      video.removeEventListener("loadedmetadata", loaded);
      video.removeEventListener("loadeddata", loaded);
      video.removeEventListener("error", failed);
      if (file) resolve(file);
      else reject(new Error("video-load-failed"));
    };
    const loaded = () => {
      if (video.videoWidth && video.videoHeight && Number.isFinite(video.duration) && video.duration > 0) finish(file);
    };
    const failed = () => finish();
    const timeout = setTimeout(failed, 6000);
    signal.addEventListener("abort", failed, { once: true });
    video.addEventListener("loadedmetadata", loaded);
    video.addEventListener("loadeddata", loaded);
    video.addEventListener("error", failed);
    video.src = previewVideoUrl;
    video.load();
  });
}

function renderVideoState() {
  const f = state.videoFile;
  $("pickVideo").classList.toggle("is-set", !!f);
  $("pickVideo").classList.remove("is-missing");
  $("videoAction").textContent = f ? t("changeAction") : t("pickAction");
  if (!f) {
    $("videoValue").textContent = t("videoEmpty");
  } else {
    $("videoValue").textContent = state.videoDuration
      ? `${f.name} · ${fmtDuration(state.videoDuration)}`
      : f.name;
  }
  $("videoStatus").hidden = !state.videoStatus;
  $("videoStatus").textContent = state.videoStatus ? t(state.videoStatus) : "";
  $("videoStatus").classList.toggle("is-error", state.videoStatus === "videoLoadError");
  updateMakeButtonLabel();
}

/* ---------- form wiring (Audio + Image) ---------- */
function syncTextFields() {
  const showText = state.textMode !== "none";
  $("titleField").hidden = !showText || state.audios.length > 1;
  $("nameField").hidden = !showText;
}
function syncRadios() {
  for (const r of document.querySelectorAll('input[name="textMode"]')) r.checked = r.value === state.textMode;
  for (const r of document.querySelectorAll('input[name="shape"]')) r.checked = r.value === state.shape;
  for (const r of document.querySelectorAll('input[name="videoShape"]')) r.checked = r.value === state.videoShape;
  for (const r of document.querySelectorAll('input[name="extractFormat"]')) r.checked = r.value === state.extractFormat;
  for (const r of document.querySelectorAll('input[name="extractQuality"]')) r.checked = r.value === state.extractQuality;
  syncTextFields();
}
document.querySelectorAll('input[name="textMode"]').forEach((r) =>
  r.addEventListener("change", () => {
    state.textMode = r.value;
    syncRadios();
    hint("");
    renderPreview();
  }));
document.querySelectorAll('input[name="shape"]').forEach((r) =>
  r.addEventListener("change", () => {
    state.shape = r.value;
    $("preview").dataset.shape = state.shape;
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
  pausePreview();
  extracting.audio = null;
  state.audios = [];
  state.audio = null;
  state.audioDuration = 0;
  modeStore.audio.timeline = null;
  if (state.sourceMode === "audio") state.timeline = null;
  clearModeCaptions("audio");
  if (previewAudioUrl) { URL.revokeObjectURL(previewAudioUrl); previewAudioUrl = ""; }
  previewAudioEl.removeAttribute("src");
  renderAudioState();
  renderTimelineUi();
  renderBgAudioState();
});

// A video may stand in for a recording: its sound is taken out into an M4A first.
const fromVideo = new WeakSet();
const extracting = { audio: null, bg: null };

function isPickedVideo(file) {
  if (!file?.name || file.name.startsWith(".") || file.type.startsWith("audio/")) return false;
  return file.type.startsWith("video/") || /\.(mp4|mov|m4v|mkv|avi)$/i.test(file.name);
}

/** Returns the files with every video replaced by its sound, or null when that failed or was superseded. */
async function withExtractedAudio(slot, files, valueId) {
  const run = {};
  extracting[slot] = run;
  if (!files.some(isPickedVideo)) {
    extracting[slot] = null;
    return files;
  }
  const out = [];
  const show = (ratio) => {
    if (extracting[slot] !== run) return;
    const text = `${t("extracting")} ${fmtNum(Math.round(ratio * 100))}٪`;
    $(valueId).textContent = text;
    if (slot === "bg") timelineStatus(text);
  };
  try {
    const mod = await getEngine();
    show(0);
    for (const file of files) {
      if (!isPickedVideo(file)) { out.push(file); continue; }
      const bytes = await mod.extractAudio(file, show);
      if (extracting[slot] !== run) return null;
      const audio = new File([bytes], `${file.name.replace(/\.[^.]+$/, "")}.m4a`,
        { type: "audio/mp4", lastModified: file.lastModified });
      fromVideo.add(audio);
      out.push(audio);
    }
    extracting[slot] = null;
    hint("");
    if (slot === "bg") timelineStatus("");
    return out;
  } catch (error) {
    if (extracting[slot] !== run) return null;
    console.error(error);
    extracting[slot] = null;
    if (slot === "audio") renderAudioState();
    else renderBgAudioState();
    const message = t(error.kind === "no-audio-track" ? "videoNoAudio" : "extractFailed");
    hint(message);
    if (slot === "bg") timelineStatus(message, true);
    return null;
  }
}

/** Offer the extracted sound as a file of its own. */
function setSaveLink(id, file) {
  const link = $(id);
  const wanted = file && fromVideo.has(file) ? file : null;
  if (link.savedFile === wanted) return;
  if (link.hasAttribute("href")) URL.revokeObjectURL(link.href);
  link.savedFile = wanted;
  link.hidden = !wanted;
  if (wanted) {
    link.href = URL.createObjectURL(wanted);
    link.download = wanted.name;
  } else {
    link.removeAttribute("href");
  }
}

async function setAudios(files, { fromFolder = false } = {}) {
  let valid = files.filter((file) => isAudioFile(file) || isPickedVideo(file));
  if (!valid.length) {
    hint(fromFolder
      ? (getLang() === "en" ? "No audio files found in that folder." : "المجلد ده مافيهوش ملفات صوت.")
      : (getLang() === "en" ? "Choose one or more audio files." : "اختار ملف صوت واحد أو أكتر."));
    return;
  }
  pausePreview();
  valid = await withExtractedAudio("audio", valid, "audioValue");
  if (!valid) return;
  autosave();
  autosaveArmed.audio = null;
  const ordered = valid.length > 1 ? sortFilesNaturally(valid) : valid;
  if (ordered.length === 1) {
    handleModeFileChange("audio", fileSig(ordered[0]));
  } else {
    handleModeFileChange("audio", null, { isBatch: true });
  }
  state.audios = ordered.map((file) => ({ file, title: titleFromFile(file), shape: null }));
  state.audio = state.audios[0].file;
  state.audioDuration = 0;
  state.playTime = 0;
  modeStore.audio.timeline = null;
  modeStore.audio.capLog = [];
  if (state.sourceMode === "audio") {
    state.timeline = null;
    state.capLog = [];
  }
  hint("");

  if (previewAudioUrl) { URL.revokeObjectURL(previewAudioUrl); previewAudioUrl = ""; }
  if (state.audios.length === 1) {
    previewAudioUrl = URL.createObjectURL(state.audios[0].file);
    previewAudioEl.src = previewAudioUrl;
    previewAudioEl.load();
  }

  await renderAudioState();
  warmEngine();
}

function updateMakeButtonLabel() {
  if (state.sourceMode === "extract") {
    const n = state.extractVideos.length;
    if (n > 1) {
      $("makeBtnLabel").textContent = getLang() === "en"
        ? `Extract ${fmtNum(n)} Audio Files`
        : `استخراج ${fmtNum(n)} ملفات صوت`;
    } else {
      $("makeBtnLabel").textContent = t("extractAudioBtn");
    }
    return;
  }
  if (state.sourceMode === "audio" && state.audios.length > 1) {
    $("makeBtnLabel").textContent = getLang() === "en"
      ? `Create ${fmtNum(state.audios.length)} Videos`
      : `اعمل ${fmtNum(state.audios.length)} فيديوهات`;
  } else {
    $("makeBtnLabel").textContent = t("makeVideo");
  }
}

/* ---------- Video to Audio mode ---------- */
let extractAppendMode = false;
$("pickExtractVideos").addEventListener("click", () => {
  extractAppendMode = false;
  $("extractVideoInput").value = "";
  $("extractVideoInput").click();
});
$("addMoreExtractVideos").addEventListener("click", () => {
  extractAppendMode = true;
  $("extractVideoInput").value = "";
  $("extractVideoInput").click();
});
$("extractVideoInput").addEventListener("change", () => {
  const files = $("extractVideoInput").files ? [...$("extractVideoInput").files] : [];
  if (!files.length) return;
  const valid = files.filter((f) => isVideoFile(f));
  if (!valid.length) {
    hint(getLang() === "en" ? "Please choose one or more video files." : "اختار ملف فيديو واحد أو أكتر.");
    return;
  }
  if (extractAppendMode && state.extractVideos.length) {
    const seen = new Set(state.extractVideos.map(fileSig));
    for (const f of valid) {
      if (!seen.has(fileSig(f))) {
        state.extractVideos.push(f);
        seen.add(fileSig(f));
      }
    }
  } else {
    state.extractVideos = valid;
  }
  hint("");
  renderExtractState();
  warmEngine();
});
$("clearExtractVideos").addEventListener("click", () => {
  state.extractVideos = [];
  hint("");
  renderExtractState();
});
document.querySelectorAll('input[name="extractFormat"]').forEach((r) =>
  r.addEventListener("change", () => {
    if (!AUDIO_FORMATS.includes(r.value)) return;
    state.extractFormat = r.value;
    prefs.set("extractFormat", r.value);
    renderExtractState();
  }));
document.querySelectorAll('input[name="extractQuality"]').forEach((r) =>
  r.addEventListener("change", () => {
    if (!AUDIO_QUALITIES.includes(r.value)) return;
    state.extractQuality = r.value;
    prefs.set("extractQuality", r.value);
  }));

function extractStageLabel(stage) {
  const key = String(stage || "").toLowerCase();
  if (key.includes("load") || key.includes("download") || key.includes("prepare")) return t("extractStagePrepare");
  if (key.includes("read") || key.includes("probe")) return t("extractStageRead");
  if (key.includes("encode") || key.includes("convert") || key.includes("transcode")) return t("extractStageEncode");
  if (key.includes("done") || key.includes("finish") || key.includes("final")) return t("extractStageDone");
  return t("extractStageExtract");
}

function renderExtractState() {
  const files = state.extractVideos;
  const count = files.length;
  $("pickExtractVideos").classList.toggle("is-set", count > 0);
  $("pickExtractVideos").classList.remove("is-missing");
  $("extractVideosAction").textContent = count > 0 ? t("changeAction") : t("pickAction");
  $("extractTools").hidden = count === 0;
  $("extractFormatHint").textContent = state.extractFormat === "m4a" ? t("extractHintM4a") : t("extractHintMp3");

  if (count === 0) {
    $("extractVideosValue").textContent = t("extractVideosEmpty");
    $("extractListBox").hidden = true;
    $("extractList").textContent = "";
    updateMakeButtonLabel();
    return;
  }

  $("extractVideosValue").textContent = count === 1
    ? `${files[0].name} · ${fmtSize(files[0].size)}`
    : (getLang() === "en" ? `${fmtNum(count)} videos selected` : `تم اختيار ${fmtNum(count)} فيديوهات`);

  $("extractCount").textContent = getLang() === "en"
    ? `${fmtNum(count)} ${count === 1 ? "video" : "videos"} ready`
    : (count === 1 ? "فيديو واحد جاهز للاستخراج" : `${fmtNum(count)} فيديوهات جاهزة للاستخراج`);

  const list = $("extractList");
  list.textContent = "";
  files.forEach((file, idx) => {
    const li = document.createElement("li");
    li.className = "batch-item";
    const row = document.createElement("div");
    row.className = "batch-row";

    const num = document.createElement("span");
    num.className = "batch-idx";
    num.textContent = fmtNum(idx + 1);

    const info = document.createElement("div");
    info.className = "extract-item-info";
    const nameEl = document.createElement("span");
    nameEl.className = "batch-name";
    nameEl.textContent = file.name;
    const targetEl = document.createElement("span");
    targetEl.className = "extract-item-target";
    targetEl.textContent = `→ ${suggestedAudioFilename(file.name, state.extractFormat)} · ${fmtSize(file.size)}`;
    info.append(nameEl, targetEl);

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "batch-rm";
    rm.setAttribute("aria-label", getLang() === "en" ? `Remove ${file.name}` : `حذف ${file.name}`);
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      state.extractVideos.splice(idx, 1);
      renderExtractState();
    });

    row.append(num, info, rm);
    li.append(row);
    list.append(li);
  });
  $("extractListBox").hidden = false;
  updateMakeButtonLabel();
}

async function renderAudioState() {
  const count = state.audios.length;
  state.audio = count ? state.audios[0].file : null;
  $("pickAudio").classList.toggle("is-set", count > 0);
  $("pickAudio").classList.remove("is-missing");
  $("audioAction").textContent = count > 0 ? t("changeAction") : t("pickAction");
  $("clearAudios").hidden = count <= 1;
  syncBatchCaptionsUi();

  if (count === 0) {
    $("audioValue").textContent = t("audioEmpty");
    $("batchBox").hidden = true;
    $("batchList").textContent = "";
    syncTextFields();
    updateMakeButtonLabel();
    renderPreview();
    return;
  }

  if (count === 1) {
    const file = state.audios[0].file;
    $("audioValue").textContent = state.audioDuration ? `${file.name} · ${fmtDuration(state.audioDuration)}` : file.name;
    $("batchBox").hidden = true;
    $("batchList").textContent = "";
    syncTextFields();
    updateMakeButtonLabel();
    if (!$("title").value) {
      const base = titleFromFile(file);
      if (base && !fromVideo.has(file) && base !== "فيديو" && base !== "درس" && !/^(rec|record|audio|voice|ptt|aud)[\s\d-]*/i.test(base) && !/^\d[\d\s]*$/.test(base)) {
        $("title").value = base;
      }
    }
    renderPreview();
    if (!state.audioDuration) {
      const d = await probeMediaDuration(file, "audio");
      if (state.audios.length === 1 && state.audios[0].file === file && d) {
        state.audioDuration = d;
        const tl = createTimeline(d);
        modeStore.audio.timeline = tl;
        modeStore.audio.capLog = [];
        if (state.sourceMode === "audio") {
          state.timeline = tl;
          state.capLog = [];
        }
        $("audioValue").textContent = `${file.name} · ${fmtDuration(d)}`;
        renderTimelineUi();
        renderBgAudioState();
        renderPreview();
      }
    }
    return;
  }

  // Multi-file / folder batch mode
  $("audioValue").textContent = getLang() === "en"
    ? `${fmtNum(count)} recordings ready`
    : `${fmtNum(count)} تسجيلات جاهزة للتحويل`;
  $("batchCount").textContent = getLang() === "en"
    ? `Selected recordings (${fmtNum(count)})`
    : `التسجيلات المختارة (${fmtNum(count)})`;
  $("batchBox").hidden = false;
  syncTextFields();
  updateMakeButtonLabel();

  const SHAPE_NAMES = {
    landscape: t("shapeLandscape"),
    portrait: t("shapePortrait"),
    both: t("shapeBoth"),
  };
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
    num.textContent = fmtNum(idx + 1);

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
      name.replaceWith(inp);
      inp.focus();
      inp.select();
      const commit = () => {
        if (!editing) return;
        editing = false;
        const val = inp.value.trim();
        if (val) entry.title = val;
        name.textContent = entry.title;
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
      { v: null, label: getLang() === "en" ? "Default" : "الأساسي" },
      { v: "landscape", label: t("shapeLandscape") },
      { v: "portrait", label: t("shapePortrait") },
      { v: "both", label: t("shapeBoth") },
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
      if (state.audios.length === 1) {
        handleModeFileChange("audio", fileSig(state.audios[0].file));
        state.audioDuration = 0;
        if (previewAudioUrl) { URL.revokeObjectURL(previewAudioUrl); previewAudioUrl = ""; }
        previewAudioUrl = URL.createObjectURL(state.audios[0].file);
        previewAudioEl.src = previewAudioUrl;
        previewAudioEl.load();
      } else if (state.audios.length === 0) {
        clearModeCaptions("audio");
      }
      renderAudioState();
    });

    actions.append(editBtn, shapeBtn, rm);
    row.append(num, name, tag, actions);
    li.append(row, panel);
    list.append(li);
  });
  renderTimelineUi();
  renderPreview();
}

/* ---------- Image picking & crop ---------- */
const cropRatio = () => (state.shape === "both" ? "free" : state.shape);
let cropMod = null;
async function askCrop(img, start) {
  cropMod = cropMod || (await import("./crop.js"));
  return cropMod.openCrop(img, start, start ? "free" : cropRatio());
}

$("pickImage").addEventListener("click", () => $("imageInput").click());
async function adoptImage(blob) {
  const picked = await shrinkImage(blob);
  state.moveTarget = "media";
  setImage(picked.blob, picked.img, null);
  idb.set("lastImage", picked.blob);
  idb.set("lastCrop", undefined);
}
$("imageInput").addEventListener("change", async () => {
  const f = $("imageInput").files && $("imageInput").files[0];
  $("imageInput").value = "";
  if (!f) return;
  try {
    await adoptImage(f);
  } catch {
    hint(getLang() === "en" ? "Could not open this image. Try another one." : "الصورة دي مافتحتش. جرّب صورة تانية.");
  }
});
$("cropImage").addEventListener("click", async () => {
  if (!state.image) return;
  const crop = await askCrop(state.image, state.crop);
  if (crop === undefined) return;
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
  if (blob !== state.imageBlob) state.framing.audio = {};
  state.imageBlob = blob;
  state.image = img;
  state.crop = img ? crop : null;
  paintThumb();
  $("imageValue").textContent = blob ? t("imageLast") : t("imageNone");
  $("pickImage").textContent = blob ? t("changeAction") : t("pickImage");
  $("cropImage").hidden = !blob;
  $("clearImage").hidden = !blob;
  $("imageRow").classList.toggle("has-image", !!blob);
  renderPreview();
}

/* ---------- STUDIO PANEL 1: TRIM & SPLIT TIMELINE ---------- */
let selectedClip = null;
const timelineView = bindTimelineView({
  seek: seekMediaToEditedTime,
  select: (item) => { selectedClip = item.id; renderTrackEditor(); },
  move: moveTimelineItem,
  trim: trimTimelineEdge,
});

/** Returns false when the end did not move. */
function moveTrim(edge, time) {
  if (!state.timeline || !setTrim(state.timeline, edge, time)) return false;
  // Trimming leaves the captions alone; the empty entry keeps their undo log in step.
  state.capLog = pushCaptionLog(state.capLog, { kind: "none" });
  renderTimelineUi();
  return true;
}

function trimTimelineEdge(edge, time) {
  if (!state.timeline) return;
  pausePreview();
  moveTrim(edge, time);
  const kept = getTrim(state.timeline);
  seekMediaToEditedTime(edge === "start" ? kept.start : kept.end - 0.05);
}

function syncTimelinePlayhead() {
  timelineView.updateTime(state.playTime, state.playing);
}

function renderTrackEditor() {
  const tl = state.timeline;
  const duration = activeMediaDuration();
  const ranges = tl ? getSegmentRanges(tl) : [];
  const isVideo = state.sourceMode === "video";
  const main = ranges.map((clip, index) => ({
    id: clip.id, index, start: clip.editStart, end: clip.editEnd,
    label: ranges.length === 1
      ? (isVideo ? state.videoFile?.name : state.audio?.name) || t("timelineImage")
      : `${t("timelineClip")} ${fmtNum(index + 1)}`,
  }));
  const bgStart = backgroundStart(duration);
  const bgLength = state.bgLoop ? Infinity : state.bgAudioDuration;
  const sound = state.bgAudioDuration > 0 ? [{
    id: "background",
    start: bgStart,
    end: Math.min(duration, bgStart + bgLength),
    length: bgLength,
    label: state.bgAudioFile.name,
  }] : [];
  const captions = state.cues.filter((cue) => !cue.sample && cue.start < duration)
    .map((cue) => ({
      id: cue.id, start: cue.start, end: Math.min(cue.end, duration),
      label: cue.ar || cue.en || t("timelineCaptions"),
    }));
  if (!ranges.some((r) => r.id === selectedClip)) selectedClip = null;
  timelineView.render({
    canTrim: Boolean(tl && duration > 0.5 && (isVideo || state.audios.length === 1)),
    trim: tl ? getTrim(tl) : { start: 0, end: duration },
    duration: main.length ? duration : 0,
    main, sound, captions, isVideo, selected: selectedClip, undo: canUndo(tl),
    actions: {
      sound: () => $("pickBgAudio").click(),
      captions: () => $("importSrtBtn").click(),
    },
  });
}

function moveTimelineItem(track, item, position) {
  pausePreview();
  if (track === "main") {
    const tl = state.timeline;
    if (!tl) return;
    const before = getSegmentRanges(tl);
    if (!moveSegment(tl, item.index, position)) return;
    selectedClip = item.id;
    const after = getSegmentRanges(tl);
    const shifted = moveCuesWithSegments(state.cues, before, after);
    state.cues = shifted.cues;
    state.capLog = pushCaptionLog(state.capLog, shifted.entry);
    renderTimelineUi();
    renderCueList();
    seekMediaToEditedTime(after[position].editStart);
  } else if (track === "sound") {
    state.bgStart = +position.toFixed(3);
    renderBgAudioState();
    seekMediaToEditedTime(state.bgStart);
  } else {
    const cue = state.cues.find((cue) => cue.id === item.id);
    if (!cue) return;
    const moved = shiftCue(cue, +position.toFixed(3) - cue.start);
    state.cues = state.cues.map((cue) => cue.id === item.id ? moved : cue)
      .sort((a, b) => a.start - b.start);
    renderCueList();
    seekMediaToEditedTime(moved.start);
  }
}

$("timelineSplit").addEventListener("click", () => $("splitHereBtn").click());
$("timelineUndo").addEventListener("click", () => $("trimUndoBtn").click());
$("timelineRemove").addEventListener("click", () => {
  const index = state.timeline?.segments.findIndex((clip) => clip.id === selectedClip);
  if (index >= 0) removeTimelineSegment(index);
});

function removeTimelineSegment(index) {
  pausePreview();
  const res = deleteSegment(state.timeline, index);
  if (!res.ok) {
    hint(t("trimKeepOneHint"));
    return;
  }
  const cut = applyCutToCues(state.cues, res.cutStart, res.cutEnd, ensureWordTimings);
  state.cues = cut.cues;
  state.capLog = pushCaptionLog(state.capLog, cut.entry);
  renderCueList();
  renderCaptionPill();
  renderTimelineUi();
  renderBgAudioState();
  seekMediaToEditedTime(res.cutStart);
}

function renderTimelineUi() {
  const tl = state.timeline;
  const canTrim = Boolean(tl && tl.sourceDuration > 0 && (state.sourceMode === "video" || state.audios.length === 1));
  $("trimCard").hidden = !canTrim;
  renderTrackEditor();
  if (!canTrim) return;

  const ranges = getSegmentRanges(tl);
  const kept = getTrim(tl);
  const total = kept.end - kept.start;
  const edited = hasEdits(tl) || hasTrim(tl);

  const pill = $("trimPill");
  pill.classList.toggle("is-active", edited);
  if (edited && ranges.length > 1) {
    pill.textContent = getLang() === "en"
      ? `${fmtNum(ranges.length)} clips · ${fmtDuration(total)}`
      : `${fmtNum(ranges.length)} مقاطع · ${fmtDuration(total)}`;
  } else {
    pill.textContent = fmtDuration(total);
  }

  $("trimUndoBtn").disabled = !canUndo(tl);
  $("trimResetBtn").disabled = !edited;

  // Segment list with jump-to & remove buttons (for deleting middle sections!)
  const list = $("segList");
  list.textContent = "";
  ranges.forEach((r, idx) => {
    const li = document.createElement("li");
    li.className = "seg-item";

    const topRow = document.createElement("div");
    topRow.className = "seg-item-top";

    const num = document.createElement("span");
    num.className = "seg-item-idx";
    num.textContent = fmtNum(idx + 1);

    const info = document.createElement("div");
    info.className = "seg-item-info";
    const rng = document.createElement("span");
    rng.className = "seg-item-range";
    rng.textContent = `${fmtTimecodeShort(r.srcStart)} → ${fmtTimecodeShort(r.srcEnd)}`;
    const durEl = document.createElement("span");
    durEl.className = "seg-item-dur";
    durEl.textContent = getLang() === "en"
      ? `Duration: ${fmtTimecodeShort(r.dur)}`
      : `المدة: ${fmtTimecodeShort(r.dur)}`;
    info.append(rng, durEl);
    topRow.append(num, info);

    const actionsRow = document.createElement("div");
    actionsRow.className = "seg-item-actions";

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "cue-mini-btn";
    playBtn.textContent = t("capJump");
    playBtn.addEventListener("click", () => {
      seekMediaToEditedTime(r.editStart + 0.02);
      startPreviewPlayback();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "cue-mini-btn is-del";
    delBtn.textContent = t("trimDeleteSeg");
    delBtn.disabled = ranges.length <= 1;
    delBtn.addEventListener("click", () => removeTimelineSegment(idx));

    actionsRow.append(playBtn, delBtn);
    li.append(topRow, actionsRow);
    list.append(li);
  });

  for (const r of document.querySelectorAll('input[name="cutTransition"]')) {
    r.checked = r.value === tl.transition;
  }
}

$("splitHereBtn").addEventListener("click", () => {
  if (!state.timeline) return;
  pausePreview();
  const res = splitAtEditTime(state.timeline, state.playTime);
  if (!res.ok) {
    hint(getLang() === "en"
      ? "Move the scrubber inside a clip (away from edges) to split it."
      : "حرّك المؤشر جوه المقطع (بعيد عن البداية والنهاية) عشان تقسّمه.");
    return;
  }
  state.capLog = pushCaptionLog(state.capLog, { kind: "none" });
  selectedClip = state.timeline.segments[res.newSegIndex].id;
  hint("");
  renderTimelineUi();
  renderPreview();
});

for (const [id, edge] of [["trimStartBtn", "start"], ["trimEndBtn", "end"]]) {
  $(id).addEventListener("click", () => {
    if (!state.timeline) return;
    pausePreview();
    if (moveTrim(edge, state.playTime)) renderPreview();
  });
}

$("trimUndoBtn").addEventListener("click", () => {
  if (!state.timeline) return;
  pausePreview();
  if (undoTimeline(state.timeline)) {
    const undone = undoCuesWithLog(state.cues, state.capLog, ensureWordTimings);
    state.cues = undone.cues;
    state.capLog = undone.log;
    renderCueList();
    renderCaptionPill();
    renderTimelineUi();
    renderBgAudioState();
    seekMediaToEditedTime(Math.min(state.playTime, editedDuration(state.timeline)));
  }
});

$("trimResetBtn").addEventListener("click", () => {
  if (!state.timeline) return;
  pausePreview();
  if (resetTimeline(state.timeline)) {
    const resetRes = resetCuesWithLog(state.cues, state.capLog, ensureWordTimings);
    state.cues = resetRes.cues;
    state.capLog = resetRes.log;
    renderCueList();
    renderCaptionPill();
    renderTimelineUi();
    renderBgAudioState();
    seekMediaToEditedTime(0);
  }
});

document.querySelectorAll('input[name="cutTransition"]').forEach((r) =>
  r.addEventListener("change", () => {
    if (state.timeline) state.timeline.transition = r.value;
    renderPreview();
  }));

/* ---------- STUDIO PANEL 2: AUTOMATED CAPTIONS ---------- */
function syncCaptionSubblocks() {
  const hideExtra = !state.captionsEnabled && state.cues.length === 0;
  $("capStyleBlock").hidden = hideExtra;
  $("capTextBlock").hidden = hideExtra;
  $("capDangerZone").hidden = state.cues.length === 0;
  $("capSampleNotice").hidden = !hasSampleCues(state.cues);
}

function renderCaptionPill() {
  const pill = $("captionsPill");
  const active = isCaptionsActive();
  pill.classList.toggle("is-active", active);
  if (active) {
    pill.textContent = getLang() === "en"
      ? `${fmtNum(state.cues.length)} lines`
      : `${fmtNum(state.cues.length)} سطر`;
  } else if (state.captionsEnabled) {
    pill.textContent = t("capOn");
  } else {
    pill.textContent = t("capOff");
  }
  for (const r of document.querySelectorAll('input[name="captionsEnabled"]')) {
    r.checked = (r.value === "on") === state.captionsEnabled;
  }
  syncCaptionSubblocks();
}

document.querySelectorAll('input[name="captionsEnabled"]').forEach((r) =>
  r.addEventListener("change", () => {
    state.captionsEnabled = r.value === "on";
    if (state.captionsEnabled && !state.cues.length) {
      // Load sample cues automatically (flagged sample:true so they cannot be exported by accident)
      state.cues = makeSampleCues();
      state.capLog = neutralizeCaptionLog(state.capLog);
      renderCueList();
    }
    if (state.captionsEnabled) state.moveTarget = "caption";
    hint("");
    renderCaptionPill();
    renderPreview();
  }));

// Visual 6-style picker
function buildStyleCards() {
  const grid = $("captionStyleGrid");
  grid.textContent = "";
  const en = getLang() === "en";
  for (const st of CAPTION_STYLES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "style-card" + (state.captionStyle === st.id ? " is-selected" : "");
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(state.captionStyle === st.id));
    btn.style.setProperty("--hl-color", state.highlightColor);

    const prev = document.createElement("div");
    prev.className = "style-preview" + (st.backdrop ? " is-backdrop" : "") + (st.stroke ? " is-stroke" : "");
    const inner = document.createElement("div");
    inner.className = "style-preview-inner";

    const ar = document.createElement("div");
    ar.className = "style-preview-ar";
    ar.style.fontFamily = st.arFont;
    ar.style.fontWeight = String(st.arWeight);
    if (st.textColor) ar.style.color = st.textColor;

    if (st.karaoke) {
      const words = st.sampleAr.split(" ");
      words.forEach((w, idx) => {
        const sp = document.createElement("span");
        sp.textContent = (idx ? " " : "") + w;
        if (idx === 1) sp.className = "kw-active";
        else if (idx > 1) sp.className = "kw-muted";
        ar.append(sp);
      });
    } else {
      ar.textContent = st.sampleAr;
    }
    inner.append(ar);

    if (st.divider) {
      const rule = document.createElement("div");
      rule.className = "style-preview-rule";
      rule.style.margin = "3px auto";
      inner.append(rule);
    }

    const enEl = document.createElement("div");
    enEl.className = "style-preview-en";
    enEl.style.fontFamily = st.enFont;
    enEl.style.fontStyle = st.enStyle || "normal";
    enEl.style.fontWeight = String(st.enWeight || 400);
    enEl.textContent = st.sampleEn;
    inner.append(enEl);

    prev.append(inner);

    const meta = document.createElement("div");
    meta.className = "style-meta";
    const nameEl = document.createElement("span");
    nameEl.className = "style-name";
    nameEl.textContent = en ? st.nameEn : st.nameAr;
    const descEl = document.createElement("span");
    descEl.className = "style-desc";
    descEl.textContent = en ? st.descEn : st.descAr;
    meta.append(nameEl, descEl);

    btn.append(prev, meta);
    btn.addEventListener("click", () => {
      state.captionStyle = st.id;
      prefs.set("capStyle", st.id);
      if (!state.captionsEnabled) {
        state.captionsEnabled = true;
        if (!state.cues.length) {
          state.cues = makeSampleCues();
          state.capLog = neutralizeCaptionLog(state.capLog);
          renderCueList();
        }
        renderCaptionPill();
      }
      buildStyleCards();
      renderPreview();
    });
    grid.append(btn);
  }
}

// Highlight color swatches + custom color input
function buildHighlightSwatches() {
  const row = $("highlightSwatches");
  // Keep custom color picker at the end
  const customLabel = row.querySelector(".custom-color");
  for (const old of row.querySelectorAll(".swatch")) old.remove();

  for (const sw of HIGHLIGHT_SWATCHES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch" + (state.highlightColor.toLowerCase() === sw.hex.toLowerCase() ? " is-on" : "");
    b.style.background = sw.hex;
    b.setAttribute("aria-label", getLang() === "en" ? sw.nameEn : sw.nameAr);
    b.addEventListener("click", () => applyHighlightColor(sw.hex));
    row.insertBefore(b, customLabel);
  }
  $("highlightColorInput").value = state.highlightColor;
  $("highlightHex").textContent = state.highlightColor.toUpperCase();
}

function applyHighlightColor(hex) {
  state.highlightColor = hex;
  prefs.set("capHlColor", hex);
  buildHighlightSwatches();
  buildStyleCards();
  renderPreview();
}

$("highlightColorInput").addEventListener("input", (e) => {
  applyHighlightColor(e.target.value);
});

// Font override, language mode, size slider, quick positions
$("capFontOverride").value = state.captionFont;
$("capFontOverride").addEventListener("change", (e) => {
  state.captionFont = e.target.value;
  prefs.set("capFont", state.captionFont);
  renderPreview();
});

$("capLangMode").value = state.captionLangMode;
$("capLangMode").addEventListener("change", (e) => {
  state.captionLangMode = e.target.value;
  prefs.set("capLangMode", state.captionLangMode);
  renderPreview();
});

$("capSizeSlider").value = String(state.captionSize);
$("capSizeVal").textContent = `${state.captionSize}%`;
$("capSizeSlider").addEventListener("input", (e) => {
  state.captionSize = Number(e.target.value) || 100;
  $("capSizeVal").textContent = `${state.captionSize}%`;
  prefs.set("capSize", String(state.captionSize));
  renderPreview();
});

function syncPosPresetChips() {
  for (const b of document.querySelectorAll("#capPosPresets .chip-btn")) {
    const p = POSITION_PRESETS[b.dataset.pos];
    const match = p && Math.abs(state.captionPos.x - p.x) < 0.03 && Math.abs(state.captionPos.y - p.y) < 0.03;
    b.classList.toggle("is-on", !!match);
  }
}
for (const b of document.querySelectorAll("#capPosPresets .chip-btn")) {
  b.addEventListener("click", () => {
    const p = POSITION_PRESETS[b.dataset.pos];
    if (!p) return;
    state.captionPos = { ...p };
    saveCapPos();
    syncPosPresetChips();
    renderPreview();
  });
}

/* ---------- AI Provider Key Persistence & Generation ---------- */
const aiProviderEl = $("aiProvider");
const aiKeyEl = $("aiApiKey");

function loadSavedAiKey() {
  const prov = aiProviderEl.value || "gemini";
  aiKeyEl.value = prefs.get(`aiKey.${prov}`, "");
}
aiProviderEl.value = prefs.get("aiProvider", "gemini");
loadSavedAiKey();

aiProviderEl.addEventListener("change", () => {
  prefs.set("aiProvider", aiProviderEl.value);
  loadSavedAiKey();
});
aiKeyEl.addEventListener("input", () => {
  prefs.set(`aiKey.${aiProviderEl.value}`, aiKeyEl.value.trim());
});
$("toggleKeyVis").addEventListener("click", () => {
  aiKeyEl.type = aiKeyEl.type === "password" ? "text" : "password";
});

function setAiStatus(msg, isError = false) {
  const el = $("aiStatus");
  el.textContent = msg;
  el.classList.toggle("is-error", isError);
  el.hidden = !msg;
}

function setAiWarning(msg) {
  const el = $("aiWarning");
  el.textContent = msg;
  el.hidden = !msg;
}

let aiGenSeq = 0;

$("aiGenerateBtn").addEventListener("click", async () => {
  const mediaFile = state.sourceMode === "video" ? state.videoFile : (state.audios[0] && state.audios[0].file);
  if (!mediaFile) {
    setAiStatus(t("capAiNeedMedia"), true);
    return;
  }
  const key = aiKeyEl.value.trim();
  if (!key) {
    setAiStatus(
      getLang() === "en" ? "Paste your Gemini, Groq, or OpenAI API key first." : "الصق مفتاح الـ API الأول (تقدر تجيب مفتاح Gemini أو Groq مجاناً في دقيقة).",
      true,
    );
    aiKeyEl.focus();
    return;
  }

  const reqSeq = ++aiGenSeq;
  const reqMode = state.sourceMode;
  const reqFileSig = fileSig(mediaFile);
  const reqTimelineSig = timelineSig(state.timeline);
  const reqHasEdits = Boolean(state.timeline && hasEdits(state.timeline));
  const reqSegments = reqHasEdits ? state.timeline.segments.map((s) => ({ ...s })) : null;
  const reqDuration = activeMediaDuration();
  const fileStillMatches = () => currentActiveFileSig(reqMode) === reqFileSig;
  const isViewingReqMode = () => state.sourceMode === reqMode && fileStillMatches();

  const btn = $("aiGenerateBtn");
  btn.disabled = true;
  $("aiGenerateLabel").textContent = t("capGenerating");
  setAiStatus(t("capGenerating"), false);
  setAiWarning("");

  try {
    const res = await generateAutoCaptions({
      provider: aiProviderEl.value,
      apiKey: key,
      mediaFile,
      isVideo: reqMode === "video",
      hasEdits: reqHasEdits,
      durationSec: reqDuration,
      extractSpeechAudio: async (file) => {
        const mod = await getEngine();
        if (!mod.isLoaded()) {
          if (reqSeq === aiGenSeq && isViewingReqMode()) {
            setAiStatus(getLang() === "en" ? "Loading audio extractor…" : "جاري تجهيز أداة استخراج الصوت…");
          }
          await mod.load();
        }
        return mod.extractSpeechAudio(file, reqSegments);
      },
      sliceAudioChunks: async (audioBlob, durSec, chunkSec) => {
        const mod = await getEngine();
        if (!mod.isLoaded()) await mod.load();
        return mod.sliceAudioChunks(audioBlob, durSec, chunkSec);
      },
      onStatus: (m) => {
        if (reqSeq === aiGenSeq && isViewingReqMode()) setAiStatus(m, false);
      },
    });

    if (reqSeq !== aiGenSeq) return;
    if (!fileStillMatches()) {
      if (state.sourceMode === reqMode) {
        setAiStatus(t("capAiDiscarded"), false);
        setAiWarning("");
      }
      return;
    }

    const cues = res && Array.isArray(res.cues) ? res.cues : [];
    if (!cues.length) throw new Error(t("capAiNoSpeech"));

    const curTl = state.sourceMode === reqMode ? state.timeline : modeStore[reqMode].timeline;
    const cutsChanged = timelineSig(curTl) !== reqTimelineSig;
    const warnParts = [];
    if (res && res.warning) warnParts.push(res.warning);
    if (cutsChanged) warnParts.push(t("capAiCutsChangedWarn"));
    const finalWarn = warnParts.join(" ");
    const doneMsg = getLang() === "en"
      ? `Generated ${fmtNum(cues.length)} caption lines! You can edit any line below.`
      : `تم توليد ${fmtNum(cues.length)} سطر كابشنز بنجاح! تقدر تعدّل أي سطر تحت.`;

    if (state.sourceMode === reqMode) {
      state.cues = cues;
      state.captionsEnabled = true;
      state.capLog = neutralizeCaptionLog(state.capLog);
      state.moveTarget = "caption";
      hint("");
      setAiStatus(doneMsg, false);
      setAiWarning(finalWarn);
      saveActiveModeState();
      renderCaptionPill();
      renderCueList();
      renderPreview();
    } else {
      // User switched to the other mode while generating, but reqMode's file still matches: store it there!
      const slot = modeStore[reqMode];
      slot.cues = cues;
      slot.enabled = true;
      slot.capLog = neutralizeCaptionLog(slot.capLog);
      slot.aiStatus = doneMsg;
      slot.aiStatusErr = false;
      slot.aiWarning = finalWarn;
    }
  } catch (err) {
    console.error("[ai-captions]", err);
    if (reqSeq !== aiGenSeq) return;
    if (!fileStillMatches()) {
      if (state.sourceMode === reqMode) {
        setAiStatus(t("capAiDiscarded"), false);
        setAiWarning("");
      }
    } else if (state.sourceMode === reqMode) {
      setAiStatus(String(err.message || err), true);
    } else {
      modeStore[reqMode].aiStatus = String(err.message || err);
      modeStore[reqMode].aiStatusErr = true;
    }
  } finally {
    if (reqSeq === aiGenSeq) {
      btn.disabled = false;
      $("aiGenerateLabel").textContent = t("capGenerateBtn");
    }
  }
});

/* ---------- Caption Import / Paste / Copy Prompt / Sample / Export ---------- */
$("importSrtBtn").addEventListener("click", () => {
  timelineStatus("");
  $("srtInput").value = "";
  $("srtInput").click();
});
$("srtInput").addEventListener("change", async () => {
  const f = $("srtInput").files && $("srtInput").files[0];
  if (!f) return;
  const txt = await f.text();
  const parsed = parseCaptionInput(txt);
  if (!parsed.length) {
    const message = getLang() === "en" ? "Could not read captions from that file." : "ماقدرناش نقرأ كابشنز من الملف ده.";
    setAiStatus(message, true);
    timelineStatus(message, true);
    return;
  }
  state.cues = parsed;
  state.captionsEnabled = true;
  state.capLog = neutralizeCaptionLog(state.capLog);
  state.moveTarget = "caption";
  hint("");
  setAiWarning("");
  setAiStatus(getLang() === "en" ? `Imported ${fmtNum(parsed.length)} caption lines.` : `تم استيراد ${fmtNum(parsed.length)} سطر.`, false);
  renderCaptionPill();
  renderCueList();
  renderPreview();
});

$("importEnSrtBtn").addEventListener("click", () => {
  $("enSrtInput").value = "";
  $("enSrtInput").click();
});
$("enSrtInput").addEventListener("change", async () => {
  const f = $("enSrtInput").files && $("enSrtInput").files[0];
  if (!f) return;
  const txt = await f.text();
  state.cues = mergeEnglishSrt(state.cues, txt);
  state.captionsEnabled = state.cues.length > 0;
  setAiStatus(getLang() === "en" ? "Merged English translation SRT." : "تم دمج ملف الترجمة الإنجليزية.", false);
  renderCaptionPill();
  renderCueList();
  renderPreview();
});

$("pasteCaptionsBtn").addEventListener("click", () => {
  $("capOtherWays").open = true;
  $("pasteBox").hidden = !$("pasteBox").hidden;
  if (!$("pasteBox").hidden) $("pasteTextarea").focus();
});
$("pasteCancelBtn").addEventListener("click", () => {
  $("pasteBox").hidden = true;
});
$("pasteApplyBtn").addEventListener("click", () => {
  const parsed = parseCaptionInput($("pasteTextarea").value);
  if (!parsed.length) {
    setAiStatus(getLang() === "en" ? "Paste valid SRT or JSON captions." : "الصق نص SRT أو JSON صحيح.", true);
    return;
  }
  state.cues = parsed;
  state.captionsEnabled = true;
  state.capLog = neutralizeCaptionLog(state.capLog);
  state.moveTarget = "caption";
  hint("");
  $("pasteBox").hidden = true;
  $("pasteTextarea").value = "";
  setAiWarning("");
  setAiStatus(getLang() === "en" ? `Applied ${fmtNum(parsed.length)} caption lines.` : `تم تطبيق ${fmtNum(parsed.length)} سطر.`, false);
  renderCaptionPill();
  renderCueList();
  renderPreview();
});

$("copyPromptBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(getExternalAiPrompt());
    setAiStatus(t("capPromptCopied"), false);
  } catch {
    $("capOtherWays").open = true;
    $("pasteBox").hidden = false;
    $("pasteTextarea").value = getExternalAiPrompt();
    $("pasteTextarea").select();
    setAiStatus(t("capPromptCopied"), false);
  }
});

$("loadSampleBtn").addEventListener("click", () => {
  if (hasRealCaptions() && !window.confirm(t("capConfirmSample"))) return;
  state.cues = makeSampleCues();
  state.captionsEnabled = true;
  state.capLog = neutralizeCaptionLog(state.capLog);
  state.moveTarget = "caption";
  setAiStatus("", false);
  setAiWarning("");
  renderCaptionPill();
  renderCueList();
  renderPreview();
});

$("exportSrtBtn").addEventListener("click", () => {
  if (!state.cues.length) return;
  const srt = toSrt(exportPlan().cues, "both");
  const blob = new Blob([srt], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "captions.srt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$("clearCaptionsBtn").addEventListener("click", () => {
  if (hasRealCaptions() && !window.confirm(t("capConfirmClear"))) return;
  state.cues = [];
  state.captionsEnabled = false;
  state.capLog = neutralizeCaptionLog(state.capLog);
  hint("");
  setAiStatus("", false);
  setAiWarning("");
  renderCaptionPill();
  renderCueList();
  renderPreview();
});

/* ---------- Caption Cue Editor ---------- */
function renderCueList() {
  renderTrackEditor();
  const list = $("cueList");
  list.textContent = "";
  $("capEmptyNote").hidden = state.cues.length > 0;
  syncCaptionSubblocks();

  state.cues.forEach((cue, idx) => {
    const li = document.createElement("li");
    li.className = "cue-item";

    const metaRow = document.createElement("div");
    metaRow.className = "cue-meta-row";

    const num = document.createElement("span");
    num.className = "cue-num";
    num.textContent = fmtNum(idx + 1);

    const startInp = document.createElement("input");
    startInp.type = "text";
    startInp.className = "cue-time-input";
    startInp.value = fmtTimecodeShort(cue.start);
    startInp.setAttribute("aria-label", t("capStart"));
    startInp.addEventListener("change", () => {
      const v = parseTimecode(startInp.value);
      if (Number.isFinite(v) && v >= 0) {
        state.cues[idx] = ensureWordTimings({
          ...state.cues[idx],
          start: v,
          end: Math.max(v + 0.3, state.cues[idx].end),
          words: null,
          enWords: null,
        });
        startInp.value = fmtTimecodeShort(state.cues[idx].start);
        endInp.value = fmtTimecodeShort(state.cues[idx].end);
        renderTrackEditor();
        renderPreview();
      } else {
        startInp.value = fmtTimecodeShort(state.cues[idx].start);
      }
    });

    const sep = document.createElement("span");
    sep.className = "cue-time-sep";
    sep.textContent = "→";

    const endInp = document.createElement("input");
    endInp.type = "text";
    endInp.className = "cue-time-input";
    endInp.value = fmtTimecodeShort(cue.end);
    endInp.setAttribute("aria-label", t("capEnd"));
    endInp.addEventListener("change", () => {
      const v = parseTimecode(endInp.value);
      if (Number.isFinite(v) && v > state.cues[idx].start + 0.15) {
        state.cues[idx] = ensureWordTimings({
          ...state.cues[idx],
          end: v,
          words: null,
          enWords: null,
        });
        endInp.value = fmtTimecodeShort(state.cues[idx].end);
        renderTrackEditor();
        renderPreview();
      } else {
        endInp.value = fmtTimecodeShort(state.cues[idx].end);
      }
    });

    const timePair = document.createElement("div");
    timePair.className = "cue-time-pair";
    timePair.append(startInp, sep, endInp);
    metaRow.append(num, timePair);

    const actions = document.createElement("div");
    actions.className = "cue-actions";

    const jumpBtn = document.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.className = "cue-mini-btn";
    jumpBtn.textContent = t("capJump");
    jumpBtn.addEventListener("click", () => {
      seekMediaToEditedTime(state.cues[idx].start + 0.02);
      if (activeMediaDuration() > 0 || state.cues.length > 0) startPreviewPlayback();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "cue-mini-btn is-del";
    delBtn.textContent = t("capDelete");
    delBtn.addEventListener("click", () => {
      state.cues.splice(idx, 1);
      renderCaptionPill();
      renderCueList();
      renderPreview();
    });

    actions.append(jumpBtn, delBtn);

    const arInp = document.createElement("input");
    arInp.type = "text";
    arInp.className = "cue-text-ar";
    arInp.value = cue.ar || "";
    arInp.placeholder = t("capCueArPlaceholder");
    arInp.addEventListener("input", () => {
      const { sample: _s, ...rest } = state.cues[idx];
      state.cues[idx] = ensureWordTimings({ ...rest, ar: arInp.value });
      state.playTime = Math.max(state.cues[idx].start + 0.1, Math.min(state.playTime, state.cues[idx].end - 0.05));
      if (state.playTime < state.cues[idx].start || state.playTime > state.cues[idx].end) {
        state.playTime = state.cues[idx].start + (state.cues[idx].end - state.cues[idx].start) * 0.4;
      }
      syncCaptionSubblocks();
      hint("");
      renderTrackEditor();
      renderPreview();
    });

    const enInp = document.createElement("input");
    enInp.type = "text";
    enInp.className = "cue-text-en";
    enInp.value = cue.en || "";
    enInp.placeholder = t("capCueEnPlaceholder");
    enInp.addEventListener("input", () => {
      const { sample: _s, ...rest } = state.cues[idx];
      state.cues[idx] = ensureWordTimings({ ...rest, en: enInp.value });
      syncCaptionSubblocks();
      hint("");
      renderTrackEditor();
      renderPreview();
    });

    li.append(metaRow, actions, arInp, enInp);
    list.append(li);
  });
}

$("addCueBtn").addEventListener("click", () => {
  state.cues = state.cues.filter((c) => !c.sample);
  const duration = activeMediaDuration();
  const last = state.cues.at(-1);
  const next = last ? Math.max(last.end + 0.1, state.playTime) : state.playTime;
  const start = +(duration ? Math.min(next, Math.max(0, duration - 0.3)) : next).toFixed(3);
  const end = duration ? Math.min(duration, start + 3) : start + 3;
  state.cues.push(ensureWordTimings({
    id: makeCueId(),
    start,
    end,
    ar: "",
    en: "",
  }));
  state.captionsEnabled = true;
  state.moveTarget = "caption";
  renderCaptionPill();
  renderCueList();
  renderPreview();
  const inputs = $("cueList").querySelectorAll(".cue-text-ar");
  if (inputs.length) inputs[inputs.length - 1].focus();
});

/* ---------- STUDIO PANEL 3: BACKGROUND AUDIO MIXER ---------- */
$("pickBgAudio").addEventListener("click", () => {
  timelineStatus("");
  $("bgAudioInput").value = "";
  $("bgAudioInput").click();
});
$("bgAudioInput").addEventListener("change", async () => {
  let f = $("bgAudioInput").files && $("bgAudioInput").files[0];
  if (!f) return;
  if (!isAudioFile(f) && !isPickedVideo(f)) {
    const message = getLang() === "en" ? "Choose a valid audio file for background sound." : "اختار ملف صوت سليم للخلفية.";
    hint(message);
    timelineStatus(message, true);
    return;
  }
  pausePreview();
  const picked = await withExtractedAudio("bg", [f], "bgAudioValue");
  if (!picked) return;
  [f] = picked;
  if (previewBgUrl) URL.revokeObjectURL(previewBgUrl);
  state.bgAudioFile = f;
  state.bgAudioDuration = 0;
  state.bgStart = 0;
  previewBgUrl = URL.createObjectURL(f);
  previewBgEl.src = previewBgUrl;
  previewBgEl.load();
  renderBgAudioState();
  syncPreviewVolumes();
  const d = await probeMediaDuration(f, "audio");
  if (state.bgAudioFile === f) {
    state.bgAudioDuration = d;
    renderBgAudioState();
  }
});

$("clearBgAudio").addEventListener("click", () => {
  pausePreview();
  extracting.bg = null;
  timelineStatus("");
  state.bgAudioFile = null;
  state.bgAudioDuration = 0;
  state.bgStart = 0;
  if (previewBgUrl) { URL.revokeObjectURL(previewBgUrl); previewBgUrl = ""; }
  previewBgEl.removeAttribute("src");
  previewBgEl.load();
  renderBgAudioState();
  syncPreviewVolumes();
});

function backgroundStart(duration = activeMediaDuration()) {
  return duration > 0 ? Math.min(state.bgStart, Math.max(0, duration - 0.1)) : 0;
}

/** What gets exported: the trim window applied to the cuts, captions and background sound. */
function exportPlan() {
  const tl = state.timeline;
  if (!tl) return { timeline: null, cues: state.cues, bgStart: backgroundStart() };
  const { start, end } = getTrim(tl);
  const length = end - start;
  const cues = state.cues
    .map((cue) => shiftCue(cue, -start))
    .filter((cue) => cue.end > 0.05 && cue.start < length - 0.05)
    .map((cue) => ({ ...cue, start: Math.max(0, cue.start), end: Math.min(length, cue.end) }));
  const bgStart = Math.min(Math.max(0, backgroundStart() - start), Math.max(0, length - 0.1));
  return { timeline: trimmedTimeline(tl), cues, bgStart };
}

function renderBgAudioState() {
  setSaveLink("saveBgAudio", state.bgAudioFile);
  const mainDur = activeMediaDuration();
  renderTrackEditor();
  const f = state.bgAudioFile;
  const pill = $("bgAudioPill");
  pill.classList.toggle("is-active", !!f);
  pill.textContent = f ? `${state.bgVolume}%` : t("capOff");
  $("bgAudioValue").textContent = f
    ? (state.bgAudioDuration ? `${f.name} · ${fmtDuration(state.bgAudioDuration)}` : f.name)
    : t("bgPickEmpty");
  $("pickBgAudio").textContent = f ? t("changeAction") : t("pickAction");
  $("clearBgAudio").hidden = !f;
  $("bgControls").hidden = !f;

  const note = $("bgLoopNote");
  const available = mainDur - backgroundStart(mainDur);
  if (f && state.bgAudioDuration > 0 && available > state.bgAudioDuration + 0.05) {
    const repeats = Math.ceil(available / state.bgAudioDuration);
    note.hidden = false;
    note.classList.remove("is-error");
    if (state.bgLoop) {
      note.textContent = getLang() === "en"
        ? `Background audio (${fmtDuration(state.bgAudioDuration)}) is shorter than the video (${fmtDuration(mainDur)}) — it will loop ${fmtNum(repeats)}× seamlessly.`
        : `الصوت الخلفي (${fmtDuration(state.bgAudioDuration)}) أقصر من الفيديو (${fmtDuration(mainDur)}) — هيتكرر تلقائي ${fmtNum(repeats)} مرات عشان يكفي الفيديو كله.`;
    } else {
      note.textContent = getLang() === "en"
        ? `Background audio (${fmtDuration(state.bgAudioDuration)}) will play once and stop before the video ends.`
        : `الصوت الخلفي (${fmtDuration(state.bgAudioDuration)}) هيشتغل مرة واحدة ويقف قبل آخر الفيديو.`;
    }
  } else {
    note.hidden = true;
  }

  $("bgVolSlider").value = String(state.bgVolume);
  $("bgVolVal").textContent = `${state.bgVolume}%`;
  $("origVolSlider").value = String(state.origVolume);
  $("origVolVal").textContent = `${state.origVolume}%`;
  for (const r of document.querySelectorAll('input[name="bgLoop"]')) {
    r.checked = (r.value === "loop") === state.bgLoop;
  }
  $("bgFadeOut").checked = state.bgFadeOut;
}

$("bgVolSlider").addEventListener("input", (e) => {
  state.bgVolume = Number(e.target.value) || 0;
  $("bgVolVal").textContent = `${state.bgVolume}%`;
  prefs.set("bgVol", String(state.bgVolume));
  renderBgAudioState();
  syncPreviewVolumes();
});
$("origVolSlider").addEventListener("input", (e) => {
  state.origVolume = Number(e.target.value) || 0;
  $("origVolVal").textContent = `${state.origVolume}%`;
  prefs.set("origVol", String(state.origVolume));
  syncPreviewVolumes();
});
document.querySelectorAll('input[name="bgLoop"]').forEach((r) =>
  r.addEventListener("change", () => {
    state.bgLoop = r.value === "loop";
    prefs.set("bgLoop", r.value);
    previewBgEl.loop = state.bgLoop;
    renderBgAudioState();
  }));
$("bgFadeOut").addEventListener("change", (e) => {
  state.bgFadeOut = e.target.checked;
  prefs.set("bgFade", state.bgFadeOut ? "1" : "0");
});

/** Feedback for files picked from the timeline, where the cards below are out of sight. */
function timelineStatus(msg, isError = false) {
  const el = $("timelineStatus");
  el.textContent = msg;
  el.classList.toggle("is-error", isError);
  el.hidden = !msg;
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
  const on = Math.round((pct / 100) * CELLS);
  for (let i = Math.min(on, cellsOn); i < Math.max(on, cellsOn); i++) cells[i].classList.toggle("on", i < on);
  cellsOn = on;
  $("lattice").setAttribute("aria-valuenow", String(pct));
  $("percent").textContent = fmtNum(pct);
}

const PREFIX_STEPS = new Set(["download", "read", "audio"]);
let lastStep = "";
function buildSteps(shapes, firstTime) {
  const steps = [];
  if (firstTime) steps.push({ id: "download", label: stageLabel("download"), weight: 3 });
  steps.push({ id: "read", label: stageLabel("read"), weight: 0.3 });
  // For an uploaded video the frames are nearly all of the work.
  const video = state.sourceMode === "video";
  steps.push({ id: "audio", label: stageLabel("audio"), weight: video ? 1 : 4 });
  for (const s of shapes) {
    steps.push({ id: `frame-${s}`, label: stageLabel(`frame-${s}`), weight: video ? 12 : 3.5 });
    steps.push({ id: `mux-${s}`, label: stageLabel(`mux-${s}`), weight: 0.7 });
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
  const paint = () => {
    queued = false;
    let acc = 0;
    let reachedCurrent = false;
    for (const s of steps) {
      let v = done.get(s.id) ?? 0;
      if (s.id === current) reachedCurrent = true;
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
  const started = performance.now();
  let frameStart = null;
  $("workEta").textContent = "";
  return (id, r) => {
    if (id.startsWith("frame-")) {
      if (!frameStart || frameStart.id !== id) frameStart = { id, at: performance.now(), r };
      const spent = (performance.now() - frameStart.at) / 1000;
      if (r < 1 && spent > 2 && r > frameStart.r + 0.02) {
        const left = (spent * (1 - r)) / (r - frameStart.r);
        $("workEta").textContent = `${t("etaLeft")} ${fmtDuration(Math.ceil(left))}`;
      } else if (r >= 1) $("workEta").textContent = "";
    }
    lastStep = `${id} ${Math.round(r * 100)}% after ${Math.round((performance.now() - started) / 1000)}s`;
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

/* ---------- engines & make ---------- */
let engine = null;
let engineModPromise = null;
let wcModPromise = null;
let studioModPromise = null;
const activeAborts = new Set();
let running = false;
let job = 0;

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
function getStudioEngine() {
  studioModPromise = studioModPromise || import("./engine-studio.js");
  return studioModPromise;
}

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
  pausePreview();

  if (extracting.audio || extracting.bg) {
    hint(t("extracting"));
    return;
  }

  if (state.sourceMode === "extract") {
    if (!state.extractVideos.length) {
      $("pickExtractVideos").classList.add("is-missing");
      hint(t("extractNeedVideo"));
      $("pickExtractVideos").focus();
      return;
    }
  } else if (state.sourceMode === "video") {
    if (!state.videoFile) {
      $("pickVideo").classList.add("is-missing");
      hint(getLang() === "en" ? "Choose a video file first." : "اختار ملف الفيديو الأول.");
      $("pickVideo").focus();
      return;
    }
    if (!state.videoPlayableFile) {
      hint(t(state.videoStatus || "videoPreparing"));
      return;
    }
  } else {
    if (!state.audios.length) {
      $("pickAudio").classList.add("is-missing");
      hint(getLang() === "en" ? "Choose an audio recording first." : "اختار تسجيل الصوت الأول.");
      $("pickAudio").focus();
      return;
    }
    const isBatch = state.audios.length > 1;
    const title = $("title").value.trim();
    if (!isBatch && !title && state.textMode !== "none") {
      hint(getLang() === "en" ? "Enter a video title, or switch to Image only." : "اكتب عنوان الدرس أو اختار «الصورة بس».");
      $("title").focus();
      return;
    }
  }

  // A2: Refuse to export while captions are active and contain unedited sample lines
  if (state.sourceMode !== "extract" && isCaptionsActive() && hasSampleCues(state.cues)) {
    hint(t("capSampleExportBlocked"));
    $("captionsCard").open = true;
    $("captionsCard").scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  hint("");
  clearResults();
  setRunning(true);
  const my = ++job;
  buildLattice();
  setProgress(0);
  $("workResults").hidden = true;
  $("saveAllBtn").hidden = true;
  show("workView");
  keepAwake(true);

  try {
    if (state.sourceMode === "extract") {
      await runExtractAudio(my);
    } else if (state.sourceMode === "video") {
      await runVideoProject(my);
    } else if (state.audios.length > 1) {
      await runBatch(my, visibleShapes());
    } else {
      const title = $("title").value.trim() || titleFromFile(state.audios[0].file);
      await runSingleAudioProject(my, visibleShapes(), title);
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

/* ---------- Export Path A: Existing Video + Cuts/Splits + Captions + Background Audio ---------- */
async function runVideoProject(my) {
  $("workTitle").textContent = t("workingTitle");
  $("batchStatus").hidden = true;
  $("batchQueue").hidden = true;
  $("steps").hidden = false;

  const shape = state.videoShape;
  const plan = exportPlan();
  const cutsExist = hasEdits(plan.timeline);
  const captionsExist = isCaptionsActive();
  const bgExist = Boolean(state.bgAudioFile);
  const volChanged = bgExist && state.origVolume !== 100;
  const needsReencode = cutsExist || captionsExist || shape !== "original" || Boolean(state.framing.video[shape]);

  const mod = await getEngine();
  const firstTime = !mod.isLoaded();
  const step = buildSteps([shape], firstTime);
  if (firstTime) {
    step("download", 0);
    await mod.load((r) => { if (my === job) step("download", r * 0.97); });
    if (my !== job) return;
    step("download", 1);
  }

  const outTitle = titleFromFile(state.videoFile);

  // Fast path: video only needs background audio / volume change (no cuts, no captions, original aspect)
  if (!needsReencode && (bgExist || volChanged)) {
    const mixed = await mod.prepareStudioAudio({
      mainFile: state.videoFile,
      segments: plan.timeline ? plan.timeline.segments : null,
      transition: state.timeline ? state.timeline.transition : "fade",
      fadeSec: state.timeline ? state.timeline.fadeSec : 0.32,
      origVolume: effectiveOrigVolume(),
      bgFile: state.bgAudioFile,
      bgVolume: state.bgVolume / 100,
      bgLoop: state.bgLoop,
      bgStart: plan.bgStart,
      bgFadeOut: state.bgFadeOut,
      targetDuration: state.videoDuration,
      onStage: (id, r) => { if (my === job) step(id, r); },
    });
    if (my !== job) return;
    step(`frame-${shape}`, 1);
    const blob = await mod.muxVideoWithAudio(
      state.videoPlayableFile,
      mixed.bytes,
      outTitle,
      mixed.duration,
      (id, r) => { if (my === job) step(id, r); },
    );
    if (my !== job) return;
    finishSingleResult(shape, blob, outTitle);
    return;
  }

  // If absolutely nothing changed (no cuts, no captions, no bg audio, original shape), still prepare cleanly
  const mixed = await mod.prepareStudioAudio({
    mainFile: state.videoFile,
    segments: plan.timeline ? plan.timeline.segments : null,
    transition: state.timeline ? state.timeline.transition : "fade",
    fadeSec: state.timeline ? state.timeline.fadeSec : 0.32,
    origVolume: effectiveOrigVolume(),
    bgFile: state.bgAudioFile,
    bgVolume: state.bgVolume / 100,
    bgLoop: state.bgLoop,
    bgStart: plan.bgStart,
    bgFadeOut: state.bgFadeOut,
    targetDuration: state.videoDuration,
    onStage: (id, r) => { if (my === job) step(id, r); },
  });
  if (my !== job) return;

  // FFmpeg's memory never shrinks; phones need it back for the video codecs.
  if (!$("aiGenerateBtn").disabled) mod.cancel();

  const ac = new AbortController();
  activeAborts.add(ac);
  let timing = null;
  try {
    const { renderEditedVideo } = await getStudioEngine();
    const blob = await renderEditedVideo({
      videoFile: state.videoPlayableFile,
      shape,
      framing: getFraming(shape),
      m4aBytes: mixed.bytes,
      timeline: plan.timeline || createTimeline(mixed.duration),
      cues: captionsExist ? plan.cues : [],
      captionOpts: currentCaptionOpts(),
      stageKey: `frame-${shape}`,
      muxKey: `mux-${shape}`,
      onStage: (id, r) => { if (my === job) step(id, r); },
      onTiming: (v) => { timing = v; },
      signal: ac.signal,
    });
    if (my !== job) return;
    finishSingleResult(shape, blob, outTitle);
    if (timing) {
      $("doneStats").textContent = `${t("madeIn")} ${fmtDuration(timing.seconds)} · ${fmtNum(Math.round(timing.frames / timing.seconds))} ${t("framesPerSec")}`;
      $("doneStats").hidden = false;
    }
  } finally {
    activeAborts.delete(ac);
    warmEngine({ onlyIfCached: true });
  }
}

function finishSingleResult(shape, blob, title) {
  setProgress(1);
  $("doneTitle").textContent = t("doneTitleSingle");
  const cards = new Map();
  cards.set(shape, buildResultCard(shape, blob, [shape], title));
  showResultCards(cards, [shape]);
}

/* ---------- Export Path B: Single Audio + Image (+ optional Captions / Cuts / Background Audio) ---------- */
async function runSingleAudioProject(my, shapes, title) {
  $("workTitle").textContent = t("workingTitle");
  $("batchStatus").hidden = true;
  $("batchQueue").hidden = true;
  $("steps").hidden = false;

  const cards = new Map();
  const onResult = (shape, blob) => {
    if (my !== job) return;
    const card = buildResultCard(shape, blob, shapes, title);
    cards.set(shape, card);
    if (shapes.length > 1 && cards.size < shapes.length) {
      $("workResults").append(card);
      $("workResults").hidden = false;
    }
  };

  const mainFile = state.audios[0].file;
  const plan = exportPlan();
  const captionsExist = isCaptionsActive();
  const cutsExist = hasEdits(plan.timeline);
  const bgExist = Boolean(state.bgAudioFile);
  const volChanged = bgExist && state.origVolume !== 100;
  const needsAudioProcess = cutsExist || bgExist || volChanged;

  // Sub-path B1: Animated Captions enabled -> render with WebCodecs Studio Engine
  if (captionsExist) {
    const mod = await getEngine();
    const firstTime = !mod.isLoaded();
    const step = buildSteps(shapes, firstTime);
    if (firstTime) {
      step("download", 0);
      await mod.load((r) => { if (my === job) step("download", r * 0.97); });
      if (my !== job) return;
      step("download", 1);
    }

    const mixed = await mod.prepareStudioAudio({
      mainFile,
      segments: plan.timeline ? plan.timeline.segments : null,
      transition: state.timeline ? state.timeline.transition : "fade",
      fadeSec: state.timeline ? state.timeline.fadeSec : 0.32,
      origVolume: effectiveOrigVolume(),
      bgFile: state.bgAudioFile,
      bgVolume: state.bgVolume / 100,
      bgLoop: state.bgLoop,
      bgStart: plan.bgStart,
      bgFadeOut: state.bgFadeOut,
      targetDuration: state.audioDuration,
      onStage: (id, r) => { if (my === job) step(id, r); },
    });
    if (my !== job) return;

    const ac = new AbortController();
    activeAborts.add(ac);
    try {
      const { renderStillWithCaptions } = await getStudioEngine();
      const baseOpts = frameOptions(title, $("name").value.trim());
      for (const s of shapes) {
        const blob = await renderStillWithCaptions({
          frameOpts: { ...baseOpts, framing: state.framing.audio[s], pos: resolveTitlePos(s, state.pos[s], true, state.captionPos) },
          width: SIZES[s].w,
          height: SIZES[s].h,
          m4aBytes: mixed.bytes,
          duration: mixed.duration,
          timeline: plan.timeline,
          cues: plan.cues,
          captionOpts: currentCaptionOpts(),
          stageKey: `frame-${s}`,
          muxKey: `mux-${s}`,
          onStage: (id, r) => { if (my === job) step(id, r); },
          signal: ac.signal,
        });
        if (my !== job) return;
        onResult(s, blob);
      }
    } finally {
      activeAborts.delete(ac);
    }
    setProgress(1);
    $("doneTitle").textContent = shapes.length > 1 ? t("doneTitleBoth") : t("doneTitleSingle");
    showResultCards(cards, shapes);
    return;
  }

  // Sub-path B2: No captions, but has cuts or background audio -> mix audio to M4A first, then use fast still-segment mux!
  let sourceAudioForMux = mainFile;
  if (needsAudioProcess) {
    const mod = await getEngine();
    const firstTime = !mod.isLoaded();
    const step = buildSteps(shapes, firstTime);
    if (firstTime) {
      step("download", 0);
      await mod.load((r) => { if (my === job) step("download", r * 0.97); });
      if (my !== job) return;
      step("download", 1);
    }
    const mixed = await mod.prepareStudioAudio({
      mainFile,
      segments: plan.timeline ? plan.timeline.segments : null,
      transition: state.timeline ? state.timeline.transition : "fade",
      fadeSec: state.timeline ? state.timeline.fadeSec : 0.32,
      origVolume: effectiveOrigVolume(),
      bgFile: state.bgAudioFile,
      bgVolume: state.bgVolume / 100,
      bgLoop: state.bgLoop,
      bgStart: plan.bgStart,
      bgFadeOut: state.bgFadeOut,
      targetDuration: state.audioDuration,
      onStage: (id, r) => { if (my === job) step(id, r); },
    });
    if (my !== job) return;
    sourceAudioForMux = new File([mixed.bytes], "mixed.m4a", { type: "audio/mp4" });

    const frames = {};
    const o = frameOptions(title, $("name").value.trim());
    for (const s of shapes) frames[s] = await renderJpeg({ ...o, framing: state.framing.audio[s], pos: resolveTitlePos(s, state.pos[s], false, state.captionPos) }, SIZES[s].w, SIZES[s].h);
    if (my !== job) return;

    let usedWebCodecs = false;
    if (typeof VideoEncoder !== "undefined") {
      const ac = new AbortController();
      activeAborts.add(ac);
      try {
        const { tryMakeVideosWebCodecs } = await getWebCodecs();
        const wcOut = await tryMakeVideosWebCodecs(
          sourceAudioForMux,
          frames,
          (id, r) => { if (my === job && id !== "read" && id !== "audio") step(id, r); },
          { onResult, signal: ac.signal },
        );
        usedWebCodecs = !!wcOut;
      } catch (wcErr) {
        if (my !== job || ac.signal.aborted) return;
        clearResults();
        cards.clear();
      } finally {
        activeAborts.delete(ac);
      }
    }
    if (!usedWebCodecs) {
      await mod.makeVideos(
        sourceAudioForMux,
        frames,
        title,
        (id, r) => { if (my === job && id !== "read" && id !== "audio") step(id, r); },
        { onResult },
      );
    }
    if (my !== job) return;
    setProgress(1);
    $("doneTitle").textContent = shapes.length > 1 ? t("doneTitleBoth") : t("doneTitleSingle");
    showResultCards(cards, shapes);
    return;
  }

  // Sub-path B3: Original zero-regression fast path (Audio + Image only)
  const frames = {};
  const o = frameOptions(title, $("name").value.trim());
  for (const s of shapes) frames[s] = await renderJpeg({ ...o, framing: state.framing.audio[s], pos: resolveTitlePos(s, state.pos[s], false, state.captionPos) }, SIZES[s].w, SIZES[s].h);
  if (my !== job) return;

  let usedWebCodecs = false;
  if (typeof VideoEncoder !== "undefined") {
    const ac = new AbortController();
    activeAborts.add(ac);
    try {
      const wcStep = buildSteps(shapes, false);
      const { tryMakeVideosWebCodecs } = await getWebCodecs();
      const wcOut = await tryMakeVideosWebCodecs(
        mainFile,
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
      mainFile,
      frames,
      title,
      (id, r) => { if (my === job) step(id, r); },
      { onResult },
    );
  }
  if (my !== job) return;
  setProgress(1);
  $("doneTitle").textContent = shapes.length > 1 ? t("doneTitleBoth") : t("doneTitleSingle");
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
  badge.textContent = getLang() === "en" ? "Queued" : "في الدور";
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
  const suffix = shapes.length > 1 ? (shape === "landscape" ? " - landscape" : " - portrait") : "";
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
    ? `${shape === "landscape" ? t("shapeLandscape") : t("shapePortrait")} (${fmtSize(blob.size)})`
    : `${t("saveOnPhone")} (${fmtSize(blob.size)})`;
  item.el.actions.append(save);

  if (typeof navigator.canShare === "function") {
    const file = new File([blob], fileName, { type: "video/mp4" });
    if (navigator.canShare({ files: [file] })) {
      const share = document.createElement("button");
      share.type = "button";
      share.className = "btn btn-quiet";
      share.textContent = t("share");
      share.addEventListener("click", () => navigator.share({ files: [file], title: item.title }).catch(() => {}));
      item.el.actions.append(share);
    }
  }
  item.el.actions.hidden = false;
}

async function runBatch(my, shapes) {
  const total = state.audios.length;
  $("workTitle").textContent = getLang() === "en"
    ? `Creating ${fmtNum(total)} videos…`
    : `بنعمل ${fmtNum(total)} فيديوهات…`;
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
      l1.textContent = getLang() === "en"
        ? `Working on ${fmtNum(activeCount)} of ${fmtNum(total)}`
        : `شغّال دلوقتي على ${fmtNum(activeCount)} من ${fmtNum(total)}`;
      statusEl.append(l1);
    }
    const l2 = document.createElement("span");
    l2.textContent = getLang() === "en"
      ? `Finished ${fmtNum(doneCount)} of ${fmtNum(total)}`
      : `خلص ${fmtNum(doneCount)} من ${fmtNum(total)}`;
    statusEl.append(l2);
  };
  const schedulePaint = () => {
    if (!uiQueued) {
      uiQueued = true;
      requestAnimationFrame(paintBatch);
    }
  };
  paintBatch();

  const speakerName = $("name").value.trim();
  const sharedFrameCache = {};
  const getSharedFrames = async (itemShapes) => {
    const out = {};
    const o = frameOptions("", "");
    for (const sh of itemShapes) {
      if (!sharedFrameCache[sh]) {
        sharedFrameCache[sh] = await renderJpeg({ ...o, framing: state.framing.audio[sh], pos: state.pos[sh] }, SIZES[sh].w, SIZES[sh].h);
      }
      out[sh] = sharedFrameCache[sh];
    }
    return out;
  };

  const hasWebCodecs = typeof VideoEncoder !== "undefined";
  const bgExist = Boolean(state.bgAudioFile);
  const allM4a = !bgExist && items.every((it) => M4A_EXT.test(it.file.name));
  let mod = null;
  if (!hasWebCodecs || !allM4a) {
    mod = await getEngine();
    if (!mod.isLoaded()) {
      $("batchStatus").textContent = stageLabel("download");
      await mod.load((r) => {
        if (my === job) setProgress(r * 0.08);
      });
      if (my !== job) return;
    }
  }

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
      item.el.badge.textContent = getLang() === "en" ? "Working" : "شغّال";
      item.el.meta.hidden = false;
      item.el.bar.hidden = false;
      item.el.stageEl.textContent = stageLabel("read");
      item.el.pctEl.textContent = `${fmtNum(0)}%`;
      schedulePaint();

      try {
        let frames;
        if (state.textMode === "none") {
          frames = await getSharedFrames(item.shapes);
        } else {
          frames = {};
          const o = frameOptions(item.title, speakerName);
          for (const sh of item.shapes) {
            frames[sh] = await renderJpeg({ ...o, framing: state.framing.audio[sh], pos: state.pos[sh] }, SIZES[sh].w, SIZES[sh].h);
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
          item.el.stageEl.textContent = stageLabel(stageId);
          item.el.pctEl.textContent = `${fmtNum(pct)}%`;
          item.el.fill.style.width = `${pct}%`;
          schedulePaint();
        };

        const onItemResult = (shape, blob) => {
          if (my !== job) return;
          appendQuickSaveButtons(item, shape, blob, item.shapes);
        };

        let itemAudioFile = item.file;
        if (bgExist) {
          mod = mod || (await getEngine());
          if (!mod.isLoaded()) await mod.load();
          const mixed = await mod.prepareStudioAudio({
            mainFile: item.file,
            origVolume: effectiveOrigVolume(),
            bgFile: state.bgAudioFile,
            bgVolume: state.bgVolume / 100,
            bgLoop: state.bgLoop,
            bgStart: backgroundStart(),
            bgFadeOut: state.bgFadeOut,
            onStage,
          });
          if (my !== job) return;
          itemAudioFile = new File([mixed.bytes], "mixed.m4a", { type: "audio/mp4" });
        }

        let usedWebCodecs = false;
        if (hasWebCodecs && M4A_EXT.test(itemAudioFile.name)) {
          const ac = new AbortController();
          activeAborts.add(ac);
          try {
            const { tryMakeVideosWebCodecs } = await getWebCodecs();
            const wcOut = await tryMakeVideosWebCodecs(itemAudioFile, frames, onStage, {
              onResult: onItemResult,
              signal: ac.signal,
            });
            usedWebCodecs = !!wcOut;
          } catch (wcErr) {
            if (my !== job || ac.signal.aborted) return;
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
          await mod.makeVideos(itemAudioFile, frames, item.title, onStage, {
            onResult: onItemResult,
            allowParallelSubtasks: concurrency === 1,
          });
        }
        if (my !== job) return;

        item.status = "done";
        item.progress = 1;
        item.el.li.className = "q-item is-done";
        item.el.badge.textContent = getLang() === "en" ? "Ready" : "جاهز";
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
        item.el.badge.textContent = getLang() === "en" ? "Failed" : "ماتعملش";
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
  $("doneTitle").textContent = getLang() === "en"
    ? `${fmtNum(succeeded.length)} videos ready`
    : (succeeded.length === total
      ? `جاهز ${fmtNum(succeeded.length)} فيديوهات`
      : `خلص ${fmtNum(succeeded.length)} من ${fmtNum(total)}`);

  $("doneNote").textContent = t("doneNote");
  $("newBtn").textContent = t("newVideo");
  const saveAll = $("saveAllBtn");
  if (allDownloads.length > 1) {
    saveAll.hidden = false;
    saveAll.textContent = `${t("saveAll")} (${fmtNum(allDownloads.length)})`;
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
  hint(getLang() === "en" ? "Cancelled. You can start again anytime." : "اتلغى. تقدر تبدأ تاني وقت ما تحب.");
});

async function runExtractAudio(my) {
  const files = [...state.extractVideos];
  const total = files.length;
  const format = state.extractFormat;
  const quality = state.extractQuality;
  const formatUpper = format.toUpperCase();

  const ac = new AbortController();
  activeAborts.add(ac);

  try {
    if (total === 1) {
      const file = files[0];
      $("workTitle").textContent = t("extractWorkingSingle");
      $("batchStatus").hidden = false;
      $("batchStatus").textContent = `${file.name} → ${formatUpper}`;
      $("batchQueue").hidden = true;
      $("steps").hidden = false;
      const ol = $("steps");
      ol.textContent = "";
      const stepLi = document.createElement("li");
      stepLi.className = "now";
      stepLi.textContent = t("extractStageExtract");
      ol.append(stepLi);

      const res = await extractAudioFromVideo({
        file,
        format,
        quality,
        signal: ac.signal,
        onProgress: ({ ratio = 0, stage = "" } = {}) => {
          if (my !== job || ac.signal.aborted) return;
          setProgress(ratio);
          stepLi.textContent = extractStageLabel(stage);
        },
      });
      if (my !== job || ac.signal.aborted) return;
      stepLi.className = "done";
      setProgress(1);

      const box = $("results");
      box.textContent = "";
      box.append(buildAudioResultCard(res));
      $("doneTitle").textContent = t("extractDoneSingle");
      $("doneNote").textContent = t("extractDoneNote");
      $("newBtn").textContent = t("extractNewBtn");
      $("saveAllBtn").hidden = true;
      show("doneView");
      return;
    }

    // Batch Video to Audio
    $("workTitle").textContent = getLang() === "en"
      ? `Extracting audio from ${fmtNum(total)} videos…`
      : `بنستخرج صوت ${fmtNum(total)} فيديوهات…`;
    $("steps").hidden = true;
    $("batchStatus").hidden = false;
    $("batchQueue").hidden = false;
    $("batchQueue").textContent = "";

    const items = files.map((file, idx) => {
      const item = {
        idx,
        file,
        title: file.name,
        status: "queued",
        progress: 0,
        result: null,
        url: null,
        error: null,
        el: null,
      };
      $("batchQueue").append(buildQueueCard(item));
      return item;
    });

    const paintSummary = () => {
      if (my !== job) return;
      const overall = items.reduce((a, it) => a + it.progress, 0) / total;
      setProgress(overall);
      const doneCount = items.filter((it) => it.status === "done").length;
      const activeIdx = items.findIndex((it) => it.status === "working");
      $("batchStatus").textContent = activeIdx >= 0
        ? (getLang() === "en"
          ? `${fmtNum(doneCount)} of ${fmtNum(total)} done · ${formatUpper}`
          : `خلص ${fmtNum(doneCount)} من ${fmtNum(total)} · ${formatUpper}`)
        : (getLang() === "en" ? `${fmtNum(doneCount)} of ${fmtNum(total)} done` : `خلص ${fmtNum(doneCount)} من ${fmtNum(total)}`);
    };
    paintSummary();

    for (const item of items) {
      if (my !== job || ac.signal.aborted) return;
      item.status = "working";
      item.el.li.className = "q-item is-working";
      item.el.badge.textContent = getLang() === "en" ? "Working…" : "شغّال…";
      item.el.meta.hidden = false;
      item.el.bar.hidden = false;
      item.el.stageEl.textContent = t("extractStageExtract");
      item.el.pctEl.textContent = `${fmtNum(0)}%`;
      paintSummary();

      try {
        const res = await extractAudioFromVideo({
          file: item.file,
          format,
          quality,
          signal: ac.signal,
          onProgress: ({ ratio = 0, stage = "" } = {}) => {
            if (my !== job || ac.signal.aborted) return;
            item.progress = Math.max(0, Math.min(1, ratio));
            const pct = Math.round(item.progress * 100);
            item.el.stageEl.textContent = extractStageLabel(stage);
            item.el.pctEl.textContent = `${fmtNum(pct)}%`;
            item.el.fill.style.width = `${pct}%`;
            paintSummary();
          },
        });
        if (my !== job || ac.signal.aborted) return;

        const url = URL.createObjectURL(res.blob);
        state.results.push({ url, fileName: res.filename });
        item.result = res;
        item.url = url;
        item.status = "done";
        item.progress = 1;
        item.el.li.className = "q-item is-done";
        item.el.badge.textContent = getLang() === "en" ? "Ready" : "جاهز";
        item.el.meta.hidden = true;
        item.el.bar.hidden = true;

        const save = document.createElement("a");
        save.className = "btn btn-primary";
        save.href = url;
        save.download = res.filename;
        save.textContent = `${t("saveAudioOnPhone")} (${fmtSize(res.blob.size)})`;
        item.el.actions.append(save);
        item.el.actions.hidden = false;
        paintSummary();
      } catch (err) {
        if (my !== job || ac.signal.aborted) return;
        console.error("[extract] item failed:", item.file.name, err);
        item.status = "error";
        item.progress = 1;
        item.error = errorMessage(err);
        item.el.li.className = "q-item is-error";
        item.el.badge.textContent = getLang() === "en" ? "Failed" : "ما استخرجش";
        item.el.meta.hidden = true;
        item.el.bar.hidden = true;
        item.el.errEl.textContent = item.error;
        item.el.errEl.hidden = false;
        paintSummary();
      }
    }

    if (my !== job || ac.signal.aborted) return;
    setProgress(1);
    const succeeded = items.filter((it) => it.status === "done" && it.result);
    if (!succeeded.length) {
      const batchFailure = summarizeBatchExtractErrors(
        items.map((it) => ({ name: it.file.name, error: it.error })),
        t("extractFailed"),
      );
      const batchErr = new Error("extract-all-failed");
      batchErr.batchSummary = batchFailure.summary;
      batchErr.batchItems = batchFailure.items;
      showError(batchErr);
      return;
    }

    const box = $("results");
    box.textContent = "";
    const allDownloads = [];
    for (const it of succeeded) {
      allDownloads.push({ url: it.url, fileName: it.result.filename });
      box.append(buildAudioResultCard(it.result, { existingUrl: it.url }));
    }
    $("doneTitle").textContent = getLang() === "en"
      ? `${fmtNum(succeeded.length)} audio files ready`
      : (succeeded.length === total
        ? `جاهز ${fmtNum(succeeded.length)} ملفات صوت`
        : `خلص ${fmtNum(succeeded.length)} من ${fmtNum(total)}`);
    $("doneNote").textContent = t("extractDoneNote");
    $("newBtn").textContent = t("extractNewBtn");

    const saveAll = $("saveAllBtn");
    if (allDownloads.length > 1) {
      saveAll.hidden = false;
      saveAll.textContent = `${t("saveAllAudio")} (${fmtNum(allDownloads.length)})`;
      saveAll.onclick = () => triggerBatchDownload(allDownloads);
    } else {
      saveAll.hidden = true;
    }
    show("doneView");
  } finally {
    activeAborts.delete(ac);
  }
}

function buildAudioResultCard(res, { existingUrl = null } = {}) {
  const fileName = res.filename || suggestedAudioFilename("audio", res.format || state.extractFormat);
  const url = existingUrl || URL.createObjectURL(res.blob);
  if (!existingUrl) state.results.push({ url, fileName });

  const card = document.createElement("article");
  card.className = "result result-audio";

  const meta = document.createElement("div");
  meta.className = "result-meta";
  const h = document.createElement("h3");
  const size = document.createElement("small");
  size.textContent = ` (${fmtSize(res.blob.size)})`;
  h.append(fileName, size);
  meta.append(h);

  const badge = document.createElement("span");
  badge.className = "result-badge";
  const fmtUpper = String(res.format || state.extractFormat).toUpperCase();
  badge.textContent = res.copiedStream ? `${fmtUpper} · ${t("extractCopiedBadge")}` : fmtUpper;
  meta.append(badge);

  const audio = document.createElement("audio");
  audio.src = url;
  audio.controls = true;
  audio.preload = "metadata";

  const actions = document.createElement("div");
  actions.className = "actions";
  const save = document.createElement("a");
  save.className = "btn btn-primary";
  save.href = url;
  save.download = fileName;
  save.textContent = t("saveAudioOnPhone");
  actions.append(save);

  if (typeof navigator.canShare === "function") {
    const file = new File([res.blob], fileName, { type: res.mimeType || "audio/mpeg" });
    if (navigator.canShare({ files: [file] })) {
      const share = document.createElement("button");
      share.type = "button";
      share.className = "btn btn-quiet";
      share.textContent = t("share");
      share.addEventListener("click", () => navigator.share({ files: [file], title: fileName }).catch(() => {}));
      actions.append(share);
    }
  }

  card.append(meta, audio, actions);
  return card;
}

function showError(err) {
  console.error(err);
  $("errorTitle").textContent = state.sourceMode === "extract" ? t("extractErrorTitle") : t("errorTitle");
  $("errorText").textContent = err?.batchSummary || errorMessage(err);
  const list = $("errorList");
  if (list) {
    list.textContent = "";
    const batchItems = Array.isArray(err?.batchItems) ? err.batchItems : [];
    for (const item of batchItems) {
      const li = document.createElement("li");
      li.className = "error-list-item";
      if (item.name) {
        const nameEl = document.createElement("span");
        nameEl.className = "error-list-name";
        nameEl.textContent = item.name;
        li.append(nameEl);
      }
      const reasonEl = document.createElement("span");
      reasonEl.className = "error-list-reason";
      reasonEl.textContent = item.reason;
      li.append(reasonEl);
      list.append(li);
    }
    list.hidden = batchItems.length === 0;
  }
  // Shown so a screenshot of this screen says where it broke.
  const source = state.sourceMode === "video" && state.videoFile
    ? `${state.videoWidth}x${state.videoHeight} ${Math.round(state.videoDuration)}s ${fmtSize(state.videoFile.size)}` : "";
  const reached = err?.framesDone ? `frame ${err.framesDone}` : "";
  const detail = [lastStep, reached, err?.kind, String(err?.message || err).slice(0, 200), source];
  $("errorDetail").textContent = detail.filter(Boolean).join(" · ");
  show("errorView");
}
$("retryBtn").addEventListener("click", () => show("formView"));

function clearResults() {
  for (const box of [$("results"), $("workResults")]) {
    for (const v of box.querySelectorAll("video, audio")) { v.removeAttribute("src"); v.load(); }
    box.textContent = "";
  }
  $("workResults").hidden = true;
  $("batchQueue").textContent = "";
  $("workEta").textContent = "";
  $("doneStats").hidden = true;
  for (const r of state.results) URL.revokeObjectURL(r.url);
  state.results = [];
}

function buildResultCard(s, blob, shapes, title, { existingUrl = null, showTitle = false } = {}) {
  const suffix = shapes.length > 1 ? (s === "landscape" ? " - landscape" : " - portrait") : "";
  const fileName = `${safeName(title)}${suffix}.mp4`;
  const url = existingUrl || URL.createObjectURL(blob);
  if (!existingUrl) state.results.push({ url, fileName });

  const card = document.createElement("article");
  card.className = "result";
  const h = document.createElement("h3");
  const size = document.createElement("small");
  size.textContent = ` (${fmtSize(blob.size)})`;
  const shapeLabel = s === "landscape" ? t("shapeLandscape") : (s === "portrait" ? t("shapePortrait") : t("shapeOriginal"));
  const heading = showTitle
    ? (shapes.length > 1 ? `${title} — ${shapeLabel}` : title)
    : `${title} · ${shapeLabel}`;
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
  save.textContent = t("saveOnPhone");
  actions.append(save);
  if (typeof navigator.canShare === "function") {
    const file = new File([blob], fileName, { type: "video/mp4" });
    if (navigator.canShare({ files: [file] })) {
      const share = document.createElement("button");
      share.type = "button";
      share.className = "btn btn-quiet";
      share.textContent = t("share");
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
  $("doneNote").textContent = t("doneNote");
  $("newBtn").textContent = t("newVideo");
  $("workResults").hidden = true;
  show("doneView");
}

$("newBtn").addEventListener("click", () => {
  autosave();
  autosaveArmed.audio = autosaveArmed.video = null;
  clearResults();
  pausePreview();
  state.audios = [];
  state.audio = null;
  state.audioDuration = 0;
  state.extractVideos = [];
  videoLoad?.abort();
  previewVideoEl.removeAttribute("src");
  previewVideoEl.load();
  if (previewVideoUrl) URL.revokeObjectURL(previewVideoUrl);
  previewVideoUrl = "";
  state.videoFile = null;
  state.videoPlayableFile = null;
  state.videoStatus = "";
  state.videoDuration = 0;
  state.framing.video = {};
  state.timeline = null;
  state.capLog = [];
  state.playTime = 0;
  modeStore.audio.timeline = null;
  modeStore.video.timeline = null;
  clearModeCaptions("audio");
  clearModeCaptions("video");
  $("title").value = "";
  renderAudioState();
  renderVideoState();
  renderExtractState();
  renderTimelineUi();
  renderBgAudioState();
  renderPreview();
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
  setLang(getLang());
  syncRadios();
  buildStyleCards();
  buildHighlightSwatches();
  syncPosPresetChips();
  renderCaptionPill();
  renderCueList();
  renderBgAudioState();
  syncSourceMode();
  paintTheme();

  try {
    const blob = await idb.get("lastImage");
    if (blob) setImage(blob, await decodeImage(blob), (await idb.get("lastCrop")) || null);
    else setImage(null, null, null);
  } catch {
    setImage(null, null, null);
  }

  // Handle shared audio / image / video from Android Share Target
  if (new URLSearchParams(location.search).has("shared") && "caches" in window) {
    try {
      const cache = await caches.open("dv-share");
      const vidRes = await cache.match("shared-video");
      if (vidRes) {
        const name = decodeURIComponent(vidRes.headers.get("x-name") || "video.mp4");
        const blob = await vidRes.blob();
        state.sourceMode = "video";
        syncSourceMode();
        await setVideoFile(new File([blob], name, { type: blob.type || "video/mp4" }));
        await cache.delete("shared-video");
      }
      const res = await cache.match("shared-audio");
      if (res) {
        const name = decodeURIComponent(res.headers.get("x-name") || "recording");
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

  const dev = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  if ("serviceWorker" in navigator && !dev) navigator.serviceWorker.register("sw.js").catch(() => {});
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 800));
  idle(() => warmEngine({ onlyIfCached: true }));
}
init();
