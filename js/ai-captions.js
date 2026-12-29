// Direct browser AI Automated Captions:
// - Gemini (Google AI Studio, free tier) — single multimodal pass: transcription + full tashkeel + English + timestamps
// - Groq (free tier) — whisper-large-v3 with true word-level timestamps + llama-3.3-70b-versatile tashkeel & translation
// - OpenAI — whisper-1 with word-level timestamps + gpt-4o-mini tashkeel & translation
// Zero server required; user's API key stays in localStorage and calls provider HTTPS APIs directly.

import { ensureWordTimings, normalizeCues } from "./captions.js";

export const AI_PROVIDERS = {
  gemini: { id: "gemini", label: "Gemini (Google AI Studio — مجاني)" },
  groq: { id: "groq", label: "Groq (Whisper v3 كلمة بكلمة — مجاني)" },
  openai: { id: "openai", label: "OpenAI (Whisper + GPT-4o mini)" },
};

export function getExternalAiPrompt() {
  return `حوّل الكلام التالي (أو ملف الـ SRT المرفق) إلى كابشنز سينمائية احترافية بصيغة JSON فقط بدون أي كلام إضافي:
- صحّح النص العربي بدقة (ولو فيه آية قرآنية أو حديث نبوي اضبطه حرفياً).
- أضف التشكيل العربي الكامل (الحركات) بشكل صحيح وجميل.
- قسّم الكلام لجمل قصيرة سينمائية (3 إلى 6 كلمات في كل سطر، كل جملة 1.5 إلى 4 ثواني).
- أضف ترجمة إنجليزية أدبية موجزة وجميلة تحت كل سطر عربي.
- أرجع JSON Array بالضبط بهذا الشكل:
[
  {"start": 0.0, "end": 2.8, "ar": "أَلَا بِذِكْرِ اللَّهِ تَطْمَئِنُّ الْقُلُوبُ", "en": "Unquestionably, by the remembrance of Allah hearts are assured"}
]`;
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function guessMime(file) {
  if (file.type && file.type.startsWith("audio/")) return file.type;
  const n = (file.name || "").toLowerCase();
  if (n.endsWith(".mp3")) return "audio/mpeg";
  if (n.endsWith(".m4a") || n.endsWith(".mp4")) return "audio/mp4";
  if (n.endsWith(".wav")) return "audio/wav";
  if (n.endsWith(".ogg") || n.endsWith(".opus")) return "audio/ogg";
  if (n.endsWith(".webm")) return "audio/webm";
  if (n.endsWith(".flac")) return "audio/flac";
  return "audio/mp4";
}

function extractJsonArray(text) {
  const cleaned = String(text || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.cues)) return parsed.cues;
    if (parsed && Array.isArray(parsed.captions)) return parsed.captions;
  } catch {}
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start !== -1 && end > start) {
    return JSON.parse(cleaned.slice(start, end + 1));
  }
  throw new Error("Could not parse AI JSON response");
}

/**
 * Group word-level Whisper timestamps into short 3-6 word cinematic cues,
 * preserving exact acoustic word timings.
 */
function groupWhisperWords(words, maxWords = 5, maxDur = 3.8) {
  if (!Array.isArray(words) || !words.length) return [];
  const cues = [];
  let cur = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const txt = String(w.word || w.text || "").trim();
    if (!txt) continue;
    const item = { text: txt, start: Number(w.start) || 0, end: Number(w.end) || (Number(w.start) || 0) + 0.25 };
    const gap = cur.length ? item.start - cur[cur.length - 1].end : 0;
    const span = cur.length ? item.end - cur[0].start : 0;
    const endsSentence = cur.length >= 2 && /[.،؛؟!]$/.test(cur[cur.length - 1].text);
    if (cur.length && (cur.length >= maxWords || span > maxDur || gap > 0.7 || endsSentence)) {
      cues.push({
        start: cur[0].start,
        end: cur[cur.length - 1].end,
        ar: cur.map((x) => x.text).join(" "),
        en: "",
        words: cur,
      });
      cur = [];
    }
    cur.push(item);
  }
  if (cur.length) {
    cues.push({
      start: cur[0].start,
      end: cur[cur.length - 1].end,
      ar: cur.map((x) => x.text).join(" "),
      en: "",
      words: cur,
    });
  }
  return cues;
}

/**
 * Re-align diacritized Arabic words back onto original Whisper acoustic word timestamps.
 */
function alignTashkeelWords(originalWords, diacritizedAr, cueStart, cueEnd) {
  const newTokens = String(diacritizedAr || "").trim().split(/\s+/).filter(Boolean);
  if (!newTokens.length) return [];
  if (Array.isArray(originalWords) && originalWords.length === newTokens.length) {
    return newTokens.map((text, idx) => ({
      text,
      start: originalWords[idx].start,
      end: originalWords[idx].end,
    }));
  }
  // If the LLM merged/split a word, map proportionally across the original cue bounds
  if (Array.isArray(originalWords) && originalWords.length) {
    const first = originalWords[0].start;
    const last = originalWords[originalWords.length - 1].end;
    const span = Math.max(0.2, last - first);
    return newTokens.map((text, idx) => ({
      text,
      start: +(first + (idx / newTokens.length) * span).toFixed(3),
      end: +(first + ((idx + 1) / newTokens.length) * span).toFixed(3),
    }));
  }
  return ensureWordTimings({ start: cueStart, end: cueEnd, ar: diacritizedAr }).words;
}

/* ---------- Provider 1: Gemini ---------- */

async function generateWithGemini(audioBlob, apiKey, { onStatus } = {}) {
  const models = ["gemini-2.5-flash", "gemini-2.0-flash"];
  onStatus?.("جاري رفع الصوت وتحليله بـ Gemini…");
  const buf = await audioBlob.arrayBuffer();
  const base64 = arrayBufferToBase64(buf);
  const mimeType = guessMime(audioBlob);

  const prompt = `Listen carefully to the entire audio and produce cinematic bilingual captions as a JSON array.
Rules:
1. Transcribe accurately. For Arabic speech, add FULL, accurate Arabic tashkeel (diacritics/harakat). If Qur'an verses or Hadith are recited, verify exact spelling and diacritics.
2. Break into short, natural cinematic phrases (3 to 6 words each, ~1.5–4 seconds each) matching the exact speech timing in seconds.
3. For each cue, include:
   - "start": number (seconds, e.g. 0.4)
   - "end": number (seconds, e.g. 2.9)
   - "ar": Arabic text with full tashkeel (empty string if speech is purely English)
   - "en": concise, literary English translation (or original English if speech is English)
   - "words": array of {"text": string, "start": number, "end": number} for every word in "ar" (or "en" if no Arabic), timed to when each word is spoken.
Return ONLY valid JSON array, no markdown fences, no commentary.`;

  let lastErr = null;
  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [
            { inline_data: { mime_type: mimeType, data: base64 } },
            { text: prompt },
          ],
        }],
        generationConfig: {
          temperature: 0.15,
          responseMimeType: "application/json",
        },
      }),
    });
    if (res.ok) {
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
      const arr = extractJsonArray(text);
      return normalizeCues(arr);
    }
    const errText = await res.text().catch(() => "");
    lastErr = new Error(`Gemini (${model}) HTTP ${res.status}: ${errText.slice(0, 220)}`);
    // Don't retry auth/quota errors on fallback model
    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 429) {
      if (!/not found|not supported/i.test(errText)) throw lastErr;
    }
  }
  throw lastErr || new Error("Gemini request failed");
}

/* ---------- Provider 2 & 3: Whisper (Groq / OpenAI) + LLM tashkeel/translation ---------- */

async function generateWithWhisperAndLlm(provider, audioBlob, apiKey, { onStatus } = {}) {
  const isGroq = provider === "groq";
  const whisperUrl = isGroq
    ? "https://api.groq.com/openai/v1/audio/transcriptions"
    : "https://api.openai.com/v1/audio/transcriptions";
  const whisperModel = isGroq ? "whisper-large-v3" : "whisper-1";

  onStatus?.(isGroq ? "جاري تفريغ الصوت وتوقيت كل كلمة بـ Groq Whisper…" : "جاري تفريغ الصوت وتوقيت كل كلمة بـ OpenAI Whisper…");

  const form = new FormData();
  const fname = audioBlob.name || "audio.mp3";
  form.append("file", audioBlob, fname);
  form.append("model", whisperModel);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");

  const wRes = await fetch(whisperUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!wRes.ok) {
    const errText = await wRes.text().catch(() => "");
    throw new Error(`${isGroq ? "Groq" : "OpenAI"} Whisper HTTP ${wRes.status}: ${errText.slice(0, 220)}`);
  }
  const wData = await wRes.json();

  let rawCues = [];
  if (Array.isArray(wData.words) && wData.words.length) {
    rawCues = groupWhisperWords(wData.words);
  } else if (Array.isArray(wData.segments) && wData.segments.length) {
    rawCues = wData.segments.map((s) => ensureWordTimings({
      start: Number(s.start) || 0,
      end: Number(s.end) || 0,
      ar: String(s.text || "").trim(),
      en: "",
    }));
  }
  if (!rawCues.length) throw new Error("لم يتم العثور على كلام واضح في الصوت.");

  // Pass 2: Add full Arabic tashkeel + literary English translation while preserving word timestamps
  onStatus?.("جاري إضافة التشكيل العربي والترجمة الإنجليزية…");
  const chatUrl = isGroq
    ? "https://api.groq.com/openai/v1/chat/completions"
    : "https://api.openai.com/v1/chat/completions";
  const chatModel = isGroq ? "llama-3.3-70b-versatile" : "gpt-4o-mini";

  const payloadLines = rawCues.map((c, idx) => ({ i: idx, text: c.ar }));
  const cRes = await fetch(chatUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: chatModel,
      temperature: 0.15,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: "You are an expert Arabic linguist, Qur'an/Hadith editor, and literary translator. For each input item, return JSON object {\"items\": [{\"i\": number, \"ar\": string, \"en\": string}]}. Add accurate FULL Arabic tashkeel (harakat) to \"ar\" keeping the exact same word count whenever possible so word timings stay aligned, and write a concise literary English translation in \"en\". If an input is purely English, leave \"ar\" empty and put the polished English in \"en\".",
        },
        {
          role: "user",
          content: JSON.stringify(payloadLines),
        },
      ],
    }),
  });

  if (cRes.ok) {
    try {
      const cData = await cRes.json();
      const content = cData?.choices?.[0]?.message?.content || "";
      const parsed = JSON.parse(content);
      const list = Array.isArray(parsed) ? parsed : (parsed.items || parsed.cues || []);
      const byIdx = new Map(list.map((it) => [Number(it.i), it]));
      return normalizeCues(rawCues.map((c, idx) => {
        const hit = byIdx.get(idx);
        if (!hit) return c;
        const ar = String(hit.ar || "").trim();
        const en = String(hit.en || "").trim();
        const words = ar ? alignTashkeelWords(c.words, ar, c.start, c.end) : c.words;
        return { ...c, ar, en, words };
      }));
    } catch (e) {
      console.warn("[ai-captions] tashkeel pass parse fallback:", e);
    }
  }
  return normalizeCues(rawCues);
}

/**
 * Main entry point: prepare lightweight audio (extracting from video or shrinking huge files via callback)
 * and call the chosen provider directly from the browser.
 *
 * @param {{
 *   provider: "gemini"|"groq"|"openai",
 *   apiKey: string,
 *   mediaFile: File,
 *   isVideo: boolean,
 *   extractSpeechAudio?: (file: File) => Promise<Blob>,
 *   onStatus?: (msg: string) => void,
 * }} opts
 */
export async function generateAutoCaptions({ provider, apiKey, mediaFile, isVideo, extractSpeechAudio, onStatus }) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("أدخل مفتاح الـ API الأول.");
  if (!mediaFile) throw new Error("اختار ملف صوت أو فيديو الأول.");

  let audioBlob = mediaFile;
  // Extract/compress speech audio if input is a video OR larger than 15 MB
  if ((isVideo || mediaFile.size > 15 * 1024 * 1024) && extractSpeechAudio) {
    onStatus?.("جاري استخراج الصوت من الملف لتسريع الـ AI…");
    audioBlob = await extractSpeechAudio(mediaFile);
  }

  if (provider === "gemini") {
    return generateWithGemini(audioBlob, key, { onStatus });
  }
  if (provider === "groq" || provider === "openai") {
    return generateWithWhisperAndLlm(provider, audioBlob, key, { onStatus });
  }
  throw new Error(`Unsupported provider: ${provider}`);
}
