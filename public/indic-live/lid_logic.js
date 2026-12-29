/**
 * Pure, unit-testable language identification, akshara coherence scoring,
 * SOV clause extraction, speculative prefix matching, and TTS chunking helpers.
 *
 * Original algorithms:
 *  - PM-AOV (Pack-Marginal Prefetch + Akshara-Ordered Verification)
 *  - SOV-IdleSplice (LocalAgreement-2 clause speculation + seamless splice)
 */

const SCRIPT_RANGES = {
  hi: [[0x0900, 0x097f]],
  mr: [[0x0900, 0x097f]],
  bn: [[0x0980, 0x09ff]],
  pa: [[0x0a00, 0x0a7f]],
  gu: [[0x0a80, 0x0aff]],
  or: [[0x0b00, 0x0b7f]],
  ta: [[0x0b80, 0x0bff]],
  te: [[0x0c00, 0x0c7f]],
  kn: [[0x0c80, 0x0cff]],
  ml: [[0x0d00, 0x0d7f]],
  ur: [
    [0x0600, 0x06ff],
    [0x0750, 0x077f],
    [0xfb50, 0xfdff],
    [0xfe70, 0xfeff],
  ],
  en: [
    [0x0041, 0x005a],
    [0x0061, 0x007a],
  ],
};

// Brahmic abugida character classes per language code.
const INDIC_SPECS = {
  hi: {
    start: 0x0900,
    end: 0x097f,
    virama: 0x094d,
    nukta: 0x093c,
    allowFinalVirama: false,
    isVowel: (cp) =>
      (cp >= 0x0904 && cp <= 0x0914) ||
      (cp >= 0x0960 && cp <= 0x0961) ||
      (cp >= 0x0972 && cp <= 0x0977),
    isConsonant: (cp) =>
      (cp >= 0x0915 && cp <= 0x0939) ||
      (cp >= 0x0958 && cp <= 0x095f) ||
      (cp >= 0x0978 && cp <= 0x097f),
    isMark: (cp) =>
      (cp >= 0x0900 && cp <= 0x0903) ||
      (cp >= 0x093a && cp <= 0x093b) ||
      (cp >= 0x093e && cp <= 0x094c) ||
      (cp >= 0x094e && cp <= 0x094f) ||
      (cp >= 0x0951 && cp <= 0x0957) ||
      (cp >= 0x0962 && cp <= 0x0963),
  },
  bn: {
    start: 0x0980,
    end: 0x09ff,
    virama: 0x09cd,
    nukta: 0x09bc,
    allowFinalVirama: false,
    isVowel: (cp) => (cp >= 0x0985 && cp <= 0x0994) || (cp >= 0x09e0 && cp <= 0x09e1),
    isConsonant: (cp) =>
      (cp >= 0x0995 && cp <= 0x09b9) ||
      cp === 0x09ce ||
      (cp >= 0x09dc && cp <= 0x09df) ||
      cp === 0x09f0 ||
      cp === 0x09f1,
    isMark: (cp) =>
      (cp >= 0x0981 && cp <= 0x0983) ||
      (cp >= 0x09be && cp <= 0x09cc) ||
      cp === 0x09d7 ||
      (cp >= 0x09e2 && cp <= 0x09e3),
  },
  pa: {
    start: 0x0a00,
    end: 0x0a7f,
    virama: 0x0a4d,
    nukta: 0x0a3c,
    allowFinalVirama: false,
    isVowel: (cp) => cp >= 0x0a05 && cp <= 0x0a14,
    isConsonant: (cp) => (cp >= 0x0a15 && cp <= 0x0a39) || (cp >= 0x0a59 && cp <= 0x0a5e),
    isMark: (cp) =>
      (cp >= 0x0a01 && cp <= 0x0a03) ||
      (cp >= 0x0a3e && cp <= 0x0a4c) ||
      cp === 0x0a70 ||
      cp === 0x0a71 ||
      cp === 0x0a75,
  },
  gu: {
    start: 0x0a80,
    end: 0x0aff,
    virama: 0x0acd,
    nukta: 0x0abc,
    allowFinalVirama: false,
    isVowel: (cp) => (cp >= 0x0a85 && cp <= 0x0a94) || (cp >= 0x0ae0 && cp <= 0x0ae1),
    isConsonant: (cp) => cp >= 0x0a95 && cp <= 0x0ab9,
    isMark: (cp) =>
      (cp >= 0x0a81 && cp <= 0x0a83) ||
      (cp >= 0x0abe && cp <= 0x0acc) ||
      (cp >= 0x0ae2 && cp <= 0x0ae3),
  },
  or: {
    start: 0x0b00,
    end: 0x0b7f,
    virama: 0x0b4d,
    nukta: 0x0b3c,
    allowFinalVirama: false,
    isVowel: (cp) => (cp >= 0x0b05 && cp <= 0x0b14) || (cp >= 0x0b60 && cp <= 0x0b61),
    isConsonant: (cp) =>
      (cp >= 0x0b15 && cp <= 0x0b39) || (cp >= 0x0b5c && cp <= 0x0b5f) || cp === 0x0b71,
    isMark: (cp) =>
      (cp >= 0x0b01 && cp <= 0x0b03) ||
      (cp >= 0x0b3e && cp <= 0x0b4c) ||
      (cp >= 0x0b55 && cp <= 0x0b57) ||
      (cp >= 0x0b62 && cp <= 0x0b63),
  },
  ta: {
    start: 0x0b80,
    end: 0x0bff,
    virama: 0x0bcd,
    nukta: -1,
    allowFinalVirama: true, // Tamil pulli occurs naturally at word endings.
    isVowel: (cp) => cp >= 0x0b85 && cp <= 0x0b94,
    isConsonant: (cp) => cp >= 0x0b95 && cp <= 0x0bb9,
    isMark: (cp) =>
      (cp >= 0x0b82 && cp <= 0x0b83) || (cp >= 0x0bbe && cp <= 0x0bcc) || cp === 0x0bd7,
  },
  te: {
    start: 0x0c00,
    end: 0x0c7f,
    virama: 0x0c4d,
    nukta: -1,
    allowFinalVirama: false,
    isVowel: (cp) => (cp >= 0x0c05 && cp <= 0x0c14) || (cp >= 0x0c60 && cp <= 0x0c61),
    isConsonant: (cp) => (cp >= 0x0c15 && cp <= 0x0c39) || (cp >= 0x0c58 && cp <= 0x0c5a),
    isMark: (cp) =>
      (cp >= 0x0c00 && cp <= 0x0c04) ||
      (cp >= 0x0c3e && cp <= 0x0c4c) ||
      (cp >= 0x0c55 && cp <= 0x0c56) ||
      (cp >= 0x0c62 && cp <= 0x0c63),
  },
  kn: {
    start: 0x0c80,
    end: 0x0cff,
    virama: 0x0ccd,
    nukta: 0x0cbc,
    allowFinalVirama: false,
    isVowel: (cp) => (cp >= 0x0c85 && cp <= 0x0c94) || (cp >= 0x0ce0 && cp <= 0x0ce1),
    isConsonant: (cp) => (cp >= 0x0c95 && cp <= 0x0cb9) || cp === 0x0cde,
    isMark: (cp) =>
      (cp >= 0x0c80 && cp <= 0x0c83) ||
      (cp >= 0x0cbe && cp <= 0x0ccc) ||
      (cp >= 0x0cd5 && cp <= 0x0cd6) ||
      (cp >= 0x0ce2 && cp <= 0x0ce3),
  },
  ml: {
    start: 0x0d00,
    end: 0x0d7f,
    virama: 0x0d4d,
    nukta: -1,
    allowFinalVirama: true, // Malayalam chandrakkala occurs naturally at word endings.
    isVowel: (cp) => (cp >= 0x0d05 && cp <= 0x0d14) || (cp >= 0x0d60 && cp <= 0x0d61),
    isConsonant: (cp) => (cp >= 0x0d15 && cp <= 0x0d3a) || (cp >= 0x0d7a && cp <= 0x0d7f),
    isMark: (cp) =>
      (cp >= 0x0d00 && cp <= 0x0d03) ||
      (cp >= 0x0d3b && cp <= 0x0d4c) ||
      cp === 0x0d57 ||
      (cp >= 0x0d62 && cp <= 0x0d63),
  },
};
INDIC_SPECS.mr = INDIC_SPECS.hi;

const SOV_CLAUSE_LINKERS = {
  hi: ["और", "लेकिन", "पर", "परंतु", "मगर", "क्योंकि", "इसलिए", "तो", "कि", "या", "अथवा", "फिर", "तब", "जब", "जैसे", "हालाँकि", "जबकि", "ताकि"],
  mr: ["आणि", "पण", "परंतु", "कारण", "म्हणून", "तर", "की", "किंवा", "मग", "तेव्हा", "जेव्हा", "तरीही", "तसेच", "व"],
  ta: ["ஆனால்", "மற்றும்", "எனவே", "ஏனென்றால்", "அதனால்", "அல்லது", "பிறகு", "அப்போது", "என்று", "ஆகவே", "எனினும்"],
  te: ["మరియు", "కానీ", "కాబట్టి", "ఎందుకంటే", "అందుకే", "లేదా", "తర్వాత", "అప్పుడు", "అని", "అయితే", "ఇంకా"],
  kn: ["ಮತ್ತು", "ಆದರೆ", "ಆದ್ದರಿಂದ", "ಏಕೆಂದರೆ", "ಅಥವಾ", "ನಂತರ", "ಆಗ", "ಎಂದು", "ಹಾಗೂ", "ಆದರೂ"],
  ml: ["കൂടാതെ", "പക്ഷേ", "അതുകൊണ്ട്", "കാരണം", "അല്ലെങ്കിൽ", "പിന്നെ", "അപ്പോൾ", "എന്ന്", "എന്നാൽ", "ഒപ്പം", "അതുപോലെ"],
  gu: ["અને", "પણ", "પરંતુ", "કારણકે", "એટલે", "તો", "કે", "અથવા", "પછી", "ત્યારે", "તેથી", "છતાં"],
  bn: ["এবং", "কিন্তু", "তাই", "কারণ", "অথবা", "বা", "তবে", "যে", "তারপর", "তখন", "আর", "যদিও", "সুতরাং"],
  pa: ["ਅਤੇ", "ਪਰ", "ਕਿਉਂਕਿ", "ਇਸਲਈ", "ਤਾਂ", "ਕਿ", "ਜਾਂ", "ਫਿਰ", "ਤਦ", "ਹਾਲਾਂਕਿ"],
  or: ["ଏବଂ", "କିନ୍ତୁ", "ତେଣୁ", "କାରଣ", "ଅଥବା", "କିମ୍ବା", "ତେବେ", "ଯେ", "ତାପରେ", "ତଥାପି"],
  ur: ["اور", "لیکن", "مگر", "کیونکہ", "اسلیے", "تو", "کہ", "یا", "پھر", "تب", "حالانکہ", "تاکہ"],
  en: ["and", "but", "because", "so", "therefore", "however", "although", "though", "while", "whereas", "or", "then", "that", "which"],
};

const ALL_CLAUSE_LINKERS = new Set(Object.values(SOV_CLAUSE_LINKERS).flat());
const FIRST_CHUNK_CONJUNCTIONS = new Set([
  "और", "लेकिन", "कि", "क्योंकि", "तो", "पर", "एवं", "तथा", "इसलिए", "फिर",
  "and", "but", "because", "so", "then", "that",
]);
const LETTER_RE = /\p{L}/u;
const STRIP_PUNCT_RE = /[\p{P}\p{S}]+/gu;
const SENTENCE_END_RE = /[.?!।]+$/;
const CLAUSE_PUNCT_RE = /[,;]+$/;

// Purely linguistic sub-language cues for scripts shared by Marathi & Hindi (U+0900-U+097F).
const MR_EXACT_MARKERS = new Set([
  "आहे", "आहेत", "नाही", "नाहीत", "मध्ये", "साठी", "तुम्ही", "आम्ही",
  "पण", "आणि", "किंवा", "म्हणून", "बरं", "खूप", "मी", "तुला", "मला",
  "त्याला", "तिला", "त्यांना", "कसं", "काय", "कुठे", "केव्हा", "कधी",
  "आता", "तर", "मग", "येते", "येतो", "येतात", "गेला", "गेली", "गेले",
  "गेलो", "केलं", "केला", "केली", "केले", "झालं", "झाला", "झाली", "झाले",
]);
const MR_STEM_PREFIXES = [
  "झाल", "केल", "माझ", "तुझ", "त्याच", "याच", "कराव", "होत", "येत", "गेल", "आमच", "तुमच",
];
const HI_EXACT_MARKERS = new Set([
  "है", "हैं", "हूँ", "हूं", "नहीं", "में", "के", "की", "का", "लिए",
  "रहा", "रही", "रहे", "गया", "गई", "गए", "था", "थी", "थे",
  "और", "लेकिन", "क्योंकि", "बहुत", "मैं", "तुम", "हम",
  "मेरा", "मेरी", "मेरे", "करता", "करते", "करती",
  "क्या", "कहाँ", "कहां", "कैसे", "कब", "आप", "हमें", "तुम्हें",
  "यह", "वह", "ये", "वे", "हुआ", "हुई", "हुए", "किया",
]);
const HI_NUKTA_RE = /[\u0958-\u095f]|[कखगजडढफ]\u093c/g;
const MR_CHAR_RE = /[\u0931\u0933]/g; // ऱ, ळ

function normalizeLangCode(raw) {
  return String(raw || "").split(/[-_]/)[0].toLowerCase();
}

function inRanges(cp, ranges) {
  for (const [lo, hi] of ranges) {
    if (cp >= lo && cp <= hi) return true;
  }
  return false;
}

function isArabicBaseLetter(cp) {
  if (cp >= 0x064b && cp <= 0x065f) return false; // Harakat / combining marks
  if (cp === 0x0670 || cp === 0x0640) return false; // Superscript alef / tatweel
  return (cp >= 0x0620 && cp <= 0x064a) || (cp >= 0x066e && cp <= 0x06d5);
}

function normalizeToken(tok) {
  return String(tok || "")
    .replace(STRIP_PUNCT_RE, "")
    .trim()
    .toLowerCase();
}

function clamp(val, lo, hi) {
  return Math.max(lo, Math.min(hi, val));
}

export function scoreLidProbabilities(probs, lidLangs, supportedCodes, getPackForLang) {
  const empty = {
    lang: null,
    probability: 0,
    secondLang: null,
    secondProb: 0,
    ratio: 0,
    topPack: null,
    topPackProb: 0,
    topPackSampleLang: null,
    topPackSampleProb: 0,
    topPackSecondLang: null,
    topPackSecondProb: 0,
    top2SamePack: false,
    packTop: {},
  };
  if (!probs || !lidLangs || !supportedCodes || typeof getPackForLang !== "function") {
    return empty;
  }

  const supported =
    supportedCodes instanceof Set
      ? supportedCodes
      : new Set(Array.from(supportedCodes, normalizeLangCode));

  const langProbs = new Map();
  const limit = Math.min(probs.length, lidLangs.length);
  for (let i = 0; i < limit; i += 1) {
    const code = normalizeLangCode(lidLangs[i]);
    if (!supported.has(code)) continue;
    const raw = Number(probs[i]);
    const p = Number.isFinite(raw) && raw > 0 ? raw : 0;
    langProbs.set(code, (langProbs.get(code) || 0) + p);
  }

  if (langProbs.size === 0) return empty;

  let bestLang = null;
  let bestProb = -1;
  let secondLang = null;
  let secondProb = 0;
  const packSums = new Map();
  const packTop2 = new Map(); // pack -> { first: { lang, prob }, second: { lang, prob } | null }

  for (const [code, p] of langProbs.entries()) {
    if (p > bestProb) {
      if (bestLang !== null && bestProb >= secondProb) {
        secondLang = bestLang;
        secondProb = bestProb;
      }
      bestProb = p;
      bestLang = code;
    } else if (p > secondProb) {
      secondProb = p;
      secondLang = code;
    }

    const pack = getPackForLang(code);
    if (!pack) continue;
    packSums.set(pack, (packSums.get(pack) || 0) + p);
    const entry = packTop2.get(pack);
    if (!entry) {
      packTop2.set(pack, { first: { lang: code, prob: p }, second: null });
    } else if (p > entry.first.prob) {
      entry.second = entry.first;
      entry.first = { lang: code, prob: p };
    } else if (!entry.second || p > entry.second.prob) {
      entry.second = { lang: code, prob: p };
    }
  }

  let topPack = null;
  let topPackProb = 0;
  const packTop = {};
  for (const [pack, sum] of packSums.entries()) {
    const pEntry = packTop2.get(pack);
    packTop[pack] = {
      packProb: sum,
      lang: pEntry?.first?.lang || null,
      prob: pEntry?.first?.prob || 0,
      secondLang: pEntry?.second?.lang || null,
      secondProb: pEntry?.second?.prob || 0,
    };
    if (sum > topPackProb) {
      topPackProb = sum;
      topPack = pack;
    }
  }

  const topEntry = topPack ? packTop2.get(topPack) : null;
  const topPackSampleLang = topEntry?.first?.lang || null;
  const topPackSampleProb = topEntry?.first?.prob || 0;
  const topPackSecondLang = topEntry?.second?.lang || null;
  const topPackSecondProb = topEntry?.second?.prob || 0;

  const finalBest = Math.max(0, bestProb);
  const ratio = finalBest / Math.max(1e-6, secondProb);
  const p1 = bestLang ? getPackForLang(bestLang) : null;
  const p2 = secondLang ? getPackForLang(secondLang) : null;
  const top2SamePack = Boolean(bestLang && secondLang && p1 && p1 === p2);

  return {
    lang: bestLang,
    probability: finalBest,
    secondLang,
    secondProb,
    ratio,
    topPack,
    topPackProb,
    topPackSampleLang,
    topPackSampleProb,
    topPackSecondLang,
    topPackSecondProb,
    top2SamePack,
    packTop,
  };
}

export function isLidConfident(res) {
  if (!res || !res.lang) return false;
  if (
    res.speechSec >= 1.8 &&
    res.probability >= 0.72 &&
    res.ratio >= 1.8 &&
    res.topRawLang === res.lang
  ) {
    return true;
  }
  if (res.speechSec >= 3.0 && res.probability >= 0.55 && res.topRawLang === res.lang) {
    return true;
  }
  if (res.speechSec >= 4.5 && res.probability >= 0.3) {
    return true;
  }
  return false;
}

export function choosePackPrefetch(res, supportedSet) {
  if (
    res &&
    res.speechSec >= 1.0 &&
    res.topPackProb >= 0.78 &&
    res.topPackSampleLang &&
    supportedSet &&
    supportedSet.has(res.topRawLang)
  ) {
    return res.topPackSampleLang;
  }
  return null;
}

export function applyPackAnchor(
  res,
  anchorState,
  { anchorThreshold = 0.78, overrideThreshold = 0.65, minAnchorSpeechSec = 1.2 } = {}
) {
  const prev = anchorState || {
    anchoredPack: null,
    bestPackProb: 0,
    bestLang: null,
    bestProb: 0,
  };
  const nextState = { ...prev };
  if (!res) {
    return { nextState, effectiveRes: res, holdAnchor: false };
  }

  if (res.speechSec >= minAnchorSpeechSec && res.topPack) {
    const canAnchorNew =
      !nextState.anchoredPack ||
      (res.topPack === nextState.anchoredPack && res.topPackProb >= nextState.bestPackProb) ||
      (res.topPack !== nextState.anchoredPack && res.topPackProb >= overrideThreshold && res.topPackProb > nextState.bestPackProb);

    if (res.topPackProb >= anchorThreshold && canAnchorNew) {
      nextState.anchoredPack = res.topPack;
      nextState.bestPackProb = res.topPackProb;
      nextState.bestLang = res.topPackSampleLang || res.lang;
      nextState.bestProb = res.topPackSampleProb || res.probability;
    } else if (res.topPack === nextState.anchoredPack && res.topPackProb >= nextState.bestPackProb) {
      nextState.bestPackProb = res.topPackProb;
      if (res.topPackSampleLang) {
        nextState.bestLang = res.topPackSampleLang;
        nextState.bestProb = res.topPackSampleProb || res.probability;
      }
    }
  }

  // Hold anchored pack unless a competing pack achieves strong acoustic mass.
  if (
    nextState.anchoredPack &&
    res.topPack &&
    res.topPack !== nextState.anchoredPack &&
    res.topPackProb < overrideThreshold
  ) {
    const anchoredInfo = res.packTop?.[nextState.anchoredPack];
    const lang = anchoredInfo?.lang || nextState.bestLang;
    if (!lang) {
      return { nextState, effectiveRes: res, holdAnchor: false };
    }
    const prob = anchoredInfo?.lang ? anchoredInfo.prob : nextState.bestProb;
    const secondLang = anchoredInfo?.secondLang || null;
    const secondProb = anchoredInfo?.secondProb || 0;
    const packProb = anchoredInfo?.packProb ?? nextState.bestPackProb;
    const effectiveRes = {
      ...res,
      lang,
      probability: prob,
      secondLang,
      secondProb,
      ratio: prob / Math.max(1e-6, secondProb),
      topPack: nextState.anchoredPack,
      topPackProb: Math.max(packProb, nextState.bestPackProb),
      topPackSampleLang: lang,
      topPackSampleProb: prob,
      topPackSecondLang: secondLang,
      topPackSecondProb: secondProb,
      top2SamePack: Boolean(lang && secondLang),
    };
    return { nextState, effectiveRes, holdAnchor: true };
  }

  return { nextState, effectiveRes: res, holdAnchor: false };
}

export function choosePmAovPair(res, { allowConfident = false } = {}) {
  if (!res || res.speechSec < 2.0) return null;
  if (!allowConfident && isLidConfident(res)) return null;

  if (
    res.top2SamePack &&
    res.lang &&
    res.secondLang &&
    res.probability >= 0.25 &&
    res.secondProb >= 0.08
  ) {
    return {
      langA: res.lang,
      probA: res.probability,
      langB: res.secondLang,
      probB: res.secondProb,
    };
  }

  // Fallback: top-2 supported languages inside topPack when pack mass is strong.
  if (
    res.topPackProb >= 0.72 &&
    res.topPackSampleLang &&
    res.topPackSecondLang &&
    res.topPackSampleLang !== res.topPackSecondLang &&
    res.topPackSecondProb >= 0.08
  ) {
    const probA =
      typeof res.topPackSampleProb === "number" && res.topPackSampleProb > 0
        ? res.topPackSampleProb
        : res.lang === res.topPackSampleLang
          ? res.probability
          : 0;
    if (probA >= 0.25) {
      return {
        langA: res.topPackSampleLang,
        probA,
        langB: res.topPackSecondLang,
        probB: res.topPackSecondProb,
      };
    }
  }
  return null;
}

export function scoreDevanagariCue(text, langCode) {
  const code = normalizeLangCode(langCode);
  if (code !== "mr" && code !== "hi") return 0;
  const cleaned = String(text || "").trim();
  if (!cleaned) return 0;

  let mrEvidence = 0;
  let hiEvidence = 0;

  const mrChars = cleaned.match(MR_CHAR_RE);
  if (mrChars) mrEvidence += Math.min(2.4, mrChars.length * 0.8);

  const hiNuktas = cleaned.match(HI_NUKTA_RE);
  if (hiNuktas) hiEvidence += Math.min(2.0, hiNuktas.length * 0.65);

  const rawTokens = cleaned.split(/\s+/).map(normalizeToken).filter(Boolean);
  const uniqueTokens = new Set(rawTokens);
  for (const tok of uniqueTokens) {
    if (MR_EXACT_MARKERS.has(tok)) {
      mrEvidence += 1.0;
    } else if (MR_STEM_PREFIXES.some((prefix) => tok.length >= prefix.length && tok.startsWith(prefix))) {
      mrEvidence += 0.65;
    }
    if (HI_EXACT_MARKERS.has(tok)) {
      hiEvidence += 1.0;
    }
  }

  const diff = mrEvidence - hiEvidence;
  if (diff === 0) return 0;
  // Scale down Devanagari cue on heavily stuttered text so repetition cannot mask stutter penalties.
  const uniqueRatio = rawTokens.length >= 4 ? uniqueTokens.size / rawTokens.length : 1.0;
  const antiStutterScale = uniqueRatio < 0.5 ? uniqueRatio * 2.0 : 1.0;
  const mrCue = clamp(diff * 0.3 * antiStutterScale, -0.85, 0.85);
  return code === "mr" ? mrCue : -mrCue;
}

function countIndicAksharas(text, spec) {
  const cps = Array.from(text, (ch) => ch.codePointAt(0));
  let count = 0;
  let i = 0;
  while (i < cps.length) {
    const cp = cps[i];
    if (spec.isVowel(cp)) {
      count += 1;
      i += 1;
      while (i < cps.length && spec.isMark(cps[i])) i += 1;
      continue;
    }
    if (spec.isConsonant(cp)) {
      count += 1;
      i += 1;
      if (i < cps.length && cps[i] === spec.nukta) i += 1;
      while (i + 1 < cps.length && cps[i] === spec.virama && spec.isConsonant(cps[i + 1])) {
        i += 2;
        if (i < cps.length && cps[i] === spec.nukta) i += 1;
      }
      if (i < cps.length && cps[i] === spec.virama) i += 1;
      while (i < cps.length && (spec.isMark(cps[i]) || cps[i] === spec.nukta)) i += 1;
      continue;
    }
    i += 1;
  }
  return count;
}

export function countAksharas(text, langCode) {
  const cleaned = String(text || "").trim();
  if (!cleaned) return 0;
  const code = normalizeLangCode(langCode);

  if (INDIC_SPECS[code]) {
    return countIndicAksharas(cleaned, INDIC_SPECS[code]);
  }
  if (code === "ur") {
    let count = 0;
    for (const ch of cleaned) {
      if (isArabicBaseLetter(ch.codePointAt(0))) count += 1;
    }
    return count;
  }
  // English / Latin vowel-nuclei syllable approximation.
  const words = cleaned.toLowerCase().split(/\s+/).filter(Boolean);
  let syllables = 0;
  for (const w of words) {
    const alpha = w.replace(/[^a-z]/g, "");
    if (!alpha) continue;
    const matches = alpha.match(/[aeiouy]+/g);
    let count = matches ? matches.length : 1;
    if (alpha.length > 3 && alpha.endsWith("e") && !alpha.endsWith("le") && count > 1) {
      count -= 1;
    }
    syllables += Math.max(1, count);
  }
  return syllables;
}

function measureScriptPurity(text, code) {
  const ranges = SCRIPT_RANGES[code];
  if (!ranges) return 0;
  let totalLetters = 0;
  let scriptLetters = 0;
  for (const ch of text) {
    if (!LETTER_RE.test(ch)) continue;
    totalLetters += 1;
    if (inRanges(ch.codePointAt(0), ranges)) {
      scriptLetters += 1;
    }
  }
  if (totalLetters === 0) return -1; // Signal no letters at all.
  return scriptLetters / totalLetters;
}

function scoreIndicWellFormedness(tokens, spec, aksharas) {
  let orphanMarks = 0;
  let badVirama = 0;
  let finalViramas = 0;

  for (const tok of tokens) {
    const cps = Array.from(tok, (ch) => ch.codePointAt(0));
    let sawConsonant = false;
    let sawBase = false;
    for (let i = 0; i < cps.length; i += 1) {
      const cp = cps[i];
      if (spec.isConsonant(cp)) {
        sawConsonant = true;
        sawBase = true;
        continue;
      }
      if (spec.isVowel(cp)) {
        sawConsonant = false;
        sawBase = true;
        continue;
      }
      if (cp === spec.virama) {
        const next = i + 1 < cps.length ? cps[i + 1] : -1;
        if (!sawConsonant) {
          orphanMarks += 1;
        } else if (next === spec.virama || (next !== -1 && spec.isMark(next))) {
          badVirama += 1;
        } else if (next === 0x200d || next === 0x200c) {
          // Valid atomic chillu / explicit non-joiner coda (e.g., Malayalam <C + ് + ZWJ>).
        } else if (next === -1 || !spec.isConsonant(next)) {
          finalViramas += 1;
        }
        sawConsonant = false;
        continue;
      }
      if (cp === 0x200d || cp === 0x200c) {
        continue;
      }
      if (spec.isMark(cp) || cp === spec.nukta) {
        if (!sawBase) orphanMarks += 1;
        continue;
      }
      if (cp >= spec.start && cp <= spec.end) continue;
      sawConsonant = false;
      sawBase = false;
    }
  }

  let penalty = orphanMarks * 0.3 + badVirama * 0.35;
  if (spec.allowFinalVirama) {
    const ratio = finalViramas / Math.max(1, aksharas);
    if (ratio > 0.55) penalty += (ratio - 0.55) * 1.2;
  } else {
    penalty += finalViramas * 0.22;
  }
  return clamp(0.35 - penalty, -1.2, 0.35);
}

function scoreAksharaRate(aksharas, speechSec) {
  const denom = Math.max(0.25, Number(speechSec) || 0.25);
  const rate = aksharas / denom;
  if (rate <= 0) return -0.7;
  if (rate < 1.0) return clamp(-0.7 + rate * 0.5, -0.7, -0.2);
  if (rate > 12.0) return clamp(0.1 - (rate - 12.0) * 0.12, -0.7, 0.1);
  // Smooth peak around 4.5 aksharas/sec.
  const dist = Math.abs(rate - 4.5) / 4.5;
  return clamp(0.65 - dist * 0.45, -0.1, 0.65);
}

function scoreAntiStutter(tokens) {
  if (tokens.length === 0) return -0.5;
  const norm = tokens.map(normalizeToken).filter(Boolean);
  if (norm.length === 0) return -0.5;

  let penalty = 0;
  let adjRepeats = 0;
  for (let i = 1; i < norm.length; i += 1) {
    if (norm[i] === norm[i - 1]) adjRepeats += 1;
  }
  penalty += adjRepeats * 0.35;

  if (norm.length >= 4) {
    const uniqueRatio = new Set(norm).size / norm.length;
    if (uniqueRatio < 0.6) {
      penalty += (0.6 - uniqueRatio) * 1.4;
    }
  }
  if (norm.length >= 3) {
    const singleChars = norm.filter((w) => Array.from(w).length === 1).length;
    if (singleChars / norm.length > 0.5) {
      penalty += 0.5;
    }
  }
  return -clamp(penalty, 0, 1.3);
}

export function scoreAksharaCoherence(text, speechSec, langCode) {
  const cleaned = String(text || "").trim();
  if (!cleaned) return -1.8;

  const code = normalizeLangCode(langCode);
  const purity = measureScriptPurity(cleaned, code);
  if (purity < 0) return -1.8;

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const aksharas = countAksharas(cleaned, code);

  const purityScore = (purity - 0.5) * 2.0; // [-1.0, +1.0]
  const rateScore = scoreAksharaRate(aksharas, speechSec); // [-0.7, +0.65]
  const wellFormedScore = INDIC_SPECS[code]
    ? scoreIndicWellFormedness(tokens, INDIC_SPECS[code], aksharas)
    : 0.25;
  const stutterScore = scoreAntiStutter(tokens);
  const devCue = code === "mr" || code === "hi" ? scoreDevanagariCue(cleaned, code) : 0;

  return clamp(purityScore + rateScore + wellFormedScore + stutterScore + devCue, -2.0, 2.0);
}

export function fuseDualHypothesisLid(candA, candB, speechSec, beta = 0.85) {
  const coherenceA = scoreAksharaCoherence(candA.text, speechSec, candA.lang);
  const coherenceB = scoreAksharaCoherence(candB.text, speechSec, candB.lang);
  const scoreA = Math.log(Math.max(candA.prob, 1e-4)) + beta * coherenceA;
  const scoreB = Math.log(Math.max(candB.prob, 1e-4)) + beta * coherenceB;
  const winner = scoreA >= scoreB ? candA : candB;
  return { winner, scoreA, scoreB, coherenceA, coherenceB };
}

function isClauseLinker(word, langCode) {
  const norm = normalizeToken(word);
  if (!norm) return false;
  const langList = SOV_CLAUSE_LINKERS[normalizeLangCode(langCode)];
  if (langList && langList.includes(norm)) return true;
  return ALL_CLAUSE_LINKERS.has(norm);
}

export function extractStableSovClause(prevOpenWords, currOpenWords, srcLang) {
  if (!Array.isArray(prevOpenWords) || !Array.isArray(currOpenWords)) return null;
  const maxLen = Math.min(prevOpenWords.length, currOpenWords.length);
  let lcp = 0;
  while (lcp < maxLen) {
    const a = normalizeToken(prevOpenWords[lcp]);
    const b = normalizeToken(currOpenWords[lcp]);
    if (!a || !b || a !== b) break;
    lcp += 1;
  }
  if (lcp < 4) return null;

  const lcpWords = currOpenWords.slice(0, lcp).map((w) => String(w || "").trim()).filter(Boolean);
  if (lcpWords.length < 4) return null;

  for (let i = lcpWords.length - 1; i >= 2; i -= 1) {
    const word = lcpWords[i];
    if (i >= 3 && (SENTENCE_END_RE.test(word) || CLAUSE_PUNCT_RE.test(word))) {
      const clauseWords = lcpWords.slice(0, i + 1);
      return { clauseText: clauseWords.join(" "), wordCount: clauseWords.length };
    }
    if (isClauseLinker(word, srcLang)) {
      const clauseWords = lcpWords.slice(0, i);
      if (clauseWords.length >= 3) {
        return { clauseText: clauseWords.join(" "), wordCount: clauseWords.length };
      }
    }
  }

  // Pure LocalAgreement-2 fallback when streaming ASR omits punctuation/linkers.
  if (currOpenWords.length >= lcp + 1) {
    const take = Math.min(lcpWords.length, 6);
    const prefixWords = lcpWords.slice(0, take);
    return { clauseText: prefixWords.join(" "), wordCount: prefixWords.length };
  }
  return null;
}

export function matchSpeculativePrefix(commitText, cachedPrefixText) {
  const commitStr = String(commitText || "").trim();
  const prefixStr = String(cachedPrefixText || "").trim();
  if (!commitStr || !prefixStr) {
    return { matched: false, remainderText: commitStr };
  }

  const commitOrigWords = commitStr.split(/\s+/).filter(Boolean);
  const commitNormWords = commitOrigWords.map(normalizeToken);
  const prefixNormWords = prefixStr.split(/\s+/).map(normalizeToken).filter(Boolean);
  if (prefixNormWords.length === 0 || commitNormWords.length < prefixNormWords.length) {
    return { matched: false, remainderText: commitStr };
  }

  const k = prefixNormWords.length;
  let matches = 0;
  for (let i = 0; i < k; i += 1) {
    if (commitNormWords[i] === prefixNormWords[i]) matches += 1;
  }

  const exactNorm = matches === k;
  const fuzzyOk = k >= 4 && matches / k >= 0.9;
  if (!exactNorm && !fuzzyOk) {
    return { matched: false, remainderText: commitStr };
  }

  const remainderText = commitOrigWords
    .slice(k)
    .join(" ")
    .replace(/^[,;:\-—]+\s*/, "")
    .trim();
  return { matched: true, remainderText };
}

function splitFirstChunkForLowTtfa(text, maxFirst = 30, minHalf = 14) {
  const cleaned = String(text || "").trim();
  if (cleaned.length <= maxFirst) return [cleaned];

  // 1) Prefer clause punctuation followed by whitespace (never splits 10:30 or 3.14).
  const punctParts = cleaned.split(/(?<=[,;:\—])\s+/).map((s) => s.trim()).filter(Boolean);
  if (punctParts.length >= 2) {
    let bestSplit = -1;
    let bestScore = Infinity;
    let leftLen = 0;
    for (let i = 0; i < punctParts.length - 1; i += 1) {
      leftLen += (i > 0 ? 1 : 0) + punctParts[i].length;
      const rightLen = cleaned.length - leftLen - 1;
      if (leftLen >= minHalf && rightLen >= minHalf) {
        const dist = Math.abs(leftLen - maxFirst);
        if (dist < bestScore) {
          bestScore = dist;
          bestSplit = i;
        }
      }
    }
    if (bestSplit >= 0) {
      const first = punctParts.slice(0, bestSplit + 1).join(" ");
      const rest = punctParts.slice(bestSplit + 1).join(" ");
      return [first, rest];
    }
  }

  // 2) Fallback to Hindi/English clause conjunctions (cut BEFORE the conjunction).
  const words = cleaned.split(/\s+/).filter(Boolean);
  let bestIdx = -1;
  let bestDist = Infinity;
  let charPos = 0;
  for (let i = 0; i < words.length; i += 1) {
    if (i > 0 && FIRST_CHUNK_CONJUNCTIONS.has(normalizeToken(words[i]))) {
      const leftLen = charPos - 1;
      const rightLen = cleaned.length - charPos;
      if (leftLen >= minHalf && rightLen >= minHalf) {
        const dist = Math.abs(leftLen - maxFirst);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }
    }
    charPos += words[i].length + 1;
  }
  if (bestIdx > 0) {
    return [words.slice(0, bestIdx).join(" "), words.slice(bestIdx).join(" ")];
  }
  return [cleaned];
}

export function splitTtsChunks(text, maxChars = 76) {
  const cleaned = String(text || "").trim();
  if (!cleaned) return [];
  const limit = Math.max(16, Number(maxChars) || 76);
  const firstPackLimit = Math.min(limit, 36);

  const sentences = cleaned
    .split(/(?<=[.?!।])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const fragments = [];
  for (let i = 0; i < sentences.length; i += 1) {
    const sentence = sentences[i];
    if (sentence.length <= limit) {
      fragments.push(sentence);
      continue;
    }
    const subParts = sentence
      .split(/(?<=[,;:\-—])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    fragments.push(...subParts);
  }

  const packed = [];
  let current = "";
  for (const frag of fragments) {
    if (!current) {
      current = frag;
      continue;
    }
    const activeLimit = packed.length === 0 ? firstPackLimit : limit;
    if (current.length + 1 + frag.length <= activeLimit) {
      current = `${current} ${frag}`;
    } else {
      packed.push(current);
      current = frag;
    }
  }
  if (current) packed.push(current);

  // Aggressive first-chunk split for instant TTFA even on speculative misses.
  if (packed.length > 0 && (packed[0].length > 30 && (packed.length > 1 || packed[0].length >= 36))) {
    const split0 = splitFirstChunkForLowTtfa(packed[0], 30, 14);
    if (split0.length === 2) {
      const rest = packed.slice(1);
      const repackedTail = [];
      let tailCur = split0[1];
      for (const r of rest) {
        if (tailCur.length + 1 + r.length <= limit) {
          tailCur = `${tailCur} ${r}`;
        } else {
          repackedTail.push(tailCur);
          tailCur = r;
        }
      }
      if (tailCur) repackedTail.push(tailCur);
      return [split0[0], ...repackedTail];
    }
  }
  return packed;
}
