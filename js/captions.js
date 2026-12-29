// Caption styles, SRT/VTT/JSON parsing, word-level timing distribution,
// and pixel-perfect Canvas 2D caption renderer (WYSIWYG for both live preview and export).

// Strip Arabic diacritics only for proportional timing length weighting (never from display text).
const TASHKEEL_RE = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;

export const CAPTION_STYLES = [
  {
    id: "cinematic",
    nameAr: "سينمائي كلاسيك",
    nameEn: "Cinematic Classic",
    descAr: "نسخ مشكّل + إنجليزي مايل وهادي",
    descEn: "Classic Arabic serif + italic English fade",
    arFont: '"Amiri", "Almarai", serif',
    enFont: '"Playfair Display", "Poppins", Georgia, serif',
    arWeight: 700,
    enStyle: "italic",
    enWeight: 400,
    fadeSec: 0.28,
    karaoke: false,
    backdrop: false,
    stroke: false,
    divider: false,
    sampleAr: "فَاذْكُرُونِي أَذْكُرْكُمْ",
    sampleEn: "So remember Me; I will remember you",
  },
  {
    id: "karaoke",
    nameAr: "تمييز الكلمة",
    nameEn: "Word Highlight",
    descAr: "الكلام كله ظاهر والكلمة اللي بتتنطق بتنور",
    descEn: "Full phrase visible; spoken word lights up",
    arFont: '"Almarai", "Amiri", sans-serif',
    enFont: '"Poppins", sans-serif',
    arWeight: 700,
    enStyle: "normal",
    enWeight: 600,
    fadeSec: 0.16,
    karaoke: true,
    backdrop: false,
    stroke: false,
    divider: false,
    sampleAr: "الكلمة اللي بتتنطق بتنور",
    sampleEn: "Each spoken word lights up",
  },
  {
    id: "modern",
    nameAr: "عصري نظيف",
    nameEn: "Modern Clean",
    descAr: "خط Almarai للعربي + Poppins للإنجليزي",
    descEn: "Almarai Arabic + Poppins English",
    arFont: '"Almarai", sans-serif',
    enFont: '"Poppins", sans-serif',
    arWeight: 700,
    enStyle: "normal",
    enWeight: 400,
    fadeSec: 0.24,
    karaoke: false,
    backdrop: false,
    stroke: false,
    divider: false,
    sampleAr: "وَتَوَكَّلْ عَلَى اللَّهِ",
    sampleEn: "And put your trust in Allah",
  },
  {
    id: "manuscript",
    nameAr: "مخطوطة دافئة",
    nameEn: "Warm Manuscript",
    descAr: "خط شهرزاد تراثي بلون عاجي وفاصل ذهبي",
    descEn: "Manuscript Naskh, ivory tone & gold rule",
    arFont: '"Scheherazade New", "Amiri", serif',
    enFont: '"Playfair Display", Georgia, serif',
    arWeight: 700,
    enStyle: "italic",
    enWeight: 400,
    fadeSec: 0.32,
    karaoke: false,
    backdrop: false,
    stroke: false,
    divider: true,
    textColor: "#fcf5e6",
    enColor: "rgba(250, 238, 214, 0.88)",
    sampleAr: "إِنَّ مَعَ الْعُسْرِ يُسْرًا",
    sampleEn: "Indeed, with hardship comes ease",
  },
  {
    id: "cinema-bar",
    nameAr: "شريط سينمائي",
    nameEn: "Cinema Backdrop",
    descAr: "خلفية شفافة ناعمة لقراءة واضحة فوق أي مشهد",
    descEn: "Soft dark translucent card over busy footage",
    arFont: '"Amiri", "Almarai", serif',
    enFont: '"Poppins", sans-serif',
    arWeight: 700,
    enStyle: "normal",
    enWeight: 400,
    fadeSec: 0.22,
    karaoke: false,
    backdrop: true,
    stroke: false,
    divider: false,
    sampleAr: "وَمَن يَتَّقِ اللَّهَ يَجْعَل لَّهُ مَخْرَجًا",
    sampleEn: "Whoever fears Allah, He makes a way out",
  },
  {
    id: "bold-reel",
    nameAr: "بارز للريلز",
    nameEn: "Bold Reel",
    descAr: "تأثير قوي بحدود واضحة + تمييز الكلمة اختياري",
    descEn: "High-impact Reels outline with active word pop",
    arFont: '"Almarai", sans-serif',
    enFont: '"Poppins", sans-serif',
    arWeight: 800,
    enStyle: "normal",
    enWeight: 700,
    fadeSec: 0.14,
    karaoke: true,
    backdrop: false,
    stroke: true,
    divider: false,
    sampleAr: "ابْدَأْ يَوْمَكَ بِذِكْرِ اللَّهِ",
    sampleEn: "Begin your day remembering Allah",
  },
];

export const HIGHLIGHT_SWATCHES = [
  { hex: "#f5c55a", nameAr: "ذهبي دافئ", nameEn: "Warm Gold" },
  { hex: "#5ce1a6", nameAr: "زمردي", nameEn: "Emerald" },
  { hex: "#62d4ff", nameAr: "سماوي", nameEn: "Sky" },
  { hex: "#ff8666", nameAr: "مرجاني", nameEn: "Coral" },
  { hex: "#ffd84d", nameAr: "أصفر مشرق", nameEn: "Sun Yellow" },
  { hex: "#ffffff", nameAr: "أبيض ناصع", nameEn: "Pure White" },
];

export const POSITION_PRESETS = {
  bottom: { x: 0.5, y: 0.78 },
  center: { x: 0.5, y: 0.5 },
  top: { x: 0.5, y: 0.2 },
  right: { x: 0.72, y: 0.5 },
  left: { x: 0.28, y: 0.5 },
};

export const FONT_OVERRIDES = {
  auto: null,
  "almarai-poppins": { arFont: '"Almarai", sans-serif', enFont: '"Poppins", sans-serif', enStyle: "normal" },
  "amiri-playfair": { arFont: '"Amiri", "Almarai", serif', enFont: '"Playfair Display", Georgia, serif', enStyle: "italic" },
  "scheherazade-playfair": { arFont: '"Scheherazade New", "Amiri", serif', enFont: '"Playfair Display", Georgia, serif', enStyle: "italic" },
};

export const SAMPLE_CUES = [
  {
    id: "sample-1",
    start: 0.0,
    end: 3.2,
    ar: "أَلَا بِذِكْرِ اللَّهِ تَطْمَئِنُّ الْقُلُوبُ",
    en: "Unquestionably, by the remembrance of Allah hearts are assured",
    sample: true,
  },
  {
    id: "sample-2",
    start: 3.3,
    end: 6.4,
    ar: "فَاذْكُرُونِي أَذْكُرْكُمْ وَاشْكُرُوا لِي",
    en: "So remember Me; I will remember you, and be grateful to Me",
    sample: true,
  },
  {
    id: "sample-3",
    start: 6.5,
    end: 10.0,
    ar: "إِنَّ مَعَ الْعُسْرِ يُسْرًا",
    en: "Indeed, with hardship comes ease",
    sample: true,
  },
].map(ensureWordTimings);

export function makeSampleCues() {
  return SAMPLE_CUES.map((c) => ensureWordTimings({ ...c, id: makeCueId(), sample: true }));
}

export function hasSampleCues(cues) {
  return Array.isArray(cues) && cues.some((c) => Boolean(c && c.sample));
}

let captionFontsReady = null;
export function ensureCaptionFonts() {
  if (!captionFontsReady) {
    captionFontsReady = Promise.all([
      document.fonts.load('400 48px "Amiri"', "بِسْمِ اللَّهِ"),
      document.fonts.load('700 48px "Amiri"', "بِسْمِ اللَّهِ"),
      document.fonts.load('700 48px "Scheherazade New"', "بِسْمِ اللَّهِ"),
      document.fonts.load('italic 400 32px "Playfair Display"', "Remembrance"),
      document.fonts.load('400 32px "Poppins"', "Video Creator"),
      document.fonts.load('600 32px "Poppins"', "Video Creator"),
      document.fonts.load('700 32px "Poppins"', "Video Creator"),
      document.fonts.load('700 48px "Almarai"', "صانع الفيديو"),
      document.fonts.load('800 48px "Almarai"', "صانع الفيديو"),
    ]).catch(() => {});
  }
  return captionFontsReady;
}

export function getStyle(id) {
  return CAPTION_STYLES.find((s) => s.id === id) || CAPTION_STYLES[0];
}

export function makeCueId() {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Guarantee every cue has word-level timings for smooth Karaoke word-highlight rendering.
 * Preserves accurate AI word timestamps when they still match the cue text; otherwise
 * distributes timings proportionally across the cue window based on base-letter count.
 */
export function ensureWordTimings(cue) {
  const start = Math.max(0, Number(cue.start) || 0);
  const end = Math.max(start + 0.2, Number(cue.end) || start + 2.5);
  const ar = (cue.ar || "").trim();
  const en = (cue.en || "").trim();
  const primary = ar || en;
  const tokens = primary ? primary.split(/\s+/).filter(Boolean) : [];

  let words = Array.isArray(cue.words) ? cue.words : null;
  const matchesTokens = words && words.length === tokens.length &&
    words.every((w, i) => w && typeof w.text === "string" && Number.isFinite(w.start) && Number.isFinite(w.end) && w.text.trim() === tokens[i]);

  if (!matchesTokens) {
    if (!tokens.length) {
      words = [];
    } else {
      const weights = tokens.map((tok) => Math.max(2, tok.replace(TASHKEEL_RE, "").length));
      const totalW = weights.reduce((a, b) => a + b, 0);
      const span = Math.max(0.2, end - start);
      let acc = start;
      words = tokens.map((text, idx) => {
        const wDur = (weights[idx] / totalW) * span;
        const wStart = acc;
        const wEnd = idx === tokens.length - 1 ? end : acc + wDur;
        acc = wEnd;
        return { text, start: +wStart.toFixed(3), end: +wEnd.toFixed(3) };
      });
    }
  }

  // Also distribute English words if bilingual and English-only karaoke might be used
  let enWords = Array.isArray(cue.enWords) ? cue.enWords : null;
  const enTokens = en ? en.split(/\s+/).filter(Boolean) : [];
  const enMatches = enWords && enWords.length === enTokens.length &&
    enWords.every((w, i) => w && w.text === enTokens[i]);
  if (!enMatches) {
    if (!enTokens.length) {
      enWords = [];
    } else {
      const weights = enTokens.map((tok) => Math.max(2, tok.length));
      const totalW = weights.reduce((a, b) => a + b, 0);
      const span = Math.max(0.2, end - start);
      let acc = start;
      enWords = enTokens.map((text, idx) => {
        const wDur = (weights[idx] / totalW) * span;
        const wStart = acc;
        const wEnd = idx === enTokens.length - 1 ? end : acc + wDur;
        acc = wEnd;
        return { text, start: +wStart.toFixed(3), end: +wEnd.toFixed(3) };
      });
    }
  }

  return {
    id: cue.id || makeCueId(),
    start: +start.toFixed(3),
    end: +end.toFixed(3),
    ar,
    en,
    words,
    enWords,
    ...(cue.sample ? { sample: true } : {}),
  };
}

export function normalizeCues(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && ((c.ar && c.ar.trim()) || (c.en && c.en.trim()) || (c.text && c.text.trim())))
    .map((c) => {
      let ar = (c.ar || "").trim();
      let en = (c.en || "").trim();
      if (!ar && !en && c.text) {
        const txt = String(c.text).trim();
        if (ARABIC_CHAR_RE.test(txt)) ar = txt;
        else en = txt;
      }
      return ensureWordTimings({ ...c, ar, en });
    })
    .sort((a, b) => a.start - b.start);
}

/* ---------- Time formatting & SRT/VTT/JSON parsers ---------- */

export function parseTimecode(str) {
  const s = String(str || "").trim().replace(",", ".");
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return NaN;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return NaN;
}

export function fmtTimecodeShort(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(m).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenths}`;
}

function fmtSrtTime(sec) {
  const ms = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
}

export function toSrt(cues, field = "ar") {
  return cues
    .map((c, idx) => {
      const text = field === "both"
        ? [c.ar, c.en].filter(Boolean).join("\n")
        : (c[field] || c.ar || c.en || "");
      return `${idx + 1}\n${fmtSrtTime(c.start)} --> ${fmtSrtTime(c.end)}\n${text}\n`;
    })
    .join("\n");
}

export function parseSrt(text) {
  const clean = String(text || "").replace(/^\uFEFF/, "").replace(/^WEBVTT[^\n]*\n+/i, "").trim();
  if (!clean) return [];
  const blocks = clean.split(/\r?\n\r?\n+/);
  const out = [];
  for (const blk of blocks) {
    const lines = blk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx === -1) continue;
    const [rawStart, rawEnd] = lines[timeIdx].split("-->").map((p) => p.trim().split(/\s+/)[0]);
    const start = parseTimecode(rawStart);
    const end = parseTimecode(rawEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const bodyLines = lines.slice(timeIdx + 1).map((l) => l.replace(/<[^>]+>/g, "").trim()).filter(Boolean);
    if (!bodyLines.length) continue;
    const arLines = [];
    const enLines = [];
    for (const l of bodyLines) {
      if (ARABIC_CHAR_RE.test(l)) arLines.push(l);
      else enLines.push(l);
    }
    out.push(ensureWordTimings({
      start,
      end,
      ar: arLines.join(" "),
      en: enLines.join(" "),
    }));
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Parse either JSON (array of cues or {cues: [...]}) or SRT/VTT text.
 */
export function parseCaptionInput(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return [];
  // Strip optional markdown code fences
  const unfenced = text.replace(/^```(?:json|srt|vtt)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (unfenced.startsWith("[") || unfenced.startsWith("{")) {
    try {
      const parsed = JSON.parse(unfenced);
      const arr = Array.isArray(parsed) ? parsed : (parsed.cues || parsed.captions || parsed.segments || []);
      if (Array.isArray(arr) && arr.length) return normalizeCues(arr);
    } catch {}
  }
  return parseSrt(unfenced);
}

/**
 * Merge a secondary English SRT into existing Arabic cues by best time overlap.
 */
export function mergeEnglishSrt(cues, enSrtText) {
  const enCues = parseSrt(enSrtText);
  if (!enCues.length) return cues;
  if (!cues.length) return enCues;
  return cues.map((c) => {
    let best = null;
    let bestOverlap = 0;
    for (const e of enCues) {
      const ov = Math.min(c.end, e.end) - Math.max(c.start, e.start);
      if (ov > bestOverlap) {
        bestOverlap = ov;
        best = e;
      }
    }
    if (!best) return c;
    return ensureWordTimings({ ...c, en: best.en || best.ar });
  });
}

/* ---------- Canvas 2D Caption Renderer ---------- */

function findActiveCue(cues, timeSec) {
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    if (timeSec >= c.start && timeSec <= c.end) return c;
  }
  return null;
}

// Wrap words into lines while preserving word indices (essential for karaoke highlighting!)
function wrapWords(ctx, words, maxW, maxLines = 3) {
  if (!words.length) return [];
  const spaceW = ctx.measureText(" ").width;
  const lines = [];
  let cur = [];
  let curW = 0;

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const tw = ctx.measureText(w.text).width;
    const addW = cur.length ? spaceW + tw : tw;
    if (cur.length && curW + addW > maxW && lines.length < maxLines - 1) {
      lines.push(cur);
      cur = [{ ...w, width: tw }];
      curW = tw;
    } else {
      cur.push({ ...w, width: tw });
      curW += addW;
    }
  }
  if (cur.length) lines.push(cur);
  return lines;
}

function wrapPlain(ctx, text, maxW, maxLines = 3) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i++) {
    const test = `${cur} ${words[i]}`;
    if (ctx.measureText(test).width <= maxW) {
      cur = test;
    } else if (lines.length < maxLines - 1) {
      lines.push(cur);
      cur = words[i];
    } else {
      cur = test;
    }
  }
  lines.push(cur);
  return lines;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

/**
 * Compute a deterministic render key for a given timestamp so the video encoder
 * can skip redundant canvas redraws when a caption is in its steady plateau.
 */
export function captionVisualStateKey(cues, timeSec, opts) {
  if (!cues || !cues.length) return "none";
  const cue = findActiveCue(cues, timeSec);
  if (!cue) return "none";
  const style = getStyle(opts.styleId);
  const fade = style.fadeSec || 0;
  const elapsed = timeSec - cue.start;
  const remain = cue.end - timeSec;
  let alphaBucket = 100;
  if (fade > 0) {
    if (elapsed < fade) alphaBucket = Math.round((elapsed / fade) * 30);
    else if (remain < fade) alphaBucket = Math.round((remain / fade) * 30);
  }
  // The exporter repaints only when this key changes, so it must follow every highlight
  // change, with the same word windows as the drawing below, in both languages.
  let words = "";
  if (style.karaoke) {
    const lists = [];
    if (opts.langMode !== "en") lists.push(cue.words);
    if (opts.langMode !== "ar") lists.push(cue.enWords);
    for (const list of lists) {
      words += "|";
      (list || []).forEach((word, i) => {
        if (timeSec > word.end + 0.05) words += `s${i}`;
        else if (timeSec >= word.start - 0.02) words += `a${i}`;
      });
    }
  }
  return `${cue.id}|${alphaBucket}${words}`;
}

/**
 * Draw active caption overlay onto a Canvas 2D context.
 * Returns the clamped center {x, y} in 0..1 fractions (or null if no cue is active).
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w Canvas pixel width
 * @param {number} h Canvas pixel height
 * @param {Array} cues Normalized caption cues
 * @param {number} timeSec Current playback/export time in seconds
 * @param {{
 *   styleId: string,
 *   highlightColor: string,
 *   fontOverride: string,
 *   langMode: "both"|"ar"|"en",
 *   sizeScale: number,
 *   pos: {x:number,y:number}|null,
 *   forceShowFirst?: boolean
 * }} opts
 */
export function drawCaptionOverlay(ctx, w, h, cues, timeSec, opts = {}) {
  if (!cues || !cues.length) return null;
  let cue = findActiveCue(cues, timeSec);
  let effectiveTime = timeSec;
  if (!cue && opts.forceShowFirst) {
    cue = cues[0];
    // Sit slightly inside the cue so fade is at 100% and a mid-phrase word is highlighted in karaoke preview
    effectiveTime = cue.start + (cue.end - cue.start) * 0.42;
  }
  if (!cue) return null;

  const style = getStyle(opts.styleId);
  const fontOv = FONT_OVERRIDES[opts.fontOverride] || null;
  const arFontFamily = (fontOv && fontOv.arFont) || style.arFont;
  const enFontFamily = (fontOv && fontOv.enFont) || style.enFont;
  const enFontStyle = (fontOv && fontOv.enStyle) || style.enStyle || "normal";

  const langMode = opts.langMode || "both";
  const showAr = langMode !== "en" && Boolean(cue.ar);
  const showEn = langMode !== "ar" && Boolean(cue.en);
  if (!showAr && !showEn) return null;

  const portrait = h > w;
  const unit = Math.min(w, h);
  const sizeScale = clamp(Number(opts.sizeScale) || 1, 0.6, 1.65);
  const padX = unit * 0.065;
  const padY = unit * 0.055;

  // Base sizes tuned for 1080p portrait/landscape cinematic captions
  const isNaskh = /Amiri|Scheherazade/.test(arFontFamily);
  const arSize = Math.round(unit * (portrait ? 0.062 : 0.058) * (isNaskh ? 1.12 : 1.0) * sizeScale);
  const enSize = Math.round(unit * (portrait ? 0.036 : 0.035) * sizeScale);
  const arFont = `${style.arWeight} ${arSize}px ${arFontFamily}`;
  const enFont = `${enFontStyle} ${style.enWeight} ${enSize}px ${enFontFamily}`;

  // Smooth fade in / out alpha
  const fade = style.fadeSec || 0;
  let alpha = 1;
  if (fade > 0 && !opts.forceShowFirst) {
    const elapsed = effectiveTime - cue.start;
    const remain = cue.end - effectiveTime;
    const easeOut = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 2.2);
    if (elapsed < fade) alpha = Math.min(alpha, easeOut(elapsed / fade));
    if (remain < fade) alpha = Math.min(alpha, easeOut(remain / fade));
  }
  if (alpha <= 0.01) return null;

  const pos = opts.pos || POSITION_PRESETS.bottom;
  // When placed on the left or right third (like @till.awat beside the speaker), use narrower wrap width
  const sideBias = Math.abs(pos.x - 0.5) > 0.14;
  const maxW = sideBias ? w * 0.52 : (w - padX * 2) * (portrait ? 0.92 : 0.78);

  // Measure & wrap Arabic
  let arLines = [];
  let arWordLines = [];
  const arLineH = arSize * (isNaskh ? 1.55 : 1.42);
  let blockW = 0;

  ctx.save();
  if (showAr) {
    ctx.font = arFont;
    ctx.direction = "rtl";
    if (style.karaoke) {
      const words = (cue.words && cue.words.length) ? cue.words : ensureWordTimings(cue).words;
      arWordLines = wrapWords(ctx, words, maxW, 3);
      const spW = ctx.measureText(" ").width;
      for (const ln of arWordLines) {
        const lw = ln.reduce((a, wObj) => a + wObj.width, 0) + spW * Math.max(0, ln.length - 1);
        blockW = Math.max(blockW, lw);
      }
    } else {
      arLines = wrapPlain(ctx, cue.ar, maxW, 3);
      for (const ln of arLines) blockW = Math.max(blockW, ctx.measureText(ln).width);
    }
  }

  // Measure & wrap English
  let enLines = [];
  let enWordLines = [];
  const enLineH = enSize * 1.42;
  if (showEn) {
    ctx.font = enFont;
    ctx.direction = "ltr";
    if (style.karaoke && !showAr) {
      const enWords = (cue.enWords && cue.enWords.length) ? cue.enWords : ensureWordTimings(cue).enWords;
      enWordLines = wrapWords(ctx, enWords, maxW, 3);
      const spW = ctx.measureText(" ").width;
      for (const ln of enWordLines) {
        const lw = ln.reduce((a, wObj) => a + wObj.width, 0) + spW * Math.max(0, ln.length - 1);
        blockW = Math.max(blockW, lw);
      }
    } else {
      enLines = wrapPlain(ctx, cue.en, maxW, 3);
      for (const ln of enLines) blockW = Math.max(blockW, ctx.measureText(ln).width);
    }
  }

  const arCount = style.karaoke ? arWordLines.length : arLines.length;
  const enCount = (style.karaoke && !showAr) ? enWordLines.length : enLines.length;
  const gapBetween = showAr && showEn ? Math.round(unit * (style.divider ? 0.024 : 0.014) * sizeScale) : 0;
  const totalArH = arCount * arLineH;
  const totalEnH = enCount * enLineH;
  const blockH = totalArH + gapBetween + totalEnH;

  const boxPadX = style.backdrop ? Math.round(unit * 0.036) : 0;
  const boxPadY = style.backdrop ? Math.round(unit * 0.022) : 0;
  const halfW = blockW / 2 + boxPadX;
  const halfH = blockH / 2 + boxPadY;

  const cx = clamp(pos.x * w, padX + halfW, w - padX - halfW);
  const cy = clamp(pos.y * h, padY + halfH, h - padY - halfH);
  const top = cy - blockH / 2;

  ctx.globalAlpha = alpha;

  // Optional cinema backdrop card
  if (style.backdrop) {
    ctx.fillStyle = "rgba(12, 10, 8, 0.62)";
    roundRectPath(ctx, cx - halfW, cy - halfH, halfW * 2, halfH * 2, Math.round(unit * 0.022));
    ctx.fill();
  }

  const hlColor = opts.highlightColor || "#f5c55a";
  const baseArColor = style.textColor || "#ffffff";
  const baseEnColor = style.enColor || "rgba(255, 255, 255, 0.88)";

  // Subtle upward drift on entrance for Modern style
  const liftY = (style.id === "modern" && alpha < 1) ? (1 - alpha) * (unit * 0.012) : 0;
  let cursorY = top + liftY;

  const applyShadow = (sizePx, strong = false) => {
    ctx.shadowColor = strong ? "rgba(0, 0, 0, 0.85)" : "rgba(0, 0, 0, 0.72)";
    ctx.shadowBlur = Math.max(4, sizePx * (strong ? 0.24 : 0.18));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1.5, sizePx * 0.045);
  };

  // Draw Arabic
  if (showAr) {
    ctx.font = arFont;
    ctx.direction = "rtl";
    ctx.textBaseline = "middle";

    if (style.karaoke) {
      const spW = ctx.measureText(" ").width;
      const mutedWord = style.stroke ? "rgba(255, 255, 255, 0.88)" : "rgba(255, 255, 255, 0.56)";
      arWordLines.forEach((ln, li) => {
        const y = cursorY + arLineH * (li + 0.5);
        const lineW = ln.reduce((a, wObj) => a + wObj.width, 0) + spW * Math.max(0, ln.length - 1);
        // RTL: start at the right edge of the centered line and move leftward
        let rx = cx + lineW / 2;
        ctx.textAlign = "right";
        for (const wObj of ln) {
          const isActive = effectiveTime >= wObj.start - 0.02 && effectiveTime <= wObj.end + 0.05;
          const isSpoken = effectiveTime > wObj.end + 0.05;
          if (style.stroke) {
            ctx.lineWidth = Math.max(3, arSize * 0.13);
            ctx.lineJoin = "round";
            ctx.strokeStyle = "rgba(0, 0, 0, 0.88)";
            applyShadow(arSize, true);
            ctx.strokeText(wObj.text, rx, y);
          }
          if (isActive) {
            ctx.save();
            const wordCx = rx - wObj.width / 2;
            ctx.translate(wordCx, y);
            ctx.scale(1.07, 1.07);
            ctx.textAlign = "center";
            applyShadow(arSize, true);
            ctx.fillStyle = hlColor;
            ctx.fillText(wObj.text, 0, 0);
            ctx.restore();
          } else {
            applyShadow(arSize, false);
            ctx.fillStyle = isSpoken ? baseArColor : mutedWord;
            ctx.fillText(wObj.text, rx, y);
          }
          rx -= wObj.width + spW;
        }
      });
    } else {
      ctx.textAlign = "center";
      arLines.forEach((ln, li) => {
        const y = cursorY + arLineH * (li + 0.5);
        if (style.stroke) {
          ctx.lineWidth = Math.max(3, arSize * 0.12);
          ctx.lineJoin = "round";
          ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
          ctx.strokeText(ln, cx, y);
        }
        applyShadow(arSize, false);
        ctx.fillStyle = baseArColor;
        ctx.fillText(ln, cx, y);
      });
    }
    cursorY += totalArH;
  }

  // Optional manuscript gold divider
  if (showAr && showEn && style.divider) {
    const divY = cursorY + gapBetween * 0.45;
    const divW = Math.min(blockW * 0.42, unit * 0.18);
    ctx.shadowColor = "transparent";
    ctx.fillStyle = opts.highlightColor || "#d4a259";
    ctx.globalAlpha = alpha * 0.72;
    ctx.fillRect(cx - divW / 2, divY, divW, Math.max(1.5, unit * 0.0022));
    ctx.globalAlpha = alpha;
  }
  cursorY += gapBetween;

  // Draw English
  if (showEn) {
    ctx.font = enFont;
    ctx.direction = "ltr";
    ctx.textBaseline = "middle";

    if (style.karaoke && !showAr) {
      const spW = ctx.measureText(" ").width;
      const mutedWord = style.stroke ? "rgba(255, 255, 255, 0.85)" : "rgba(255, 255, 255, 0.56)";
      enWordLines.forEach((ln, li) => {
        const y = cursorY + enLineH * (li + 0.5);
        const lineW = ln.reduce((a, wObj) => a + wObj.width, 0) + spW * Math.max(0, ln.length - 1);
        let lx = cx - lineW / 2;
        ctx.textAlign = "left";
        for (const wObj of ln) {
          const isActive = effectiveTime >= wObj.start - 0.02 && effectiveTime <= wObj.end + 0.05;
          const isSpoken = effectiveTime > wObj.end + 0.05;
          if (style.stroke) {
            ctx.lineWidth = Math.max(2.5, enSize * 0.13);
            ctx.lineJoin = "round";
            ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
            applyShadow(enSize, true);
            ctx.strokeText(wObj.text, lx, y);
          }
          if (isActive) {
            ctx.save();
            const wordCx = lx + wObj.width / 2;
            ctx.translate(wordCx, y);
            ctx.scale(1.07, 1.07);
            ctx.textAlign = "center";
            applyShadow(enSize, true);
            ctx.fillStyle = hlColor;
            ctx.fillText(wObj.text, 0, 0);
            ctx.restore();
          } else {
            applyShadow(enSize, false);
            ctx.fillStyle = isSpoken ? baseEnColor : mutedWord;
            ctx.fillText(wObj.text, lx, y);
          }
          lx += wObj.width + spW;
        }
      });
    } else {
      ctx.textAlign = "center";
      enLines.forEach((ln, li) => {
        const y = cursorY + enLineH * (li + 0.5);
        if (style.stroke) {
          ctx.lineWidth = Math.max(2.5, enSize * 0.12);
          ctx.lineJoin = "round";
          ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
          ctx.strokeText(ln, cx, y);
        }
        applyShadow(enSize, false);
        ctx.fillStyle = baseEnColor;
        ctx.fillText(ln, cx, y);
      });
    }
  }

  ctx.restore();
  return { x: cx / w, y: cy / h };
}
