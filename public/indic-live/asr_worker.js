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
import {
  applyPackAnchor,
  choosePackPrefetch,
  choosePmAovPair,
  fuseDualHypothesisLid,
  isLidConfident,
  scoreLidProbabilities,
} from "./lid_logic.js";
import { fetchCachedArrayBuffer, gunzipIfNeeded } from "./model_cache.js";

const BEAM_WIDTH = 1; // greedy full-context pass (fast in WASM)
const LID_FIRST_CHECK_SAMPLES = 24000; // ~1.5s wall-clock before first LID check
const LID_CHECK_STEP_SAMPLES = 6400; // re-check every ~0.4s of new audio
const LID_MAX_BUFFER_SAMPLES = 480000; // cap auto-detect buffer at 30s
const MAX_PROBE_SAMPLES = 48000; // cap single PM-AOV probe decode at first ~3.0s
const PM_AOV_MAX_PROBES = 1;
const LID_CANDIDATES_CSV = SUPPORTED_LID_CODES.join(",");
const SUPPORTED_SET = new Set(SUPPORTED_LID_CODES);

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
let lidLastCheckSamples = 0;
let pmAovProbeCount = 0;
let packAnchor = { anchoredPack: null, bestPackProb: 0, bestLang: null, bestProb: 0 };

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
    const token = typeof w === "string" ? w : String(w?.text || "");
    if (!token) continue;
    const isJoin = typeof w === "object" && w !== null && Boolean(w.join);
    if (out && !isJoin) {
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
      const openText = joinWords(ev.open || []);
      const text = joinWords([...(ev.open || []), ...(ev.tail || [])]);
      if (text) {
        self.postMessage({ type: "partial", text, openText, srcLang: langCode });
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

  // Initialize TinyLID inside the same WASM instance and attach Silero VAD.
  const lidArr = new Uint8Array(lidUnpacked);
  const lidPtr = ex.tinylid_alloc(lidArr.length);
  mem().set(lidArr, lidPtr);
  lidHandle = ex.tinylid_load(lidPtr, lidArr.length);
  ex.tinylid_dealloc(lidPtr, lidArr.length);

  lidLangs = [];
  if (lidHandle) {
    if (vadBytes && typeof ex.tinylid_set_vad === "function") {
      const vadLidPtr = ex.tinylid_alloc(vadBytes.length);
      mem().set(vadBytes, vadLidPtr);
      ex.tinylid_set_vad(lidHandle, vadLidPtr, vadBytes.length);
      ex.tinylid_dealloc(vadLidPtr, vadBytes.length);
    }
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

function emptyLidResult(speechSec = 0) {
  return {
    speechSec,
    topRawLang: null,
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
}

function detectLanguage(rawSamples) {
  if (!lidHandle || lidLangs.length === 0 || !rawSamples || rawSamples.length < 1600) {
    return emptyLidResult(0);
  }
  const n = lidLangs.length;
  const rawByteLen = rawSamples.length * 4;
  const probsByteLen = n * 4;
  const candBytes = textEncoder.encode(`${LID_CANDIDATES_CSV}\0`);
  const rawPtr = ex.tinylid_alloc(rawByteLen);
  const speechOutPtr = ex.tinylid_alloc(rawByteLen);
  const probsPtr = ex.tinylid_alloc(probsByteLen);
  const candPtr = ex.tinylid_alloc(candBytes.length);

  try {
    new Float32Array(ex.memory.buffer, rawPtr, rawSamples.length).set(rawSamples);

    let audioPtr = rawPtr;
    let audioLen = rawSamples.length;
    if (typeof ex.tinylid_speech === "function") {
      const spRaw = ex.tinylid_speech(lidHandle, rawPtr, rawSamples.length, speechOutPtr);
      const spCount = Number(spRaw);
      if (!Number.isFinite(spCount) || spCount < 8000) {
        return emptyLidResult(Math.max(0, Number.isFinite(spCount) ? spCount : 0) / 16000);
      }
      audioPtr = speechOutPtr;
      audioLen = Math.min(spCount, rawSamples.length);
    }

    // Real 6-arg C signature: (model, audio, n, sample_rate=16000, exact=1, probs_out)
    const rc = ex.tinylid_predict(lidHandle, audioPtr, audioLen, 16000, 1, probsPtr);
    if (rc !== 0) {
      return emptyLidResult(audioLen / 16000);
    }

    // Capture raw argmax BEFORE restricting so we notice "other" / "nospeech".
    const rawProbs = new Float32Array(ex.memory.buffer, probsPtr, n);
    let topRawIdx = 0;
    let topRawProb = -1;
    for (let i = 0; i < n; i += 1) {
      if (rawProbs[i] > topRawProb) {
        topRawProb = rawProbs[i];
        topRawIdx = i;
      }
    }
    const topRawLang = String(lidLangs[topRawIdx] || "").split(/[-_]/)[0].toLowerCase();

    if (typeof ex.tinylid_restrict === "function") {
      mem().set(candBytes, candPtr);
      ex.tinylid_restrict(lidHandle, probsPtr, candPtr, probsPtr);
    }

    const probs = new Float32Array(ex.memory.buffer, probsPtr, n);
    const scored = scoreLidProbabilities(probs, lidLangs, SUPPORTED_LID_CODES, getTzfPackForLang);
    return {
      ...scored,
      speechSec: audioLen / 16000,
      topRawLang,
    };
  } finally {
    ex.tinylid_dealloc(rawPtr, rawByteLen);
    ex.tinylid_dealloc(speechOutPtr, rawByteLen);
    ex.tinylid_dealloc(probsPtr, probsByteLen);
    ex.tinylid_dealloc(candPtr, candBytes.length);
  }
}

function collectDecodedText(rawJson, state) {
  if (!rawJson) return;
  let events;
  try {
    events = JSON.parse(rawJson);
  } catch {
    return;
  }
  if (!Array.isArray(events)) return;
  for (const ev of events) {
    if (ev?.type === "commit") {
      const text = joinWords(ev.words || []);
      if (text) {
        state.committed.push(text);
        state.latestPartial = "";
      }
    } else if (ev?.type === "partial") {
      const text = joinWords([...(ev.open || []), ...(ev.tail || [])]);
      if (text) state.latestPartial = text;
    }
  }
}

function probeLanguageDecode(modelPtr, langCode, samples) {
  if (!modelPtr || !langCode || !samples || !samples.length) return "";
  const probeSamples =
    samples.length > MAX_PROBE_SAMPLES ? samples.subarray(0, MAX_PROBE_SAMPLES) : samples;
  const [langPtr, langLen] = putCString(langCode);
  const errPtr = ex.tinyasr_alloc(256);
  let tempPtr = 0;
  try {
    tempPtr = ex.tinyasr_session_new(
      modelPtr,
      langPtr,
      ex.tinyasr_clock(),
      BEAM_WIDTH,
      0,
      errPtr,
      256
    );
    if (!tempPtr) return "";
    const state = { committed: [], latestPartial: "" };
    const pushJson = withFloat32(probeSamples, (ptr) =>
      readCString(ex.tinyasr_session_push(tempPtr, ptr, probeSamples.length))
    );
    collectDecodedText(pushJson, state);
    const tailJson = readCString(ex.tinyasr_session_finish(tempPtr));
    collectDecodedText(tailJson, state);
    return [...state.committed, state.latestPartial].filter(Boolean).join(" ").trim();
  } catch {
    return "";
  } finally {
    if (tempPtr && ex) {
      try {
        ex.tinyasr_session_free(tempPtr);
      } catch {
        // Ignore temp session cleanup errors.
      }
    }
    freeBytes(langPtr, langLen);
    ex.tinyasr_dealloc(errPtr, 256);
  }
}

function appendLidChunk(pcm) {
  lidChunks.push(pcm);
  lidSamples += pcm.length;
  while (lidSamples > LID_MAX_BUFFER_SAMPLES && lidChunks.length > 1) {
    const dropped = lidChunks.shift();
    lidSamples -= dropped.length;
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

function resetLidBuffer() {
  awaitingLid = false;
  lidChunks = [];
  lidSamples = 0;
  lidLastCheckSamples = 0;
}

function resetPmAovState() {
  pmAovProbeCount = 0;
  packAnchor = { anchoredPack: null, bestPackProb: 0, bestLang: null, bestProb: 0 };
}

function isStrongAcousticLock(res) {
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
  return false;
}

async function runPmAovProbe(pair, res, merged) {
  const modelPtr = await ensurePack(pair.langA);
  if (!modelPtr) return null;
  const textA = probeLanguageDecode(modelPtr, pair.langA, merged);
  const textB = probeLanguageDecode(modelPtr, pair.langB, merged);
  const fused = fuseDualHypothesisLid(
    { lang: pair.langA, prob: pair.probA, text: textA },
    { lang: pair.langB, prob: pair.probB, text: textB },
    Math.min(res.speechSec, MAX_PROBE_SAMPLES / 16000)
  );
  pmAovProbeCount += 1;
  return { ...fused, margin: Math.abs(fused.scoreA - fused.scoreB) };
}

async function lockLidAndPush(lang, probability, speechSec, method, merged) {
  resetLidBuffer();
  resetPmAovState();
  self.postMessage({
    type: "lid",
    srcLang: lang,
    probability,
    speechSec,
    method,
  });
  await openSession(lang);
  pushToActiveSession(merged);
}

async function handleLidAudioCheck(merged) {
  const rawRes = detectLanguage(merged);
  const anchorEval = applyPackAnchor(rawRes, packAnchor);
  packAnchor = anchorEval.nextState;
  const res = anchorEval.effectiveRes;

  // PM-AOV Stage 1: Pack-marginal non-blocking prefetch.
  const prefetchLang = choosePackPrefetch(res, SUPPORTED_SET);
  if (prefetchLang) {
    const packName = getTzfPackForLang(prefetchLang);
    if (packName && !loadedPacks.has(packName) && !loadingPacks.has(packName)) {
      ensurePack(prefetchLang).catch(() => {});
    }
  }

  if (isStrongAcousticLock(res) && !anchorEval.holdAnchor) {
    await lockLidAndPush(res.lang, res.probability, res.speechSec, "acoustic", merged);
    return;
  }

  // PM-AOV Stage 2: Single fast intra-pack dual-hypothesis probe (capped at 3.0s).
  const pair = choosePmAovPair(res, { allowConfident: res.probability < 0.72 });
  if (pair && pmAovProbeCount < PM_AOV_MAX_PROBES) {
    const probed = await runPmAovProbe(pair, res, merged);
    if (probed) {
      await lockLidAndPush(
        probed.winner.lang,
        probed.winner.prob,
        res.speechSec,
        "pm-aov",
        merged
      );
      return;
    }
  }

  if (isLidConfident(res)) {
    await lockLidAndPush(res.lang, res.probability, res.speechSec, "acoustic", merged);
  }
}

async function handleMessage(msg) {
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
    resetLidBuffer();
    resetPmAovState();
    if (srcLangMode === "auto") {
      awaitingLid = true;
      self.postMessage({ type: "started", srcLang: "auto" });
    } else {
      await openSession(srcLangMode);
      self.postMessage({ type: "started", srcLang: srcLangMode });
    }
  } else if (msg.type === "audio") {
    const pcm = msg.pcm instanceof Float32Array ? msg.pcm : new Float32Array(msg.pcm);
    if (awaitingLid) {
      appendLidChunk(pcm);
      if (
        lidSamples >= LID_FIRST_CHECK_SAMPLES &&
        lidSamples - lidLastCheckSamples >= LID_CHECK_STEP_SAMPLES
      ) {
        lidLastCheckSamples = lidSamples;
        const merged = mergeChunks(lidChunks);
        await handleLidAudioCheck(merged);
      }
    } else if (sessionPtr) {
      pushToActiveSession(pcm);
    }
  } else if (msg.type === "finish") {
    if (awaitingLid && lidChunks.length > 0) {
      const merged = mergeChunks(lidChunks);
      resetLidBuffer();
      const rawRes = detectLanguage(merged);
      const anchorEval = applyPackAnchor(rawRes, packAnchor);
      packAnchor = anchorEval.nextState;
      const res = anchorEval.effectiveRes;
      if (res.speechSec >= 0.5 && res.lang && (res.probability >= 0.25 || anchorEval.holdAnchor)) {
        const pair =
          res.probability < 0.72 && pmAovProbeCount < PM_AOV_MAX_PROBES
            ? choosePmAovPair(res, { allowConfident: true })
            : null;
        if (pair) {
          const probed = await runPmAovProbe(pair, res, merged);
          if (probed) {
            await lockLidAndPush(
              probed.winner.lang,
              probed.winner.prob,
              res.speechSec,
              "pm-aov",
              merged
            );
          } else {
            await lockLidAndPush(res.lang, res.probability, res.speechSec, "acoustic", merged);
          }
        } else {
          await lockLidAndPush(res.lang, res.probability, res.speechSec, "acoustic", merged);
        }
      } else {
        resetPmAovState();
        self.postMessage({
          type: "lid_uncertain",
          message:
            "Could not detect language — speak a bit longer or select your language above.",
        });
      }
    }
    if (sessionPtr) {
      const tailJson = readCString(ex.tinyasr_session_finish(sessionPtr));
      emitParsedEvents(tailJson, activeLang);
      freeSession();
    }
    resetPmAovState();
    self.postMessage({ type: "finished" });
  }
}

// Strict FIFO message chain prevents dropping audio/finish while loading packs.
let msgChain = Promise.resolve();
self.onmessage = (event) => {
  const msg = event.data || {};
  msgChain = msgChain
    .then(() => handleMessage(msg))
    .catch((err) => {
      self.postMessage({
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    });
};
