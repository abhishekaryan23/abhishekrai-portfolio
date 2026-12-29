/**
 * Indic script transliterator into Devanagari unified space for IndicTrans2 ONNX.
 */

const SCRIPT_RANGES = {
  pa: 0x0a00,
  gu: 0x0a80,
  or: 0x0b00,
  ta: 0x0b80,
  te: 0x0c00,
  kn: 0x0c80,
  ml: 0x0d00,
  si: 0x0d80,
  hi: 0x0900,
  mr: 0x0900,
  kK: 0x0900,
  sa: 0x0900,
  ne: 0x0900,
  sd: 0x0900,
  bn: 0x0980,
  as: 0x0980,
};

const FLORES_TO_ISO = {
  asm_Beng: "as",
  ben_Beng: "bn",
  brx_Deva: "hi",
  doi_Deva: "hi",
  guj_Gujr: "gu",
  hin_Deva: "hi",
  kan_Knda: "kn",
  kas_Arab: "ur",
  kok_Deva: "hi",
  gom_Deva: "kK",
  mai_Deva: "hi",
  mal_Mlym: "ml",
  mar_Deva: "hi",
  mni_Beng: "bn",
  npi_Deva: "hi",
  ory_Orya: "or",
  pan_Guru: "pa",
  san_Deva: "hi",
  sat_Olck: "or",
  snd_Arab: "ur",
  tam_Taml: "ta",
  tel_Telu: "te",
  urd_Arab: "ur",
};

function correctTamilMapping(offset) {
  let out = offset;
  if (out >= 0x15 && out <= 0x28 && out !== 0x1c) {
    const rem = (out - 0x15) % 5;
    if (rem !== 0 && rem !== 4) {
      const substChar = Math.floor((out - 0x15) / 5);
      out = 0x15 + 5 * substChar;
    }
  }
  if (out === 0x2b || out === 0x2c || out === 0x2d) {
    out = 0x2a;
  }
  if (out === 0x36) {
    out = 0x37;
  }
  return out;
}

export function transliterate(text, srcFlores, tgtFlores) {
  const srcIso = FLORES_TO_ISO[srcFlores];
  const tgtIso = FLORES_TO_ISO[tgtFlores];
  if (!srcIso || !tgtIso || srcIso === tgtIso) {
    return text;
  }
  const srcStart = SCRIPT_RANGES[srcIso];
  const tgtStart = SCRIPT_RANGES[tgtIso];
  if (srcStart === undefined || tgtStart === undefined) {
    return text;
  }

  const chars = [];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const code = ch.charCodeAt(0);
    let offset = code - srcStart;
    if (offset >= 0 && offset <= 0x6f && ch !== "\u0964" && ch !== "\u0965") {
      if (tgtIso === "ta") {
        offset = correctTamilMapping(offset);
      }
      chars.push(String.fromCharCode(tgtStart + offset));
    } else {
      chars.push(ch);
    }
  }
  return chars.join("");
}
