# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack
delegated: static HTML/CSS/JS installable PWA (no build step), ffmpeg.wasm 0.12 single-thread core self-hosted; hosted on GitHub Pages (user confirmed GitHub Pages).

## Users
Primary: a sheikh who teaches Islamic lessons (حديث، سنة، فقه…) and records them as phone voice recordings (often 30–90 min). He is very weak with technology, uses an older Android phone (~Android 11), reads Arabic. Job: turn a lesson recording into a video file he can post on YouTube, Facebook, WhatsApp/Telegram, Instagram/TikTok.
Secondary: the person who set it up for him (tech-savvy, helps remotely).

## Product Purpose
Audio file in, video file out, on his own phone, free, no account. Pick the recording, optionally pick an image, type the lesson title, press one button, get an MP4 that every platform accepts. Success = he does it alone, every time, without calling for help.

## Positioning
Runs entirely on his phone (files never uploaded), no watermark, no length limit, no account, no install from a store; remembers his last image, name, and format so most lessons need only the recording and a title.

## Operating Context
Recordings come from the phone's voice recorder or WhatsApp (m4a/AAC mostly; also mp3, opus/ogg, amr, wav). Used one-handed on a small Android screen, possibly on mobile data. Output is then shared to YouTube/Facebook/WhatsApp/Instagram/TikTok apps.

## Capabilities and Constraints
- Inputs: any common audio format; optional image (last used image becomes default).
- Text drawn on the video: lesson title + sheikh's name (name remembered). User can choose image-only / title / title+name.
- Output shape: landscape 16:9 (YouTube, Facebook), vertical 9:16 (Instagram/TikTok/Status), or both; last choice remembered. Live preview of the video frame.
- Output codec: MP4, H.264 yuv420p 25fps, AAC-LC, faststart — the common denominator for all platforms.
- Old Android: avoid heavy encoding; still-frame segment encoded once and looped by stream copy; AAC audio copied when possible.
- Platform limits outside our control: Instagram/TikTok/X have their own length caps on long videos.
- Open: YouTube auto-upload is a later phase.

## Brand Commitments
None yet. Arabic-only, RTL.

## Evidence on Hand
A short sample voice recording exists locally (not committed). No real lesson images, logos, or the sheikh's name yet — do not fabricate; use clearly placeholder defaults.

## Product Principles
1. One screen, one button: every extra choice has a remembered default.
2. Show, don't ask: the preview shows exactly what the video will look like.
3. Never lose his work: clear progress, clear errors with the fix, never a silent failure.
4. Works on a weak phone first; speed comes from doing less, not from a stronger device.

## Accessibility & Inclusion
Older user, low tech literacy: large tap targets (≥48px), large Arabic type, high contrast, plain Egyptian/MSA wording, no icon-only controls.
