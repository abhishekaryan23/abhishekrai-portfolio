/**
 * Microphone 16 kHz mono Float32 capture and mobile-safe audio playback queue.
 */

const TARGET_SR = 16000;
const SILENT_WAV_DATA_URL =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

export function downsampleLinear(input, inputRate, targetRate = TARGET_SR) {
  if (inputRate === targetRate) {
    return input.slice();
  }
  const ratio = inputRate / targetRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] || 0;
    const b = input[Math.min(idx + 1, input.length - 1)] || 0;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export class PcmCapture {
  constructor({ onChunk, onLevel }) {
    this.onChunk = onChunk;
    this.onLevel = onLevel;
    this.audioCtx = null;
    this.stream = null;
    this.source = null;
    this.processor = null;
    this.workletNode = null;
    this.silentGain = null;
    this.wakeLock = null;
    this.running = false;
    this._onStateChange = () => {
      if (
        this.running &&
        this.audioCtx &&
        (this.audioCtx.state === "suspended" || this.audioCtx.state === "interrupted")
      ) {
        this.audioCtx.resume().catch(() => {});
      }
    };
    this._onVisibilityChange = () => {
      if (this.running && document.visibilityState === "visible") {
        this._acquireWakeLock();
        this._onStateChange();
      }
    };
  }

  _handleRawFrame(raw) {
    if (!this.running || !this.audioCtx || !raw || raw.length === 0) return;
    const resampled = downsampleLinear(raw, this.audioCtx.sampleRate, TARGET_SR);

    let sumSq = 0;
    for (let i = 0; i < resampled.length; i += 1) {
      sumSq += resampled[i] * resampled[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, resampled.length));
    this.onLevel?.(Math.min(1, rms * 10));
    this.onChunk?.(resampled);
  }

  async _acquireWakeLock() {
    if (!navigator.wakeLock || typeof navigator.wakeLock.request !== "function") {
      return;
    }
    try {
      if (this.wakeLock && !this.wakeLock.released) return;
      const sentinel = await navigator.wakeLock.request("screen");
      this.wakeLock = sentinel;
      sentinel.addEventListener?.("release", () => {
        if (this.wakeLock === sentinel) this.wakeLock = null;
      });
    } catch {
      // Wake Lock may be denied by battery saver or unsupported browser.
    }
  }

  _releaseWakeLock() {
    if (!this.wakeLock) return;
    const lock = this.wakeLock;
    this.wakeLock = null;
    try {
      lock.release().catch(() => {});
    } catch {
      // Ignore release errors.
    }
  }

  async start() {
    if (this.running) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Microphone access requires HTTPS or localhost.");
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.audioCtx = new AudioCtx();
    this.audioCtx.addEventListener?.("statechange", this._onStateChange);
    if (this.audioCtx.state === "suspended" || this.audioCtx.state === "interrupted") {
      await this.audioCtx.resume();
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.source = this.audioCtx.createMediaStreamSource(this.stream);
    // Zero-gain sink keeps capture silent and avoids speaker feedback.
    this.silentGain = this.audioCtx.createGain();
    this.silentGain.gain.value = 0;
    this.running = true;

    let captureNode = null;
    if (
      typeof AudioWorkletNode !== "undefined" &&
      this.audioCtx.audioWorklet &&
      typeof this.audioCtx.audioWorklet.addModule === "function"
    ) {
      try {
        const workletUrl = new URL("./pcm_worklet.js", import.meta.url).href;
        await this.audioCtx.audioWorklet.addModule(workletUrl);
        this.workletNode = new AudioWorkletNode(this.audioCtx, "indic-pcm-capture");
        this.workletNode.port.onmessage = (event) => {
          const data = event.data;
          if (data instanceof Float32Array) {
            this._handleRawFrame(data);
          }
        };
        captureNode = this.workletNode;
      } catch {
        this.workletNode = null;
      }
    }

    if (!captureNode) {
      this.processor = this.audioCtx.createScriptProcessor(2048, 1, 1);
      this.processor.onaudioprocess = (event) => {
        this._handleRawFrame(event.inputBuffer.getChannelData(0));
      };
      captureNode = this.processor;
    }

    this.source.connect(captureNode);
    captureNode.connect(this.silentGain);
    this.silentGain.connect(this.audioCtx.destination);

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this._onVisibilityChange);
    }
    await this._acquireWakeLock();
  }

  stop() {
    this.running = false;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this._onVisibilityChange);
    }
    this._releaseWakeLock();
    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // Ignore.
      }
      this.workletNode = null;
    }
    if (this.processor) {
      this.processor.disconnect();
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.silentGain) {
      this.silentGain.disconnect();
      this.silentGain = null;
    }
    if (this.source) {
      this.source.disconnect();
      this.source = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.removeEventListener?.("statechange", this._onStateChange);
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.onLevel?.(0);
  }
}

export class VoicePlayer {
  constructor({ onPlaybackState } = {}) {
    this.onPlaybackState = onPlaybackState || (() => {});
    this.mediaEl = null;
    this.audioCtx = null;
    this.currentSource = null;
    this.queue = [];
    this.objectUrls = new Set();
    this.playing = false;
    this.lastItem = null;
  }

  trackObjectUrl(url) {
    if (url) this.objectUrls.add(url);
    return url;
  }

  clearObjectUrls() {
    for (const url of this.objectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore.
      }
    }
    this.objectUrls.clear();
  }

  _ensureMediaElement() {
    if (!this.mediaEl && typeof Audio !== "undefined") {
      const el = new Audio();
      el.playsInline = true;
      el.preload = "auto";
      el.muted = false;
      el.volume = 1.0;
      this.mediaEl = el;
    }
    return this.mediaEl;
  }

  _ensureContext() {
    if (!this.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.audioCtx = new AudioCtx();
      }
    }
    return this.audioCtx;
  }

  _playingLabel() {
    return this.queue.length > 0 ? `Playing (${this.queue.length} queued)` : "Playing";
  }

  unlockAudio() {
    if (navigator.audioSession) {
      try {
        navigator.audioSession.type = "playback";
      } catch {
        // Ignore.
      }
    }
    const media = this._ensureMediaElement();
    if (media && !this.playing) {
      try {
        media.src = SILENT_WAV_DATA_URL;
        media.muted = false;
        media.volume = 1.0;
        const p = media.play();
        if (p && typeof p.catch === "function") p.catch(() => {});
      } catch {
        // Ignore.
      }
    }
    const ctx = this._ensureContext();
    if (ctx) {
      try {
        if (ctx.state === "suspended") ctx.resume().catch(() => {});
        const silent = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = silent;
        src.connect(ctx.destination);
        src.start(0);
      } catch {
        // Ignore.
      }
    }
  }

  enqueueWavBuffer(wavBuffer) {
    if (!wavBuffer) return null;
    const blob = new Blob([wavBuffer], { type: "audio/wav" });
    const blobUrl = this.trackObjectUrl(URL.createObjectURL(blob));
    const item = { kind: "wav", blobUrl, wavBuffer };
    this.lastItem = item;
    this.queue.push(item);
    if (!this.playing) {
      this._drain();
    } else {
      this.onPlaybackState(this._playingLabel(), null);
    }
    return blobUrl;
  }

  enqueueStreamChunk(wavBuffer) {
    if (!wavBuffer) return null;
    const blob = new Blob([wavBuffer], { type: "audio/wav" });
    const blobUrl = this.trackObjectUrl(URL.createObjectURL(blob));
    const item = { kind: "wav", blobUrl, wavBuffer };
    this.queue.push(item);
    if (!this.playing) {
      this._drain();
    } else {
      this.onPlaybackState(this._playingLabel(), null);
    }
    return blobUrl;
  }

  setLastCompletedWav(wavBuffer) {
    if (!wavBuffer) return null;
    const blob = new Blob([wavBuffer], { type: "audio/wav" });
    const blobUrl = this.trackObjectUrl(URL.createObjectURL(blob));
    this.lastItem = { kind: "wav", blobUrl, wavBuffer };
    return blobUrl;
  }

  speakNativeFallback(text, targetLang) {
    if (!("speechSynthesis" in window) || !text) return;
    try {
      this.lastItem = { kind: "native", text, targetLang };
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = targetLang === "en" ? "en-IN" : "hi-IN";
      utter.onstart = () => this.onPlaybackState("Playing", null);
      utter.onend = () => this.onPlaybackState("Played", null);
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore.
    }
  }

  replayLast() {
    if (!this.lastItem) return false;
    this.unlockAudio();
    this._stopActive();
    this.queue = [];
    if (this.lastItem.kind === "native") {
      this.speakNativeFallback(this.lastItem.text, this.lastItem.targetLang);
      return true;
    }
    this.queue.push(this.lastItem);
    this._drain();
    return true;
  }

  _stopActive() {
    if (this.mediaEl) {
      try {
        this.mediaEl.onplaying = null;
        this.mediaEl.onended = null;
        this.mediaEl.onerror = null;
        this.mediaEl.pause();
        this.mediaEl.currentTime = 0;
      } catch {
        // Ignore.
      }
    }
    if (this.currentSource) {
      try {
        this.currentSource.onended = null;
        this.currentSource.stop(0);
      } catch {
        // Ignore.
      }
      this.currentSource.disconnect();
      this.currentSource = null;
    }
    this.playing = false;
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore.
      }
    }
  }

  async _tryMediaElement(item) {
    const media = this._ensureMediaElement();
    if (!media || !item.blobUrl) return false;
    return await new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        media.onplaying = null;
        media.onended = null;
        media.onerror = null;
      };
      const done = (ok) => {
        if (settled) return;
        settled = true;
        if (!ok) cleanup();
        resolve(ok);
      };
      media.src = item.blobUrl;
      media.currentTime = 0;
      media.muted = false;
      media.volume = 1.0;
      media.onplaying = () => {
        this.onPlaybackState(this._playingLabel(), null);
        done(true);
      };
      media.onended = () => {
        cleanup();
        if (this.queue.length === 0) this.onPlaybackState("Played", null);
        this._drain();
      };
      media.onerror = () => done(false);
      const p = media.play();
      if (p && typeof p.catch === "function") {
        p.then(() => {
          this.onPlaybackState(this._playingLabel(), null);
          done(true);
        }).catch(() => done(false));
      }
    });
  }

  async _tryWebAudio(item) {
    const ctx = this._ensureContext();
    if (!ctx || !item.wavBuffer) return false;
    try {
      if (ctx.state === "suspended") await ctx.resume();
      const audioBuf = await ctx.decodeAudioData(item.wavBuffer.slice(0));
      const source = ctx.createBufferSource();
      source.buffer = audioBuf;
      source.connect(ctx.destination);
      this.currentSource = source;
      this.onPlaybackState(this._playingLabel(), null);
      source.onended = () => {
        if (this.currentSource === source) this.currentSource = null;
        if (this.queue.length === 0) this.onPlaybackState("Played", null);
        this._drain();
      };
      source.start(0);
      return true;
    } catch {
      return false;
    }
  }

  async _drain() {
    if (this.queue.length === 0) {
      this.playing = false;
      this.currentSource = null;
      return;
    }
    this.playing = true;
    const item = this.queue.shift();
    if (await this._tryMediaElement(item)) return;
    if (await this._tryWebAudio(item)) return;
    this.playing = false;
    this.onPlaybackState("Tap Replay", "Browser blocked autoplay. Tap Replay to hear audio.");
  }

  interrupt() {
    this.queue = [];
    this._stopActive();
    this.onPlaybackState("Stopped", null);
  }
}
