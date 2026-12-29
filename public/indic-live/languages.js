/**
 * Language registry and CDN/HuggingFace model bundles for the static browser app.
 */

export const TINYASR_WASM_CANDIDATES = {
  relaxed: [
    "https://cdn.jsdelivr.net/gh/dkaraush/tinyasr@main/web/tinyasr-relaxed.wasm",
    "https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr-relaxed.wasm",
  ],
  standard: [
    "https://cdn.jsdelivr.net/gh/dkaraush/tinyasr@main/web/tinyasr.wasm",
    "https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr.wasm",
  ],
};

export const TINYASR_MODELS_BASE = "https://raw.githubusercontent.com/dkaraush/tinyasr/main/models";

export const SOURCE_LANGUAGES = [
  { code: "auto", name: "Auto-detect", tzfPack: null, floresCode: null },
  { code: "ta", name: "Tamil", tzfPack: "ta-te-kn-ml.tzf.gz", floresCode: "tam_Taml" },
  { code: "te", name: "Telugu", tzfPack: "ta-te-kn-ml.tzf.gz", floresCode: "tel_Telu" },
  { code: "bn", name: "Bengali", tzfPack: "gu-bn-pa-si-or-as.tzf.gz", floresCode: "ben_Beng" },
  { code: "mr", name: "Marathi", tzfPack: "hi-mr-ur.tzf.gz", floresCode: "mar_Deva" },
  { code: "kn", name: "Kannada", tzfPack: "ta-te-kn-ml.tzf.gz", floresCode: "kan_Knda" },
  { code: "ml", name: "Malayalam", tzfPack: "ta-te-kn-ml.tzf.gz", floresCode: "mal_Mlym" },
  { code: "gu", name: "Gujarati", tzfPack: "gu-bn-pa-si-or-as.tzf.gz", floresCode: "guj_Gujr" },
  { code: "pa", name: "Punjabi", tzfPack: "gu-bn-pa-si-or-as.tzf.gz", floresCode: "pan_Guru" },
  { code: "or", name: "Odia", tzfPack: "gu-bn-pa-si-or-as.tzf.gz", floresCode: "ory_Orya" },
  { code: "ur", name: "Urdu", tzfPack: "hi-mr-ur.tzf.gz", floresCode: "urd_Arab" },
  { code: "hi", name: "Hindi", tzfPack: "hi-mr-ur.tzf.gz", floresCode: "hin_Deva" },
  { code: "en", name: "English", tzfPack: "en-es-it-pt.tzf.gz", floresCode: "eng_Latn" },
];

export const SOURCE_LANG_MAP = Object.fromEntries(
  SOURCE_LANGUAGES.map((entry) => [entry.code, entry])
);

export const SUPPORTED_LID_CODES = SOURCE_LANGUAGES.filter((l) => l.code !== "auto").map(
  (l) => l.code
);

export const TARGET_FLORES_MAP = {
  hi: "hin_Deva",
  en: "eng_Latn",
};

export const MT_BUNDLES = {
  "indic-indic": {
    baseUrl:
      "https://huggingface.co/hari31416/indictrans2-indic-indic-dist-320M-ONNX-int8/resolve/main",
    encData: "encoder_model.onnx.data",
    decData: "decoder_shared.onnx.data",
    approxMb: 326,
  },
  "en-indic": {
    baseUrl:
      "https://huggingface.co/hari31416/indictrans2-en-indic-dist-200M-ONNX-int8/resolve/main",
    encData: "encoder_model.onnx.data",
    decData: "decoder_shared.onnx.data",
    approxMb: 280,
  },
  "indic-en": {
    baseUrl:
      "https://huggingface.co/hari31416/indictrans2-indic-en-dist-200M-ONNX-int8/resolve/main",
    encData: "encoder_model.onnx.data",
    decData: "decoder_shared.onnx.data",
    approxMb: 235,
  },
};

export const TTS_BUNDLES = {
  hi: {
    baseUrl: "https://huggingface.co/Xenova/mms-tts-hin/resolve/main",
    onnxPath: "onnx/model_quantized.onnx",
    sampleRate: 16000,
    approxMb: 38,
  },
  en: {
    baseUrl: "https://huggingface.co/Xenova/mms-tts-eng/resolve/main",
    onnxPath: "onnx/model_quantized.onnx",
    sampleRate: 16000,
    approxMb: 38,
  },
};

export function resolveMtDirection(srcCode, tgtCode) {
  if (!srcCode || !tgtCode || srcCode === tgtCode) {
    return null;
  }
  if (srcCode === "en" && tgtCode === "hi") {
    return "en-indic";
  }
  if (srcCode !== "en" && tgtCode === "hi") {
    return "indic-indic";
  }
  if (srcCode !== "en" && tgtCode === "en") {
    return "indic-en";
  }
  return null;
}

export function getFloresCode(langCode) {
  return SOURCE_LANG_MAP[langCode]?.floresCode || TARGET_FLORES_MAP[langCode] || null;
}

export function getTzfPackForLang(langCode) {
  return SOURCE_LANG_MAP[langCode]?.tzfPack || null;
}
