/**
 * Dedicated Web Worker running TinyASR WASM + Silero VAD + TinyLID completely in-browser.
 * Single-threaded SIMD128 build requires zero COOP/COEP headers (works on GitHub/Cloudflare Pages).
 */

import {
  SUPPORTED_LID_CODES,
  TINYASR_MODELS_BASE,
  TINYASR_WASM_CANDIDATES,
  getTzfPackForLang,
} from "./languages.js";
import { fetchCachedArrayBuffer, gunzipIfNeeded } from "./model_cache.js";

const BEAM_WIDTH = 1; // greedy full-context pass (fast in WASM)
const LID_MIN_SAMPLES = 16000; // ~1.0s @ 16 kHz

const textDecoder = new TextDecoder("utf-8");
const textEncoder = new TextEncoder();

let ex = null;
let vadBytes = null;
let lidHandle = 0;
let lidLangs = [];
const loadedPacks = new Map(); // packName -> modelsPtr
const loadingPacks = new Map(); // packName -> Promise<modelsPtr>

let sessionPtr = 0;
let activeLang = "hi";
let srcLangMode = "auto";
let awaitingLid = false;
let lidChunks = [];
let lidSamples = 0;

function mem() {
  return new Uint8Array(ex.memory.buffer);
}

function readCString(ptr) {
  if (!ptr) return "";
  const bytes = mem();
  let end = ptr;
  while (end < bytes.length && bytes[end] !== 0) {
    end += 1;
  }
  return textDecoder.decode(bytes.subarray(ptr, end));
}

function putBytes(uint8) {
  const ptr = ex.tinyasr_alloc(uint8.length);
  mem().set(uint8, ptr);
  return [ptr, uint8.length];
}

function freeBytes(ptr, len) {
  ex.tinyasr_dealloc(ptr, len);
}

function putCString(str) {
  const raw = textEncoder.encode(`${str}\0`);
  return putBytes(raw);
}

function withFloat32(samples, fn) {
  const byteLen = samples.length * 4;
  const ptr = ex.tinyasr_alloc(byteLen);
  try {
    new Float32Array(ex.memory.buffer, ptr, samples.length).set(samples);
    return fn(ptr);
  } finally {
    ex.tinyasr_dealloc(ptr, byteLen);
  }
}

function joinWords(words) {
  if (!Array.isArray(words) || words.length === 0) return "";
  let out = "";
  for (const w of words) {
    const token = String(w?.text || "");
    if (!token) continue;
    if (out && !w?.join) {
      out += " ";
    }
    out += token;
  }
  return out.trim();
}

function emitParsedEvents(rawJson, langCode) {
  if (!rawJson) return;
  let events;
  try {
    events = JSON.parse(rawJson);
  } catch {
    return;
  }
  if (!Array.isArray(events)) return;
  for (const ev of events) {
    if (ev?.type === "partial") {
      const text = joinWords([...(ev.open || []), ...(ev.tail || [])]);
      if (text) {
        self.postMessage({ type: "partial", text, srcLang: langCode });
      }
    } else if (ev?.type === "commit") {
      const text = joinWords(ev.words || []);
      if (text) {
        self.postMessage({ type: "commit", text, srcLang: langCode });
      }
    }
  }
}

function freeSession() {
  if (sessionPtr && ex) {
    try {
      ex.tinyasr_session_free(sessionPtr);
    } catch {
      // Ignore cleanup errors.
    }
  }
  sessionPtr = 0;
}

function postProgress(label, pct, cached = false) {
  self.postMessage({
    type: "progress",
    stage: "asr",
    label,
    pct,
    cached,
  });
}

async function pickWasmBytes() {
  // Prefer relaxed-SIMD build when browser validates it; fall back to standard SIMD128.
  try {
    const [primary, ...fallbacks] = TINYASR_WASM_CANDIDATES.relaxed;
    const relaxedBuf = await fetchCachedArrayBuffer(primary, {
      label: "TinyASR engine",
      fallbackUrls: fallbacks,
      onProgress: (p) => postProgress(p.label, p.pct, p.cached),
    });
    if (WebAssembly.validate(relaxedBuf)) {
      return relaxedBuf;
    }
  } catch {
    // Fall through to standard build.
  }
  const [primary, ...fallbacks] = TINYASR_WASM_CANDIDATES.standard;
  return await fetchCachedArrayBuffer(primary, {
    label: "TinyASR engine",
    fallbackUrls: fallbacks,
    onProgress: (p) => postProgress(p.label, p.pct, p.cached),
  });
}

async function initEngine() {
  if (ex) {
    self.postMessage({ type: "ready" });
    return;
  }

  postProgress("Loading speech engine", 5);
  const [wasmBuf, vadGzBuf, lidGzBuf] = await Promise.all([
    pickWasmBytes(),
    fetchCachedArrayBuffer(`${TINYASR_MODELS_BASE}/silero_vad.onnx.gz`, {
      label: "Voice activity detector",
      onProgress: (p) => postProgress(p.label, p.pct, p.cached),
    }),
    fetchCachedArrayBuffer(`${TINYASR_MODELS_BASE}/tinylid.bin.gz`, {
      label: "Auto language detector",
      onProgress: (p) => postProgress(p.label, p.pct, p.cached),
    }),
  ]);

  const [vadUnpacked, lidUnpacked] = await Promise.all([
    gunzipIfNeeded(vadGzBuf),
    gunzipIfNeeded(lidGzBuf),
  ]);
  vadBytes = new Uint8Array(vadUnpacked);

  const instantiated = await WebAssembly.instantiate(wasmBuf, {
    env: { now: () => performance.now() / 1000 },
  });
  ex = instantiated.instance.exports;

  // Initialize TinyLID inside the same WASM instance.
  const lidArr = new Uint8Array(lidUnpacked);
  const lidPtr = ex.tinylid_alloc(lidArr.length);
  mem().set(lidArr, lidPtr);
  lidHandle = ex.tinylid_load(lidPtr, lidArr.length);
  ex.tinylid_dealloc(lidPtr, lidArr.length);

  lidLangs = [];
  if (lidHandle) {
    const n = ex.tinylid_num_languages(lidHandle);
    for (let i = 0; i < n; i += 1) {
      lidLangs.push(readCString(ex.tinylid_language(lidHandle, i)));
    }
  }

  self.postMessage({ type: "ready", lidCount: lidLangs.length });
}

async function ensurePack(langCode) {
  const packName = getTzfPackForLang(langCode);
  if (!packName) {
    return 0;
  }
  if (loadedPacks.has(packName)) {
    return loadedPacks.get(packName);
  }
  if (loadingPacks.has(packName)) {
    return await loadingPacks.get(packName);
  }

  const promise = (async () => {
    const gzBuf = await fetchCachedArrayBuffer(`${TINYASR_MODELS_BASE}/${packName}`, {
      label: `Speech model (${packName.replace(".tzf.gz", "")})`,
      onProgress: (p) => postProgress(p.label, p.pct, p.cached),
    });
    const unpacked = new Uint8Array(await gunzipIfNeeded(gzBuf));
    const [asrPtr, asrLen] = putBytes(unpacked);
    const [vadPtr, vadLen] = putBytes(vadBytes);
    const errPtr = ex.tinyasr_alloc(256);
    try {
      const modelPtr = ex.tinyasr_load(asrPtr, asrLen, vadPtr, vadLen, errPtr, 256);
      if (!modelPtr) {
        const msg = readCString(errPtr) || `Failed to load ${packName}`;
        throw new Error(msg);
      }
      loadedPacks.set(packName, modelPtr);
      return modelPtr;
    } finally {
      freeBytes(asrPtr, asrLen);
      freeBytes(vadPtr, vadLen);
      ex.tinyasr_dealloc(errPtr, 256);
    }
  })();

  loadingPacks.set(packName, promise);
  try {
    return await promise;
  } finally {
    loadingPacks.delete(packName);
  }
}

function detectLanguage(samples) {
  if (!lidHandle || lidLangs.length === 0 || samples.length < 1600) {
    return { lang: "hi", probability: 0.0 };
  }
  const n = lidLangs.length;
  const audioByteLen = samples.length * 4;
  const probsByteLen = n * 4;
  const audioPtr = ex.tinylid_alloc(audioByteLen);
  const probsPtr = ex.tinylid_alloc(probsByteLen);
  try {
    new Float32Array(ex.memory.buffer, audioPtr, samples.length).set(samples);
    ex.tinylid_predict(lidHandle, audioPtr, samples.length, probsPtr);
    const probs = new Float32Array(ex.memory.buffer, probsPtr, n);

    const supported = new Set(SUPPORTED_LID_CODES);
    let bestLang = "hi";
    let bestProb = -1;
    for (let i = 0; i < n; i += 1) {
      const rawCode = String(lidLangs[i] || "").split(/[-_]/)[0].toLowerCase();
      if (supported.has(rawCode) && probs[i] > bestProb) {
        bestProb = probs[i];
        bestLang = rawCode;
      }
    }
    return { lang: bestLang, probability: Math.max(0, bestProb) };
  } finally {
    ex.tinylid_dealloc(audioPtr, audioByteLen);
    ex.tinylid_dealloc(probsPtr, probsByteLen);
  }
}

async function openSession(langCode) {
  freeSession();
  const modelPtr = await ensurePack(langCode);
  if (!modelPtr) {
    throw new Error(`No speech pack available for ${langCode}`);
  }
  const [langPtr, langLen] = putCString(langCode);
  const errPtr = ex.tinyasr_alloc(512);
  try {
    const ptr = ex.tinyasr_session_new(
      modelPtr,
      langPtr,
      ex.tinyasr_clock(),
      BEAM_WIDTH,
      0,
      errPtr,
      512
    );
    if (!ptr) {
      const msg = readCString(errPtr) || `Could not start session for ${langCode}`;
      throw new Error(msg);
    }
    sessionPtr = ptr;
    activeLang = langCode;
  } finally {
    freeBytes(langPtr, langLen);
    ex.tinyasr_dealloc(errPtr, 512);
  }
}

function mergeChunks(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Float32Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function pushToActiveSession(samples) {
  if (!sessionPtr || !samples.length) return;
  const jsonStr = withFloat32(samples, (ptr) =>
    readCString(ex.tinyasr_session_push(sessionPtr, ptr, samples.length))
  );
  emitParsedEvents(jsonStr, activeLang);
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === "init") {
      await initEngine();
    } else if (msg.type === "preload_pack") {
      if (!ex) await initEngine();
      if (msg.lang && msg.lang !== "auto") {
        await ensurePack(msg.lang);
        self.postMessage({ type: "pack_ready", lang: msg.lang });
      }
    } else if (msg.type === "start") {
      if (!ex) await initEngine();
      freeSession();
      srcLangMode = msg.srcLang || "auto";
      lidChunks = [];
      lidSamples = 0;
      if (srcLangMode === "auto") {
        awaitingLid = true;
        self.postMessage({ type: "started", srcLang: "auto" });
      } else {
        awaitingLid = false;
        await openSession(srcLangMode);
        self.postMessage({ type: "started", srcLang: srcLangMode });
      }
    } else if (msg.type === "audio") {
      const pcm = msg.pcm instanceof Float32Array ? msg.pcm : new Float32Array(msg.pcm);
      if (awaitingLid) {
        lidChunks.push(pcm);
        lidSamples += pcm.length;
        if (lidSamples >= LID_MIN_SAMPLES) {
          awaitingLid = false;
          const merged = mergeChunks(lidChunks);
          lidChunks = [];
          lidSamples = 0;
          const { lang, probability } = detectLanguage(merged);
          self.postMessage({ type: "lid", srcLang: lang, probability });
          await openSession(lang);
          pushToActiveSession(merged);
        }
      } else if (sessionPtr) {
        pushToActiveSession(pcm);
      }
    } else if (msg.type === "finish") {
      if (awaitingLid && lidChunks.length > 0) {
        awaitingLid = false;
        const merged = mergeChunks(lidChunks);
        lidChunks = [];
        lidSamples = 0;
        const { lang, probability } = detectLanguage(merged);
        self.postMessage({ type: "lid", srcLang: lang, probability });
        await openSession(lang);
        pushToActiveSession(merged);
      }
      if (sessionPtr) {
        const tailJson = readCString(ex.tinyasr_session_finish(sessionPtr));
        emitParsedEvents(tailJson, activeLang);
        freeSession();
      }
      self.postMessage({ type: "finished" });
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
