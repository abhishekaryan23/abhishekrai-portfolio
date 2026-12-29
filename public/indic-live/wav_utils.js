/**
 * Pure JS RIFF/WAVE Int16 encoder and per-turn silence trimmer.
 */

export function encodeWavInt16(float32Samples, sampleRate = 16000) {
  const numSamples = float32Samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // linear PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, float32Samples[i]));
    const pcm = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, pcm, true);
    offset += 2;
  }
  return buffer;
}

export function trimAndEncodeTurnWav(chunks, sampleRate = 16000) {
  if (!chunks || chunks.length === 0) {
    return null;
  }
  let total = 0;
  for (const c of chunks) {
    total += c.length;
  }
  if (total === 0) {
    return null;
  }

  let merged = new Float32Array(total);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.length;
  }

  const maxSamples = 60 * sampleRate;
  if (merged.length > maxSamples) {
    merged = merged.subarray(merged.length - maxSamples);
  }

  let firstActive = -1;
  let lastActive = -1;
  for (let i = 0; i < merged.length; i += 1) {
    if (Math.abs(merged[i]) > 0.01) {
      if (firstActive === -1) firstActive = i;
      lastActive = i;
    }
  }

  if (firstActive !== -1 && lastActive >= firstActive) {
    const pad = Math.floor(0.2 * sampleRate);
    const start = Math.max(0, firstActive - pad);
    const end = Math.min(merged.length, lastActive + pad + 1);
    merged = merged.subarray(start, end);
  }

  return encodeWavInt16(merged, sampleRate);
}

function findNearestZeroCrossing(samples, targetIdx, searchWindow) {
  const len = samples.length;
  if (len === 0) return 0;
  const clamped = Math.max(0, Math.min(len - 1, targetIdx));
  const lo = Math.max(0, clamped - searchWindow);
  const hi = Math.min(len - 1, clamped + searchWindow);

  let bestIdx = clamped;
  let bestDist = Infinity;
  for (let i = lo; i < hi; i += 1) {
    const a = samples[i];
    const b = samples[i + 1];
    if ((a <= 0 && b >= 0) || (a >= 0 && b <= 0)) {
      const dist = Math.abs(i - clamped);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = Math.abs(a) <= Math.abs(b) ? i : i + 1;
      }
    }
  }
  return bestIdx;
}

export function trimEdgeSilence(samples, sampleRate = 16000, threshold = 0.008, keepPadSec = 0.04) {
  if (!samples || samples.length === 0) {
    return new Float32Array(0);
  }
  let first = -1;
  let last = -1;
  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i]) > threshold) {
      if (first === -1) first = i;
      last = i;
    }
  }
  if (first === -1 || last < first) {
    return new Float32Array(0);
  }

  const pad = Math.floor(keepPadSec * sampleRate);
  const snapWin = Math.max(16, Math.floor(0.01 * sampleRate));
  const rawStart = Math.max(0, first - pad);
  const rawEnd = Math.min(samples.length - 1, last + pad);
  const start = findNearestZeroCrossing(samples, rawStart, snapWin);
  const end = findNearestZeroCrossing(samples, rawEnd, snapWin);
  if (end <= start) {
    return new Float32Array(0);
  }
  return samples.subarray(start, end + 1);
}

export function concatFloat32Arrays(arrays, pauseSamples = 0) {
  if (!Array.isArray(arrays) || arrays.length === 0) {
    return new Float32Array(0);
  }
  const nonEmpty = arrays.filter((a) => a && a.length > 0);
  if (nonEmpty.length === 0) {
    return new Float32Array(0);
  }
  const gap = Math.max(0, Math.floor(pauseSamples));
  let total = gap * Math.max(0, nonEmpty.length - 1);
  for (const a of nonEmpty) {
    total += a.length;
  }
  const out = new Float32Array(total);
  let pos = 0;
  for (let i = 0; i < nonEmpty.length; i += 1) {
    out.set(nonEmpty[i], pos);
    pos += nonEmpty[i].length;
    if (i < nonEmpty.length - 1 && gap > 0) {
      pos += gap;
    }
  }
  return out;
}

function applyRaisedCosineFades(samples, fadeSamples) {
  const copy = new Float32Array(samples);
  const n = Math.min(fadeSamples, Math.floor(copy.length / 2));
  for (let i = 0; i < n; i += 1) {
    const gain = 0.5 * (1 - Math.cos((Math.PI * i) / Math.max(1, n)));
    copy[i] *= gain;
    copy[copy.length - 1 - i] *= gain;
  }
  return copy;
}

export function stitchSpeechChunks(arrays, sampleRate = 16000, gapSec = 0.085, fadeSec = 0.012) {
  if (!Array.isArray(arrays) || arrays.length === 0) {
    return new Float32Array(0);
  }
  const fadeSamples = Math.max(0, Math.floor(fadeSec * sampleRate));
  const pauseSamples = Math.max(0, Math.floor(gapSec * sampleRate));
  const processed = [];

  for (let i = 0; i < arrays.length; i += 1) {
    const raw = arrays[i];
    if (!raw || raw.length === 0) continue;
    const trimmed = trimEdgeSilence(raw, sampleRate);
    if (trimmed.length === 0) continue;
    processed.push(applyRaisedCosineFades(trimmed, fadeSamples));
  }

  return concatFloat32Arrays(processed, pauseSamples);
}
