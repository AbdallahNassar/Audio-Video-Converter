// On-device video-to-audio extraction using the bundled ffmpeg.wasm core.
// Pure helpers (constants, arg builders, filename sanitization) work in Node
// without browser globals; ffmpeg.wasm is loaded lazily on first extraction.

export const AUDIO_FORMATS = Object.freeze(["mp3", "m4a"]);
export const AUDIO_QUALITIES = Object.freeze(["high", "medium", "low"]);

const BITRATE_BY_QUALITY = Object.freeze({
  high: "320k",
  medium: "192k",
  low: "128k",
});

const MIME_BY_FORMAT = Object.freeze({
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
});

const RESERVED_BASENAMES = new Set([
  "con", "prn", "aux", "nul",
  "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
  "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
]);

const MAX_BASENAME_LENGTH = 120;
const sinks = new WeakMap();

let sharedWorker = null;
let workerBusy = false;

function normalizeFormat(format) {
  const value = typeof format === "string" ? format.trim().toLowerCase() : "";
  if (!AUDIO_FORMATS.includes(value)) {
    throw new Error(`Unsupported audio format "${format}". Expected one of: ${AUDIO_FORMATS.join(", ")}.`);
  }
  return value;
}

function normalizeQuality(quality) {
  const value = typeof quality === "string" ? quality.trim().toLowerCase() : "";
  if (!AUDIO_QUALITIES.includes(value)) {
    throw new Error(`Unsupported audio quality "${quality}". Expected one of: ${AUDIO_QUALITIES.join(", ")}.`);
  }
  return value;
}

function clamp01(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}

function createAbortError(message = "Audio extraction cancelled.") {
  const err = new Error(message);
  err.name = "AbortError";
  err.code = "ABORT_ERR";
  return err;
}

function createExtractError(code, message, detail = "") {
  const err = new Error(detail ? `${message} (${detail})` : message);
  err.code = code;
  return err;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw createAbortError();
}

function fileExt(name) {
  const m = typeof name === "string" && /\.([a-z0-9]{1,8})$/i.exec(name.trim());
  return m ? `.${m[1].toLowerCase()}` : ".mp4";
}

function parseProbe(log) {
  const text = String(log || "");
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  const duration = d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0;
  const a = /Stream #\d+:\d+[^:]*: Audio: ([^\n]+)/.exec(text);
  const v = /Stream #\d+:\d+[^:]*: Video: ([^\n]+)/.exec(text);
  return {
    duration,
    hasAudio: Boolean(a),
    hasVideo: Boolean(v),
    audioLine: a ? a[1] : "",
  };
}

/**
 * Return true when an FFmpeg Audio stream description indicates AAC audio,
 * which can be stream-copied directly into an M4A container.
 * @param {string} audioLine
 * @returns {boolean}
 */
export function isAacAudioStream(audioLine) {
  return /^\s*aac\b/i.test(String(audioLine || ""));
}

/**
 * Summarize an all-failed extraction batch while preserving every file's
 * localized failure reason.
 * @param {Array<{ name?: string, error?: string, reason?: string }>} failedItems
 * @param {string} fallbackMessage
 * @returns {{ summary: string, items: Array<{ name: string, reason: string }> }}
 */
export function summarizeBatchExtractErrors(failedItems, fallbackMessage) {
  const fallback = String(fallbackMessage || "").trim();
  const items = (Array.isArray(failedItems) ? failedItems : [])
    .map((it) => ({
      name: String(it?.name || "").trim(),
      reason: String(it?.error || it?.reason || "").trim() || fallback,
    }))
    .filter((it) => it.name || it.reason);
  const uniqueReasons = [...new Set(items.map((it) => it.reason).filter(Boolean))];
  const summary = uniqueReasons.length === 1 ? uniqueReasons[0] : fallback;
  return { summary, items };
}

function lastLogLine(log) {
  const lines = String(log || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length ? lines[lines.length - 1] : "";
}

/**
 * Build FFmpeg CLI arguments for extracting audio from a video file.
 * @param {{ inputName: string, outputName: string, format?: 'mp3'|'m4a', quality?: 'high'|'medium'|'low', copyAudio?: boolean }} opts
 * @returns {string[]}
 */
export function buildExtractAudioArgs({
  inputName,
  outputName,
  format = "mp3",
  quality = "high",
  copyAudio,
} = {}) {
  if (typeof inputName !== "string" || !inputName.trim()) {
    throw new TypeError("inputName must be a non-empty string.");
  }
  if (typeof outputName !== "string" || !outputName.trim()) {
    throw new TypeError("outputName must be a non-empty string.");
  }

  const fmt = normalizeFormat(format);
  const qual = normalizeQuality(quality);
  const bitrate = BITRATE_BY_QUALITY[qual];

  const base = [
    "-y",
    "-hide_banner",
    "-loglevel", "warning",
    "-stats",
    "-i", inputName,
    "-map", "0:a:0",
    "-vn",
    "-sn",
    "-dn",
  ];

  if (fmt === "mp3") {
    return [
      ...base,
      "-c:a", "libmp3lame",
      "-b:a", bitrate,
      "-id3v2_version", "3",
      outputName,
    ];
  }

  const useCopy = copyAudio === undefined ? true : Boolean(copyAudio);
  if (useCopy) {
    return [
      ...base,
      "-c:a", "copy",
      "-f", "mp4",
      outputName,
    ];
  }

  return [
    ...base,
    "-c:a", "aac",
    "-b:a", bitrate,
    "-f", "mp4",
    outputName,
  ];
}

/**
 * Build a sanitized audio output filename derived from a video filename.
 * @param {string} videoFileName
 * @param {'mp3'|'m4a'} format
 * @returns {string}
 */
export function suggestedAudioFilename(videoFileName, format = "mp3") {
  const fmt = normalizeFormat(format);
  const raw = typeof videoFileName === "string" ? videoFileName.trim() : "";

  // Take only the trailing basename if a path was supplied.
  const parts = raw.split(/[/\\]/);
  let base = parts[parts.length - 1] || "";

  // Strip a trailing file extension when a non-empty stem precedes the dot.
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx > 0) {
    base = base.slice(0, dotIdx);
  } else if (dotIdx === 0) {
    base = base.slice(1);
  }

  // Strip control characters and replace OS-illegal filename characters.
  base = base
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "");

  if (base.length > MAX_BASENAME_LENGTH) {
    base = base.slice(0, MAX_BASENAME_LENGTH).replace(/[\s.]+$/g, "");
  }

  if (!base) {
    base = "audio";
  } else if (RESERVED_BASENAMES.has(base.toLowerCase())) {
    base = `${base}_audio`;
  }

  return `${base}.${fmt}`;
}

function attachSinks(inst) {
  let slot = sinks.get(inst);
  if (slot) return slot;
  slot = { log: null, progress: null };
  sinks.set(inst, slot);
  inst.on?.("log", ({ message }) => {
    if (slot.log) slot.log(message);
  });
  inst.on?.("progress", (p) => {
    if (slot.progress) slot.progress(p);
  });
  return slot;
}

async function createBundledFFmpeg() {
  const { FFmpeg } = await import("../vendor/ffmpeg/index.js");
  const coreURL = new URL("../vendor/core/ffmpeg-core.js", import.meta.url).href;
  const wasmURL = new URL("../vendor/core/ffmpeg-core.wasm", import.meta.url).href;
  const inst = new FFmpeg();
  attachSinks(inst);
  await inst.load({ coreURL, wasmURL });
  return inst;
}

async function acquireFFmpeg(createFFmpeg, signal) {
  throwIfAborted(signal);
  if (createFFmpeg) {
    const inst = await createFFmpeg();
    attachSinks(inst);
    return { inst, pooled: false };
  }
  if (sharedWorker && !workerBusy) {
    workerBusy = true;
    return { inst: sharedWorker, pooled: true };
  }
  const inst = await createBundledFFmpeg();
  if (!sharedWorker) {
    sharedWorker = inst;
    workerBusy = true;
    return { inst, pooled: true };
  }
  return { inst, pooled: false };
}

function releaseFFmpeg(inst, { pooled, terminated }) {
  if (pooled) {
    if (terminated) {
      if (sharedWorker === inst) sharedWorker = null;
    }
    workerBusy = false;
    return;
  }
  if (!terminated) {
    try {
      inst.terminate?.();
    } catch {}
  }
}

async function execWithAbort(inst, args, { duration = 0, onTime = null, probe = false, signal = null, onTerminate = null } = {}) {
  throwIfAborted(signal);
  const slot = attachSinks(inst);
  const lines = [];
  slot.log = (message) => {
    if (!probe && lines.length >= 60) lines.shift();
    lines.push(message);
  };
  slot.progress = (p) => {
    if (!onTime) return;
    if (duration > 0 && typeof p?.time === "number" && p.time > 0) {
      onTime(clamp01(p.time / 1e6 / duration));
    } else if (typeof p?.progress === "number" && Number.isFinite(p.progress) && p.progress >= 0) {
      onTime(clamp01(p.progress));
    }
  };

  let abortHandler = null;
  const execPromise = Promise.resolve().then(() =>
    inst.exec(probe ? ["-loglevel", "info", ...args] : args),
  );

  try {
    let code;
    if (signal) {
      const abortPromise = new Promise((_, reject) => {
        abortHandler = () => {
          onTerminate?.();
          try {
            inst.terminate?.();
          } catch {}
          reject(createAbortError());
        };
        if (signal.aborted) {
          abortHandler();
        } else {
          signal.addEventListener("abort", abortHandler, { once: true });
        }
      });
      // Prevent unhandled rejection if inst.exec rejects after termination.
      execPromise.catch(() => {});
      code = await Promise.race([execPromise, abortPromise]);
    } else {
      code = await execPromise;
    }
    return { code, log: lines.join("\n") };
  } finally {
    if (signal && abortHandler) {
      signal.removeEventListener("abort", abortHandler);
    }
    slot.log = null;
    slot.progress = null;
  }
}

async function stageVideoInput(inst, file, work, inDir) {
  const ext = fileExt(file.name);
  const memPath = `${work}/in${ext}`;
  const fromFolder = Boolean(file && file.webkitRelativePath);
  const canMount =
    !fromFolder &&
    typeof File !== "undefined" &&
    typeof inst.mount === "function";

  if (canMount) {
    try {
      await inst.createDir(inDir);
      await inst.mount(
        "WORKERFS",
        { files: [new File([file], `input${ext}`, { type: file.type || "" })] },
        inDir,
      );
      return { path: `${inDir}/input${ext}`, mounted: true, memPath: null };
    } catch {
      await inst.unmount?.(inDir).catch(() => {});
      await inst.deleteDir?.(inDir).catch(() => {});
    }
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  await inst.writeFile(memPath, bytes);
  return { path: memPath, mounted: false, memPath };
}

/**
 * Extract an MP3 or M4A audio file from an input video File/Blob on-device.
 * @param {{
 *   file: File|Blob,
 *   format?: 'mp3'|'m4a',
 *   quality?: 'high'|'medium'|'low',
 *   onProgress?: (progress: { ratio: number, stage: string }) => void,
 *   signal?: AbortSignal,
 *   _createFFmpeg?: () => Promise<object>
 * }} opts
 * @returns {Promise<{ blob: Blob, filename: string, mimeType: string, format: 'mp3'|'m4a', copiedStream: boolean }>}
 */
export async function extractAudioFromVideo({
  file,
  format = "mp3",
  quality = "high",
  onProgress,
  signal,
  _createFFmpeg,
} = {}) {
  if (!file || typeof file.arrayBuffer !== "function") {
    throw new TypeError("file must be a valid File or Blob.");
  }

  const fmt = normalizeFormat(format);
  const qual = normalizeQuality(quality);
  const mimeType = MIME_BY_FORMAT[fmt];
  const filename = suggestedAudioFilename(file.name, fmt);
  const report = (ratio, stage) => {
    onProgress?.({ ratio: clamp01(ratio), stage });
  };

  throwIfAborted(signal);
  report(0, "loading");

  const acquired = await acquireFFmpeg(_createFFmpeg, signal);
  const inst = acquired.inst;
  let terminated = false;
  const markTerminated = () => { terminated = true; };

  const job = `aext_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const inDir = `/in_${job}`;
  const work = `/w_${job}`;
  const outPath = `${work}/out.${fmt}`;
  let staged = null;

  try {
    throwIfAborted(signal);
    report(0, "preparing");
    await inst.createDir(work);
    staged = await stageVideoInput(inst, file, work, inDir);
    throwIfAborted(signal);

    report(0, "probing");
    let probeResult = await execWithAbort(inst, ["-hide_banner", "-i", staged.path], {
      probe: true,
      signal,
      onTerminate: markTerminated,
    });
    let probe = parseProbe(probeResult.log);

    // Fallback for browsers where WORKERFS silently reads 0 bytes on security-scoped files.
    if (!probe.hasAudio && !probe.duration && staged.mounted) {
      throwIfAborted(signal);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const memPath = `${work}/in${fileExt(file.name)}`;
      await inst.writeFile(memPath, bytes);
      staged = { path: memPath, mounted: true, memPath };
      probeResult = await execWithAbort(inst, ["-hide_banner", "-i", staged.path], {
        probe: true,
        signal,
        onTerminate: markTerminated,
      });
      probe = parseProbe(probeResult.log);
    }

    if (!probe.hasAudio) {
      const msg = probe.hasVideo
        ? "This video has no audio track to extract."
        : "No audio track was found in the selected file.";
      throw createExtractError("NO_AUDIO_TRACK", msg);
    }

    throwIfAborted(signal);

    let copiedStream = false;
    let outputBytes = null;

    if (fmt === "m4a") {
      if (isAacAudioStream(probe.audioLine)) {
        report(0, "extracting");
        const copyArgs = buildExtractAudioArgs({
          inputName: staged.path,
          outputName: outPath,
          format: "m4a",
          quality: qual,
          copyAudio: true,
        });
        const copyResult = await execWithAbort(inst, copyArgs, {
          duration: probe.duration,
          onTime: (r) => report(r, "extracting"),
          signal,
          onTerminate: markTerminated,
        });

        if (copyResult.code === 0) {
          try {
            const bytes = await inst.readFile(outPath);
            if (bytes && bytes.byteLength > 0) {
              outputBytes = bytes;
              copiedStream = true;
            }
          } catch {
            outputBytes = null;
          }
        }
      }

      if (!outputBytes) {
        await inst.deleteFile(outPath).catch(() => {});
        throwIfAborted(signal);
        report(0, "encoding");
        const encodeArgs = buildExtractAudioArgs({
          inputName: staged.path,
          outputName: outPath,
          format: "m4a",
          quality: qual,
          copyAudio: false,
        });
        const encodeResult = await execWithAbort(inst, encodeArgs, {
          duration: probe.duration,
          onTime: (r) => report(r, "encoding"),
          signal,
          onTerminate: markTerminated,
        });
        if (encodeResult.code !== 0) {
          throw createExtractError(
            "EXTRACTION_FAILED",
            "Failed to extract M4A audio from video.",
            lastLogLine(encodeResult.log),
          );
        }
        outputBytes = await inst.readFile(outPath);
        copiedStream = false;
      }
    } else {
      report(0, "extracting");
      const mp3Args = buildExtractAudioArgs({
        inputName: staged.path,
        outputName: outPath,
        format: "mp3",
        quality: qual,
        copyAudio: false,
      });
      const mp3Result = await execWithAbort(inst, mp3Args, {
        duration: probe.duration,
        onTime: (r) => report(r, "extracting"),
        signal,
        onTerminate: markTerminated,
      });
      if (mp3Result.code !== 0) {
        throw createExtractError(
          "EXTRACTION_FAILED",
          "Failed to extract MP3 audio from video.",
          lastLogLine(mp3Result.log),
        );
      }
      outputBytes = await inst.readFile(outPath);
    }

    throwIfAborted(signal);
    if (!outputBytes || outputBytes.byteLength === 0) {
      throw createExtractError("EXTRACTION_FAILED", "Extracted audio output was empty.");
    }

    report(1, "done");
    return {
      blob: new Blob([outputBytes], { type: mimeType }),
      filename,
      mimeType,
      format: fmt,
      copiedStream,
    };
  } finally {
    if (!terminated) {
      await inst.deleteFile(outPath).catch(() => {});
      if (staged?.memPath) await inst.deleteFile(staged.memPath).catch(() => {});
      if (staged?.mounted) {
        await inst.unmount?.(inDir).catch(() => {});
        await inst.deleteDir?.(inDir).catch(() => {});
      }
      await inst.deleteDir(work).catch(() => {});
    }
    releaseFFmpeg(inst, { pooled: acquired.pooled, terminated });
  }
}
