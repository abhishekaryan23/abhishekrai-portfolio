/**
 * AudioWorkletProcessor that buffers 128-sample mono frames into 2048-sample
 * Float32Array chunks and transfers them off the audio thread zero-copy.
 */

const CHUNK_SIZE = 2048;

class IndicPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(CHUNK_SIZE);
    this._offset = 0;
  }

  process(inputs) {
    const input = inputs && inputs[0];
    const channel = input && input[0];
    if (!channel || channel.length === 0) {
      return true;
    }

    let readPos = 0;
    while (readPos < channel.length) {
      const remaining = CHUNK_SIZE - this._offset;
      const toCopy = Math.min(remaining, channel.length - readPos);
      this._buffer.set(channel.subarray(readPos, readPos + toCopy), this._offset);
      this._offset += toCopy;
      readPos += toCopy;

      if (this._offset >= CHUNK_SIZE) {
        const out = this._buffer;
        this.port.postMessage(out, [out.buffer]);
        this._buffer = new Float32Array(CHUNK_SIZE);
        this._offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("indic-pcm-capture", IndicPcmCaptureProcessor);
