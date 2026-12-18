// Audio + still frame -> MP4 that every platform accepts.
// Speed trick for weak phones: encode a short still-image clip once,
// then loop it by stream copy for the full length of the audio.
import { FFmpeg } from "../vendor/ffmpeg/index.js";

const CORE_URL = new URL("../vendor/core/ffmpeg-core.js", import.meta.url).href;
const WASM_URL = new URL("../vendor/core/ffmpeg-core.wasm", import.meta.url).href;

// Tunables: 30 fps x 10 s = 300 frames (Instagram/TikTok-safe 30 fps CFR, ~6.7x faster
// than 25 fps x 30 s veryfast, 3x faster seeking, compact keyframes on 60-min lessons).
export const ENGINE_OPTS = {
  fps: 30,             // Instagram Reels floor is 30 fps; safe everywhere
  segSeconds: 10,      // one keyframe per 10 s: fast seek + compact on long lessons
  preset: "ultrafast", // fallback: "veryfast"
  faststart: false,    // true rewrites the full MP4 a second time (2x peak MEMFS)
};

export const SIZES = {
  landscape: { w: 1920, h: 1080 },
  portrait: { w: 1080, h: 1920 },
};

let ff = null;
let loading = null;
let loadingToken = null;
const idlePool = [];
const allWorkers = new Set();
const sinks = new WeakMap(); // per-instance { log, progress } so parallel workers never collide

export function isLoaded() {
  return !!ff || idlePool.length > 0;
}

export async function isWasmCached() {
  try {
    if (!("caches" in self)) return false;
    return !!(await caches.match(WASM_URL, { ignoreSearch: true }));
  } catch {
    return false;
  }
}

export function canRunParallelWorkers() {
  // Two full 32 MB WASM instances + MEMFS can OOM 2-4 GB phones; gate on >= 6 GB RAM.
  const mem = typeof navigator !== "undefined" && navigator.deviceMemory;
  const cores = (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 2;
  if (typeof mem === "number" && mem < 6) return false;
  return cores >= 4;
}

function attachSinks(inst) {
  const slot = { log: null, progress: null };
  sinks.set(inst, slot);
  inst.on("log", ({ message }) => slot.log && slot.log(message));
  inst.on("progress", (p) => slot.progress && slot.progress(p));
  return slot;
}

async function createLoadedWorker(onDownload) {
  const inst = new FFmpeg();
  attachSinks(inst);
  allWorkers.add(inst);
  const cached = await isWasmCached();
  let wasmURL = WASM_URL;
  let revoke = false;
  if (!cached && onDownload) {
    wasmURL = await fetchWithProgress(WASM_URL, onDownload);
    revoke = true;
  }
  try {
    await inst.load({ coreURL: CORE_URL, wasmURL });
  } catch (err) {
    allWorkers.delete(inst);
    try { inst.terminate(); } catch {}
    throw err;
  } finally {
    if (revoke) URL.revokeObjectURL(wasmURL);
  }
  return inst;
}

export async function load(onDownload) {
  if (ff) return ff;
  if (loading) return loading;
  const token = {};
  loadingToken = token;
  loading = (async () => {
    const inst = await createLoadedWorker(onDownload);
    if (loadingToken !== token) {
      allWorkers.delete(inst);
      inst.terminate();
      throw new EngineError("cancelled");
    }
    ff = inst;
    return inst;
  })();
  try {
    return await loading;
  } finally {
    if (loadingToken === token) {
      loading = null;
      loadingToken = null;
    }
  }
}

async function acquireWorker() {
  if (idlePool.length) return idlePool.pop();
  if (ff) {
    const inst = ff;
    ff = null;
    return inst;
  }
  return createLoadedWorker(null);
}

function releaseWorker(inst, keepMax = 2) {
  if (!allWorkers.has(inst)) return;
  if (!ff) {
    ff = inst;
    return;
  }
  if (idlePool.length < keepMax - 1) {
    idlePool.push(inst);
    return;
  }
  allWorkers.delete(inst);
  try { inst.terminate(); } catch {}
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
  const slot = sinks.get(inst) || attachSinks(inst);
  const lines = [];
  slot.log = (m) => {
    if (!probe && lines.length >= 40) lines.shift();
    lines.push(m);
  };
  slot.progress = (p) => {
    if (!onTime || !duration) return;
    const t = p.time / 1e6;
    if (t > 0) onTime(Math.min(1, t / duration));
  };
  try {
    const code = await inst.exec(args);
    return { code, log: lines.join("\n") };
  } finally {
    slot.log = null;
    slot.progress = null;
  }
}

export function parseProbe(log) {
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(log);
  const duration = d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0;
  const a = /Stream #\d+:\d+[^:]*: Audio: ([^\n]+)/.exec(log);
  const audioLine = a ? a[1] : "";
  const container = (/Input #0, ([^,]+)/.exec(log) || [])[1] || "";
  const sr = /\b(\d+)\s*Hz\b/.exec(audioLine);
  const sampleRate = sr ? Number(sr[1]) : 0;
  const isAacLc = /^aac \(LC\)/.test(audioLine);
  const mono = /\bmono\b/.test(audioLine);
  return { duration, audioLine, container, sampleRate, isAacLc, mono, hasAudio: !!a };
}


function fileExt(file) {
  const m = file && file.name && /\.([a-z0-9]{2,5})$/i.exec(file.name);
  return m ? `.${m[1].toLowerCase()}` : "";
}

// Mount audio via WORKERFS (zero-copy) when safe, or write directly to MEMFS.
// On iOS Safari, files from <input webkitdirectory> often fail FileReaderSync inside a Worker,
// causing WORKERFS to read 0 bytes and ffmpeg to report "not-audio".
async function stageAudio(inst, audio, work, inDir, cachedBytes) {
  const ext = fileExt(audio);
  const memPath = `${work}/in${ext}`;
  if (cachedBytes) {
    await inst.writeFile(memPath, cachedBytes);
    return { path: memPath, mounted: false, memPath, bytes: cachedBytes };
  }
  const fromFolder = Boolean(audio && audio.webkitRelativePath);
  if (fromFolder && audio.size <= 120 * 1024 * 1024) {
    const bytes = new Uint8Array(await audio.arrayBuffer());
    await inst.writeFile(memPath, bytes);
    return { path: memPath, mounted: false, memPath, bytes };
  }
  try {
    await inst.createDir(inDir);
    await inst.mount("WORKERFS", { files: [new File([audio], `audio${ext}`, { type: audio.type || "" })] }, inDir);
    return { path: `${inDir}/audio${ext}`, mounted: true, memPath: null, bytes: null };
  } catch {
    const bytes = new Uint8Array(await audio.arrayBuffer());
    await inst.writeFile(memPath, bytes);
    return { path: memPath, mounted: false, memPath, bytes };
  }
}

async function encodeAudioParallel(inst, audio, inPath, work, probe, onStage, cachedBytes) {
  const mid = (probe.duration / 2).toFixed(3);
  const halfDur = probe.duration / 2;
  const arArgs = probe.sampleRate === 44100 || probe.sampleRate === 48000 ? [] : ["-ar", "44100"];
  const common = [
    "-hide_banner", "-loglevel", "warning", "-stats",
    "-vn", "-map", "0:a:0",
    "-c:a", "aac", "-aac_coder", "fast",
    "-b:a", probe.mono ? "96k" : "128k",
    "-ac", probe.mono ? "1" : "2",
    ...arArgs,
  ];
  let p1 = 0;
  let p2 = 0;
  const report = () => onStage("audio", Math.min(0.96, (p1 + p2) / 2));

  const inst2 = await acquireWorker();
  const job2 = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const in2 = `/ina${job2}`;
  const w2 = `/wa${job2}`;
  let p2Bytes = null;
  try {
    await inst2.createDir(w2);
    const staged2 = await stageAudio(inst2, audio, w2, in2, cachedBytes);

    const [r1, r2] = await Promise.all([
      run(inst, ["-i", inPath, "-t", mid, ...common, `${work}/p1.m4a`], {
        duration: halfDur,
        onTime: (x) => { p1 = x; report(); },
      }),
      run(inst2, ["-ss", mid, "-i", staged2.path, ...common, `${w2}/p2.m4a`], {
        duration: halfDur,
        onTime: (x) => { p2 = x; report(); },
      }),
    ]);
    if (r1.code !== 0 || r2.code !== 0) throw new EngineError("audio-failed");
    p2Bytes = await inst2.readFile(`${w2}/p2.m4a`);
  } finally {
    await inst2.deleteFile(`${w2}/p2.m4a`).catch(() => {});
    await inst2.deleteFile(`${w2}/in${fileExt(audio)}`).catch(() => {});
    await inst2.unmount(in2).catch(() => {});
    await inst2.deleteDir(in2).catch(() => {});
    await inst2.deleteDir(w2).catch(() => {});
    releaseWorker(inst2);
  }

  const outPath = `${work}/a.m4a`;
  await inst.writeFile(`${work}/p2.m4a`, p2Bytes);
  await inst.writeFile(`${work}/list.txt`, new TextEncoder().encode(`file '${work}/p1.m4a'\nfile '${work}/p2.m4a'\n`));
  const rc = await run(inst, [
    "-hide_banner", "-loglevel", "warning",
    "-f", "concat", "-safe", "0", "-i", `${work}/list.txt`,
    "-c", "copy", outPath,
  ]);
  await inst.deleteFile(`${work}/p1.m4a`).catch(() => {});
  await inst.deleteFile(`${work}/p2.m4a`).catch(() => {});
  await inst.deleteFile(`${work}/list.txt`).catch(() => {});
  if (rc.code !== 0) throw new EngineError("audio-failed");
  return outPath;
}

async function encodeAndMuxShape(inst, work, shape, frame, audioPath, { duration, title, rawAdts, onStage, timings }) {
  const { fps, segSeconds, preset, faststart } = ENGINE_OPTS;
  const fPath = `${work}/${shape}.jpg`;
  const segPath = `${work}/${shape}-seg.mp4`;
  const outPath = `${work}/${shape}.mp4`;
  await inst.writeFile(fPath, new Uint8Array(await frame.arrayBuffer()));
  try {
    onStage(`frame-${shape}`, 0);
    let t0 = performance.now();
    const seg = Math.min(segSeconds, Math.ceil(duration) + 1);
    const segFrames = Math.max(1, seg * fps);
    let r = await run(inst, [
      "-hide_banner", "-loglevel", "warning", "-stats",
      "-i", fPath,
      "-vf", `format=yuv420p,loop=loop=${segFrames - 1}:size=1:start=0,setpts=N/${fps}/TB`,
      "-r", String(fps), "-vsync", "cfr", "-c:v", "libx264", "-preset", preset, "-tune", "stillimage", "-crf", "27",
      "-pix_fmt", "yuv420p", "-profile:v", "high", "-level", "4.0",
      "-g", String(segFrames), "-keyint_min", String(segFrames), "-sc_threshold", "0", "-bf", "0",
      "-an", segPath,
    ], { duration: seg, onTime: (x) => onStage(`frame-${shape}`, x) });
    timings[`frame-${shape}`] = Math.round(performance.now() - t0);
    if (r.code !== 0) throw new EngineError("frame-failed", shape);
    onStage(`frame-${shape}`, 1);

    onStage(`mux-${shape}`, 0);
    t0 = performance.now();
    const muxArgs = [
      "-hide_banner", "-loglevel", "warning", "-stats",
      "-stream_loop", "-1", "-i", segPath, "-i", audioPath,
      "-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-shortest",
      ...(rawAdts ? ["-bsf:a", "aac_adtstoasc"] : []),
      "-metadata", `title=${title || ""}`,
      ...(faststart ? ["-movflags", "+faststart"] : []),
      outPath,
    ];
    r = await run(inst, muxArgs, { duration, onTime: (x) => onStage(`mux-${shape}`, x) });
    timings[`mux-${shape}`] = Math.round(performance.now() - t0);
    if (r.code !== 0) throw new EngineError("mux-failed", shape);

    const data = await inst.readFile(outPath);
    return new Blob([data], { type: "video/mp4" });
  } finally {
    await inst.deleteFile(outPath).catch(() => {});
    await inst.deleteFile(segPath).catch(() => {});
    await inst.deleteFile(fPath).catch(() => {});
  }
}

/**
 * @param {File} audio
 * @param {{landscape?: Blob, portrait?: Blob}} frames JPEG frames sized to SIZES[shape]
 * @param {string} title
 * @param {(stage: string, ratio: number) => void} onStage
 * @param {{onResult?: (shape: string, blob: Blob) => void, allowParallelSubtasks?: boolean}} [opts]
 */
export async function makeVideos(audio, frames, title, onStage, { onResult, allowParallelSubtasks = true } = {}) {
  const inst = await acquireWorker();
  const timings = {};
  const tAll = performance.now();

  const job = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const inDir = `/in${job}`;
  const work = `/w${job}`;
  await inst.createDir(work);
  let staged = await stageAudio(inst, audio, work, inDir, null);
  let inPath = staged.path;
  const cleanup = [];
  if (staged.memPath) cleanup.push(staged.memPath);
  try {
    onStage("read", 0);
    let t0 = performance.now();
    let probe = parseProbe((await run(inst, ["-hide_banner", "-i", inPath], { probe: true })).log);
    // Fallback: if WORKERFS failed silently (e.g. iOS Safari security-scoped files),
    // read bytes on the main thread into MEMFS and re-probe once.
    if ((!probe.hasAudio || !probe.duration) && staged.mounted && audio.size <= 150 * 1024 * 1024) {
      const bytes = new Uint8Array(await audio.arrayBuffer());
      const memPath = `${work}/in${fileExt(audio)}`;
      await inst.writeFile(memPath, bytes);
      staged = { path: memPath, mounted: false, memPath, bytes };
      inPath = memPath;
      cleanup.push(memPath);
      probe = parseProbe((await run(inst, ["-hide_banner", "-i", inPath], { probe: true })).log);
    }
    timings.probe = Math.round(performance.now() - t0);
    if (!probe.hasAudio || !probe.duration) throw new EngineError("not-audio", probe.audioLine);
    onStage("read", 1);

    let audioPath = inPath;
    const copyable = probe.isAacLc && /mov|mp4|m4a|aac/.test(probe.container);
    const rawAdts = copyable && probe.container === "aac";
    if (!copyable) {
      t0 = performance.now();
      // For long single-file MP3/Opus/WAV (>= 3 min) on capable devices, split audio across 2 workers.
      if (allowParallelSubtasks && canRunParallelWorkers() && probe.duration >= 180) {
        audioPath = await encodeAudioParallel(inst, audio, inPath, work, probe, onStage, staged.bytes);
      } else {
        audioPath = `${work}/a.m4a`;
        const arArgs = probe.sampleRate === 44100 || probe.sampleRate === 48000 ? [] : ["-ar", "44100"];
        const { code } = await run(inst, [
          "-hide_banner", "-loglevel", "warning", "-stats",
          "-i", inPath, "-vn", "-map", "0:a:0",
          "-c:a", "aac", "-aac_coder", "fast",
          "-b:a", probe.mono ? "96k" : "128k",
          "-ac", probe.mono ? "1" : "2",
          ...arArgs,
          audioPath,
        ], { duration: probe.duration, onTime: (r) => onStage("audio", r) });
        if (code !== 0) throw new EngineError("audio-failed");
      }
      timings.audio = Math.round(performance.now() - t0);
      cleanup.push(audioPath);
    } else {
      timings.audio = 0;
    }
    onStage("audio", 1);

    const shapes = ["landscape", "portrait"].filter((s) => !!frames[s]);
    const out = { duration: probe.duration, timings };
    const shared = { duration: probe.duration, title, rawAdts, onStage, timings };

    const deliver = (shape, blob) => {
      if (onResult) onResult(shape, blob);
      else out[shape] = blob;
      onStage(`mux-${shape}`, 1);
    };

    if (allowParallelSubtasks && shapes.length === 2 && canRunParallelWorkers()) {
      const encodedAudioBytes = copyable ? null : await inst.readFile(audioPath);
      const runSecond = async () => {
        const inst2 = await acquireWorker();
        const w2 = `/w2${job}`;
        const in2 = `/in2${job}`;
        try {
          await inst2.createDir(w2);
          let a2Path;
          if (copyable) {
            const s2 = await stageAudio(inst2, audio, w2, in2, staged.bytes);
            a2Path = s2.path;
          } else {
            a2Path = `${w2}/a.m4a`;
            await inst2.writeFile(a2Path, encodedAudioBytes);
          }
          const blob = await encodeAndMuxShape(inst2, w2, "portrait", frames.portrait, a2Path, shared);
          deliver("portrait", blob);
        } finally {
          await inst2.deleteFile(`${w2}/a.m4a`).catch(() => {});
          await inst2.deleteFile(`${w2}/in${fileExt(audio)}`).catch(() => {});
          await inst2.unmount(in2).catch(() => {});
          await inst2.deleteDir(in2).catch(() => {});
          await inst2.deleteDir(w2).catch(() => {});
          releaseWorker(inst2);
        }
      };
      const runFirst = async () => {
        const blob = await encodeAndMuxShape(inst, work, "landscape", frames.landscape, audioPath, shared);
        deliver("landscape", blob);
      };
      await Promise.all([runFirst(), runSecond()]);
    } else {
      for (const shape of shapes) {
        const blob = await encodeAndMuxShape(inst, work, shape, frames[shape], audioPath, shared);
        deliver(shape, blob);
      }
    }

    timings.total = Math.round(performance.now() - tAll);
    console.debug("[engine] timings (ms):", timings);
    return out;
  } finally {
    for (const p of cleanup) await inst.deleteFile(p).catch(() => {});
    await inst.unmount(inDir).catch(() => {});
    await inst.deleteDir(inDir).catch(() => {});
    await inst.deleteDir(work).catch(() => {});
    releaseWorker(inst);
  }
}

export function cancel() {
  loadingToken = null;
  loading = null;
  ff = null;
  idlePool.length = 0;
  for (const w of allWorkers) {
    try { w.terminate(); } catch {}
  }
  allWorkers.clear();
}
