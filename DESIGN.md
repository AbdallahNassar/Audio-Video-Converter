# فيديو ميكر (Video Maker) — design notes

Single-screen installable PWA (no build step): `index.html`, `css/app.css`,
`js/app.js` (modes, form, preview, progress, results), `js/i18n.js` (Arabic RTL
& English LTR), `js/frame.js` (still picture & live preview), `js/crop.js` (crop
dialog), `js/captions.js` & `js/ai-captions.js` (bilingual captions),
`js/timeline.js` & `js/timeline-view.js` (trim/split timeline),
`js/audio-extract.js` (Video to Audio extraction), `js/engine.js` &
`js/engine-webcodecs.js` & `js/engine-studio.js` (ffmpeg.wasm + WebCodecs),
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

Type: Almarai (400/700/800) and Poppins (400/600/700, self-hosted) for UI;
Amiri, Scheherazade New, Playfair Display, and Noto Nastaliq Urdu for captions
and lesson titles. Full Arabic RTL and English LTR parity; localized numerals
via `Intl.NumberFormat`.

## Modes & Components

- **Header**: three-track grid (`1fr auto 1fr`), language toggle at inline start,
  **فيديو ميكر / Video Maker** centered, theme toggle at inline end.
- **Source Mode Switcher**: three first-class modes inside Step 1:
  1. **Audio + Image** (`audio`): single or batch/folder audio + background image,
     crop, framing, title/speaker text, timeline, captions, and background audio.
  2. **Video Editor** (`video`): existing video with live preview, trim/split
     timeline, AI captions, framing, and background audio mixer.
  3. **Video to Audio** (`extract`): focused two-step layout (centered single
     column on desktop) for picking one or more device videos, choosing format
     (`MP3` / `M4A`) and quality (`High` / `Medium` / `Small`), tracking
     conversion progress with cancel support, and previewing (`<audio>`),
     downloading, or sharing extracted audio files.
- **Preview & Timeline**: live canvas/video preview with drag/nudge positioning,
  fit/cover/zoom framing, and multi-track timeline (`trim`, `split`, `undo`).
- **Progress**: 40 lattice cells light up; single-item step checklist or
  multi-file queue cards with live per-item progress and instant save buttons.
- **Results**: object URLs revoked and `<video>` / `<audio>` sources detached
  before a new run; save via download link or batch save-all, share via Web
  Share when available.

## Robustness / platform notes

- File pickers belong to the OS. In-app help (`details.alt-pick`) explains
  sharing files to **Video Maker** via Android Web Share Target (`sw.js` POST
  `./share`, Cache API `dv-share`) when OEM pickers hide filenames.
- The 32 MB wasm blob URL is revoked after compilation; the core is cached by
  the service worker after first use. Compatible AAC tracks are stream-copied
  when extracting M4A or muxing audio.
- Cancelling bumps a job id and aborts active `AbortController` signals so a
  stale run cannot paint over a newer one.
