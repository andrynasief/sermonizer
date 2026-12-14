class CaptionAudioCapture extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.chunkSamples = processorOptions.chunkSamples;
    this.buffer = new Float32Array(this.chunkSamples);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;

    let start = 0;
    while (start < input.length) {
      const count = Math.min(input.length - start, this.buffer.length - this.offset);
      this.buffer.set(input.subarray(start, start + count), this.offset);
      this.offset += count;
      start += count;
      if (this.offset === this.buffer.length) {
        this.port.postMessage(this.buffer.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(this.chunkSamples);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("caption-audio-capture", CaptionAudioCapture);
