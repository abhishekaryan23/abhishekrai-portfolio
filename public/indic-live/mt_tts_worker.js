/**
 * Dedicated Web Worker running Tier-0 native Translator (when available) +
 * IndicTrans2 ONNX INT8 (WASM) + MMS-TTS q8 ONNX (WASM).
 *
 * Implements:
 *  - Adaptive COOP/COEP-aware multi-threaded WASM with safe single-thread fallback.
 *  - Explicit ONNX Tensor .dispose() lifecycle for iOS Safari Jetsam safety.
 *  - SOV-IdleSplice silent speculative pre-synthesis cache with instant prefix replay.
 */

import * as ort from "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/ort.wasm.bundle.min.mjs";
import { AutoTokenizer, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.0.2";
import { normalizeHindiForTts } from "./hindi_normalizer.js";
import {
  MT_BUNDLES,
  TTS_BUNDLES,
  getFloresCode,
  resolveMtDirection,
} from "./languages.js";
import { matchSpeculativePrefix, splitTtsChunks } from "./lid_logic.js";
import { fetchCachedArrayBuffer, fetchCachedJson } from "./model_cache.js";
import { transliterate } from "./transliterate.js";
import { encodeWavInt16, stitchSpeechChunks } from "./wav_utils.js";

const ORT_WASM_PATHS = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/";

function computeOptimalThreads() {
  if (!self.crossOriginIsolated || typeof SharedArrayBuffer !== "function") {
    return 1;
  }
  const hw = Number(self.navigator?.hardwareConcurrency) || 2;
  const ua = String(self.navigator?.userAgent || "");
  const isMobile = /Android|iPhone|iPad|iPod/i.test(ua);
  const memGb = Number(self.navigator?.deviceMemory) || 0;
  if (isMobile || (memGb > 0 && memGb <= 4)) {
    return Math.min(2, Math.max(1, hw));
  }
  return Math.min(4, Math.max(2, hw));
}

let activeNumThreads = computeOptimalThreads();
ort.env.wasm.wasmPaths = ORT_WASM_PATHS;
ort.env.wasm.numThreads = activeNumThreads;

env.allowLocalModels = false;
env.allowRemoteModels = true;
env.backends.onnx.wasm.wasmPaths = ORT_WASM_PATHS;
env.backends.onnx.wasm.numThreads = activeNumThreads;

const MAX_NEW_TOKENS = 96;
const NO_REPEAT_NGRAM = 3;
const CACHE_LIMIT = 256;
const SPEC_CACHE_LIMIT = 8;

let activeDirection = null;
let mtState = null; // { enc, dec, decPast, srcTok, tgtTok, meta, genCfg, numLayers }
const ttsCache = new Map(); // tgtCode -> { session, vocab, sampleRate }
const nativeTranslators = new Map(); // `${src}->${tgt}` -> Translator instance
const mtLru = new Map(); // key -> { translatedText, engine }
const specCache = []; // bounded FIFO of { srcLang, tgtLang, clauseText, translatedClause, samples, sampleRate, engine }

const workQueue = [];
let drainingQueue = false;
let speculating = false;
let speculatedSinceLastTurn = false;

function disposeRecord(rec) {
  if (!rec || typeof rec !== "object") return;
  const seen = new Set();
  for (const val of Object.values(rec)) {
    if (val && typeof val.dispose === "function" && !seen.has(val)) {
      seen.add(val);
      try {
        val.dispose();
      } catch {
        // Ignore disposal errors.
      }
    }
  }
}

function disposeTensor(tensor) {
  if (tensor && typeof tensor.dispose === "function") {
    try {
      tensor.dispose();
    } catch {
      // Ignore disposal errors.
    }
  }
}

async function createOrFallbackSession(modelBytes, options) {
  try {
    return await ort.InferenceSession.create(modelBytes, options);
  } catch (err) {
    if (activeNumThreads > 1) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `Threaded WASM session creation failed (threads=${activeNumThreads}, ${msg}); falling back to 1 thread.`
      );
      activeNumThreads = 1;
      ort.env.wasm.numThreads = 1;
      env.backends.onnx.wasm.numThreads = 1;
      return await ort.InferenceSession.create(modelBytes, { ...options });
    }
    throw err;
  }
}

function clearSpecCache() {
  specCache.length = 0;
}

function storeSpecEntry(entry) {
  if (specCache.length > 0) {
    const first = specCache[0];
    if (first.srcLang !== entry.srcLang || first.tgtLang !== entry.tgtLang) {
      clearSpecCache();
    }
  }
  specCache.push(entry);
  while (specCache.length > SPEC_CACHE_LIMIT) {
    specCache.shift();
  }
}

function hasSpecEntry(srcLang, tgtLang, clauseText) {
  return specCache.some(
    (e) => e.srcLang === srcLang && e.tgtLang === tgtLang && e.clauseText === clauseText
  );
}

function consumeSpeculativeMatch(job) {
  for (let i = specCache.length - 1; i >= 0; i -= 1) {
    const entry = specCache[i];
    if (entry.srcLang !== job.srcLang || entry.tgtLang !== job.tgtLang) continue;
    const match = matchSpeculativePrefix(job.text, entry.clauseText);
    if (match.matched) {
      specCache.splice(i, 1);
      return { entry, remainderText: match.remainderText };
    }
  }
  return null;
}

async function getNativeAvailability(srcCode, tgtCode) {
  if (!self.Translator || typeof self.Translator.availability !== "function") {
    return null;
  }
  try {
    return await self.Translator.availability({
      sourceLanguage: srcCode,
      targetLanguage: tgtCode,
    });
  } catch {
    return null;
  }
}

async function tryNativeTranslate(text, srcCode, tgtCode, { onlyIfCached = false } = {}) {
  if (!self.Translator || typeof self.Translator.create !== "function") {
    return null;
  }
  if (!srcCode || !tgtCode || srcCode === tgtCode) {
    return null;
  }
  const key = `${srcCode}->${tgtCode}`;
  let translator = nativeTranslators.get(key) || null;
  if (!translator) {
    if (onlyIfCached) return null;
    const avail = await getNativeAvailability(srcCode, tgtCode);
    if (avail !== "available" && avail !== "downloadable") {
      return null;
    }
    try {
      translator = await self.Translator.create({
        sourceLanguage: srcCode,
        targetLanguage: tgtCode,
      });
      nativeTranslators.set(key, translator);
    } catch {
      return null;
    }
  }

  const t0 = performance.now();
  try {
    const raw = await translator.translate(text);
    const out = String(raw || "").trim();
    // Anti-echo guard: fall back to IndicTrans2 if native returns empty or unchanged text.
    if (!out || (srcCode !== tgtCode && out === text.trim())) {
      return null;
    }
    return { translatedText: out, mtMs: performance.now() - t0, engine: "native" };
  } catch {
    return null;
  }
}

function postProgress(stage, label, pct, cached = false) {
  self.postMessage({ type: "progress", stage, label, pct, cached });
}

function lruGet(key) {
  if (!mtLru.has(key)) return null;
  const val = mtLru.get(key);
  mtLru.delete(key);
  mtLru.set(key, val);
  return val;
}

function lruSet(key, val) {
  if (!val) return;
  mtLru.delete(key);
  mtLru.set(key, val);
  while (mtLru.size > CACHE_LIMIT) {
    const oldest = mtLru.keys().next().value;
    mtLru.delete(oldest);
  }
}

async function loadTokenizerFromJson(data, modelName) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (fetchUrl, options) => {
    const urlStr = String(fetchUrl);
    if (urlStr.endsWith("tokenizer.json")) {
      return new Response(JSON.stringify(data), {
        headers: { "Content-Type": "application/json" },
      });
    }
    if (urlStr.endsWith("tokenizer_config.json")) {
      return new Response(JSON.stringify({ tokenizer_class: "PreTrainedTokenizerFast" }), {
        headers: { "Content-Type": "application/json" },
      });
    }
    return originalFetch(fetchUrl, options);
  };
  try {
    return await AutoTokenizer.from_pretrained(modelName);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function releaseMtSessions() {
  if (!mtState) return;
  for (const key of ["enc", "dec", "decPast"]) {
    try {
      await mtState[key]?.release?.();
    } catch {
      // Ignore release errors.
    }
  }
  mtState = null;
  activeDirection = null;
}

async function ensureMtDirection(direction) {
  if (!direction) return null;
  if (activeDirection === direction && mtState) {
    return mtState;
  }
  await releaseMtSessions();

  const bundle = MT_BUNDLES[direction];
  if (!bundle) {
    throw new Error(`Unsupported translation direction: ${direction}`);
  }
  const base = bundle.baseUrl;
  const labelPrefix = `Translator (${bundle.approxMb} MB, cached once)`;

  const [meta, genCfg, srcTokJson, tgtTokJson] = await Promise.all([
    fetchCachedJson(`${base}/tokenizer_meta.json`, {
      label: `${labelPrefix}: metadata`,
      onProgress: (p) => postProgress("mt", p.label, p.pct, p.cached),
    }),
    fetchCachedJson(`${base}/generation_config.json`, {
      label: `${labelPrefix}: config`,
      onProgress: (p) => postProgress("mt", p.label, p.pct, p.cached),
    }),
    fetchCachedJson(`${base}/tokenizer_src.json`, {
      label: `${labelPrefix}: source tokenizer`,
      onProgress: (p) => postProgress("mt", p.label, p.pct, p.cached),
    }),
    fetchCachedJson(`${base}/tokenizer_tgt.json`, {
      label: `${labelPrefix}: target tokenizer`,
      onProgress: (p) => postProgress("mt", p.label, p.pct, p.cached),
    }),
  ]);

  const srcTok = await loadTokenizerFromJson(srcTokJson, `indictrans2-${direction}-src`);
  const tgtTok = await loadTokenizerFromJson(tgtTokJson, `indictrans2-${direction}-tgt`);

  const [encOnnx, encData, decOnnx, decPastOnnx, decData] = await Promise.all([
    fetchCachedArrayBuffer(`${base}/encoder_model.onnx`, {
      label: `${labelPrefix}: encoder`,
      onProgress: (p) => postProgress("mt", p.label, p.pct, p.cached),
    }),
    fetchCachedArrayBuffer(`${base}/${bundle.encData}`, {
      label: `${labelPrefix}: encoder weights`,
      onProgress: (p) => postProgress("mt", p.label, p.pct, p.cached),
    }),
    fetchCachedArrayBuffer(`${base}/decoder_model.onnx`, {
      label: `${labelPrefix}: decoder`,
      onProgress: (p) => postProgress("mt", p.label, p.pct, p.cached),
    }),
    fetchCachedArrayBuffer(`${base}/decoder_with_past_model.onnx`, {
      label: `${labelPrefix}: decoder cache`,
      onProgress: (p) => postProgress("mt", p.label, p.pct, p.cached),
    }),
    fetchCachedArrayBuffer(`${base}/${bundle.decData}`, {
      label: `${labelPrefix}: decoder weights`,
      onProgress: (p) => postProgress("mt", p.label, p.pct, p.cached),
    }),
  ]);

  postProgress("mt", "Initializing translator", 96);
  const encBytes = new Uint8Array(encData);
  const decBytes = new Uint8Array(decData);
  const encExternal = [
    { path: bundle.encData, data: encBytes },
    { path: `./${bundle.encData}`, data: encBytes },
  ];
  const decExternal = [
    { path: bundle.decData, data: decBytes },
    { path: `./${bundle.decData}`, data: decBytes },
  ];

  const enc = await createOrFallbackSession(encOnnx, {
    executionProviders: ["wasm"],
    externalData: encExternal,
  });
  const dec = await createOrFallbackSession(decOnnx, {
    executionProviders: ["wasm"],
    externalData: decExternal,
  });
  const decPast = await createOrFallbackSession(decPastOnnx, {
    executionProviders: ["wasm"],
    externalData: decExternal,
  });

  const numLayers = Math.floor((dec.outputNames.length - 1) / 4);
  mtState = { enc, dec, decPast, srcTok, tgtTok, meta, genCfg, numLayers };
  activeDirection = direction;
  postProgress("mt", "Translator ready", 100, true);
  return mtState;
}

function buildPastFeed(prevOutputs, numLayers) {
  const feed = {};
  for (let i = 0; i < numLayers; i += 1) {
    feed[`past_key_values.${i}.decoder.key`] = prevOutputs[`present.${i}.decoder.key`];
    feed[`past_key_values.${i}.decoder.value`] = prevOutputs[`present.${i}.decoder.value`];
    feed[`past_key_values.${i}.encoder.key`] = prevOutputs[`present.${i}.encoder.key`];
    feed[`past_key_values.${i}.encoder.value`] = prevOutputs[`present.${i}.encoder.value`];
  }
  return feed;
}

function getBannedTokens(outputIds, ngramSize) {
  if (ngramSize <= 1 || outputIds.length < ngramSize - 1) {
    return null;
  }
  const prefixLen = ngramSize - 1;
  const tailStart = outputIds.length - prefixLen;
  const banned = new Set();
  for (let i = 0; i <= outputIds.length - ngramSize; i += 1) {
    let match = true;
    for (let j = 0; j < prefixLen; j += 1) {
      if (outputIds[i + j] !== outputIds[tailStart + j]) {
        match = false;
        break;
      }
    }
    if (match) {
      banned.add(outputIds[i + prefixLen]);
    }
  }
  return banned.size > 0 ? banned : null;
}

function splitSentences(text) {
  const parts = String(text || "")
    .split(/(?<=[.?!।])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [String(text || "").trim()].filter(Boolean);
}

async function translateSingleSentence(state, sentence, srcFlores, tgtFlores) {
  const processedText =
    srcFlores !== "eng_Latn" ? transliterate(sentence, srcFlores, "hin_Deva") : sentence;

  const srcLangRes = await state.srcTok(srcFlores, { add_special_tokens: false });
  const tgtLangRes = await state.srcTok(tgtFlores, { add_special_tokens: false });
  const srcLangId = Number(srcLangRes.input_ids.data[0]);
  const tgtLangId = Number(tgtLangRes.input_ids.data[0]);

  const preparedText = processedText.startsWith(" ") ? processedText : ` ${processedText}`;
  const textRes = await state.srcTok(preparedText);
  const textIds = Array.from(textRes.input_ids.data).map(Number);
  const srcLimit = Number(state.meta.src_dict_size);
  const unkId = Number(state.meta.unk_id);

  const safeInputIds = [srcLangId, tgtLangId, ...textIds].map((id) =>
    id < srcLimit ? id : unkId
  );
  const textMask = Array.from(textRes.attention_mask.data).map(Number);
  const attnMask = [1, 1, ...textMask];

  const inputTensor = new ort.Tensor(
    "int64",
    BigInt64Array.from(safeInputIds.map(BigInt)),
    [1, safeInputIds.length]
  );
  const attnTensor = new ort.Tensor(
    "int64",
    BigInt64Array.from(attnMask.map(BigInt)),
    [1, attnMask.length]
  );

  let encOut = null;
  let encHidden = null;
  let decoderInputIds = null;
  let pastOutputs = null;
  const outputIds = [];

  try {
    encOut = await state.enc.run({
      input_ids: inputTensor,
      attention_mask: attnTensor,
    });
    encHidden = encOut.last_hidden_state;

    const decoderStartId = BigInt(state.genCfg.decoder_start_token_id ?? 2);
    const eosId = Number(state.genCfg.eos_token_id ?? 2);

    decoderInputIds = new ort.Tensor("int64", BigInt64Array.from([decoderStartId]), [1, 1]);
    outputIds.push(Number(decoderStartId));

    for (let step = 0; step < MAX_NEW_TOKENS; step += 1) {
      let decOut;
      if (step === 0) {
        decOut = await state.dec.run({
          input_ids: decoderInputIds,
          encoder_hidden_states: encHidden,
          encoder_attention_mask: attnTensor,
        });
      } else {
        decOut = await state.decPast.run({
          input_ids: decoderInputIds,
          encoder_attention_mask: attnTensor,
          ...buildPastFeed(pastOutputs, state.numLayers),
        });
      }

      const logits = decOut.logits;
      const [, seqLen, vocabSize] = logits.dims;
      const offset = (seqLen - 1) * vocabSize;
      const data = logits.data;
      const banned = getBannedTokens(outputIds, NO_REPEAT_NGRAM);

      let maxVal = -Infinity;
      let nextId = eosId;
      for (let v = 0; v < vocabSize; v += 1) {
        if (banned && banned.has(v)) continue;
        const val = data[offset + v];
        if (val > maxVal) {
          maxVal = val;
          nextId = v;
        }
      }

      const prevPast = pastOutputs;
      const prevDecInput = decoderInputIds;
      pastOutputs = decOut;
      decoderInputIds = null;
      disposeRecord(prevPast);
      disposeTensor(prevDecInput);

      outputIds.push(nextId);
      if (nextId === eosId) {
        break;
      }
      decoderInputIds = new ort.Tensor("int64", BigInt64Array.from([BigInt(nextId)]), [1, 1]);
    }
  } finally {
    disposeRecord(pastOutputs);
    disposeTensor(decoderInputIds);
    disposeTensor(encHidden);
    disposeRecord(encOut);
    disposeTensor(inputTensor);
    disposeTensor(attnTensor);
  }

  const tgtLimit = Number(state.meta.tgt_dict_size);
  const safeOutIds = outputIds.map((id) => (id < tgtLimit ? id : unkId));
  let decoded = await state.tgtTok.decode(safeOutIds, { skip_special_tokens: true });
  if (tgtFlores !== "eng_Latn") {
    decoded = transliterate(decoded, "hin_Deva", tgtFlores);
  }
  return String(decoded || "").trim();
}

async function translateText(text, srcCode, tgtCode, { onlyIfLoaded = false } = {}) {
  const cleaned = String(text || "").trim();
  if (!cleaned) return { translatedText: "", mtMs: 0, engine: "none" };

  const srcFlores = getFloresCode(srcCode);
  const tgtFlores = getFloresCode(tgtCode);
  if (!srcFlores || !tgtFlores || srcFlores === tgtFlores) {
    return { translatedText: cleaned, mtMs: 0, engine: "passthrough" };
  }

  const direction = resolveMtDirection(srcCode, tgtCode);
  const cacheKey = `${direction}|${srcFlores}|${tgtFlores}|${cleaned}`;
  const cached = lruGet(cacheKey);
  if (cached !== null) {
    return { translatedText: cached.translatedText, mtMs: 0.1, engine: cached.engine };
  }

  // Tier-0 Chrome built-in Translator API (with anti-echo fallback).
  const nativeRes = await tryNativeTranslate(cleaned, srcCode, tgtCode, {
    onlyIfCached: onlyIfLoaded,
  });
  if (nativeRes) {
    lruSet(cacheKey, { translatedText: nativeRes.translatedText, engine: "native" });
    return nativeRes;
  }

  if (onlyIfLoaded && (activeDirection !== direction || !mtState)) {
    return null;
  }

  const state = await ensureMtDirection(direction);
  const t0 = performance.now();
  const sentences = splitSentences(cleaned);
  const translatedParts = [];
  for (const sentence of sentences) {
    const part = await translateSingleSentence(state, sentence, srcFlores, tgtFlores);
    if (part) translatedParts.push(part);
  }
  const decoded = translatedParts.join(" ").trim();
  const mtMs = performance.now() - t0;
  lruSet(cacheKey, { translatedText: decoded, engine: "indictrans2" });
  return { translatedText: decoded, mtMs, engine: "indictrans2" };
}

async function ensureTts(tgtCode) {
  const key = tgtCode === "en" ? "en" : "hi";
  if (ttsCache.has(key)) {
    return ttsCache.get(key);
  }
  const bundle = TTS_BUNDLES[key];
  const label = `Voice (${key === "hi" ? "Hindi" : "English"}, ${bundle.approxMb} MB)`;

  const [vocab, modelBytes] = await Promise.all([
    fetchCachedJson(`${bundle.baseUrl}/vocab.json`, {
      label: `${label}: vocab`,
      onProgress: (p) => postProgress("tts", p.label, p.pct, p.cached),
    }),
    fetchCachedArrayBuffer(`${bundle.baseUrl}/${bundle.onnxPath}`, {
      label,
      onProgress: (p) => postProgress("tts", p.label, p.pct, p.cached),
    }),
  ]);

  postProgress("tts", "Initializing voice", 96);
  const session = await createOrFallbackSession(modelBytes, {
    executionProviders: ["wasm"],
  });
  const entry = { session, vocab, sampleRate: bundle.sampleRate };
  ttsCache.set(key, entry);
  postProgress("tts", "Voice ready", 100, true);
  return entry;
}

function tokenizeForMms(text, vocab) {
  const ids = [0];
  for (const ch of text) {
    if (Object.prototype.hasOwnProperty.call(vocab, ch)) {
      ids.push(vocab[ch]);
      ids.push(0);
    }
  }
  return ids.length > 1 ? ids : null;
}

async function synthesizeTtsChunk(chunkText, tgtCode) {
  const cleaned = String(chunkText || "").trim();
  if (!cleaned) return null;
  const key = tgtCode === "en" ? "en" : "hi";
  const engine = await ensureTts(key);
  const spoken = key === "hi" ? normalizeHindiForTts(cleaned) || cleaned : cleaned.toLowerCase();
  const tokenIds = tokenizeForMms(spoken, engine.vocab);
  if (!tokenIds) {
    return null;
  }

  const t0 = performance.now();
  const idTensor = new ort.Tensor(
    "int64",
    BigInt64Array.from(tokenIds.map(BigInt)),
    [1, tokenIds.length]
  );
  const feed = {};
  if (engine.session.inputNames.includes("input_ids")) {
    feed.input_ids = idTensor;
  } else {
    feed[engine.session.inputNames[0]] = idTensor;
  }
  if (engine.session.inputNames.includes("attention_mask")) {
    feed.attention_mask = new ort.Tensor(
      "int64",
      BigInt64Array.from(tokenIds.map(() => 1n)),
      [1, tokenIds.length]
    );
  }

  let out = null;
  try {
    out = await engine.session.run(feed);
    const waveTensor = out.waveform || out[engine.session.outputNames[0]];
    // Copy samples BEFORE disposing output tensors.
    const samples = new Float32Array(waveTensor.data);
    return { samples, sampleRate: engine.sampleRate, ttsMs: performance.now() - t0 };
  } finally {
    disposeRecord(out);
    disposeRecord(feed);
  }
}

async function handleSpeculateClause(msg) {
  if (speculatedSinceLastTurn || workQueue.length > 0 || drainingQueue || speculating) return;
  const clauseText = String(msg.clauseText || "").trim();
  const srcLang = msg.srcLang;
  const tgtLang = msg.tgtLang;
  if (!clauseText || !srcLang || !tgtLang) return;
  if (hasSpecEntry(srcLang, tgtLang, clauseText)) return;

  speculating = true;
  try {
    if (workQueue.length > 0) return;
    const mtRes = await translateText(clauseText, srcLang, tgtLang);
    if (!mtRes?.translatedText || workQueue.length > 0) return;

    // Yield one macrotask so any pending translate_and_speak on the MessagePort preempts TTS.
    await new Promise((r) => setTimeout(r, 0));
    if (workQueue.length > 0) return;

    let spokenClause = mtRes.translatedText;
    if (tgtLang === "hi" && !/[.?!।,;]$/.test(spokenClause)) {
      spokenClause = `${spokenClause},`;
    }

    const synth = await synthesizeTtsChunk(spokenClause, tgtLang);
    if (!synth || workQueue.length > 0) return;

    storeSpecEntry({
      srcLang,
      tgtLang,
      clauseText,
      translatedClause: mtRes.translatedText,
      samples: synth.samples,
      sampleRate: synth.sampleRate,
      engine: mtRes.engine,
      ttsMs: synth.ttsMs,
    });
    speculatedSinceLastTurn = true;
  } catch {
    // Silent speculation never surfaces transient errors to the user.
  } finally {
    speculating = false;
  }
}

function postAudioChunk(turnId, chunkIndex, chunkCount, speculativeHit, samples, sampleRate, ttsMs) {
  const wavBuffer = encodeWavInt16(samples, sampleRate);
  self.postMessage(
    {
      type: "final_audio_chunk",
      turnId,
      chunkIndex,
      chunkCount,
      speculativeHit,
      wavBuffer,
      ttsMs,
    },
    [wavBuffer]
  );
}

function postAudioComplete(turnId, allSamples, sampleRate, totalTtsMs, speculativeHit) {
  const stitched = stitchSpeechChunks(allSamples, sampleRate);
  if (stitched.length === 0) {
    self.postMessage({
      type: "audio_error",
      turnId,
      message: "Could not synthesize audio for this phrase.",
    });
    return;
  }
  const combinedWav = encodeWavInt16(stitched, sampleRate);
  self.postMessage(
    {
      type: "final_audio_complete",
      turnId,
      wavBuffer: combinedWav,
      totalTtsMs,
      ttsMs: totalTtsMs,
      speculativeHit,
    },
    [combinedWav]
  );
}

async function processJob(job) {
  const specHit = consumeSpeculativeMatch(job);
  clearSpecCache();
  speculatedSinceLastTurn = false;
  const allSamples = [];
  let totalTtsMs = 0;

  if (specHit) {
    const { entry, remainderText } = specHit;
    const sampleRate = entry.sampleRate || 16000;
    // Replay cached speculative clause immediately.
    postAudioChunk(job.turnId, 0, -1, true, entry.samples, sampleRate, 0);
    allSamples.push(entry.samples);

    if (!remainderText) {
      self.postMessage({
        type: "final_translation",
        turnId: job.turnId,
        sourceText: job.text,
        translatedText: entry.translatedClause,
        srcLang: job.srcLang,
        tgtLang: job.tgtLang,
        mtMs: 0,
        mtEngine: entry.engine,
        speculativeHit: true,
      });
      postAudioComplete(job.turnId, allSamples, sampleRate, 0, true);
      return;
    }

    const tailMt = await translateText(remainderText, job.srcLang, job.tgtLang);
    const fullTranslated = `${entry.translatedClause} ${tailMt.translatedText}`.trim();
    self.postMessage({
      type: "final_translation",
      turnId: job.turnId,
      sourceText: job.text,
      translatedText: fullTranslated,
      srcLang: job.srcLang,
      tgtLang: job.tgtLang,
      mtMs: tailMt.mtMs,
      mtEngine: tailMt.engine || entry.engine,
      speculativeHit: true,
    });

    const tailChunks = splitTtsChunks(tailMt.translatedText);
    const totalCount = tailChunks.length + 1;
    for (let i = 0; i < tailChunks.length; i += 1) {
      const synth = await synthesizeTtsChunk(tailChunks[i], job.tgtLang);
      if (!synth) continue;
      totalTtsMs += synth.ttsMs;
      allSamples.push(synth.samples);
      postAudioChunk(job.turnId, i + 1, totalCount, true, synth.samples, synth.sampleRate, synth.ttsMs);
    }
    postAudioComplete(job.turnId, allSamples, sampleRate, totalTtsMs, true);
    return;
  }

  // Speculative miss path: normal MT + chunked streaming TTS.
  const mtRes = await translateText(job.text, job.srcLang, job.tgtLang);
  self.postMessage({
    type: "final_translation",
    turnId: job.turnId,
    sourceText: job.text,
    translatedText: mtRes.translatedText,
    srcLang: job.srcLang,
    tgtLang: job.tgtLang,
    mtMs: mtRes.mtMs,
    mtEngine: mtRes.engine,
    speculativeHit: false,
  });

  const chunks = splitTtsChunks(mtRes.translatedText);
  let sampleRate = 16000;
  for (let i = 0; i < chunks.length; i += 1) {
    const synth = await synthesizeTtsChunk(chunks[i], job.tgtLang);
    if (!synth) continue;
    sampleRate = synth.sampleRate;
    totalTtsMs += synth.ttsMs;
    allSamples.push(synth.samples);
    postAudioChunk(job.turnId, i, chunks.length, false, synth.samples, sampleRate, synth.ttsMs);
  }
  postAudioComplete(job.turnId, allSamples, sampleRate, totalTtsMs, false);
}

async function drainQueue() {
  if (drainingQueue) return;
  drainingQueue = true;
  try {
    while (workQueue.length > 0) {
      const job = workQueue.shift();
      try {
        await processJob(job);
      } catch (err) {
        self.postMessage({
          type: "turn_error",
          turnId: job.turnId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    drainingQueue = false;
  }
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    if (msg.type === "warmup") {
      speculatedSinceLastTurn = false;
      const src = msg.srcLang || "mr";
      const tgt = msg.tgtLang || "hi";
      const nativeAvail = await getNativeAvailability(src, tgt);
      if (nativeAvail !== "available") {
        const dir = resolveMtDirection(src, tgt);
        if (dir) await ensureMtDirection(dir);
      }
      await ensureTts(tgt);
      self.postMessage({ type: "ready" });
    } else if (msg.type === "translate_partial") {
      if (speculating || drainingQueue || workQueue.length > 0) return;
      const res = await translateText(msg.text, msg.srcLang, msg.tgtLang, {
        onlyIfLoaded: true,
      });
      if (res) {
        self.postMessage({
          type: "partial_result",
          reqId: msg.reqId,
          sourceText: msg.text,
          translatedText: res.translatedText,
          srcLang: msg.srcLang,
          tgtLang: msg.tgtLang,
          mtMs: res.mtMs,
          mtEngine: res.engine,
        });
      }
    } else if (msg.type === "speculate_clause") {
      await handleSpeculateClause(msg);
    } else if (msg.type === "translate_and_speak") {
      workQueue.push(msg);
      drainQueue();
    } else if (msg.type === "clear_queue") {
      for (const job of workQueue) self.postMessage({ type: "turn_cancelled", turnId: job.turnId });
      workQueue.length = 0;
      clearSpecCache();
      speculatedSinceLastTurn = false;
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
