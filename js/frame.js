import { mediaRect, FRAME_MATTE } from "./framing.js";

// Draws the still picture of the video (also used for the live preview).

// Picture colors follow the app theme: walnut + lamplight at night,
// mosque green by day. Channels are "r,g,b" so alpha can vary per use.
export const PALETTES = {
  dark: {
    ground: "#191410",
    glow: "#3a2a1c",
    line: "212,162,89",
    text: "#f3eadb",
    accent: "#dcae68",
    scrim: "18,13,10",
  },
  light: {
    ground: "#0c3826",
    glow: "#145a3a",
    line: "167,209,184",
    text: "#f5f8f3",
    accent: "#a9e0bf",
    scrim: "4,28,18",
  },
};

let fontsReady = null;
export function ensureFonts() {
  if (!fontsReady) {
    fontsReady = Promise.all([
      document.fonts.load('700 64px "Noto Nastaliq Urdu"', "درس الشيخ ٠١٢٣٤٥٦٧٨٩"),
      document.fonts.load('700 32px "Almarai"', "الشيخ"),
    ]).catch(() => {});
  }
  return fontsReady;
}

function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/* ---------- empty background: an eight-fold star lattice ---------- */

// Outline of an eight-pointed star (two squares overlapped, the khatam).
function star8(g, x, y, r, rot = 0) {
  const ri = r * 0.7654; // where the two squares' edges cross
  for (let k = 0; k < 16; k++) {
    const a = rot + (k * Math.PI) / 8;
    const rr = k % 2 ? ri : r;
    const px = x + rr * Math.cos(a);
    const py = y + rr * Math.sin(a);
    if (k === 0) g.moveTo(px, py);
    else g.lineTo(px, py);
  }
  g.closePath();
}

function drawPattern(ctx, w, h, pal) {
  const unit = Math.min(w, h);
  // soft light behind the lattice, darker toward the edges
  const bg = ctx.createRadialGradient(w / 2, h * 0.42, 0, w / 2, h * 0.42, Math.hypot(w, h) * 0.6);
  bg.addColorStop(0, pal.glow);
  bg.addColorStop(1, pal.ground);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Big stars on a square grid (tips touching), small stars in the gaps,
  // a ring inside each big star. Grid is centered on the picture.
  const s = unit / 4.2;
  const R = s / 2;
  const r2 = s * (Math.SQRT1_2 - 0.5);
  const cx = w / 2;
  const cy = h / 2;
  const nx = Math.ceil(w / 2 / s) + 1;
  const ny = Math.ceil(h / 2 / s) + 1;

  const big = new Path2D();
  const small = new Path2D();
  const rings = new Path2D();
  for (let i = -nx; i <= nx; i++) {
    for (let j = -ny; j <= ny; j++) {
      const x = cx + i * s;
      const y = cy + j * s;
      star8(big, x, y, R);
      star8(small, x, y, R * 0.52, Math.PI / 8);
      star8(small, x + s / 2, y + s / 2, r2 * 1.25, Math.PI / 8);
      rings.moveTo(x + R * 0.3, y);
      rings.arc(x, y, R * 0.3, 0, Math.PI * 2);
    }
  }

  // strapwork: a light band with a dark core reads as carved, interlaced lines
  ctx.lineJoin = "round";
  ctx.strokeStyle = `rgba(${pal.line},0.30)`;
  ctx.lineWidth = Math.max(1.5, s * 0.05);
  ctx.stroke(big);
  ctx.strokeStyle = pal.ground;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = Math.max(0.6, s * 0.018);
  ctx.stroke(big);
  ctx.globalAlpha = 1;
  // small stars and rings stay quiet, so the lattice does not turn into chainmail
  ctx.strokeStyle = `rgba(${pal.line},0.16)`;
  ctx.lineWidth = Math.max(1, s * 0.03);
  ctx.stroke(small);
  ctx.strokeStyle = `rgba(${pal.line},0.18)`;
  ctx.lineWidth = Math.max(1, s * 0.014);
  ctx.stroke(rings);

  // vignette so the middle stays calm and the edges recede
  const v = ctx.createRadialGradient(w / 2, h / 2, unit * 0.25, w / 2, h / 2, Math.hypot(w, h) * 0.62);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(1, "rgba(0,0,0,0.55)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, w, h);

  // a thin double frame, like a page border in a printed book
  const m = unit * 0.035;
  ctx.strokeStyle = `rgba(${pal.line},0.55)`;
  ctx.lineWidth = Math.max(1, unit * 0.0035);
  ctx.strokeRect(m, m, w - m * 2, h - m * 2);
  const m2 = m + unit * 0.012;
  ctx.strokeStyle = `rgba(${pal.line},0.3)`;
  ctx.strokeRect(m2, m2, w - m2 * 2, h - m2 * 2);
}

/* ---------- picked image ---------- */

function sourceRect(img, crop) {
  const iw = img.width;
  const ih = img.height;
  if (!crop) return [0, 0, iw, ih];
  return [crop.x * iw, crop.y * ih, Math.max(1, crop.w * iw), Math.max(1, crop.h * ih)];
}

function drawPicture(ctx, img, crop, w, h, framing) {
  const [sx, sy, sw, sh] = sourceRect(img, crop);
  if (framing) {
    const dest = mediaRect(w, h, sw, sh, framing);
    ctx.fillStyle = FRAME_MATTE;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, sx, sy, sw, sh, dest.x, dest.y, dest.w, dest.h);
    return;
  }
  const ia = sw / sh;
  const fa = w / h;
  const cover = (g, gw, gh) => {
    let dw = gw, dh = gh;
    if (ia > gw / gh) dw = gh * ia; else dh = gw / ia;
    g.drawImage(img, sx, sy, sw, sh, (gw - dw) / 2, (gh - dh) / 2, dw, dh);
  };
  if (Math.abs(ia - fa) / fa < 0.18) {
    cover(ctx, w, h);
    return;
  }
  // Different shape: a soft, dark fill behind, the whole picture on top.
  // Blur by drawing tiny and scaling up: cheap, and works where ctx.filter does not.
  const small = makeCanvas(w / 24, h / 24);
  cover(small.getContext("2d"), small.width, small.height);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(small, 0, 0, w, h);
  ctx.fillStyle = "rgba(0,0,0,0.45)";
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
  let dw = w, dh = h;
  if (ia > fa) dh = w / ia; else dw = h * ia;
  ctx.drawImage(img, sx, sy, sw, sh, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

/* ---------- background layer, cached per canvas ---------- */

const layers = new WeakMap();
function cropKey(c) {
  return c ? `${c.x.toFixed(4)},${c.y.toFixed(4)},${c.w.toFixed(4)},${c.h.toFixed(4)}` : "";
}
function backgroundLayer(canvas, o, w, h) {
  const theme = o.theme === "light" ? "light" : "dark";
  const key = `${w}x${h}|${theme}|${cropKey(o.crop)}|${JSON.stringify(o.framing || null)}`;
  const hit = layers.get(canvas);
  if (hit && hit.key === key && hit.image === o.image) return hit.layer;
  const layer = makeCanvas(w, h);
  const g = layer.getContext("2d");
  if (o.image) drawPicture(g, o.image, o.crop, w, h, o.framing);
  else drawPattern(g, w, h, PALETTES[theme]);
  layers.set(canvas, { key, image: o.image, layer });
  return layer;
}

/* ---------- text ---------- */

const ARABIC_INDIC = "٠١٢٣٤٥٦٧٨٩";
const AR_LETTER = "[\\u0621-\\u065F\\u0670-\\u06D5\\u06FA-\\u06FF]";
const AR_DIGIT_BOUNDARY_L = new RegExp(`(${AR_LETTER}) ([ ]*)([\\u0660-\\u0669])`, "g");
const AR_DIGIT_BOUNDARY_R = new RegExp(`([\\u0660-\\u0669]) ([ ]*)(${AR_LETTER})`, "g");

// Format display text for the video frame: convert standalone and Arabic-context ASCII digits
// to Arabic-Indic (native to Noto Nastaliq Urdu) while leaving ASCII Latin tokens (MP3, v2,
// COVID-19) intact, and widen the first space at Arabic<->digit boundaries without collapsing
// extra user-typed spaces (so 1, 2, 3 spaces stay strictly wider in order).
export function formatDisplayText(text) {
  if (!text) return "";
  const normalized = text.replace(/[\r\n\t]+/g, " ").trim();
  const converted = normalized.replace(/[A-Za-z0-9]+(?:[-._][A-Za-z0-9]+)*/g, (tok) =>
    /[A-Za-z]/.test(tok) ? tok : tok.replace(/[0-9]/g, (d) => ARABIC_INDIC[d.charCodeAt(0) - 48]),
  );
  return converted
    .replace(AR_DIGIT_BOUNDARY_L, "$1\u2002$2$3")
    .replace(AR_DIGIT_BOUNDARY_R, "$1\u2002$2$3");
}

function inkMetrics(ctx, text) {
  const m = ctx.measureText(text);
  const left = m.actualBoundingBoxLeft;
  const right = m.actualBoundingBoxRight;
  if (Number.isFinite(left) && Number.isFinite(right) && left + right > 0) {
    return { offset: (left - right) / 2, width: left + right };
  }
  return { offset: 0, width: m.width };
}

function wrap(ctx, text, maxW, maxLines) {
  const normalized = text.replace(/[\r\n\t]+/g, " ").trim();
  if (!normalized) return [];
  const parts = normalized.split(/([ \u00A0\u2002\u2003\u2009]+)/);
  const lines = [];
  let cur = parts[0];
  for (let i = 1; i < parts.length; i += 2) {
    const sep = parts[i];
    const word = parts[i + 1];
    if (!word) continue;
    const test = cur + sep + word;
    if (ctx.measureText(test).width <= maxW) {
      cur = test;
    } else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].trimEnd() + "…";
    return kept;
  }
  return lines;
}

const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

/**
 * Resolve title/speaker block position so it does not overlap active captions.
 * If the user already positioned the title manually (`savedPos`), respect it.
 * Otherwise, when captions are active and NOT in the top area, place the title near the top.
 */
export function resolveTitlePos(shape, savedPos, captionsActive, captionPos) {
  if (savedPos) return savedPos;
  if (!captionsActive) return null;
  const capY = captionPos && Number.isFinite(captionPos.y) ? captionPos.y : 0.78;
  if (capY < 0.42) return null;
  return { x: 0.5, y: shape === "portrait" ? 0.22 : 0.14 };
}

/**
 * Where the title + name block sits. `o.pos` is the block center as a
 * fraction of the picture ({x, y} in 0..1); without it the block sits low.
 */
function layoutText(ctx, w, h, o) {
  const title = o.textMode !== "none" ? formatDisplayText(o.title || "") : "";
  const name = o.textMode === "both" ? formatDisplayText(o.name || "") : "";
  if (!title && !name) return null;
  const portrait = h > w;
  const unit = Math.min(w, h);
  const pad = unit * 0.07;
  const titleSize = Math.round(unit * (portrait ? 0.088 : 0.092));
  const nameSize = Math.round(titleSize * 0.58);
  const titleFont = `700 ${titleSize}px "Noto Nastaliq Urdu", "Almarai", serif`;
  const nameFont = `400 ${nameSize}px "Noto Nastaliq Urdu", "Almarai", serif`;
  ctx.direction = "rtl";
  ctx.textAlign = "center";
  ctx.font = titleFont;
  // leave side room in landscape so the text can move left and right
  const maxW = (w - pad * 2) * (portrait ? 1 : 0.8);
  const lines = title ? wrap(ctx, title, maxW, 3) : [];
  let blockW = 0;
  for (const ln of lines) blockW = Math.max(blockW, inkMetrics(ctx, ln).width);
  let nameW = 0;
  if (name) {
    ctx.font = nameFont;
    nameW = inkMetrics(ctx, name).width;
    blockW = Math.max(blockW, nameW + nameSize * 4.4);
  }
  const lineH = titleSize * 2.1;
  const blockH = lines.length * lineH + (name ? nameSize * 3.2 : 0);
  // Default: low on the picture. Portrait stays above the bottom fifth where app buttons sit.
  const defBottom = portrait ? h * 0.78 : h - pad;
  const half = blockW / 2;
  const cx = clamp(o.pos ? o.pos.x * w : w / 2, pad + half, w - pad - half);
  const cy = clamp(o.pos ? o.pos.y * h : defBottom - blockH / 2, pad * 0.5 + blockH / 2, h - pad * 0.5 - blockH / 2);
  return { lines, name, nameW, titleFont, nameFont, titleSize, nameSize, lineH, blockW, blockH, cx, cy, unit };
}

function drawText(ctx, w, h, t, pal) {
  const top = t.cy - t.blockH / 2;
  const bottom = t.cy + t.blockH / 2;

  // Scrim band so the text reads on any picture; runs to the edge when the text is near it.
  const fromEdge = top - t.unit * 0.22 <= 0;
  const toEdge = bottom + t.unit * 0.22 >= h;
  const sTop = fromEdge ? 0 : top - t.unit * 0.12;
  const sBot = toEdge ? h : Math.min(h, bottom + t.unit * 0.1);
  const span = sBot - sTop;
  const g = ctx.createLinearGradient(0, sTop, 0, sBot);
  g.addColorStop(0, `rgba(${pal.scrim},${fromEdge ? 0.82 : 0})`);
  g.addColorStop(Math.min(0.49, Math.max(0.01, (top - sTop) / span)), `rgba(${pal.scrim},0.72)`);
  if (toEdge) {
    g.addColorStop(1, `rgba(${pal.scrim},0.82)`);
  } else {
    g.addColorStop(Math.max(0.51, (bottom - sTop) / span), `rgba(${pal.scrim},0.72)`);
    g.addColorStop(1, `rgba(${pal.scrim},0)`);
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, sTop, w, span);

  ctx.direction = "rtl";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = t.titleSize * 0.15;
  ctx.shadowOffsetY = t.titleSize * 0.04;
  ctx.font = t.titleFont;
  ctx.fillStyle = pal.text;
  t.lines.forEach((ln, i) => {
    const { offset } = inkMetrics(ctx, ln);
    ctx.fillText(ln, t.cx + offset, top + t.titleSize * 1.5 + i * t.lineH);
  });
  if (t.name) {
    ctx.font = t.nameFont;
    ctx.fillStyle = pal.accent;
    const nm = inkMetrics(ctx, t.name);
    const y = top + t.lines.length * t.lineH + t.nameSize * 2.2;
    ctx.fillText(t.name, t.cx + nm.offset, y);
    ctx.shadowColor = "transparent";
    // short rule on each side of the name, symmetric around visible ink
    const len = t.nameSize * 1.4;
    const th = Math.max(2, t.nameSize * 0.08);
    const ry = y - t.nameSize * 0.35;
    ctx.fillRect(t.cx + nm.width / 2 + t.nameSize * 0.6, ry, len, th);
    ctx.fillRect(t.cx - nm.width / 2 - t.nameSize * 0.6 - len, ry, len, th);
  }
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

/**
 * @param {HTMLCanvasElement} canvas sized to the output (or preview) size
 * @param {{image?: CanvasImageSource & {width:number,height:number}, crop?: {x,y,w,h},
 *   title: string, name: string, textMode: "both"|"title"|"none",
 *   theme?: "dark"|"light", pos?: {x:number,y:number}|null}} o
 * @returns {{x:number,y:number}|null} where the text block ended up (fractions)
 */
export function drawFrame(canvas, o) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.drawImage(backgroundLayer(canvas, o, w, h), 0, 0);
  const t = layoutText(ctx, w, h, o);
  if (!t) return null;
  drawText(ctx, w, h, t, PALETTES[o.theme === "light" ? "light" : "dark"]);
  return { x: t.cx / w, y: t.cy / h };
}

export async function renderJpeg(o, w, h) {
  await ensureFonts();
  const c = makeCanvas(w, h);
  drawFrame(c, o);
  layers.delete(c);
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.9));
}
