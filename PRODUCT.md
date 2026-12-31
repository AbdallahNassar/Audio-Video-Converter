# Product — Video Maker (فيديو ميكر)

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack
delegated: static HTML/CSS/JS installable PWA (no build step), ffmpeg.wasm 0.12 single-thread core + WebCodecs self-hosted; hosted on GitHub Pages.

## Users
Primary: Arabic- and English-speaking creators and teachers (including non-technical Android phone users) who turn voice recordings into publishable videos, edit existing videos with captions and background audio, or extract clean audio tracks from device videos.
Secondary: helpers who install and configure the PWA for them.

## Product Purpose
All-in-one local-first Video Maker on the user's own device — free, private, no account, no watermark. Three first-class modes on one focused screen:
1. **Audio + Image to Video**: turn single or batch/folder recordings into 16:9, 9:16, or dual MP4 videos with custom image crop, framing, title/speaker overlay, and timeline cuts.
2. **Video Editor**: edit existing MP4/MOV/WebM videos with AI Arabic/English captions, non-destructive trim/split timeline, framing, and background audio mixing.
3. **Video to Audio**: extract MP3 or M4A audio from one or more device videos with High / Medium / Small quality presets, clear progress with cancel support, and instant playback, download, and share.

## Positioning
Runs entirely on-device (media never uploaded except optional user-triggered AI captioning with the user's own API key), no watermark, no length cap, no store install required, bilingual Arabic (RTL) and English (LTR), with remembered defaults.

## Operating Context
Recordings and videos come from phone recorders, WhatsApp, or camera rolls (m4a, mp3, opus/ogg, amr, wav, mp4, mov, webm). Used one-handed on mobile screens and on desktop browsers. Outputs are saved to Downloads or shared directly via Web Share.

## Capabilities and Constraints
- **Audio + Image**: single or multi-file/folder batch, image crop & pan/zoom framing, optional title + speaker name, 16:9 / 9:16 / both, H.264 yuv420p + AAC-LC + faststart.
- **Video Editor**: AI captions (Gemini / Groq / OpenAI) + SRT/JSON import/paste/export, visual style & highlight presets, trim/split timeline, background audio volume/loop/fade mixer.
- **Video to Audio**: single or multi-video selection, MP3 or M4A (direct AAC stream copy when compatible), High / Medium / Small quality, progress + cancel, inline `<audio>` preview, download, and Web Share.
- **Offline & Share Target**: installable PWA with offline app shell (`sw.js`) and Android Share Target support.

## Brand Commitments
Name: **فيديو ميكر** (Arabic, RTL) / **Video Maker** (English, LTR).

## Product Principles
1. One focused workspace, three clear modes: every choice has a sensible remembered default.
2. Show, don't ask: live previews and instant audio/video playback verify results before saving.
3. Never lose work: clear progress, cancel support, autosaved captions/cuts, and plain-language errors.
4. Works on older phones first; speed comes from doing less (stream copy when possible).

## Accessibility & Inclusion
Large tap targets (>=48px), clear Arabic and English typography, AA+ contrast in both dark and light themes, full RTL/LTR parity, and plain everyday wording.
