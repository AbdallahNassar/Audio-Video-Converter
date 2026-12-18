// Audio + still frame -> MP4 that every platform accepts.
// Speed trick for weak phones: encode a short still-image clip once,
// then loop it by stream copy for the full length of the audio.
import { FFmpeg } from "../vendor/ffmpeg/index.js";

const CORE_URL = new URL("../vendor/core/ffmpeg-core.js", import.meta.url).href;
const WASM_URL = new URL("../vendor/core/ffmpeg-core.wasm", import.meta.url).href;

const FPS = 25;
const SEG_SECONDS = 30; // one keyframe per 30 s keeps files small
export const SIZES = {
  landscape: { w: 1920, h: 1080 },
  portrait: { w: 1080, h: 1920 },
};

let ff = null;
let loading = null;
let logSink = null;
let progressSink = null;

export function isLoaded() {
  return !!ff;
}

export async function load(onDownload) {
  if (ff) return ff;
  if (loading) return loading;
  loading = (async () => {
    const inst = new FFmpeg();
    inst.on("log", ({ message }) => logSink && logSink(message));
    inst.on("progress", (p) => progressSink && progressSink(p));
    // Fetch the wasm ourselves so the first visit can show download progress.
    const wasmURL = await fetchWithProgress(WASM_URL, onDownload);
    try {
      await inst.load({ coreURL: CORE_URL, wasmURL });
    } finally {
      // The 32 MB blob is only needed while the core is being compiled.
      URL.revokeObjectURL(wasmURL);
    }
    ff = inst;
    return inst;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

async function fetchWithProgress(url, onDownload) {
  const res = await fetch(url);
  if (!res.ok) throw new EngineError("download", `HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length")) || 32232419;
  if (!res.body || !onDownload) {
    return URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: "application/wasm" }));
  }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onDownload(Math.min(1, got / total));
  }
  return URL.createObjectURL(new Blob(chunks, { type: "application/wasm" }));
}

export class EngineError extends Error {
  constructor(kind, detail) {
    super(`${kind}: ${detail || ""}`);
    this.kind = kind;
  }
}

async function run(inst, args, { onTime, duration, probe = false } = {}) {
  const lines = [];
  logSink = (m) => {
    // Long encodes log thousands of lines; only the probe needs the whole text.
    if (!probe && lines.length >= 40) lines.shift();
    lines.push(m);
  };
  progressSink = (p) => {
    if (!onTime || !duration) return;
    // p.time is in microseconds of output written
    const t = p.time / 1e6;
    if (t > 0) onTime(Math.min(1, t / duration));
  };
  try {
    const code = await inst.exec(args);
    return { code, log: lines.join("\n") };
  } finally {
    logSink = null;
    progressSink = null;
  }
}

function parseProbe(log) {
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
  const duration = d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0;
  const a = /Stream #\d+:\d+[^:]*: Audio: ([^\n]+)/.exec(log);
  const audioLine = a ? a[1] : "";
  const container = (/Input #0, ([^,]+)/.exec(log) || [])[1] || "";
  const isAacLc = /^aac \(LC\)/.test(audioLine);
  const mono = /\bmono\b/.test(audioLine);
  return { duration, audioLine, container, isAacLc, mono, hasAudio: !!a };
}

/**
 * @param {File} audio
 * @param {{landscape?: Blob, portrait?: Blob}} frames JPEG frames to use
 * @param {(stage: string, ratio: number) => void} onStage
 * @returns {Promise<{landscape?: Blob, portrait?: Blob, duration: number}>}
 */
export async function makeVideos(audio, frames, title, onStage) {
  // Hold on to this instance: cancel() may clear the global one mid-run.
  const inst = ff;
  if (!inst) throw new EngineError("not-loaded");
  const job = String(Date.now());
  const inDir = `/in${job}`;
  const work = `/w${job}`;
  await inst.createDir(work);
  await inst.createDir(inDir);
  // WORKERFS reads the file lazily from disk instead of copying it into memory.
  const src = new File([audio], "audio");
  await inst.mount("WORKERFS", { files: [src] }, inDir);
  const inPath = `${inDir}/audio`;
  const cleanup = [];
  try {
    onStage("read", 0);
    const probe = parseProbe((await run(inst, ["-hide_banner", "-i", inPath], { probe: true })).log);
    if (!probe.hasAudio || !probe.duration) throw new EngineError("not-audio", probe.audioLine);
    onStage("read", 1);

    // Copy AAC-LC as-is (instant). Anything else becomes AAC-LC once.
    let audioPath = inPath;
    const copyable = probe.isAacLc && /mov|mp4|m4a|aac/.test(probe.container);
    if (!copyable) {
      audioPath = `${work}/a.m4a`;
      const { code } = await run(inst,
        // aac_coder=fast: same size, about half the encode time of the default twoloop.
        ["-hide_banner", "-i", inPath, "-vn", "-map", "0:a:0", "-c:a", "aac", "-aac_coder", "fast",
         "-b:a", probe.mono ? "96k" : "128k", "-ac", probe.mono ? "1" : "2", "-ar", "44100", audioPath],
        { duration: probe.duration, onTime: (r) => onStage("audio", r) },
      );
      if (code !== 0) throw new EngineError("audio-failed");
      cleanup.push(audioPath);
    }
    onStage("audio", 1);

    const out = { duration: probe.duration };
    for (const shape of ["landscape", "portrait"]) {
      const frame = frames[shape];
      if (!frame) continue;
      const { w, h } = SIZES[shape];
      const fPath = `${work}/${shape}.jpg`;
      const segPath = `${work}/${shape}-seg.mp4`;
      const outPath = `${work}/${shape}.mp4`;
      await inst.writeFile(fPath, new Uint8Array(await frame.arrayBuffer()));
      cleanup.push(fPath, segPath);
      onStage(`frame-${shape}`, 0);
      const seg = Math.min(SEG_SECONDS, Math.ceil(probe.duration) + 1);
      let r = await run(inst, [
        // Decode + scale the picture once, then repeat it in memory (5x faster
        // than -loop 1, which re-decodes the image for every frame).
        "-hide_banner", "-i", fPath,
        "-vf", `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,` +
          `format=yuv420p,loop=loop=${seg * FPS - 1}:size=1:start=0,setpts=N/${FPS}/TB`,
        "-r", String(FPS), "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "27",
        "-pix_fmt", "yuv420p", "-profile:v", "high", "-level", "4.0",
        "-g", String(seg * FPS), "-keyint_min", String(seg * FPS), "-sc_threshold", "0", "-bf", "0",
        "-an", segPath,
      ], { duration: seg, onTime: (x) => onStage(`frame-${shape}`, x) });
      if (r.code !== 0) throw new EngineError("frame-failed", shape);
      onStage(`frame-${shape}`, 1);

      onStage(`mux-${shape}`, 0);
      r = await run(inst, [
        "-hide_banner", "-stream_loop", "-1", "-i", segPath, "-i", audioPath,
        "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-shortest",
        "-metadata", `title=${title || ""}`, "-movflags", "+faststart", outPath,
      ], { duration: probe.duration, onTime: (x) => onStage(`mux-${shape}`, x) });
      if (r.code !== 0) throw new EngineError("mux-failed", shape);
      const data = await inst.readFile(outPath);
      await inst.deleteFile(outPath).catch(() => {});
      out[shape] = new Blob([data], { type: "video/mp4" });
      onStage(`mux-${shape}`, 1);
    }
    return out;
  } finally {
    for (const p of cleanup) await inst.deleteFile(p).catch(() => {});
    await inst.unmount(inDir).catch(() => {});
    await inst.deleteDir(inDir).catch(() => {});
    await inst.deleteDir(work).catch(() => {});
  }
}

export function cancel() {
  if (ff) {
    ff.terminate();
    ff = null;
  }
}
