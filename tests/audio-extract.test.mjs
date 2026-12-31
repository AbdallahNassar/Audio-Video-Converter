import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  AUDIO_FORMATS,
  AUDIO_QUALITIES,
  buildExtractAudioArgs,
  isAacAudioStream,
  summarizeBatchExtractErrors,
  suggestedAudioFilename,
  extractAudioFromVideo,
} from "../js/audio-extract.js";

function makeFakeVideoFile(name = "sample.mp4", bytes = [1, 2, 3, 4]) {
  const data = new Uint8Array(bytes);
  return {
    name,
    type: "video/mp4",
    size: data.byteLength,
    async arrayBuffer() {
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    },
  };
}

function createFakeFFmpeg({
  probeLog = "Duration: 00:00:10.00\nStream #0:0: Video: h264\nStream #0:1: Audio: aac (LC), 48000 Hz, stereo",
  execHandler,
} = {}) {
  const listeners = { log: [], progress: [] };
  const files = new Map();
  const dirs = new Set();
  const mounts = new Set();
  const calls = [];
  let terminated = false;

  const emitLog = (message) => {
    for (const fn of listeners.log) fn({ message });
  };
  const emitProgress = (progress) => {
    for (const fn of listeners.progress) fn(progress);
  };

  const inst = {
    calls,
    files,
    dirs,
    mounts,
    get terminated() { return terminated; },
    on(event, fn) {
      listeners[event]?.push(fn);
    },
    async createDir(path) {
      dirs.add(path);
    },
    async deleteDir(path) {
      dirs.delete(path);
    },
    async writeFile(path, data) {
      files.set(path, new Uint8Array(data));
    },
    async readFile(path) {
      if (!files.has(path)) throw new Error(`ENOENT: ${path}`);
      return files.get(path);
    },
    async deleteFile(path) {
      files.delete(path);
    },
    async unmount(path) {
      mounts.delete(path);
    },
    terminate() {
      terminated = true;
    },
    async exec(args) {
      calls.push([...args]);
      if (args[0] === "-loglevel" && args[1] === "info") {
        for (const line of probeLog.split("\n")) emitLog(line);
        return 1;
      }
      if (execHandler) {
        return execHandler({ args, files, emitLog, emitProgress });
      }
      const outPath = args[args.length - 1];
      emitProgress({ time: 5_000_000, progress: 0.5 });
      emitProgress({ time: 10_000_000, progress: 1 });
      files.set(outPath, new Uint8Array([0x49, 0x44, 0x33, 0x03]));
      return 0;
    },
  };

  return inst;
}

describe("constants and validation", () => {
  it("exports exact AUDIO_FORMATS and AUDIO_QUALITIES arrays", () => {
    assert.deepEqual(AUDIO_FORMATS, ["mp3", "m4a"]);
    assert.deepEqual(AUDIO_QUALITIES, ["high", "medium", "low"]);
  });

  it("rejects invalid format, quality, or missing paths", () => {
    assert.throws(
      () => buildExtractAudioArgs({ inputName: "in.mp4", outputName: "out.wav", format: "wav", quality: "high" }),
      /Unsupported audio format/i,
    );
    assert.throws(
      () => buildExtractAudioArgs({ inputName: "in.mp4", outputName: "out.mp3", format: "mp3", quality: "ultra" }),
      /Unsupported audio quality/i,
    );
    assert.throws(
      () => buildExtractAudioArgs({ inputName: "", outputName: "out.mp3", format: "mp3", quality: "high" }),
      /inputName/i,
    );
    assert.throws(
      () => buildExtractAudioArgs({ inputName: "in.mp4", outputName: "  ", format: "mp3", quality: "high" }),
      /outputName/i,
    );
    assert.throws(() => suggestedAudioFilename("clip.mp4", "ogg"), /Unsupported audio format/i);
  });
});

describe("buildExtractAudioArgs", () => {
  it("generates MP3 args with 320k, 192k, and 128k bitrates", () => {
    const cases = [
      ["high", "320k"],
      ["medium", "192k"],
      ["low", "128k"],
    ];
    for (const [quality, bitrate] of cases) {
      const args = buildExtractAudioArgs({
        inputName: "/w/in.mp4",
        outputName: "/w/out.mp3",
        format: "mp3",
        quality,
        copyAudio: true, // ignored for mp3
      });
      assert.equal(args[args.indexOf("-i") + 1], "/w/in.mp4");
      assert.equal(args[args.indexOf("-c:a") + 1], "libmp3lame");
      assert.equal(args[args.indexOf("-b:a") + 1], bitrate);
      assert.ok(args.includes("-vn"));
      assert.equal(args[args.length - 1], "/w/out.mp3");
    }
  });

  it("generates M4A stream-copy args and AAC fallback args", () => {
    const copyArgs = buildExtractAudioArgs({
      inputName: "/w/in.mkv",
      outputName: "/w/out.m4a",
      format: "m4a",
      quality: "high",
      copyAudio: true,
    });
    assert.equal(copyArgs[copyArgs.indexOf("-c:a") + 1], "copy");
    assert.equal(copyArgs[copyArgs.indexOf("-f") + 1], "mp4");
    assert.ok(!copyArgs.includes("-b:a"));

    const aacArgs = buildExtractAudioArgs({
      inputName: "/w/in.mkv",
      outputName: "/w/out.m4a",
      format: "m4a",
      quality: "medium",
      copyAudio: false,
    });
    assert.equal(aacArgs[aacArgs.indexOf("-c:a") + 1], "aac");
    assert.equal(aacArgs[aacArgs.indexOf("-b:a") + 1], "192k");
    assert.equal(aacArgs[aacArgs.indexOf("-f") + 1], "mp4");
  });
});

describe("suggestedAudioFilename", () => {
  it("replaces video extension and preserves Arabic and dots in stems", () => {
    assert.equal(suggestedAudioFilename("lesson.mp4", "mp3"), "lesson.mp3");
    assert.equal(suggestedAudioFilename("درس اليوم.mov", "m4a"), "درس اليوم.m4a");
    assert.equal(suggestedAudioFilename("my.video.2026.mkv", "mp3"), "my.video.2026.mp3");
    assert.equal(suggestedAudioFilename("no-extension", "m4a"), "no-extension.m4a");
  });

  it("sanitizes paths, illegal characters, reserved names, and blanks", () => {
    assert.equal(suggestedAudioFilename("/Users/a/clip.webm", "mp3"), "clip.mp3");
    assert.equal(suggestedAudioFilename("C:\\Videos\\bad<>:\"|?*file.mp4", "m4a"), "bad file.m4a");
    assert.equal(suggestedAudioFilename("CON.mp4", "mp3"), "CON_audio.mp3");
    assert.equal(suggestedAudioFilename("   ...   ", "m4a"), "audio.m4a");
    assert.equal(suggestedAudioFilename("", "mp3"), "audio.mp3");
  });
});

describe("extractAudioFromVideo", () => {
  it("extracts MP3, reports progress, and cleans up virtual FS", async () => {
    const fake = createFakeFFmpeg();
    const events = [];
    const res = await extractAudioFromVideo({
      file: makeFakeVideoFile("lecture.mp4"),
      format: "mp3",
      quality: "medium",
      onProgress: (p) => events.push(p),
      _createFFmpeg: async () => fake,
    });

    assert.equal(res.filename, "lecture.mp3");
    assert.equal(res.mimeType, "audio/mpeg");
    assert.equal(res.format, "mp3");
    assert.equal(res.copiedStream, false);
    assert.ok(res.blob instanceof Blob);
    assert.equal(res.blob.size, 4);
    assert.equal(fake.calls.length, 2); // probe + mp3
    assert.equal(fake.calls[1][fake.calls[1].indexOf("-b:a") + 1], "192k");
    assert.ok(events.some((e) => e.stage === "extracting" && e.ratio === 0.5));
    assert.deepEqual(events[events.length - 1], { ratio: 1, stage: "done" });
    assert.equal(fake.files.size, 0);
    assert.equal(fake.dirs.size, 0);
  });

  it("extracts M4A via stream copy when copy succeeds", async () => {
    const fake = createFakeFFmpeg();
    const res = await extractAudioFromVideo({
      file: makeFakeVideoFile("clip.mp4"),
      format: "m4a",
      quality: "high",
      _createFFmpeg: async () => fake,
    });

    assert.equal(res.filename, "clip.m4a");
    assert.equal(res.mimeType, "audio/mp4");
    assert.equal(res.format, "m4a");
    assert.equal(res.copiedStream, true);
    assert.equal(fake.calls.length, 2); // probe + copy
    assert.equal(fake.calls[1][fake.calls[1].indexOf("-c:a") + 1], "copy");
    assert.equal(fake.files.size, 0);
    assert.equal(fake.dirs.size, 0);
  });

  it("falls back to AAC encoding at matching bitrate when M4A stream copy fails", async () => {
    let attempts = 0;
    const fake = createFakeFFmpeg({
      execHandler: ({ args, files, emitProgress }) => {
        attempts += 1;
        const outPath = args[args.length - 1];
        if (attempts === 1) {
          assert.equal(args[args.indexOf("-c:a") + 1], "copy");
          files.set(outPath, new Uint8Array()); // partial empty file
          return 1;
        }
        assert.equal(args[args.indexOf("-c:a") + 1], "aac");
        assert.equal(args[args.indexOf("-b:a") + 1], "128k");
        emitProgress({ time: 10_000_000 });
        files.set(outPath, new Uint8Array([0x00, 0x00, 0x00, 0x18]));
        return 0;
      },
    });

    const stages = [];
    const res = await extractAudioFromVideo({
      file: makeFakeVideoFile("vorbis.webm"),
      format: "m4a",
      quality: "low",
      onProgress: ({ stage }) => stages.push(stage),
      _createFFmpeg: async () => fake,
    });

    assert.equal(res.copiedStream, false);
    assert.equal(res.format, "m4a");
    assert.equal(res.mimeType, "audio/mp4");
    assert.equal(attempts, 2);
    assert.ok(stages.includes("encoding"));
    assert.equal(fake.files.size, 0);
    assert.equal(fake.dirs.size, 0);
  });

  it("throws a clear NO_AUDIO_TRACK error and cleans up FS when video has no audio", async () => {
    const fake = createFakeFFmpeg({
      probeLog: "Duration: 00:00:05.00\nStream #0:0: Video: h264, 1920x1080",
    });

    await assert.rejects(
      () => extractAudioFromVideo({
        file: makeFakeVideoFile("muted.mp4"),
        format: "mp3",
        _createFFmpeg: async () => fake,
      }),
      (err) => err.code === "NO_AUDIO_TRACK" && /no audio track/i.test(err.message),
    );

    assert.equal(fake.files.size, 0);
    assert.equal(fake.dirs.size, 0);
  });

  it("supports pre-aborted and mid-run AbortSignal cancellation", async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    let factoryCalled = false;
    await assert.rejects(
      () => extractAudioFromVideo({
        file: makeFakeVideoFile("clip.mp4"),
        signal: preAborted.signal,
        _createFFmpeg: async () => {
          factoryCalled = true;
          return createFakeFFmpeg();
        },
      }),
      (err) => err.name === "AbortError",
    );
    assert.equal(factoryCalled, false);

    const controller = new AbortController();
    const fake = createFakeFFmpeg({
      execHandler: () => new Promise(() => {
        setTimeout(() => controller.abort(), 10);
      }),
    });
    await assert.rejects(
      () => extractAudioFromVideo({
        file: makeFakeVideoFile("long.mp4"),
        format: "mp3",
        signal: controller.signal,
        _createFFmpeg: async () => fake,
      }),
      (err) => err.name === "AbortError",
    );
    assert.equal(fake.terminated, true);
  });

  it("throws clear errors on invalid input or extraction failure while cleaning FS", async () => {
    await assert.rejects(
      () => extractAudioFromVideo({ file: null }),
      /File or Blob/i,
    );

    const fake = createFakeFFmpeg({
      execHandler: ({ emitLog }) => {
        emitLog("Encoder initialization failed");
        return 1;
      },
    });
    await assert.rejects(
      () => extractAudioFromVideo({
        file: makeFakeVideoFile("broken.mp4"),
        format: "mp3",
        _createFFmpeg: async () => fake,
      }),
      (err) => err.code === "EXTRACTION_FAILED" && /Encoder initialization failed/.test(err.message),
    );
    assert.equal(fake.files.size, 0);
    assert.equal(fake.dirs.size, 0);
  });
});


describe("isAacAudioStream", () => {
  it("recognizes AAC streams and rejects non-AAC codecs", () => {
    assert.equal(isAacAudioStream("aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s"), true);
    assert.equal(isAacAudioStream("AAC (HE-AAC), 44100 Hz, stereo"), true);
    assert.equal(isAacAudioStream("opus (Opus / 0x7375704F), 48000 Hz, stereo, fltp"), false);
    assert.equal(isAacAudioStream("vorbis, 48000 Hz, stereo, fltp"), false);
    assert.equal(isAacAudioStream("mp3, 44100 Hz, stereo, fltp, 128 kb/s"), false);
    assert.equal(isAacAudioStream(""), false);
  });
});

describe("M4A non-AAC encoding", () => {
  it("encodes non-AAC (Opus) input as AAC instead of stream-copying into M4A", async () => {
    const fake = createFakeFFmpeg({
      probeLog: "Duration: 00:00:05.00\nStream #0:0: Video: vp9\nStream #0:1: Audio: opus, 48000 Hz, stereo, fltp",
      execHandler: ({ args, files }) => {
        // Even if the muxer would accept -c:a copy, Opus must be encoded as AAC.
        const out = args[args.length - 1];
        files.set(out, new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]));
        return 0;
      },
    });
    const stages = [];
    const res = await extractAudioFromVideo({
      file: makeFakeVideoFile("clip.webm"),
      format: "m4a",
      quality: "medium",
      onProgress: ({ stage }) => stages.push(stage),
      _createFFmpeg: async () => fake,
    });
    assert.equal(res.copiedStream, false);
    assert.equal(res.format, "m4a");
    const nonProbeCalls = fake.calls.filter((args) => args.includes("-vn"));
    assert.equal(nonProbeCalls.length, 1);
    assert.equal(nonProbeCalls[0].includes("copy"), false);
    assert.equal(nonProbeCalls[0].includes("aac"), true);
    assert.equal(nonProbeCalls[0].includes("192k"), true);
    assert.ok(stages.includes("encoding"));
  });
});

describe("summarizeBatchExtractErrors", () => {
  it("uses the shared localized reason when every failed file has the same cause", () => {
    const out = summarizeBatchExtractErrors(
      [
        { name: "silent-1.mp4", error: "الفيديو ده مفيهوش صوت." },
        { name: "silent-2.mp4", error: "الفيديو ده مفيهوش صوت." },
      ],
      "معرفناش نستخرج الصوت من الفيديو ده. جرّب ملف تاني.",
    );
    assert.equal(out.summary, "الفيديو ده مفيهوش صوت.");
    assert.deepEqual(out.items, [
      { name: "silent-1.mp4", reason: "الفيديو ده مفيهوش صوت." },
      { name: "silent-2.mp4", reason: "الفيديو ده مفيهوش صوت." },
    ]);
  });

  it("keeps each file's distinct localized reason when failures are mixed", () => {
    const out = summarizeBatchExtractErrors(
      [
        { name: "silent.mp4", error: "This video has no audio track." },
        { name: "corrupt.mov", error: "Could not take the sound out of this video. Try another file." },
      ],
      "Could not take the sound out of this video. Try another file.",
    );
    assert.equal(out.summary, "Could not take the sound out of this video. Try another file.");
    assert.deepEqual(out.items, [
      { name: "silent.mp4", reason: "This video has no audio track." },
      { name: "corrupt.mov", reason: "Could not take the sound out of this video. Try another file." },
    ]);
  });
});
