/**
 * Hindi number, currency, time, percentage, and loanword normalization for MMS-TTS-hin.
 * Exact JS port of src/hindi_haru/realtime/hindi_normalizer.py.
 */

export const HINDI_0_TO_99 = [
  "शून्य", "एक", "दो", "तीन", "चार", "पाँच", "छह", "सात", "आठ", "नौ",
  "दस", "ग्यारह", "बारह", "तेरह", "चौदह", "पंद्रह", "सोलह", "सत्रह", "अठारह", "उन्नीस",
  "बीस", "इक्कीस", "बाईस", "तेईस", "चौबीस", "पच्चीस", "छब्बीस", "सत्ताईस", "अट्ठाईस", "उनतीस",
  "तीस", "इकतीस", "बत्तीस", "तैंतीस", "चौंतीस", "पैंतीस", "छत्तीस", "सैंतीस", "अड़तीस", "उनतालीस",
  "चालीस", "इकतालीस", "बयालीस", "तैंतालीस", "चौवालीस", "पैंतालीस", "छियालीस", "सैंतालीस", "अड़तालीस", "उनचास",
  "पचास", "इक्यावन", "बावन", "तिरपन", "चौवन", "पचपन", "छप्पन", "सत्तावन", "अट्ठावन", "उनसठ",
  "साठ", "इकसठ", "बासठ", "तिरसठ", "चौंसठ", "पैंसठ", "छियासठ", "सड़सठ", "अड़सठ", "उनहत्तर",
  "सत्तर", "इकहत्तर", "बहत्तर", "तिहत्तर", "चौहत्तर", "पचहत्तर", "छिहत्तर", "सतहत्तर", "अठहत्तर", "उनासी",
  "अस्सी", "इक्यासी", "बयासी", "तिरासी", "चौरासी", "पचासी", "छियासी", "सत्तासी", "अठासी", "नवासी",
  "नब्बे", "इक्यानवे", "बानवे", "तिरानवे", "चौरानवे", "पचानवे", "छियानवे", "सत्तानवे", "अट्ठानवे", "निन्यानवे",
];

const DEVANAGARI_DIGITS_RE = /[०-९]/g;
const CURRENCY_RE = /(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi;
const TIME_RE = /\b(\d{1,2}):(\d{2})\b(?:\s*(AM|PM|am|pm)\b)?(?:\s*बजे)?/g;
const PERCENT_RE = /([0-9][0-9,]*(?:\.[0-9]+)?)\s*%/g;
const RANGE_RE = /\b(\d+)\s*[-–]\s*(\d+)\b/g;
const PHONE_OR_LEADING_ZERO_RE = /\b(?:0\d+|\d{7,})\b/g;
const DECIMAL_RE = /\b([0-9][0-9,]*)\.([0-9]+)\b/g;
const INT_RE = /\b[0-9][0-9,]*\b/g;
const WHITESPACE_RE = /\s+/g;

const LOANWORD_MAP = [
  ["station", "स्टेशन"],
  ["hospital", "हॉस्पिटल"],
  ["doctor", "डॉक्टर"],
  ["ticket", "टिकट"],
  ["train", "ट्रेन"],
  ["bus", "बस"],
  ["phone", "फोन"],
  ["number", "नंबर"],
  ["office", "ऑफिस"],
  ["school", "स्कूल"],
  ["hotel", "होटल"],
  ["market", "मार्केट"],
  ["airport", "एयरपोर्ट"],
  ["police", "पुलिस"],
  ["bank", "बैंक"],
  ["time", "टाइम"],
  ["minutes", "मिनट"],
  ["minute", "मिनट"],
  ["min", "मिनट"],
  ["km", "किलोमीटर"],
  ["kg", "किलोग्राम"],
  ["ok", "ओके"],
  ["hello", "हेलो"],
  ["please", "प्लीज़"],
  ["sorry", "सॉरी"],
  ["thanks", "थैंक्स"],
  ["am", "ए एम"],
  ["pm", "पी एम"],
];

const LOANWORD_PATTERNS = LOANWORD_MAP.map(([src, tgt]) => [
  new RegExp(`\\b${src}\\b`, "gi"),
  tgt,
]);

function digitsToHindiWords(digits) {
  const words = [];
  for (const ch of digits) {
    if (ch >= "0" && ch <= "9") {
      words.push(HINDI_0_TO_99[ch.charCodeAt(0) - 48]);
    }
  }
  return words.join(" ");
}

export function numberToHindiWords(rawN) {
  let n = Math.trunc(Number(rawN));
  if (!Number.isFinite(n)) {
    return "";
  }
  if (n < 0) {
    return `माइनस ${numberToHindiWords(-n)}`;
  }
  if (n < 100) {
    return HINDI_0_TO_99[n];
  }

  const parts = [];
  if (n >= 10_000_000) {
    const crore = Math.floor(n / 10_000_000);
    parts.push(`${numberToHindiWords(crore)} करोड़`);
    n %= 10_000_000;
  }
  if (n >= 100_000) {
    const lakh = Math.floor(n / 100_000);
    parts.push(`${HINDI_0_TO_99[lakh]} लाख`);
    n %= 100_000;
  }
  if (n >= 1_000) {
    const thousand = Math.floor(n / 1_000);
    parts.push(`${HINDI_0_TO_99[thousand]} हज़ार`);
    n %= 1_000;
  }
  if (n >= 100) {
    const hundred = Math.floor(n / 100);
    parts.push(`${HINDI_0_TO_99[hundred]} सौ`);
    n %= 100;
  }
  if (n > 0) {
    parts.push(HINDI_0_TO_99[n]);
  }
  return parts.join(" ");
}

function numericStrToHindi(raw) {
  const cleaned = raw.replaceAll(",", "");
  if (cleaned.includes(".")) {
    const [wholeS, fracS] = cleaned.split(".", 2);
    const wholeVal = wholeS ? Number.parseInt(wholeS, 10) : 0;
    return `${numberToHindiWords(wholeVal)} दशमलव ${digitsToHindiWords(fracS)}`;
  }
  return numberToHindiWords(Number.parseInt(cleaned, 10));
}

export function normalizeHindiForTts(text) {
  if (!text) {
    return "";
  }
  let out = String(text).replace(DEVANAGARI_DIGITS_RE, (ch) =>
    String(ch.charCodeAt(0) - 0x0966)
  );

  // 1. Currency (e.g. ₹250, Rs. 1,25,000)
  out = out.replace(CURRENCY_RE, (_, amount) => ` ${numericStrToHindi(amount)} रुपये `);

  // 2. Time (e.g. 10:30 AM, 9:00 PM, 10:30 बजे)
  out = out.replace(TIME_RE, (_, hourStr, minStr, meridiemRaw) => {
    const hour = Number.parseInt(hourStr, 10);
    const minute = Number.parseInt(minStr, 10);
    const meridiem = (meridiemRaw || "").toLowerCase();
    let suffix = "";
    if (meridiem === "am") {
      suffix = " सुबह";
    } else if (meridiem === "pm") {
      suffix = " शाम";
    }
    if (minute === 0) {
      return ` ${numberToHindiWords(hour)} बजे${suffix} `;
    }
    return ` ${numberToHindiWords(hour)} बजकर ${numberToHindiWords(minute)} मिनट${suffix} `;
  });

  // 3. Percentages (e.g. 95%, 12.5%)
  out = out.replace(PERCENT_RE, (_, val) => ` ${numericStrToHindi(val)} प्रतिशत `);

  // 4. Ranges (e.g. 10-20)
  out = out.replace(
    RANGE_RE,
    (_, a, b) => ` ${numberToHindiWords(Number.parseInt(a, 10))} से ${numberToHindiWords(Number.parseInt(b, 10))} `
  );

  // 5. Phone / ID / leading-zero codes
  out = out.replace(PHONE_OR_LEADING_ZERO_RE, (num) => ` ${digitsToHindiWords(num)} `);

  // 6. Decimals (e.g. 3.14)
  out = out.replace(
    DECIMAL_RE,
    (_, whole, frac) =>
      ` ${numberToHindiWords(Number.parseInt(whole.replaceAll(",", ""), 10))} दशमलव ${digitsToHindiWords(frac)} `
  );

  // 7. Remaining integers
  out = out.replace(
    INT_RE,
    (num) => ` ${numberToHindiWords(Number.parseInt(num.replaceAll(",", ""), 10))} `
  );

  // 8. Common English loanwords & abbreviations
  for (const [pattern, replacement] of LOANWORD_PATTERNS) {
    out = out.replace(pattern, replacement);
  }

  return out.replace(WHITESPACE_RE, " ").trim();
}
