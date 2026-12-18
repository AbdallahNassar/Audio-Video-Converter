// Draws the still picture of the video (also used for the live preview).
export const VIDEO_COLORS = {
  wood: "#1c1612",
  wood2: "#2a2019",
  light: "#d4a259",
  ivory: "#f3eadb",
};

let fontsReady = null;
export function ensureFonts() {
  if (!fontsReady) {
    fontsReady = Promise.all([
      document.fonts.load('700 64px "Noto Nastaliq Urdu"', "درس الشيخ"),
      document.fonts.load('700 32px "Almarai"', "الشيخ"),
    ]).catch(() => {});
  }
  return fontsReady;
}

function latticePattern(ctx, cell) {
  // A turned-wood mashrabiya: beads on a square grid joined by bars,
  // the gaps between them glowing with warm light.
  const c = document.createElement("canvas");
  c.width = c.height = cell;
  const g = c.getContext("2d");
  g.fillStyle = "#3a2a1c";
  g.fillRect(0, 0, cell, cell);
  const r = cell * 0.2;
  const grad = g.createRadialGradient(cell / 2, cell / 2, 0, cell / 2, cell / 2, cell * 0.5);
  grad.addColorStop(0, "rgba(212,162,89,0.55)");
  grad.addColorStop(1, "rgba(212,162,89,0.12)");
  g.fillStyle = grad;
  g.fillRect(cell * 0.18, cell * 0.18, cell * 0.64, cell * 0.64);
  g.fillStyle = VIDEO_COLORS.wood;
  const bar = cell * 0.12;
  g.fillRect(0, (cell - bar) / 2, cell, bar);
  g.fillRect((cell - bar) / 2, 0, bar, cell);
  for (const [x, y] of [[0, 0], [cell, 0], [0, cell], [cell, cell], [cell / 2, cell / 2]]) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  return ctx.createPattern(c, "repeat");
}

function drawDefaultBackground(ctx, w, h) {
  ctx.fillStyle = VIDEO_COLORS.wood;
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.globalAlpha = 0.6;
  ctx.fillStyle = latticePattern(ctx, Math.round(Math.min(w, h) / 9));
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
  // soft window light falling from the top corner
  const g = ctx.createRadialGradient(w * 0.8, h * 0.1, 0, w * 0.8, h * 0.1, Math.max(w, h) * 0.9);
  g.addColorStop(0, "rgba(212,162,89,0.18)");
  g.addColorStop(1, "rgba(28,22,18,0.65)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawImage(ctx, img, w, h) {
  const ia = img.width / img.height;
  const fa = w / h;
  const cover = (a) => {
    let dw = w, dh = h;
    if (a > fa) dw = h * a; else dh = w / a;
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  };
  if (Math.abs(ia - fa) / fa < 0.18) {
    cover(ia);
    return;
  }
  // Different shape: blurred fill behind, whole picture on top.
  ctx.save();
  ctx.filter = `blur(${Math.round(Math.max(w, h) / 40)}px) brightness(0.55)`;
  cover(ia);
  ctx.restore();
  let dw = w, dh = h;
  if (ia > fa) dh = w / ia; else dw = h * ia;
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function wrap(ctx, text, maxW, maxLines) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const word of words) {
    const test = cur ? `${cur} ${word}` : word;
    if (ctx.measureText(test).width <= maxW || !cur) cur = test;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] += "…";
    return kept;
  }
  return lines;
}

/**
 * @param {HTMLCanvasElement} canvas sized to the output (or preview) size
 * @param {{image?: ImageBitmap|HTMLImageElement, title: string, name: string, textMode: "both"|"title"|"none"}} o
 */
export function drawFrame(canvas, o) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  const portrait = h > w;
  ctx.clearRect(0, 0, w, h);
  if (o.image) drawImage(ctx, o.image, w, h);
  else drawDefaultBackground(ctx, w, h);

  const title = o.textMode !== "none" ? (o.title || "").trim() : "";
  const name = o.textMode === "both" ? (o.name || "").trim() : "";
  if (!title && !name) return;

  const unit = Math.min(w, h);
  const pad = unit * 0.07;
  const titleSize = Math.round(unit * (portrait ? 0.088 : 0.092));
  const nameSize = Math.round(titleSize * 0.58);
  ctx.direction = "rtl";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.font = `700 ${titleSize}px "Noto Nastaliq Urdu", "Almarai", serif`;
  const lines = title ? wrap(ctx, title, w - pad * 2, 3) : [];
  const lineH = titleSize * 2.1;
  const blockH = lines.length * lineH + (name ? nameSize * 2.6 : 0);
  // Portrait: keep text above the bottom fifth where app buttons sit.
  const bottom = portrait ? h * 0.78 : h - pad;
  const top = bottom - blockH;

  // Scrim so text reads on any picture; fades out to the bottom edge.
  const scrimTop = Math.max(0, top - unit * 0.12);
  const g = ctx.createLinearGradient(0, scrimTop, 0, h);
  g.addColorStop(0, "rgba(20,15,11,0)");
  g.addColorStop(Math.min(0.99, (top - scrimTop) / (h - scrimTop)), "rgba(20,15,11,0.72)");
  g.addColorStop(1, "rgba(20,15,11,0.82)");
  ctx.fillStyle = g;
  ctx.fillRect(0, scrimTop, w, h - scrimTop);

  ctx.fillStyle = VIDEO_COLORS.ivory;
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = titleSize * 0.15;
  ctx.shadowOffsetY = titleSize * 0.04;
  lines.forEach((ln, i) => ctx.fillText(ln, w / 2, top + titleSize * 1.5 + i * lineH));
  if (name) {
    ctx.font = `400 ${nameSize}px "Noto Nastaliq Urdu", "Almarai", serif`;
    ctx.fillStyle = VIDEO_COLORS.light;
    const y = top + lines.length * lineH + nameSize * 1.6;
    // short rule on each side of the name
    const nw = ctx.measureText(name).width;
    ctx.fillText(name, w / 2, y);
    ctx.shadowColor = "transparent";
    ctx.fillRect(w / 2 + nw / 2 + nameSize * 0.6, y - nameSize * 0.35, nameSize * 1.4, Math.max(2, nameSize * 0.08));
    ctx.fillRect(w / 2 - nw / 2 - nameSize * 2, y - nameSize * 0.35, nameSize * 1.4, Math.max(2, nameSize * 0.08));
  }
  ctx.shadowColor = "transparent";
}

export async function renderJpeg(o, w, h) {
  await ensureFonts();
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  drawFrame(c, o);
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.9));
}
