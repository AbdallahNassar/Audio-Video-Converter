// Full-screen crop: drag the box to move it, drag a corner to resize it.
// Resolves to the crop as fractions of the image ({x, y, w, h}),
// `null` for "the whole picture", or `undefined` when cancelled.

const $ = (id) => document.getElementById(id);
const RATIOS = { free: 0, landscape: 16 / 9, portrait: 9 / 16, square: 1 };
const MIN = 48; // smallest box side, in screen pixels
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function openCrop(img, start, ratioName = "free") {
  const dlg = $("cropDialog");
  if (dlg.open) return Promise.resolve(undefined); // double tap: nothing new to do
  const stage = $("cropStage");
  const cv = $("cropCanvas");
  const box = $("cropBox");
  const off = new AbortController();
  const on = (el, type, fn, opts) => el.addEventListener(type, fn, { signal: off.signal, ...opts });

  // Show the picture as large as fits above the controls.
  dlg.showModal();
  const availW = Math.max(200, stage.parentElement.clientWidth);
  const availH = Math.max(200, window.innerHeight - 300);
  const scale = Math.min(availW / img.width, availH / img.height);
  const W = Math.max(1, Math.round(img.width * scale));
  const H = Math.max(1, Math.round(img.height * scale));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  stage.style.width = `${W}px`;
  stage.style.height = `${H}px`;
  cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);

  let ratio = RATIOS[ratioName] || 0;
  let r = start
    ? { x: start.x * W, y: start.y * H, w: start.w * W, h: start.h * H }
    : { x: 0, y: 0, w: W, h: H };
  if (!start && ratio) r = fit(ratio, W / 2, H / 2);

  // Largest box with this shape, centered where the old one was.
  function fit(rt, cx, cy) {
    if (!rt) return { x: 0, y: 0, w: W, h: H };
    let w = W;
    let h = w / rt;
    if (h > H) { h = H; w = h * rt; }
    return { x: clamp(cx - w / 2, 0, W - w), y: clamp(cy - h / 2, 0, H - h), w, h };
  }

  function paint() {
    box.style.transform = `translate(${r.x}px, ${r.y}px)`;
    box.style.width = `${r.w}px`;
    box.style.height = `${r.h}px`;
    $("shadeN").style.height = `${r.y}px`;
    $("shadeS").style.top = `${r.y + r.h}px`;
    $("shadeS").style.height = `${Math.max(0, H - r.y - r.h)}px`;
    for (const [id, x, w] of [["shadeW", 0, r.x], ["shadeE", r.x + r.w, W - r.x - r.w]]) {
      const el = $(id);
      el.style.left = `${x}px`;
      el.style.top = `${r.y}px`;
      el.style.width = `${Math.max(0, w)}px`;
      el.style.height = `${r.h}px`;
    }
  }

  function resize(handle, s, dx, dy) {
    const west = handle.includes("w");
    const north = handle.includes("n");
    const ax = west ? s.x + s.w : s.x; // the corner that stays put
    const ay = north ? s.y + s.h : s.y;
    const maxW = west ? ax : W - ax;
    const maxH = north ? ay : H - ay;
    let w = clamp(s.w + (west ? -dx : dx), Math.min(MIN, maxW), maxW);
    let h = clamp(s.h + (north ? -dy : dy), Math.min(MIN, maxH), maxH);
    if (ratio) {
      if (w / h > ratio) h = w / ratio; else w = h * ratio;
      if (w > maxW) { w = maxW; h = w / ratio; }
      if (h > maxH) { h = maxH; w = h * ratio; }
    }
    return { x: west ? ax - w : ax, y: north ? ay - h : ay, w, h };
  }

  let drag = null;
  on(box, "pointerdown", (e) => {
    e.preventDefault();
    box.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, s: { ...r }, handle: e.target.dataset.h || "" };
  });
  on(box, "pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (drag.handle) r = resize(drag.handle, drag.s, dx, dy);
    else r = { ...drag.s, x: clamp(drag.s.x + dx, 0, W - drag.s.w), y: clamp(drag.s.y + dy, 0, H - drag.s.h) };
    paint();
  });
  const end = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
  on(box, "pointerup", end);
  on(box, "pointercancel", end);

  for (const input of document.querySelectorAll('input[name="cropRatio"]')) {
    input.checked = input.value === ratioName;
    on(input, "change", () => {
      ratio = RATIOS[input.value] || 0;
      if (ratio) r = fit(ratio, r.x + r.w / 2, r.y + r.h / 2);
      paint();
    });
  }
  on($("cropAll"), "click", () => {
    ratio = 0;
    for (const input of document.querySelectorAll('input[name="cropRatio"]')) input.checked = input.value === "free";
    r = { x: 0, y: 0, w: W, h: H };
    paint();
  });

  paint();

  return new Promise((resolve) => {
    const finish = (value) => {
      off.abort();
      if (dlg.open) dlg.close();
      resolve(value);
    };
    on($("cropOk"), "click", () => {
      const c = { x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H };
      finish(c.w > 0.995 && c.h > 0.995 ? null : c);
    });
    on($("cropCancel"), "click", () => finish(undefined));
    on(dlg, "cancel", (e) => { e.preventDefault(); finish(undefined); });
  });
}
