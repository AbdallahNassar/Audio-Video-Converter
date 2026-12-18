// Hardware-accelerated WebCodecs + pure-JS mp4-muxer fast path for M4A/MP4 AAC-LC audio.
// Zero 32 MB WASM download/compile; runs landscape + portrait in parallel when both are requested;
// falls back cleanly to ffmpeg.wasm for all other formats or browsers without WebCodecs H.264.
import { Muxer, ArrayBufferTarget } from "../vendor/mp4-muxer/mp4-muxer.mjs";
import { ENGINE_OPTS, SIZES } from "./engine.js";

const H264_CODECS = ["avc1.640028", "avc1.4d0028", "avc1.420028"];

function readStr(v, off, len) {
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(v.getUint8(off + i));
  return s;
}

function* iterBoxes(v, start, end) {
  let pos = start;
  while (pos + 8 <= end) {
    let size = v.getUint32(pos);
    const type = readStr(v, pos + 4, 4);
    let hdr = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = Number(v.getBigUint64(pos + 8));
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) break;
    yield { type, start: pos + hdr, end: pos + size };
    pos += size;
  }
}

function findBox(v, start, end, type) {
  for (const b of iterBoxes(v, start, end)) if (b.type === type) return b;
  return null;
}

// Extract AudioSpecificConfig bytes from an ISO-BMFF esds box.
function parseEsds(bytes, start, end) {
  let pos = start + 4;
  function readLen() {
    let len = 0;
    for (let i = 0; i < 4 && pos < end; i++) {
      const b = bytes[pos++];
      len = (len << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return len;
  }
  while (pos < end) {
    const tag = bytes[pos++];
    const len = readLen();
    if (tag === 0x03) {
      pos += 2;
      const flags = bytes[pos++];
      if (flags & 0x80) pos += 2;
      if (flags & 0x40) pos += 1 + bytes[pos];
      if (flags & 0x20) pos += 2;
    } else if (tag === 0x04) {
      const objType = bytes[pos];
      if (objType !== 0x40) return null; // must be MPEG-4 Audio
      pos += 13;
    } else if (tag === 0x05) {
      return bytes.slice(pos, Math.min(end, pos + len));
    } else {
      pos += len;
    }
  }
  return null;
}

/**
 * Demux raw AAC-LC packets from an M4A/MP4 buffer without FFmpeg.
 * Returns null if the file is not an MP4/M4A with a standard AAC-LC audio track.
 * @param {ArrayBuffer} buf
 */
export function parseM4aAac(buf) {
  if (buf.byteLength < 16) return null;
  const v = new DataView(buf);
  const bytes = new Uint8Array(buf);
  if (readStr(v, 4, 4) !== "ftyp") return null;

  const moov = findBox(v, 0, buf.byteLength, "moov");
  if (!moov) return null;

  for (const trak of iterBoxes(v, moov.start, moov.end)) {
    if (trak.type !== "trak") continue;
    const mdia = findBox(v, trak.start, trak.end, "mdia");
    if (!mdia) continue;
    const hdlr = findBox(v, mdia.start, mdia.end, "hdlr");
    if (!hdlr || hdlr.end - hdlr.start < 12) continue;
    if (readStr(v, hdlr.start + 8, 4) !== "soun") continue;

    const mdhd = findBox(v, mdia.start, mdia.end, "mdhd");
    if (!mdhd) continue;
    const mdhdVer = v.getUint8(mdhd.start);
    const timescale = mdhdVer === 1 ? v.getUint32(mdhd.start + 20) : v.getUint32(mdhd.start + 12);
    if (!timescale) continue;

    const minf = findBox(v, mdia.start, mdia.end, "minf");
    const stbl = minf && findBox(v, minf.start, minf.end, "stbl");
    if (!stbl) continue;

    const stsd = findBox(v, stbl.start, stbl.end, "stsd");
    if (!stsd || stsd.end - stsd.start < 16) continue;
    const mp4a = findBox(v, stsd.start + 8, stsd.end, "mp4a");
    if (!mp4a || mp4a.end - mp4a.start < 28) continue;
    const numberOfChannels = v.getUint16(mp4a.start + 16);
    const sampleRate = v.getUint32(mp4a.start + 24) >>> 16;
    const esds = findBox(v, mp4a.start + 28, mp4a.end, "esds");
    if (!esds) continue;
    const description = parseEsds(bytes, esds.start, esds.end);
    if (!description || description.length < 2) continue;
    const audioObjectType = description[0] >> 3;
    if (audioObjectType !== 2) continue; // 2 = AAC-LC

    const stsz = findBox(v, stbl.start, stbl.end, "stsz");
    if (!stsz) continue;
    const uniformSize = v.getUint32(stsz.start + 4);
    const sampleCount = v.getUint32(stsz.start + 8);
    if (!sampleCount) continue;
    const sizes = new Uint32Array(sampleCount);
    if (uniformSize) sizes.fill(uniformSize);
    else for (let i = 0; i < sampleCount; i++) sizes[i] = v.getUint32(stsz.start + 12 + i * 4);

    const stts = findBox(v, stbl.start, stbl.end, "stts");
    if (!stts) continue;
    const sttsCount = v.getUint32(stts.start + 4);
    const durations = new Uint32Array(sampleCount);
    let idx = 0;
    for (let i = 0; i < sttsCount && idx < sampleCount; i++) {
      const cnt = v.getUint32(stts.start + 8 + i * 8);
      const delta = v.getUint32(stts.start + 12 + i * 8);
      for (let j = 0; j < cnt && idx < sampleCount; j++) durations[idx++] = delta;
    }

    const stco = findBox(v, stbl.start, stbl.end, "stco");
    const co64 = !stco ? findBox(v, stbl.start, stbl.end, "co64") : null;
    if (!stco && !co64) continue;
    const chunkOffsets = [];
    if (stco) {
      const n = v.getUint32(stco.start + 4);
      for (let i = 0; i < n; i++) chunkOffsets.push(v.getUint32(stco.start + 8 + i * 4));
    } else {
      const n = v.getUint32(co64.start + 4);
      for (let i = 0; i < n; i++) chunkOffsets.push(Number(v.getBigUint64(co64.start + 8 + i * 8)));
    }

    const stsc = findBox(v, stbl.start, stbl.end, "stsc");
    if (!stsc) continue;
    const stscCount = v.getUint32(stsc.start + 4);
    const stscEntries = [];
    for (let i = 0; i < stscCount; i++) {
      stscEntries.push({
        firstChunk: v.getUint32(stsc.start + 8 + i * 12),
        samplesPerChunk: v.getUint32(stsc.start + 12 + i * 12),
      });
    }

    const offsets = new Float64Array(sampleCount);
    let sIdx = 0;
    for (let c = 0; c < chunkOffsets.length && sIdx < sampleCount; c++) {
      const chunkNum = c + 1;
      let spc = stscEntries[0].samplesPerChunk;
      for (let e = 0; e < stscEntries.length; e++) {
        if (stscEntries[e].firstChunk <= chunkNum) spc = stscEntries[e].samplesPerChunk;
        else break;
      }
      let off = chunkOffsets[c];
      for (let k = 0; k < spc && sIdx < sampleCount; k++) {
        offsets[sIdx] = off;
        off += sizes[sIdx];
        sIdx++;
      }
    }
    if (sIdx !== sampleCount) continue;

    let totalTicks = 0;
    for (let i = 0; i < sampleCount; i++) totalTicks += durations[i];
    const durationSec = totalTicks / timescale;
    if (!durationSec || !Number.isFinite(durationSec)) continue;

    return { sampleRate, numberOfChannels, description, timescale, durationSec, sampleCount, offsets, sizes, durations };
  }
  return null;
}

async function pickH264Config(w, h, fps) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") return null;
  for (const codec of H264_CODECS) {
    const cfg = {
      codec,
      width: w,
      height: h,
      bitrate: 800_000,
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

async function encodeStillSegment(jpegBlob, w, h, fps, segSeconds, signal, onProgress) {
  const config = await pickH264Config(w, h, fps);
  if (!config) return null;

  const bitmap = await createImageBitmap(jpegBlob);
  const frameUs = Math.round(1e6 / fps);
  const totalFrames = Math.max(1, segSeconds * fps);
  const chunks = [];
  let encErr = null;

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({
        data,
        type: chunk.type,
        timestamp: chunk.timestamp,
        duration: chunk.duration || frameUs,
        meta: chunks.length === 0 ? meta : undefined,
      });
    },
    error: (e) => { encErr = e; },
  });

  try {
    encoder.configure(config);
    for (let i = 0; i < totalFrames; i++) {
      if (signal && signal.aborted) throw new Error("cancelled");
      if (encErr) throw encErr;
      while (encoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 4));
        if (signal && signal.aborted) throw new Error("cancelled");
        if (encErr) throw encErr;
      }
      const vf = new VideoFrame(bitmap, { timestamp: i * frameUs, duration: frameUs });
      encoder.encode(vf, { keyFrame: i === 0 });
      vf.close();
      if (onProgress && (i % 15 === 0 || i === totalFrames - 1)) {
        onProgress((i + 1) / totalFrames);
      }
    }
    await encoder.flush();
    if (encErr) throw encErr;
    return chunks.length ? { chunks, segUs: totalFrames * frameUs, frameUs } : null;
  } finally {
    try { encoder.close(); } catch {}
    bitmap.close();
  }
}

/**
 * Attempt hardware WebCodecs + JS mp4-muxer conversion for M4A/MP4 AAC-LC audio.
 * Demuxes audio once and encodes/muxes landscape + portrait in parallel when both are requested.
 * Returns null if the input or browser isn't eligible (caller falls back to ffmpeg.wasm).
 */
export async function tryMakeVideosWebCodecs(audio, frames, onStage, { onResult, signal } = {}) {
  if (typeof VideoEncoder === "undefined" || typeof createImageBitmap === "undefined") return null;

  const head = await audio.slice(0, 12).arrayBuffer();
  if (head.byteLength < 12 || readStr(new DataView(head), 4, 4) !== "ftyp") return null;

  const timings = {};
  const tAll = performance.now();
  onStage("read", 0);
  const tRead = performance.now();
  const buf = await audio.arrayBuffer();
  const aac = parseM4aAac(buf);
  timings.probe = Math.round(performance.now() - tRead);
  if (!aac) return null;
  onStage("read", 1);
  timings.audio = 0;
  onStage("audio", 1);

  const bytes = new Uint8Array(buf);
  const { fps, segSeconds } = ENGINE_OPTS;
  const totalUs = Math.round(aac.durationSec * 1e6);
  const shapes = ["landscape", "portrait"].filter((s) => !!frames[s]);
  const out = { duration: aac.durationSec, timings, engine: "webcodecs" };

  const audioMeta = {
    decoderConfig: {
      codec: "mp4a.40.2",
      numberOfChannels: aac.numberOfChannels,
      sampleRate: aac.sampleRate,
      description: aac.description,
    },
  };

  const buildShape = async (shape) => {
    if (signal && signal.aborted) throw new Error("cancelled");
    const { w, h } = SIZES[shape];
    const segSec = Math.min(segSeconds, Math.ceil(aac.durationSec) + 1);
    onStage(`frame-${shape}`, 0);
    const tEnc = performance.now();
    const seg = await encodeStillSegment(frames[shape], w, h, fps, segSec, signal, (r) => onStage(`frame-${shape}`, r));
    timings[`frame-${shape}`] = Math.round(performance.now() - tEnc);
    if (!seg) return false;
    onStage(`frame-${shape}`, 1);

    onStage(`mux-${shape}`, 0);
    const tMux = performance.now();
    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: { codec: "avc", width: w, height: h },
      audio: { codec: "aac", numberOfChannels: aac.numberOfChannels, sampleRate: aac.sampleRate },
      fastStart: "in-memory",
      firstTimestampBehavior: "offset",
    });

    let loopStartUs = 0;
    let firstVideo = true;
    while (loopStartUs < totalUs) {
      for (const ch of seg.chunks) {
        const ts = loopStartUs + ch.timestamp;
        if (ts >= totalUs) break;
        const dur = Math.min(ch.duration, totalUs - ts);
        muxer.addVideoChunkRaw(ch.data, ch.type, ts, dur, firstVideo ? ch.meta : undefined);
        firstVideo = false;
      }
      loopStartUs += seg.segUs;
    }

    let ticks = 0;
    for (let i = 0; i < aac.sampleCount; i++) {
      const tsUs = Math.round((ticks / aac.timescale) * 1e6);
      const durUs = Math.max(1, Math.round((aac.durations[i] / aac.timescale) * 1e6));
      const packet = bytes.subarray(aac.offsets[i], aac.offsets[i] + aac.sizes[i]);
      muxer.addAudioChunkRaw(packet, "key", tsUs, durUs, i === 0 ? audioMeta : undefined);
      ticks += aac.durations[i];
    }

    muxer.finalize();
    timings[`mux-${shape}`] = Math.round(performance.now() - tMux);
    const blob = new Blob([target.buffer], { type: "video/mp4" });
    if (onResult) onResult(shape, blob);
    else out[shape] = blob;
    onStage(`mux-${shape}`, 1);
    return true;
  };

  // Run both shapes in parallel when both are requested.
  const ok = await Promise.all(shapes.map(buildShape));
  if (ok.some((v) => !v)) return null;

  timings.total = Math.round(performance.now() - tAll);
  console.debug("[engine-webcodecs] timings (ms):", timings);
  return out;
}
