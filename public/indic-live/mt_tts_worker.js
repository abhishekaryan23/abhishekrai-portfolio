/**
 * Dedicated Web Worker running IndicTrans2 ONNX INT8 (WASM) + MMS-TTS q8 ONNX (WASM).
 *
 * Uses single-threaded WASM EP so:
 *  - No COOP/COEP headers are required on static hosts (GitHub Pages / Cloudflare Pages).
 *  - External .data sidecars load reliably.
 *  - Quantized INT8 IndicTrans2 weights avoid known WebGPU accuracy corruption.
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
import { fetchCachedArrayBuffer, fetchCachedJson } from "./model_cache.js";
import { transliterate } from "./transliterate.js";
import { encodeWavInt16 } from "./wav_utils.js";

const ORT_WASM_PATHS = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/";
ort.env.wasm.wasmPaths = ORT_WASM_PATHS;
ort.env.wasm.numThreads = 1;

env.allowLocalModels = false;
env.allowRemoteModels = true;
env.backends.onnx.wasm.wasmPaths = ORT_WASM_PATHS;
env.backends.onnx.wasm.numThreads = 1;

const MAX_NEW_TOKENS = 96;
const NO_REPEAT_NGRAM = 3;
const CACHE_LIMIT = 256;

let activeDirection = null;
let mtState = null; // { enc, dec, decPast, srcTok, tgtTok, meta, genCfg, numLayers }
const ttsCache = new Map(); // tgtCode -> { session, vocab, sampleRate }
const mtLru = new Map(); // key -> translatedText

const workQueue = [];
let drainingQueue = false;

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

  const enc = await ort.InferenceSession.create(encOnnx, {
    executionProviders: ["wasm"],
    externalData: encExternal,
  });
  const dec = await ort.InferenceSession.create(decOnnx, {
    executionProviders: ["wasm"],
    externalData: decExternal,
  });
  const decPast = await ort.InferenceSession.create(decPastOnnx, {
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

  const encOut = await state.enc.run({
    input_ids: inputTensor,
    attention_mask: attnTensor,
  });
  const encHidden = encOut.last_hidden_state;

  const decoderStartId = BigInt(state.genCfg.decoder_start_token_id ?? 2);
  const eosId = Number(state.genCfg.eos_token_id ?? 2);

  let decoderInputIds = new ort.Tensor("int64", BigInt64Array.from([decoderStartId]), [1, 1]);
  const outputIds = [Number(decoderStartId)];
  let pastOutputs = null;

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

    pastOutputs = decOut;
    outputIds.push(nextId);
    if (nextId === eosId) {
      break;
    }
    decoderInputIds = new ort.Tensor("int64", BigInt64Array.from([BigInt(nextId)]), [1, 1]);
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
  if (!cleaned) return { translatedText: "", mtMs: 0 };

  const srcFlores = getFloresCode(srcCode);
  const tgtFlores = getFloresCode(tgtCode);
  if (!srcFlores || !tgtFlores || srcFlores === tgtFlores) {
    return { translatedText: cleaned, mtMs: 0 };
  }

  const direction = resolveMtDirection(srcCode, tgtCode);
  const cacheKey = `${direction}|${srcFlores}|${tgtFlores}|${cleaned}`;
  const cached = lruGet(cacheKey);
  if (cached !== null) {
    return { translatedText: cached, mtMs: 0.1 };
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
  lruSet(cacheKey, decoded);
  return { translatedText: decoded, mtMs };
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
  const session = await ort.InferenceSession.create(modelBytes, {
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

async function synthesizeTts(text, tgtCode) {
  const cleaned = String(text || "").trim();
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

  const out = await engine.session.run(feed);
  const waveTensor = out.waveform || out[engine.session.outputNames[0]];
  const samples = waveTensor.data;
  const wavBuffer = encodeWavInt16(samples, engine.sampleRate);
  return { wavBuffer, ttsMs: performance.now() - t0 };
}

async function drainQueue() {
  if (drainingQueue) return;
  drainingQueue = true;
  try {
    while (workQueue.length > 0) {
      const job = workQueue.shift();
      try {
        const { translatedText, mtMs } = await translateText(
          job.text,
          job.srcLang,
          job.tgtLang
        );
        self.postMessage({
          type: "final_translation",
          turnId: job.turnId,
          sourceText: job.text,
          translatedText,
          srcLang: job.srcLang,
          tgtLang: job.tgtLang,
          mtMs,
        });

        try {
          const synth = await synthesizeTts(translatedText, job.tgtLang);
          if (synth?.wavBuffer) {
            self.postMessage(
              {
                type: "final_audio",
                turnId: job.turnId,
                wavBuffer: synth.wavBuffer,
                ttsMs: synth.ttsMs,
              },
              [synth.wavBuffer]
            );
          } else {
            self.postMessage({
              type: "audio_error",
              turnId: job.turnId,
              message: "Could not synthesize audio for this phrase.",
            });
          }
        } catch (ttsErr) {
          self.postMessage({
            type: "audio_error",
            turnId: job.turnId,
            message: ttsErr instanceof Error ? ttsErr.message : String(ttsErr),
          });
        }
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
      const dir = resolveMtDirection(msg.srcLang || "mr", msg.tgtLang || "hi");
      if (dir) await ensureMtDirection(dir);
      await ensureTts(msg.tgtLang || "hi");
      self.postMessage({ type: "ready" });
    } else if (msg.type === "translate_partial") {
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
        });
      }
    } else if (msg.type === "translate_and_speak") {
      workQueue.push(msg);
      drainQueue();
    } else if (msg.type === "clear_queue") {
      workQueue.length = 0;
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
