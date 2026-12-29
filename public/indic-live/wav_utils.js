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
