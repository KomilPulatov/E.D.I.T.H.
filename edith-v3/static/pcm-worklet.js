/* Continuous downsampling: preserve phase across render blocks, average input samples. */
class PCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.inputRate = sampleRate;
    this.phase = 0; this.sum = 0; this.count = 0;
    this.buffer = new ArrayBuffer(640); this.view = new DataView(this.buffer); this.index = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (const sample of channel) {
      this.phase += 16000; this.sum += sample; this.count += 1;
      if (this.phase >= this.inputRate) {
        this.phase -= this.inputRate;
        const v = Math.max(-1, Math.min(1, this.sum / this.count));
        this.view.setInt16(this.index * 2, v < 0 ? v * 32768 : v * 32767, true);
        this.sum = 0; this.count = 0;
        if (++this.index === 320) {
          this.port.postMessage(this.buffer, [this.buffer]);
          this.buffer = new ArrayBuffer(640); this.view = new DataView(this.buffer); this.index = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("edith-pcm", PCMProcessor);
