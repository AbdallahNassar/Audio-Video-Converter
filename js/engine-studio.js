// Studio video renderer (WebCodecs VideoEncoder + Canvas 2D + mp4-muxer):
// Renders:
// 1. Audio + Still Image + Animated Captions (+ optional cuts/fades + optional background audio)
// 2. Uploaded Video + Cuts/Splits + Smooth Fade / Jump Cut transitions + Aspect Ratio + Animated Captions + Mixed Audio
// Produces standard H.264 (yuv420p) + AAC-LC MP4 playable on TikTok, Reels, YouTube, WhatsApp, iOS & Android.

import { Muxer, ArrayBufferTarget } from "../vendor/mp4-muxer/mp4-muxer.mjs";
import { parseM4aAac } from "./engine-webcodecs.js";
import { drawFrame, ensureFonts } from "./frame.js";
import { drawCaptionOverlay, captionVisualStateKey, ensureCaptionFonts } from "./captions.js";
import { mapEditedToSource, editedDuration } from "./timeline.js";

const H264_CODECS = ["avc1.640028", "avc1.4d0028", "avc1.420028"];

function even(n) {
  return Math.max(2, Math.round(n / 2) * 2);
}

async function pickH264Config(w, h, fps, bitrate) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") return null;
  for (const codec of H264_CODECS) {
    const cfg = {
      codec,
      width: w,
      height: h,
      bitrate,
      framerate: fps,
      avc: { format: "avc" },
    };
    try {
      const res = await VideoEncoder.isConfigSupported(cfg);
      if (res && res.supported) return res.config;
    } catch {}
  }
  return null;
}

/**
 * Draw a video element fitted to target canvas (w, h).
 * If aspect ratio differs significantly, draws a soft blurred fill behind and centers the full video
 * (or cover-crops slightly if within 18%), matching the app's photo framing style.
 */
export function drawVideoFitted(ctx, video, w, h, fitMode = "cover") {
  const vw = video.videoWidth || w;
  const vh = video.videoHeight || h;
  const va = vw / vh;
  const fa = w / h;

  if (fitMode === "cover" || Math.abs(va - fa) / fa < 0.16) {
    let dw = w;
    let dh = h;
    if (va > fa) dw = h * va;
    else dh = w / va;
    ctx.drawImage(video, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return;
  }

  // Contain with dark atmospheric backdrop
  ctx.fillStyle = "#0b0908";
  ctx.fillRect(0, 0, w, h);
  let dw = w;
  let dh = h;
  if (va > fa) dh = w / va;
  else dw = h * va;
  ctx.drawImage(video, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function seekVideo(video, targetSec, signal) {
  const clamped = Math.max(0, Math.min(targetSec, Math.max(0, (video.duration || targetSec) - 0.015)));
  if (Math.abs(video.currentTime - clamped) < 0.004 && video.readyState >= 2) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onErr);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const onSeeked = () => done();
    const onErr = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("video-seek-failed"));
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("cancelled"));
    };
    const timer = setTimeout(done, 1500);
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onErr, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
    video.currentTime = clamped;
  });
}

function loadVideoElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.onloadeddata = () => resolve({ video: v, url });
    v.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("video-load-failed"));
    };
    v.src = url;
    v.load();
  });
}

function muxAudioPackets(muxer, m4aBytes) {
  const buf = m4aBytes.buffer.slice(m4aBytes.byteOffset, m4aBytes.byteOffset + m4aBytes.byteLength);
  const aac = parseM4aAac(buf);
  if (!aac) throw new Error("aac-parse-failed");
  const bytes = new Uint8Array(buf);
  const audioMeta = {
    decoderConfig: {
      codec: "mp4a.40.2",
      numberOfChannels: aac.numberOfChannels,
      sampleRate: aac.sampleRate,
      description: aac.description,
    },
  };
  let ticks = 0;
  for (let i = 0; i < aac.sampleCount; i++) {
    const tsUs = Math.round((ticks / aac.timescale) * 1e6);
    const durUs = Math.max(1, Math.round((aac.durations[i] / aac.timescale) * 1e6));
    const packet = bytes.subarray(aac.offsets[i], aac.offsets[i] + aac.sizes[i]);
    muxer.addAudioChunkRaw(packet, "key", tsUs, durUs, i === 0 ? audioMeta : undefined);
    ticks += aac.durations[i];
  }
  return aac;
}

/**
 * Render an Audio + Still Image + Animated Captions MP4 using WebCodecs.
 */
export async function renderStillWithCaptions({
  frameOpts,
  width,
  height,
  m4aBytes,
  duration,
  timeline = null,
  cues = [],
  captionOpts = {},
  stageKey = "frame-landscape",
  muxKey = "mux-landscape",
  onStage,
  signal,
}) {
  if (typeof VideoEncoder === "undefined") {
    throw new Error("webcodecs-unsupported");
  }
  await Promise.all([ensureFonts(), ensureCaptionFonts()]);

  const w = even(width);
  const h = even(height);
  const fps = 30;
  const frameUs = Math.round(1e6 / fps);
  const totalDur = Math.max(0.2, duration || (timeline ? editedDuration(timeline) : 0));
  const totalFrames = Math.max(1, Math.ceil(totalDur * fps));

  const config = await pickH264Config(w, h, fps, 2_800_000);
  if (!config) throw new Error("h264-unsupported");

  // Parse AAC upfront so we know exact channels/sampleRate for the muxer
  const aacBuf = m4aBytes.buffer.slice(m4aBytes.byteOffset, m4aBytes.byteOffset + m4aBytes.byteLength);
  const aacInfo = parseM4aAac(aacBuf);
  if (!aacInfo) throw new Error("aac-parse-failed");

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width: w, height: h },
    audio: { codec: "aac", numberOfChannels: aacInfo.numberOfChannels, sampleRate: aacInfo.sampleRate },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });

  // Base static frame rendered once onto offscreen canvas
  const baseCanvas = document.createElement("canvas");
  baseCanvas.width = w;
  baseCanvas.height = h;
  drawFrame(baseCanvas, frameOpts);

  const workCanvas = document.createElement("canvas");
  workCanvas.width = w;
  workCanvas.height = h;
  const ctx = workCanvas.getContext("2d");

  let encErr = null;
  let firstChunk = true;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      muxer.addVideoChunk(chunk, firstChunk ? meta : undefined);
      firstChunk = false;
    },
    error: (e) => { encErr = e; },
  });

  onStage?.(stageKey, 0);
  try {
    encoder.configure(config);
    let lastKey = "";
    const keyframeEvery = fps * 4;

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new Error("cancelled");
      if (encErr) throw encErr;
      while (encoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 4));
        if (signal?.aborted) throw new Error("cancelled");
        if (encErr) throw encErr;
      }

      const t = i / fps;
      const mapped = timeline ? mapEditedToSource(timeline, t) : { fadeAlpha: 1 };
      const fadeBucket = Math.round((mapped.fadeAlpha ?? 1) * 40);
      const capKey = captionVisualStateKey(cues, t, captionOpts);
      const stateKey = `${capKey}|f${fadeBucket}`;

      if (stateKey !== lastKey) {
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(baseCanvas, 0, 0);
        if (mapped.fadeAlpha < 0.995) {
          ctx.fillStyle = `rgba(0,0,0,${(1 - mapped.fadeAlpha).toFixed(3)})`;
          ctx.fillRect(0, 0, w, h);
        }
        if (cues.length) {
          drawCaptionOverlay(ctx, w, h, cues, t, captionOpts);
        }
        lastKey = stateKey;
      }

      const vf = new VideoFrame(workCanvas, { timestamp: i * frameUs, duration: frameUs });
      encoder.encode(vf, { keyFrame: i % keyframeEvery === 0 });
      vf.close();

      if (i % 12 === 0 || i === totalFrames - 1) {
        onStage?.(stageKey, (i + 1) / totalFrames);
        // Yield briefly to keep UI progress bar responsive
        if (i % 48 === 0) await new Promise((r) => setTimeout(r, 0));
      }
    }

    await encoder.flush();
    if (encErr) throw encErr;
    onStage?.(stageKey, 1);

    onStage?.(muxKey, 0.2);
    muxAudioPackets(muxer, m4aBytes);
    muxer.finalize();
    onStage?.(muxKey, 1);
    return new Blob([target.buffer], { type: "video/mp4" });
  } finally {
    try { encoder.close(); } catch {}
    baseCanvas.width = baseCanvas.height = 0;
    workCanvas.width = workCanvas.height = 0;
  }
}

/**
 * Render an Uploaded Video with non-destructive cuts/splits, Jump Cut / Smooth Fade transitions,
 * aspect ratio formatting, animated Canvas captions, and mixed audio via WebCodecs.
 */
export async function renderEditedVideo({
  videoFile,
  shape = "original", // "original" | "landscape" | "portrait"
  m4aBytes,
  timeline,
  cues = [],
  captionOpts = {},
  stageKey = "frame-original",
  muxKey = "mux-original",
  onStage,
  signal,
}) {
  if (typeof VideoEncoder === "undefined") {
    throw new Error("webcodecs-unsupported");
  }
  await Promise.all([ensureFonts(), ensureCaptionFonts()]);

  const { video, url } = await loadVideoElement(videoFile);
  try {
    const srcW = video.videoWidth || 1080;
    const srcH = video.videoHeight || 1920;

    let outW;
    let outH;
    if (shape === "landscape") {
      outW = 1920;
      outH = 1080;
    } else if (shape === "portrait") {
      outW = 1080;
      outH = 1920;
    } else {
      // Cap very large 4K inputs cleanly to 1080p-class so mobile/desktop WebCodecs stays fast and stable
      const maxDim = 1920;
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
      outW = even(srcW * scale);
      outH = even(srcH * scale);
    }

    const fps = 24;
    const frameUs = Math.round(1e6 / fps);
    const totalDur = Math.max(0.2, editedDuration(timeline) || video.duration || 0);
    const totalFrames = Math.max(1, Math.ceil(totalDur * fps));

    const bitrate = outW * outH >= 1920 * 1000 ? 5_000_000 : 3_200_000;
    const config = await pickH264Config(outW, outH, fps, bitrate);
    if (!config) throw new Error("h264-unsupported");

    const aacBuf = m4aBytes.buffer.slice(m4aBytes.byteOffset, m4aBytes.byteOffset + m4aBytes.byteLength);
    const aacInfo = parseM4aAac(aacBuf);
    if (!aacInfo) throw new Error("aac-parse-failed");

    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: { codec: "avc", width: outW, height: outH },
      audio: { codec: "aac", numberOfChannels: aacInfo.numberOfChannels, sampleRate: aacInfo.sampleRate },
      fastStart: "in-memory",
      firstTimestampBehavior: "offset",
    });

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");

    let encErr = null;
    let firstChunk = true;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => {
        muxer.addVideoChunk(chunk, firstChunk ? meta : undefined);
        firstChunk = false;
      },
      error: (e) => { encErr = e; },
    });

    onStage?.(stageKey, 0);
    try {
      encoder.configure(config);
      const keyframeEvery = fps * 2;
      const fitMode = shape === "original" ? "cover" : "cover";

      for (let i = 0; i < totalFrames; i++) {
        if (signal?.aborted) throw new Error("cancelled");
        if (encErr) throw encErr;
        while (encoder.encodeQueueSize > 6) {
          await new Promise((r) => setTimeout(r, 4));
          if (signal?.aborted) throw new Error("cancelled");
          if (encErr) throw encErr;
        }

        const t = i / fps;
        const mapped = mapEditedToSource(timeline, t);
        await seekVideo(video, mapped.srcTime, signal);

        ctx.clearRect(0, 0, outW, outH);
        drawVideoFitted(ctx, video, outW, outH, fitMode);

        // Smooth fade dip across cut boundaries when transition === "fade"
        if (mapped.fadeAlpha < 0.995) {
          ctx.fillStyle = `rgba(0,0,0,${(1 - mapped.fadeAlpha).toFixed(3)})`;
          ctx.fillRect(0, 0, outW, outH);
        }

        if (cues.length) {
          drawCaptionOverlay(ctx, outW, outH, cues, t, captionOpts);
        }

        const vf = new VideoFrame(canvas, { timestamp: i * frameUs, duration: frameUs });
        encoder.encode(vf, { keyFrame: i % keyframeEvery === 0 });
        vf.close();

        if (i % 6 === 0 || i === totalFrames - 1) {
          onStage?.(stageKey, (i + 1) / totalFrames);
        }
      }

      await encoder.flush();
      if (encErr) throw encErr;
      onStage?.(stageKey, 1);

      onStage?.(muxKey, 0.2);
      muxAudioPackets(muxer, m4aBytes);
      muxer.finalize();
      onStage?.(muxKey, 1);
      return new Blob([target.buffer], { type: "video/mp4" });
    } finally {
      try { encoder.close(); } catch {}
      canvas.width = canvas.height = 0;
    }
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
