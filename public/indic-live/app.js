import { PcmCapture, VoicePlayer } from "./audio_capture.js";
import { extractStableSovClause } from "./lid_logic.js";
import { trimAndEncodeTurnWav } from "./wav_utils.js";

const els = {
  connPill: document.getElementById("conn-pill"),
  tabTranslate: document.getElementById("tab-translate"),
  tabHistory: document.getElementById("tab-history"),
  panelTranslate: document.getElementById("panel-translate"),
  panelHistory: document.getElementById("panel-history"),
  historyCount: document.getElementById("history-count"),
  srcLang: document.getElementById("src-lang"),
  talkBtn: document.getElementById("talk-btn"),
  talkLabel: document.getElementById("talk-label"),
  meterFill: document.getElementById("meter-fill"),
  errorBox: document.getElementById("error-box"),
  liveLangLabel: document.getElementById("live-lang-label"),
  audioState: document.getElementById("audio-state"),
  stopAudioBtn: document.getElementById("stop-audio-btn"),
  replayBtn: document.getElementById("replay-btn"),
  progressWrap: document.getElementById("progress-wrap"),
  progressLabel: document.getElementById("progress-label"),
  progressPct: document.getElementById("progress-pct"),
  progressFill: document.getElementById("progress-fill"),
  liveSrc: document.getElementById("live-src"),
  liveTgt: document.getElementById("live-tgt"),
  clearBtn: document.getElementById("clear-btn"),
  historyList: document.getElementById("history-list"),
  emptyMsg: document.getElementById("empty-msg"),
  segBtns: Array.from(document.querySelectorAll(".seg-btn")),
};

const state = {
  asrReady: false,
  mtAlive: false, // the translator has answered at least once
  mtFailed: false, // the translator could not load, so nothing can be translated
  tgtLang: "hi",
  turnId: 0,
  partialReqId: 0,
  turnCount: 0,
  turnChunks: [],
  prevOpenWords: [],
  speculatedPrefixes: new Set(),
  speculatedThisTurn: false,
  silencedThrough: 0, // turns up to this id were stopped by the user
  starting: false,
  turnMeta: new Map(), // turnId -> { card, srcLang, tgtLang, text }
};

const asrWorker = new Worker(new URL("./asr_worker.js", import.meta.url), { type: "module" });
const mtWorker = new Worker(new URL("./mt_tts_worker.js", import.meta.url), { type: "module" });

const player = new VoicePlayer({
  onPlaybackState: (label, errMsg) => {
    if (els.audioState) els.audioState.textContent = `Audio: ${label}`;
    if (els.stopAudioBtn) {
      const active = label.startsWith("Playing") || label === "Speaking";
      els.stopAudioBtn.disabled = !active;
    }
    if (errMsg) showError(errMsg);
  },
});

const capture = new PcmCapture({
  onChunk: (pcmFloat32) => {
    // Keep a local copy for the saved original voice recording in History.
    state.turnChunks.push(pcmFloat32.slice());
    if (state.turnChunks.length > 500) {
      state.turnChunks.shift();
    }
    asrWorker.postMessage({ type: "audio", pcm: pcmFloat32 }, [pcmFloat32.buffer]);
  },
  onLevel: (level) => {
    els.meterFill.style.width = `${Math.round(level * 100)}%`;
  },
});

function showError(msg) {
  els.errorBox.textContent = msg;
  els.errorBox.hidden = false;
}

function clearError() {
  els.errorBox.hidden = true;
  els.errorBox.textContent = "";
}

function setProgress(label, pct, visible = true) {
  els.progressWrap.hidden = !visible;
  if (visible) {
    els.progressLabel.textContent = label;
    els.progressPct.textContent = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
    els.progressFill.style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  }
}

function setLiveTgt(text) {
  els.liveTgt.textContent = text;
  els.liveTgt.classList.remove("placeholder");
}

function setPill(text, tone) {
  els.connPill.textContent = text;
  els.connPill.className = `pill pill-${tone}`;
}

function setTab(tabName) {
  const isTranslate = tabName === "translate";
  els.tabTranslate.classList.toggle("active", isTranslate);
  els.tabTranslate.setAttribute("aria-selected", String(isTranslate));
  els.tabHistory.classList.toggle("active", !isTranslate);
  els.tabHistory.setAttribute("aria-selected", String(!isTranslate));
  els.tabTranslate.tabIndex = isTranslate ? 0 : -1;
  els.tabHistory.tabIndex = isTranslate ? -1 : 0;
  els.panelTranslate.hidden = !isTranslate;
  els.panelHistory.hidden = isTranslate;
}

function updateHistoryCount() {
  if (els.historyCount) els.historyCount.textContent = String(state.turnCount);
  if (els.clearBtn) els.clearBtn.disabled = state.turnCount === 0;
}

function formatPairLabel(srcCode, tgtCode) {
  const tgtLabel = tgtCode === "en" ? "EN" : "HI";
  return `${String(srcCode || "").toUpperCase()} → ${tgtLabel}`;
}

function formatTimeNow() {
  return new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function createHistoryCard({ turnId, sourceText, srcLang, tgtLang, originalWavUrl }) {
  if (els.emptyMsg) {
    els.emptyMsg.remove();
    els.emptyMsg = null;
  }

  const card = document.createElement("article");
  card.className = "turn";
  card.dataset.turnId = String(turnId);

  const meta = document.createElement("div");
  meta.className = "turn-meta mono";
  const pairSpan = document.createElement("span");
  pairSpan.textContent = formatPairLabel(srcLang, tgtLang);
  const timeSpan = document.createElement("span");
  timeSpan.textContent = formatTimeNow();
  meta.append(pairSpan, timeSpan);

  const origBlock = document.createElement("div");
  origBlock.className = "turn-block";
  const origLabel = document.createElement("span");
  origLabel.className = "block-label";
  origLabel.textContent = "Original";
  const srcP = document.createElement("p");
  srcP.className = "turn-src";
  srcP.textContent = sourceText;
  origBlock.append(origLabel, srcP);
  if (originalWavUrl) {
    const origAudio = document.createElement("audio");
    origAudio.controls = true;
    origAudio.preload = "metadata";
    origAudio.src = originalWavUrl;
    origAudio.setAttribute("aria-label", "Original voice recording");
    origBlock.appendChild(origAudio);
  }

  const tgtBlock = document.createElement("div");
  tgtBlock.className = "turn-block turn-block-tgt";
  const tgtLabel = document.createElement("span");
  tgtLabel.className = "block-label";
  tgtLabel.textContent = "Translation";
  const tgtP = document.createElement("p");
  tgtP.className = "turn-tgt";
  tgtP.textContent = "Translating…";
  const pending = document.createElement("span");
  pending.className = "turn-audio-pending mono small muted";
  pending.textContent = "Translating and generating voice…";
  tgtBlock.append(tgtLabel, tgtP, pending);

  card.append(meta, origBlock, tgtBlock);
  els.historyList.prepend(card);
  state.turnCount += 1;
  updateHistoryCount();
  state.turnMeta.set(turnId, { card, srcLang, tgtLang, text: sourceText });
}

function resetSpeculationState() {
  state.prevOpenWords = [];
  state.speculatedPrefixes = new Set();
  state.speculatedThisTurn = false;
}

function handleCommittedSpeech(sourceText, srcLang) {
  state.turnId += 1;
  const turnId = state.turnId;
  const wavBuf = trimAndEncodeTurnWav(state.turnChunks, 16000);
  state.turnChunks = [];
  resetSpeculationState();
  const origUrl = wavBuf
    ? player.trackObjectUrl(URL.createObjectURL(new Blob([wavBuf], { type: "audio/wav" })))
    : null;

  els.liveLangLabel.textContent = formatPairLabel(srcLang, state.tgtLang);
  els.liveSrc.textContent = sourceText;
  setLiveTgt("Translating…");
  els.audioState.textContent = "Audio: generating";

  createHistoryCard({
    turnId,
    sourceText,
    srcLang,
    tgtLang: state.tgtLang,
    originalWavUrl: origUrl,
  });

  if (state.mtFailed) {
    markTurnUntranslated(turnId);
    return;
  }

  mtWorker.postMessage({
    type: "translate_and_speak",
    turnId,
    text: sourceText,
    srcLang,
    tgtLang: state.tgtLang,
  });
}

asrWorker.onmessage = (event) => {
  const msg = event.data || {};
  if (msg.type === "progress") {
    if (!state.asrReady || !msg.cached) {
      setProgress(msg.label, msg.pct, msg.pct < 100);
    }
  } else if (msg.type === "ready") {
    state.asrReady = true;
    setProgress("", 100, false);
    if (state.mtFailed) return;
    setPill("Ready", "green");
    els.talkBtn.disabled = false;
    els.talkLabel.textContent = "Speak";
  } else if (msg.type === "lid") {
    const pct = Math.round((msg.probability || 0) * 100);
    els.liveLangLabel.textContent = `Detected ${String(msg.srcLang || "").toUpperCase()} (${pct}%), loading…`;
    mtWorker.postMessage({
      type: "warmup",
      srcLang: msg.srcLang,
      tgtLang: state.tgtLang,
    });
  } else if (msg.type === "lid_uncertain") {
    els.liveLangLabel.textContent = "Ready";
    showError(
      msg.message ||
        "Could not detect language — speak a bit longer or select your language above."
    );
  } else if (msg.type === "partial") {
    els.liveLangLabel.textContent = formatPairLabel(msg.srcLang, state.tgtLang);
    els.liveSrc.textContent = msg.text;
    state.partialReqId += 1;
    const openWords = String(msg.openText || "").trim().split(/\s+/).filter(Boolean);
    const fullWords = String(msg.text || "").trim().split(/\s+/).filter(Boolean);
    const currWords = openWords.length >= 4 ? openWords : fullWords;
    if (currWords.length > 0) {
      const clause = extractStableSovClause(state.prevOpenWords, currWords, msg.srcLang);
      state.prevOpenWords = currWords;
      if (
        !state.speculatedThisTurn &&
        clause &&
        !state.speculatedPrefixes.has(clause.clauseText)
      ) {
        state.speculatedThisTurn = true;
        state.speculatedPrefixes.add(clause.clauseText);
        mtWorker.postMessage({
          type: "speculate_clause",
          clauseText: clause.clauseText,
          srcLang: msg.srcLang,
          tgtLang: state.tgtLang,
        });
      }
    }
    mtWorker.postMessage({
      type: "translate_partial",
      reqId: state.partialReqId,
      text: msg.text,
      srcLang: msg.srcLang,
      tgtLang: state.tgtLang,
    });
  } else if (msg.type === "commit") {
    handleCommittedSpeech(msg.text, msg.srcLang);
  } else if (msg.type === "error") {
    setProgress("", 0, false);
    showError(msg.message || "Speech engine error.");
    if (!state.asrReady) bootFailed();
    if (capture.running) stopListening();
  }
};

mtWorker.onmessage = (event) => {
  state.mtAlive = true;
  const msg = event.data || {};
  if (msg.type === "progress") {
    setProgress(msg.label, msg.pct, msg.pct < 100);
  } else if (msg.type === "partial_result") {
    if (msg.reqId === state.partialReqId && msg.translatedText) {
      setLiveTgt(msg.translatedText);
    }
  } else if (msg.type === "final_translation") {
    setProgress("", 100, false);
    els.liveLangLabel.textContent = formatPairLabel(msg.srcLang, msg.tgtLang);
    els.liveSrc.textContent = msg.sourceText;
    setLiveTgt(msg.translatedText);
    const entry = state.turnMeta.get(msg.turnId);
    if (entry) {
      entry.translatedText = msg.translatedText;
      const tgtP = entry.card.querySelector(".turn-tgt");
      if (tgtP) tgtP.textContent = msg.translatedText;
      const pending = entry.card.querySelector(".turn-audio-pending");
      if (pending) pending.textContent = "Generating voice…";
    }
  } else if (msg.type === "final_audio_chunk") {
    setProgress("", 100, false);
    if (msg.turnId <= state.silencedThrough) return;
    player.enqueueStreamChunk(msg.wavBuffer);
    const entry = state.turnMeta.get(msg.turnId);
    if (entry) {
      const pending = entry.card.querySelector(".turn-audio-pending");
      if (pending) pending.textContent = "Playing audio…";
    }
  } else if (msg.type === "final_audio_complete") {
    setProgress("", 100, false);
    const blobUrl = player.setLastCompletedWav(msg.wavBuffer);
    if (els.replayBtn) els.replayBtn.disabled = false;
    attachTurnAudioElement(msg.turnId, blobUrl);
  } else if (msg.type === "final_audio") {
    setProgress("", 100, false);
    const blobUrl = player.enqueueWavBuffer(msg.wavBuffer);
    if (els.replayBtn) els.replayBtn.disabled = false;
    attachTurnAudioElement(msg.turnId, blobUrl);
  } else if (msg.type === "audio_error" || msg.type === "turn_error") {
    setProgress("", 0, false);
    const entry = state.turnMeta.get(msg.turnId);
    if (entry) {
      const pending = entry.card.querySelector(".turn-audio-pending");
      if (pending) pending.textContent = msg.message || "Audio unavailable";
      if (!entry.translatedText) markTurnUntranslated(msg.turnId);
    }
    if (msg.type === "audio_error" && entry?.translatedText) {
      if (msg.turnId > state.silencedThrough) {
        player.speakNativeFallback(entry.translatedText, entry.tgtLang);
      }
    } else if (msg.message) {
      showError(msg.message);
    }
  } else if (msg.type === "turn_cancelled") {
    markTurnUntranslated(msg.turnId);
  } else if (msg.type === "error") {
    setProgress("", 0, false);
    showError(msg.message || "Translation engine error.");
  }
};

function attachTurnAudioElement(turnId, blobUrl) {
  const entry = state.turnMeta.get(turnId);
  if (!entry || !blobUrl) return;
  const tgtBlock = entry.card.querySelector(".turn-block-tgt") || entry.card;
  const pending = entry.card.querySelector(".turn-audio-pending");
  const audioEl = document.createElement("audio");
  audioEl.controls = true;
  audioEl.preload = "auto";
  audioEl.src = blobUrl;
  audioEl.setAttribute("aria-label", "Translated voice audio");
  if (pending) {
    pending.replaceWith(audioEl);
  } else {
    tgtBlock.appendChild(audioEl);
  }
}

// The language is fixed when listening starts, so the menu is locked until it stops.
function stopListening() {
  capture.stop();
  els.talkBtn.classList.remove("listening");
  els.talkLabel.textContent = "Speak";
  els.srcLang.disabled = false;
  setPill("Ready", "green");
}

function micErrorMessage(err) {
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "The microphone is blocked. Allow it for this site in your browser's address bar or site settings, then press Speak again.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No microphone was found. Connect one, then press Speak again.";
    case "NotReadableError":
    case "AbortError":
      return "The microphone could not be opened. Close other apps that may be using it, then press Speak again.";
    default:
      return err instanceof Error ? err.message : String(err);
  }
}

async function toggleMic() {
  if (!state.asrReady || state.starting) return;
  clearError();
  player.unlockAudio();

  if (capture.running) {
    stopListening();
    asrWorker.postMessage({ type: "finish" });
  } else {
    state.starting = true;
    els.srcLang.disabled = true;
    try {
      state.turnChunks = [];
      resetSpeculationState();
      const src = els.srcLang.value;
      if (src === "auto") {
        els.liveLangLabel.textContent = "Detecting language…";
      } else {
        // Warm up translator + voice immediately only when user selected a specific language.
        mtWorker.postMessage({
          type: "warmup",
          srcLang: src,
          tgtLang: state.tgtLang,
        });
      }
      await capture.start();
      if (state.mtFailed) {
        capture.stop();
        els.srcLang.disabled = false;
        return;
      }
      asrWorker.postMessage({ type: "start", srcLang: src });
      els.talkBtn.classList.add("listening");
      els.talkLabel.textContent = "Listening… press to stop";
      setPill("Listening", "accent");
    } catch (err) {
      capture.stop();
      els.srcLang.disabled = false;
      syncLangLabel();
      showError(micErrorMessage(err));
    } finally {
      state.starting = false;
    }
  }
}

els.tabTranslate.addEventListener("click", () => setTab("translate"));
els.tabHistory.addEventListener("click", () => setTab("history"));
for (const tab of [els.tabTranslate, els.tabHistory]) {
  tab.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = tab === els.tabTranslate ? els.tabHistory : els.tabTranslate;
    const target = event.key === "Home" ? els.tabTranslate : event.key === "End" ? els.tabHistory : next;
    setTab(target.dataset.tab);
    target.focus();
  });
}
els.talkBtn.addEventListener("click", toggleMic);

const STORAGE_SRC_KEY = "indic-live:srcLang";
const STORAGE_TGT_KEY = "indic-live:tgtLang";
const DEFAULT_SRC_LANG = "ta";
const DEFAULT_TGT_LANG = "hi";

function readStoredLang(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredLang(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function isValidSrcOption(value) {
  return Boolean(value && Array.from(els.srcLang.options).some((opt) => opt.value === value));
}

function syncLangLabel() {
  if (!els.liveLangLabel) return;
  els.liveLangLabel.textContent =
    els.srcLang.value === "auto"
      ? "Auto-detect"
      : formatPairLabel(els.srcLang.value, state.tgtLang);
}

function restoreSavedLanguages() {
  const savedSrc = readStoredLang(STORAGE_SRC_KEY);
  els.srcLang.value = isValidSrcOption(savedSrc) ? savedSrc : DEFAULT_SRC_LANG;
  const savedTgt = readStoredLang(STORAGE_TGT_KEY);
  state.tgtLang = savedTgt === "en" || savedTgt === "hi" ? savedTgt : DEFAULT_TGT_LANG;
  els.segBtns.forEach((btn) => {
    const on = btn.dataset.tgt === state.tgtLang;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", String(on));
  });
  syncLangLabel();
}

els.srcLang.addEventListener("change", () => {
  const val = els.srcLang.value;
  writeStoredLang(STORAGE_SRC_KEY, val);
  syncLangLabel();
  if (state.asrReady && val !== "auto") {
    asrWorker.postMessage({ type: "preload_pack", lang: val });
  }
});

els.segBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    state.tgtLang = btn.dataset.tgt;
    writeStoredLang(STORAGE_TGT_KEY, state.tgtLang);
    els.segBtns.forEach((b) => {
      b.classList.toggle("active", b === btn);
      b.setAttribute("aria-pressed", String(b === btn));
    });
    syncLangLabel();
  });
});

restoreSavedLanguages();

els.stopAudioBtn?.addEventListener("click", () => {
  player.interrupt();
  state.silencedThrough = state.turnId;
  mtWorker.postMessage({ type: "clear_queue" });
  if (els.stopAudioBtn) els.stopAudioBtn.disabled = true;
});

els.replayBtn?.addEventListener("click", () => {
  clearError();
  player.replayLast();
});

els.historyList.addEventListener(
  "play",
  (event) => {
    const active = event.target;
    if (!(active instanceof HTMLAudioElement)) return;
    player.interrupt();
    for (const el of els.historyList.querySelectorAll("audio")) {
      if (el !== active && !el.paused) el.pause();
    }
  },
  true
);

els.clearBtn.addEventListener("click", () => {
  if (state.turnCount === 0) return;
  const n = state.turnCount;
  if (!window.confirm(`Delete ${n === 1 ? "this recording" : `all ${n} recordings`} and translations?`)) return;
  player.interrupt();
  state.silencedThrough = state.turnId;
  mtWorker.postMessage({ type: "clear_queue" });
  player.clearObjectUrls();
  if (els.stopAudioBtn) els.stopAudioBtn.disabled = true;
  if (els.replayBtn) els.replayBtn.disabled = true;
  if (els.audioState) els.audioState.textContent = "Audio: idle";
  state.turnMeta.clear();
  state.turnCount = 0;
  updateHistoryCount();
  els.historyList.innerHTML = "";
  const emptyCard = document.createElement("div");
  emptyCard.className = "card empty-card";
  emptyCard.id = "empty-msg";
  const msg = document.createElement("p");
  msg.className = "small muted";
  msg.textContent = "No recordings yet. Switch to Translate and tap Speak.";
  emptyCard.appendChild(msg);
  els.historyList.appendChild(emptyCard);
  els.emptyMsg = emptyCard;
});

function bootFailed(label = "Speech engine did not load") {
  setPill("Unavailable", "red");
  els.talkBtn.disabled = true;
  els.talkLabel.textContent = label;
}

// Without the translator every turn would wait forever, so stop listening, turn
// Speak off and close any turn that is still waiting.
function translatorFailed() {
  state.mtFailed = true;
  if (capture.running) {
    stopListening();
    asrWorker.postMessage({ type: "finish" });
  }
  bootFailed("Translator did not load");
  for (const turnId of state.turnMeta.keys()) markTurnUntranslated(turnId);
}

function markTurnUntranslated(turnId) {
  const entry = state.turnMeta.get(turnId);
  if (!entry || entry.translatedText) return;
  const tgtP = entry.card.querySelector(".turn-tgt");
  if (tgtP) tgtP.textContent = "Not translated";
  entry.card.querySelector(".turn-audio-pending")?.remove();
  if (turnId !== state.turnId) return;
  setLiveTgt("Not translated");
  els.audioState.textContent = "Audio: idle";
}

asrWorker.addEventListener("error", (event) => {
  event.preventDefault();
  setProgress("", 0, false);
  showError("The speech engine could not start. Check your connection and reload the page. It needs a recent Chrome, Edge, Safari or Firefox.");
  if (!state.asrReady) bootFailed();
});
mtWorker.addEventListener("error", (event) => {
  event.preventDefault();
  setProgress("", 0, false);
  if (state.mtAlive) {
    showError("The translator hit a problem. Reload the page if translations stop.");
    return;
  }
  showError("The translator could not start. Check your connection and reload the page.");
  translatorFailed();
});

// Boot the lightweight speech engine (~6 MB, cached after first visit).
asrWorker.postMessage({ type: "init" });
