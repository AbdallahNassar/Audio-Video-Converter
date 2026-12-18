# فيديو الدرس — design notes

Single-screen installable PWA (no build step): `index.html`, `css/app.css`,
`js/app.js` (form, preview, progress, results), `js/frame.js` (the video's still
picture, also the live preview), `js/crop.js` (crop dialog), `js/engine.js`
(ffmpeg.wasm: probe → AAC → 30 s still segment → stream-copy loop → faststart),
`sw.js` (offline shell + share target).

## World

A Cairo mashrabiya window: work sits in warm light behind a turned-wood lattice.
Two themes, chosen by the system with a remembered manual toggle
(`localStorage dv.theme`, applied before first paint in `index.html`).
The picture drawn on the video follows the same theme as the app.

| Token | Dark (walnut + lamplight) | Light (daylight mosque card) |
| --- | --- | --- |
| ground | `#1c1612` | `#f2f4ef` |
| surface | `#261e18` | `#ffffff` |
| accent / live things | `#d4a259` | `#145a3a` / `#157347` |
| header | walnut `#2a1f17` + amber glow | mosque green `#145a3a` + quiet gold `#b8913a` rule |
| make button | amber, dark text | green, white text |
| progress cells | amber on walnut | green `#157347` on a white card |
| empty picture background | walnut + amber star lattice | deep green + sage star lattice |

Type: Almarai (400/700/800, self-hosted) for UI; Noto Nastaliq Urdu for the
lesson title and sheikh name on the video. Arabic RTL everywhere; numerals in
Arabic-Indic via `Intl.NumberFormat("ar-EG")`.

## Components

- **Header**: three-track grid (`1fr auto 1fr`), 16 px title in the true middle,
  theme toggle at the inline end. No absolute positioning or transforms — those
  ghost on some Android GPUs while scrolling.
- **Preview**: one or two canvases (16:9 and 9:16), sized to their on-screen
  width × min(2, dpr). Background layer is cached per canvas (size, theme, image,
  crop); typing or dragging only redraws the text. `ResizeObserver` re-sizes.
- **Move text**: drag on the preview (`touch-action: none` while text is on) or
  the four arrow buttons (4% of the frame per tap) plus "رجّع مكانه". Positions
  are fractions of the frame, clamped to the text block, remembered per shape in
  `dv.pos`. Title + name move as one block.
- **Crop**: modal dialog, drag the box or its four corner handles, optional
  16:9 / 9:16 / 1:1 / free ratios, "الصورة كلها" reset. Stored as fractions of the
  source image (`dv` IndexedDB `lastCrop`), applied while drawing, so re-cropping
  never degrades the picture. Shade is four panels, not a clipped box-shadow, so
  corner handles stay grabbable at the edges.
- **Progress**: 40 lattice cells light up; only changed cells are touched and
  painting is throttled to one frame per rAF. ffmpeg log lines are capped at a
  40-line tail (the probe keeps its full output).
- **Results**: object URLs revoked and `<video>` sources detached before a new
  run; save via download link, share via Web Share when available.

## Robustness / platform notes

- File pickers belong to the OS. The recording input accepts audio MIME types
  only (no `.3gp`, which maps to `video/3gpp` and makes Chrome offer
  camera/camcorder). Some Xiaomi HyperOS builds draw their own picker with blank
  file names; the in-app help (`details.alt-pick`) points to sharing the
  recording or image to the app instead (Web Share Target, `sw.js` POST `./share`,
  Cache API `dv-share`).
- The 32 MB wasm blob URL is revoked after the core compiles; the core itself is
  cached by the service worker after first use. AAC-LC in MP4/M4A is stream
  copied; other audio becomes AAC-LC with `-aac_coder fast` (about half the
  encode time of the default, same size).
- Cancelling bumps a job id so a stale run cannot paint over a newer one, and the
  engine holds its own instance reference so cleanup survives termination.
