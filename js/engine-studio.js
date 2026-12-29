// Studio video renderer (WebCodecs VideoEncoder + Canvas 2D + mp4-muxer):
// Renders:
// 1. Audio + Still Image + Animated Captions (+ optional cuts/fades + optional background audio)
// 2. Uploaded Video + Cuts/Splits + Smooth Fade / Jump Cut transitions + Aspect Ratio + Animated Captions + Mixed Audio
// Produces standard H.264 (yuv420p) + AAC-LC MP4 playable on TikTok, Reels, YouTube, WhatsApp, iOS & Android.

import { Muxer, ArrayBufferTarget } from "../vendor/mp4-muxer/mp4-muxer.mjs";
import { Input, BlobSource, ALL_FORMATS, VideoSampleSink } from "../vendor/mediabunny/mediabunny.min.mjs";
import { parseM4aAac } from "./engine-webcodecs.js";
import { drawFrame, ensureFonts } from "./frame.js";
import { drawCaptionOverlay, captionVisualStateKey, ensureCaptionFonts } from "./captions.js";
import { mediaRect, DEFAULT_FRAMING, FRAME_MATTE } from "./framing.js";
import { mapEditedToSource, editedDuration } from "./timeline.js";
import { H264_CODECS, ENCODER_STALLED, waitForQueue, flushEncoder } from "./h264.js";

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

function seekVideo(video, targetSec, signal) {
  const clamped = Math.max(0, Math.min(targetSec, Math.max(0, (video.duration || targetSec) - 0.015)));
  if (Math.abs(video.currentTime - clamped) < 0.004 && video.readyState >= 2) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(new Error(error));
      else resolve();
    };
    const onSeeked = () => finish();
    const onError = () => finish("video-seek-failed");
    const onAbort = () => finish("cancelled");
    const timer = setTimeout(() => {
      if (video.seeking || video.readyState < 2) onError();
      else onSeeked();
    }, 3000);
    if (signal?.aborted) { onAbort(); return; }
    video.addEventListener("seeked", onSeeked, { once: true });
    video.addEventListener("error", onError, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
    video.currentTime = clamped;
  });
}

function loadVideoElement(file, signal) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    // WebKit needs an attached video to keep its frame decoder available when seeking.
    video.className = "export-decoder";
    video.setAttribute("aria-hidden", "true");
    const finish = (error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      video.onloadeddata = video.onerror = null;
      if (error) {
        video.remove();
        URL.revokeObjectURL(url);
        reject(new Error(error));
      } else {
        resolve({ video, url });
      }
    };
    const abort = () => finish("cancelled");
    const timer = setTimeout(() => finish("video-load-failed"), 12000);
    signal?.addEventListener("abort", abort, { once: true });
    video.onloadeddata = () => finish(video.videoWidth ? null : "video-load-failed");
    video.onerror = () => finish("video-load-failed");
    if (signal?.aborted) { abort(); return; }
    document.body.append(video);
    video.src = url;
  });
}

// A frame source hands out one picture per output frame:
// { width, height, fps, frames(times) -> async iterator of draw(ctx, x, y, w, h), close() }.

// Decodes the file in order with WebCodecs, so each compressed frame is decoded once.
async function openDecodedSource(file) {
  if (typeof VideoDecoder === "undefined") return null;
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) {
      input.dispose();
      return null;
    }
    const first = await track.getFirstTimestamp();
    const rate = (await track.computePacketStats(90)).averagePacketRate;
    const sink = new VideoSampleSink(track);
    return {
      width: await track.getDisplayWidth(),
      height: await track.getDisplayHeight(),
      fps: Math.min(30, Math.max(24, Math.round(rate) || 30)),
      async *frames(times) {
        // +1ms keeps rounding from picking the frame before the one asked for.
        const samples = sink.samplesAtTimestamps(
          (function* () { for (const t of times) yield Math.max(first, t + 0.001); })(),
        );
        let last = null;
        try {
          for (;;) {
            let timer;
            const next = await Promise.race([
              samples.next(),
              new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("video-decode-stalled")), 10000); }),
            ]).finally(() => clearTimeout(timer));
            if (next.done) return;
            if (next.value) {
              last?.close();
              last = next.value;
            }
            if (!last) throw new Error("video-decode-failed");
            yield (ctx, x, y, w, h) => last.draw(ctx, x, y, w, h);
          }
        } finally {
          last?.close();
          samples.return().catch(() => {});
        }
      },
      close: () => input.dispose(),
    };
  } catch {
    input.dispose();
    return null;
  }
}

// Fallback for files WebCodecs can't decode: seek a <video> element to every frame (slow).
async function openSeekSource(file, signal) {
  const { video, url } = await loadVideoElement(file, signal);
  return {
    width: video.videoWidth,
    height: video.videoHeight,
    fps: 24,
    async *frames(times) {
      for (const t of times) {
        await seekVideo(video, t, signal);
        yield (ctx, x, y, w, h) => ctx.drawImage(video, x, y, w, h);
      }
    },
    close() {
      video.removeAttribute("src");
      video.load();
      video.remove();
      URL.revokeObjectURL(url);
    },
  };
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

  const config = await pickH264Config(w, h, fps, 1_200_000);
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
  const ctx = workCanvas.getContext("2d", { alpha: false });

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
    const keyframeEvery = fps * 10;

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new Error("cancelled");
      if (encErr) throw encErr;
      await waitForQueue(encoder, 8, () => {
        if (signal?.aborted) throw new Error("cancelled");
        if (encErr) throw encErr;
      });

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

    await flushEncoder(encoder);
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
export async function renderEditedVideo(options) {
  if (typeof VideoEncoder === "undefined") {
    throw new Error("webcodecs-unsupported");
  }
  await Promise.all([ensureFonts(), ensureCaptionFonts()]);

  // iOS drops the codecs of a page that goes to the background.
  let wasHidden = document.visibilityState === "hidden";
  const watch = () => { wasHidden ||= document.visibilityState === "hidden"; };
  document.addEventListener("visibilitychange", watch);
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return await renderOnce(options);
      } catch (error) {
        if (options.signal?.aborted) throw new Error("cancelled");
        if (attempt > 0 || !wasHidden) throw error;
        console.warn("Export interrupted in the background, starting again:", error);
        await whenVisible(options.signal);
        wasHidden = false;
      }
    }
  } finally {
    document.removeEventListener("visibilitychange", watch);
  }
}

function whenVisible(signal) {
  if (document.visibilityState === "visible") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = () => {
      if (document.visibilityState !== "visible" && !signal?.aborted) return;
      document.removeEventListener("visibilitychange", finish);
      signal?.removeEventListener("abort", finish);
      if (signal?.aborted) reject(new Error("cancelled"));
      else resolve();
    };
    document.addEventListener("visibilitychange", finish);
    signal?.addEventListener("abort", finish);
  });
}

async function renderOnce(options) {
  const reopen = () => openDecodedSource(options.videoFile);
  const decoded = await reopen();
  let fastError = null;
  if (decoded) {
    try {
      return await encodeEditedVideo(decoded, options, reopen);
    } catch (error) {
      if (options.signal?.aborted) throw new Error("cancelled");
      // Seeking is far slower and feeds the same encoder, so it only helps when nothing decoded.
      if (error.message === ENCODER_STALLED || error.framesDone !== 0) throw error;
      console.warn("Fast video decode failed, seeking instead:", error);
      fastError = error;
    }
  }
  let seeking = null;
  try {
    seeking = await openSeekSource(options.videoFile, options.signal);
    return await encodeEditedVideo(seeking, options);
  } catch (error) {
    if (fastError && !options.signal?.aborted) error.message += ` (fast: ${fastError.message})`;
    throw error;
  }
}

async function encodeEditedVideo(source, {
  shape = "original", // "original" | "landscape" | "portrait"
  m4aBytes,
  timeline,
  cues = [],
  captionOpts = {},
  framing = DEFAULT_FRAMING,
  stageKey = "frame-original",
  muxKey = "mux-original",
  onStage,
  onTiming,
  signal,
}, reopen = null) {
  const srcW = source.width || 1080;
  const srcH = source.height || 1920;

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

  const fps = source.fps;
  const frameUs = Math.round(1e6 / fps);
  const totalDur = Math.max(0.2, editedDuration(timeline));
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
  // Opaque: WebKit hands an opaque canvas to the encoder far faster.
  const ctx = canvas.getContext("2d", { alpha: false });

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
  let current = source;
  let i = 0;
  const started = performance.now();
  try {
    encoder.configure(config);
    const keyframeEvery = fps * 2;
    const dest = mediaRect(outW, outH, srcW, srcH, framing);
    const timesFrom = function* (start) {
      for (let n = start; n < totalFrames; n++) yield mapEditedToSource(timeline, n / fps).srcTime;
    };

    // A decoder that dies part way is reopened and carries on from the same frame.
    for (let failures = 0; ;) {
      const resumedAt = i;
      try {
        for await (const drawSource of current.frames(timesFrom(i))) {
          if (signal?.aborted) throw new Error("cancelled");
          if (encErr) throw encErr;
          await waitForQueue(encoder, 6, () => {
            if (signal?.aborted) throw new Error("cancelled");
            if (encErr) throw encErr;
          });

          const t = i / fps;
          const mapped = mapEditedToSource(timeline, t);

          ctx.fillStyle = FRAME_MATTE;
          ctx.fillRect(0, 0, outW, outH);
          drawSource(ctx, dest.x, dest.y, dest.w, dest.h);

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
          i += 1;
        }
        break;
      } catch (error) {
        if (signal?.aborted) throw new Error("cancelled");
        failures = i > resumedAt ? 1 : failures + 1;
        if (!reopen || encErr || error.message === ENCODER_STALLED || failures > 2) throw error;
        console.warn(`Video decode stopped at frame ${i}, reopening:`, error);
        current.close();
        current = null;
        await whenVisible(signal);
        current = await reopen();
        if (!current) throw error;
      }
    }

    await flushEncoder(encoder);
    if (encErr) throw encErr;
    onStage?.(stageKey, 1);

    onStage?.(muxKey, 0.2);
    muxAudioPackets(muxer, m4aBytes);
    muxer.finalize();
    onStage?.(muxKey, 1);
    const seconds = (performance.now() - started) / 1000;
    onTiming?.({ frames: totalFrames, seconds });
    return new Blob([target.buffer], { type: "video/mp4" });
  } catch (error) {
    error.framesDone = i;
    throw error;
  } finally {
    current?.close();
    try { encoder.close(); } catch {}
    canvas.width = canvas.height = 0;
  }
}
