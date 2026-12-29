// Bilingual localization: Arabic ("صانع الفيديو", RTL) & English ("Video Creator", LTR).
// Saved in localStorage under "dv.lang". Defaults to Arabic.

const AR_NUM = new Intl.NumberFormat("ar-EG");
const EN_NUM = new Intl.NumberFormat("en-US");

export const STRINGS = {
  ar: {
    brand: "صانع الفيديو",
    pageTitle: "صانع الفيديو — Video Creator",
    brandAria: "صانع الفيديو — الرجوع للرئيسية",
    langToggle: "EN",
    langAria: "Switch to English",
    themeLight: "نهاري",
    themeDark: "ليلي",
    themeAria: "غيّر الألوان",

    // Source mode
    sourceLegend: "هتبدأ بإيه؟",
    sourceAudioTitle: "صوت + صورة",
    sourceAudioSub: "تحويل تسجيل لفيديو",
    sourceVideoTitle: "فيديو جاهز",
    sourceVideoSub: "كابشنز وصوت خلفي",

    // Preview & move
    previewIdle: "ده شكل الفيديو",
    previewDragText: "اسحب الكلام على الصورة عشان تحركه",
    previewDragCaption: "اسحب الكابشن على الفيديو عشان تحرك مكانه",
    playPreview: "تشغيل المعاينة",
    pausePreview: "إيقاف مؤقت",
    moveLabel: "مكان الكلام على الصورة",
    moveCaptionLabel: "مكان الكابشن على الفيديو",
    moveUp: "فوق",
    moveDown: "تحت",
    moveRight: "يمين",
    moveLeft: "شمال",
    resetPos: "رجّع مكانه",

    // Media pickers
    audioLabel: "التسجيل",
    audioEmpty: "اضغط واختار تسجيل أو أكتر",
    pickAction: "اختار",
    changeAction: "تغيير",
    pickFolder: "اختار مجلد كامل",
    clearAll: "مسح الكل",
    videoLabel: "الفيديو",
    videoEmpty: "اضغط واختار فيديو MP4 أو MOV",
    batchAutoTitle: "عنوان كل فيديو هيتاخد تلقائي من اسم الملف",
    altPickSummary: "الأسماء مش ظاهرة في شاشة اختيار الملفات؟",
    altPickBody: "الشاشة دي بتاعة الموبايل نفسه، وبتطلع من غير أسماء في بعض موبايلات شاومي (HyperOS)، ومش من التطبيق. تقدر تستغنى عنها: افتح التسجيل من تطبيق التسجيلات أو مدير الملفات واضغط «مشاركة» واختار «صانع الفيديو»، وهيتفتح هنا جاهز. نفس الطريقة تنفع للصورة.",

    // Image & lesson text
    imageLabel: "الصورة",
    imageNone: "من غير صورة",
    imageLast: "آخر صورة اخترتها",
    pickImage: "اختار صورة",
    cropImage: "قصّ",
    clearImage: "شيلها",
    textModeLegend: "الكلام اللي على الصورة",
    textModeBoth: "بالكلام",
    textModeBothSub: "العنوان واسم الشيخ",
    textModeNone: "الصورة بس",
    textModeNoneSub: "من غير كلام",
    titleLabel: "عنوان الدرس",
    titlePlaceholder: "مثلًا: شرح الأربعين النووية، الحديث الثالث",
    nameLabel: "اسم الشيخ",
    nameSavedNote: "(بيتحفظ لكل مرة)",
    namePlaceholder: "اكتب الاسم مرة واحدة",

    // Shape
    shapeLegend: "شكل الفيديو",
    shapeOriginal: "الأصلي",
    shapeOriginalSub: "نفس مقاس الفيديو",
    shapeLandscape: "عرضي",
    shapeLandscapeSub: "يوتيوب وفيسبوك",
    shapePortrait: "طولي",
    shapePortraitSub: "تيك توك وإنستجرام",
    shapeBoth: "الاتنين",
    shapeBothSub: "فيديوهين",

    // Automated Captions
    capSectionTitle: "الكابشنز والترجمة التلقائية",
    capSectionSub: "تشكيل عربي + ترجمة إنجليزي + تمييز الكلمة",
    capEnableLabel: "تفعيل الكابشنز",
    capOff: "مقفول",
    capOn: "شغّال",
    capAiTitle: "توليد تلقائي بالـ AI",
    capProviderLabel: "مزوّد الـ AI",
    capApiKeyLabel: "مفتاح الـ API",
    capApiKeyPlaceholder: "الصق المفتاح هنا (بيتحفظ على جهازك بس)",
    capKeyHelpSummary: "إزاي تجيب مفتاح مجاني في دقيقة؟",
    capKeyHelpBody: "١. Gemini (مجاني): افتح aistudio.google.com واضغط Get API key.\n٢. Groq (مجاني وسريع جداً لتمييز الكلمة بالثانية): افتح console.groq.com واضغط API Keys.\n٣. OpenAI: من platform.openai.com/api-keys.\nالمفتاح بيتحفظ في متصفحك بس ومش بيتبعت لأي سيرفر تاني.",
    capGenerateBtn: "اعمل الكابشنز تلقائي بالـ AI",
    capGenerating: "بنسمع الصوت ونجهّز الكابشنز…",
    capImportBtn: "استيراد SRT / JSON",
    capImportEnBtn: "+ ترجمة إنجليزي SRT",
    capCopyPromptBtn: "نسخ برومبت ChatGPT/Gemini",
    capPasteBtn: "لصق SRT أو JSON",
    capExportSrtBtn: "تحميل SRT",
    capSampleBtn: "جرّب بمثال",
    capClearBtn: "مسح الكابشنز",
    capStyleLabel: "ستايل الكابشنز",
    capHighlightColorLabel: "لون الكلمة اللي بتتنطق",
    capFontLabel: "الخطوط",
    capFontAuto: "تلقائي حسب الستايل",
    capFontAlmaraiPoppins: "Almarai + Poppins",
    capFontAmiriPlayfair: "Amiri + Playfair",
    capFontScheherazadePlayfair: "Scheherazade + Playfair",
    capLangModeLabel: "اللغة الظاهرة",
    capLangBoth: "عربي + إنجليزي",
    capLangAr: "عربي بس",
    capLangEn: "إنجليزي بس",
    capSizeLabel: "حجم الخط",
    capPresetPosLabel: "مكان سريع للكابشن",
    posBottom: "تحت",
    posCenter: "في النص",
    posTop: "فوق",
    posRight: "يمين",
    posLeft: "شمال",
    capEditorTitle: "تعديل الكابشنز",
    capAddCue: "+ أضف سطر جديد",
    capEmptyNote: "لسا مفيش كابشنز. اضغط «اعمل الكابشنز تلقائي بالـ AI» أو استورد ملف SRT أو أضف سطر يدوي.",
    capCueArPlaceholder: "النص العربي (بالتشكيل)…",
    capCueEnPlaceholder: "English translation (optional)…",
    capStart: "من",
    capEnd: "إلى",
    capJump: "شغّل",
    capDelete: "حذف",
    capPasteTitle: "لصق كابشنز (SRT أو JSON)",
    capPastePlaceholder: "الصق هنا ملف SRT أو نتيجة الـ JSON من ChatGPT / Gemini…",
    capPasteApply: "تطبيق الكابشنز",
    capPromptCopied: "اتنسخ البرومبت! ابعته مع ملف الـ SRT أو الصوت لـ ChatGPT أو Gemini وبعدين الصق النتيجة هنا.",

    // Timeline trim & split
    trimSectionTitle: "قص وتقطيع الفيديو (Trim & Split)",
    trimSectionSub: "اقطع من الأول أو الآخر، أو قسّم وشيل حتة من النص بسهولة",
    trimSplitBtn: "قسّم هنا (Split)",
    trimSetStartBtn: "قص اللي قبله",
    trimSetEndBtn: "قص اللي بعده",
    trimUndoBtn: "تراجع",
    trimResetBtn: "رجّع الأصل",
    trimTransLabel: "الانتقال بين المقاطع",
    trimTransFade: "Fade بسيط",
    trimTransFadeSub: "انتقال ناعم بدون إحساس بالقطع",
    trimTransJump: "Jump Cut",
    trimTransJumpSub: "قطع مباشر سريع",
    trimSegmentsTitle: "مقاطع الفيديو الحالية",
    trimDeleteSeg: "شيل المقطع",
    trimKeepOneHint: "لازم يفضل مقطع واحد على الأقل.",

    moveTargetCaption: "الكابشن",
    moveTargetTitle: "العنوان",
    providerGemini: "Gemini (Google AI Studio — مجاني)",
    providerGroq: "Groq (Whisper v3 كلمة بكلمة — مجاني)",
    providerOpenai: "OpenAI (Whisper + GPT-4o mini)",
    // Background Audio
    bgSectionTitle: "صوت خلفي على الفيديو",
    bgSectionSub: "ارفع ملف صوت، تحكم في علوّه، وكرّره يكفي الفيديو",
    bgPickLabel: "ملف الصوت الخلفي",
    bgPickEmpty: "اضغط واختار ملف صوت للخلفية (اختياري)",
    bgRemove: "شيل الصوت الخلفي",
    bgVolLabel: "مستوى الصوت الخلفي",
    origVolLabel: "مستوى الصوت الأصلي",
    bgShortLabel: "لو الصوت الخلفي أقصر من الفيديو",
    bgLoopLabel: "كرّره تلقائي (تمديد)",
    bgLoopSub: "يعيد نفسه لحد آخر الفيديو",
    bgOnceLabel: "مرة واحدة بس",
    bgOnceSub: "يقف لما يخلص",
    bgFadeLabel: "تهدئة ناعمة في آخر ثانيتين (Fade out)",

    // Make & views
    makeVideo: "اعمل الفيديو",
    workingTitle: "بنعمل الفيديو…",
    workingNote: "سيب الصفحة مفتوحة لحد ما يخلص. الملف مش بيترفع في أي حتة، كله على الجهاز ده.",
    cancel: "إلغاء",
    doneTitleSingle: "الفيديو جاهز",
    doneTitleBoth: "الفيديوهين جاهزين",
    doneNote: "بعد الحفظ، الفيديوهات هتلاقيها في «التنزيلات». تقدر ترفعها على تيك توك أو يوتيوب أو إنستجرام.",
    saveOnPhone: "حفظ الفيديو",
    share: "مشاركة",
    saveAll: "حفظ كل الفيديوهات",
    newVideo: "فيديو جديد",
    errorTitle: "الفيديو ماتعملش",
    retry: "ارجع وجرّب تاني",
    installBtn: "ثبّت «صانع الفيديو» على الموبايل",
    installIos: "عشان تفتحه على طول زي التطبيق: اضغط زرار <b>المشاركة</b> تحت، وبعدين اختار <b>«إضافة إلى الشاشة الرئيسية»</b>.",
    cropTitle: "قصّ الصورة",
    cropTip: "حرّك المربع بصباعك، وكبّره وصغّره من الكور اللي في الأركان.",
    cropFree: "حر",
    cropSquare: "مربع",
    cropAll: "الصورة كلها",
    ok: "تم",
    mb: "ميجا",

    // Stage labels
    stageDownload: "تجهيز الأداة",
    stageRead: "قراءة الملف",
    stageAudio: "تجهيز ومزج الصوت",
    stageFrameLandscape: "رسم الفيديو العرضي",
    stageFramePortrait: "رسم الفيديو الطولي",
    stageFrameOriginal: "رسم الفيديو والكابشنز",
    stageMuxLandscape: "تركيب الفيديو العرضي",
    stageMuxPortrait: "تركيب الفيديو الطولي",
    stageMuxOriginal: "تركيب الفيديو النهائي",
  },
  en: {
    brand: "Video Creator",
    pageTitle: "Video Creator — صانع الفيديو",
    brandAria: "Video Creator — Back to home",
    langToggle: "عربي",
    langAria: "التبديل للعربية",
    themeLight: "Light",
    themeDark: "Dark",
    themeAria: "Toggle theme",

    sourceLegend: "Start with",
    sourceAudioTitle: "Audio + Image",
    sourceAudioSub: "Turn recording into video",
    sourceVideoTitle: "Existing Video",
    sourceVideoSub: "Add captions & bg audio",

    previewIdle: "Video preview",
    previewDragText: "Drag the text on the preview to reposition",
    previewDragCaption: "Drag captions on the preview to reposition",
    playPreview: "Play preview",
    pausePreview: "Pause",
    moveLabel: "Text position",
    moveCaptionLabel: "Caption position",
    moveUp: "Up",
    moveDown: "Down",
    moveRight: "Right",
    moveLeft: "Left",
    resetPos: "Reset position",

    audioLabel: "Audio recording",
    audioEmpty: "Tap to pick one or more audio files",
    pickAction: "Choose",
    changeAction: "Change",
    pickFolder: "Choose folder",
    clearAll: "Clear all",
    videoLabel: "Video file",
    videoEmpty: "Tap to pick an MP4, MOV, or WebM video",
    batchAutoTitle: "Each video title is taken from its filename",
    altPickSummary: "File names missing in your phone's picker?",
    altPickBody: "That picker is provided by the OS (some Xiaomi HyperOS builds hide file names). You can open the recording from your Files/Recorder app, tap Share, and choose Video Creator.",

    imageLabel: "Background image",
    imageNone: "No image",
    imageLast: "Last picked image",
    pickImage: "Pick image",
    cropImage: "Crop",
    clearImage: "Remove",
    textModeLegend: "Text on image",
    textModeBoth: "With text",
    textModeBothSub: "Title & speaker name",
    textModeNone: "Image only",
    textModeNoneSub: "No title overlay",
    titleLabel: "Lesson / video title",
    titlePlaceholder: "e.g. Explanation of Hadith 3",
    nameLabel: "Speaker name",
    nameSavedNote: "(remembered)",
    namePlaceholder: "Type once, saved automatically",

    shapeLegend: "Video format",
    shapeOriginal: "Original",
    shapeOriginalSub: "Keep video ratio",
    shapeLandscape: "Landscape",
    shapeLandscapeSub: "YouTube & Facebook",
    shapePortrait: "Portrait",
    shapePortraitSub: "TikTok & Reels",
    shapeBoth: "Both",
    shapeBothSub: "Two videos",

    capSectionTitle: "Automated Captions",
    capSectionSub: "Arabic tashkeel, English translation & word highlight",
    capEnableLabel: "Enable captions",
    capOff: "Off",
    capOn: "On",
    capAiTitle: "Generate with AI",
    capProviderLabel: "AI provider",
    capApiKeyLabel: "API key",
    capApiKeyPlaceholder: "Paste API key (stored locally in your browser)",
    capKeyHelpSummary: "How to get a free API key in 1 minute?",
    capKeyHelpBody: "1. Gemini (free tier): open aistudio.google.com -> Get API key.\n2. Groq (free & ultra-fast word-level Whisper): open console.groq.com -> API Keys.\n3. OpenAI: platform.openai.com/api-keys.\nYour key stays in your browser's localStorage and only talks directly to the chosen provider.",
    capGenerateBtn: "Generate Captions with AI",
    capGenerating: "Transcribing & styling captions…",
    capImportBtn: "Import SRT / JSON",
    capImportEnBtn: "+ English SRT",
    capCopyPromptBtn: "Copy AI Prompt",
    capPasteBtn: "Paste SRT / JSON",
    capExportSrtBtn: "Download SRT",
    capSampleBtn: "Load sample",
    capClearBtn: "Clear captions",
    capStyleLabel: "Caption style",
    capHighlightColorLabel: "Active word highlight color",
    capFontLabel: "Fonts",
    capFontAuto: "Style default",
    capFontAlmaraiPoppins: "Almarai + Poppins",
    capFontAmiriPlayfair: "Amiri + Playfair",
    capFontScheherazadePlayfair: "Scheherazade + Playfair",
    capLangModeLabel: "Visible languages",
    capLangBoth: "Arabic + English",
    capLangAr: "Arabic only",
    capLangEn: "English only",
    capSizeLabel: "Font size",
    capPresetPosLabel: "Quick position",
    posBottom: "Bottom",
    posCenter: "Center",
    posTop: "Top",
    posRight: "Right",
    posLeft: "Left",
    capEditorTitle: "Edit Captions",
    capAddCue: "+ Add caption line",
    capEmptyNote: "No captions yet. Click \"Generate Captions with AI\", import an SRT/JSON file, or add lines manually.",
    capCueArPlaceholder: "Arabic text (with tashkeel)…",
    capCueEnPlaceholder: "English translation (optional)…",
    capStart: "Start",
    capEnd: "End",
    capJump: "Play",
    capDelete: "Delete",
    capPasteTitle: "Paste Captions (SRT or JSON)",
    capPastePlaceholder: "Paste SRT text or JSON from ChatGPT / Gemini…",
    capPasteApply: "Apply Captions",
    capPromptCopied: "Prompt copied! Send it with your audio or SRT to ChatGPT/Gemini, then paste the result here.",

    // Timeline trim & split
    trimSectionTitle: "Trim & Split Cuts",
    trimSectionSub: "Trim edges or split & remove middle sections seamlessly",
    trimSplitBtn: "Split here",
    trimSetStartBtn: "Trim before",
    trimSetEndBtn: "Trim after",
    trimUndoBtn: "Undo",
    trimResetBtn: "Reset cuts",
    trimTransLabel: "Cut transition",
    trimTransFade: "Smooth Fade",
    trimTransFadeSub: "Gentle blend across joins",
    trimTransJump: "Jump Cut",
    trimTransJumpSub: "Crisp direct cut",
    trimSegmentsTitle: "Active timeline clips",
    trimDeleteSeg: "Remove clip",
    trimKeepOneHint: "At least one clip must remain.",

    moveTargetCaption: "Captions",
    moveTargetTitle: "Title",
    providerGemini: "Gemini (Google AI Studio — Free tier)",
    providerGroq: "Groq (Whisper v3 word-level — Free tier)",
    providerOpenai: "OpenAI (Whisper + GPT-4o mini)",

    // Background Audio
    bgSectionTitle: "Background Audio",
    bgSectionSub: "Add background track, control volume & loop to fit video",
    bgPickLabel: "Background audio file",
    bgPickEmpty: "Tap to upload background audio (optional)",
    bgRemove: "Remove background audio",
    bgVolLabel: "Background volume",
    origVolLabel: "Original audio volume",
    bgShortLabel: "When background audio is shorter than video",
    bgLoopLabel: "Loop / extend automatically",
    bgLoopSub: "Duplicates smoothly to fill video",
    bgOnceLabel: "Play once",
    bgOnceSub: "Stops when track ends",
    bgFadeLabel: "Smooth fade-out on last 2 seconds",

    makeVideo: "Create Video",
    workingTitle: "Creating video…",
    workingNote: "Keep this tab open until it finishes. Video rendering happens locally on your device.",
    cancel: "Cancel",
    doneTitleSingle: "Video ready",
    doneTitleBoth: "Both videos ready",
    doneNote: "Saved videos appear in Downloads. Ready to upload to TikTok, Reels, YouTube, or WhatsApp.",
    saveOnPhone: "Save video",
    share: "Share",
    saveAll: "Save all videos",
    newVideo: "New video",
    errorTitle: "Could not create video",
    retry: "Go back and try again",
    installBtn: "Install Video Creator",
    installIos: "To open like an app: tap <b>Share</b> below, then choose <b>Add to Home Screen</b>.",
    cropTitle: "Crop Image",
    cropTip: "Drag the frame to move, or drag the corner handles to resize.",
    cropFree: "Free",
    cropSquare: "Square",
    cropAll: "Full image",
    ok: "Done",
    mb: "MB",

    stageDownload: "Loading video engine",
    stageRead: "Reading media",
    stageAudio: "Preparing & mixing audio",
    stageFrameLandscape: "Rendering landscape video",
    stageFramePortrait: "Rendering portrait video",
    stageFrameOriginal: "Rendering video & captions",
    stageMuxLandscape: "Packaging landscape MP4",
    stageMuxPortrait: "Packaging portrait MP4",
    stageMuxOriginal: "Packaging final MP4",
  },
};

let lang = "ar";
try {
  const saved = localStorage.getItem("dv.lang");
  if (saved === "ar" || saved === "en") lang = saved;
} catch {}

export function getLang() {
  return lang;
}

export function setLang(next) {
  lang = next === "en" ? "en" : "ar";
  try { localStorage.setItem("dv.lang", lang); } catch {}
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.title = t("pageTitle");
  applyTranslations();
  return lang;
}

export function t(key) {
  return (STRINGS[lang] && STRINGS[lang][key]) || STRINGS.ar[key] || key;
}

export function fmtNum(n) {
  return (lang === "ar" ? AR_NUM : EN_NUM).format(n);
}

export function applyTranslations(root = document) {
  for (const el of root.querySelectorAll("[data-i18n]")) {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  }
  for (const el of root.querySelectorAll("[data-i18n-html]")) {
    const key = el.dataset.i18nHtml;
    if (key) el.innerHTML = t(key);
  }
  for (const el of root.querySelectorAll("[data-i18n-placeholder]")) {
    const key = el.dataset.i18nPlaceholder;
    if (key) el.placeholder = t(key);
  }
  for (const el of root.querySelectorAll("[data-i18n-aria]")) {
    const key = el.dataset.i18nAria;
    if (key) el.setAttribute("aria-label", t(key));
  }
}
