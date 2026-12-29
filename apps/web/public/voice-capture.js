class XvoisCapture extends AudioWorkletProcessor {
  process(inputs) {
    const samples = inputs[0]?.[0];
    if (samples?.length) {
      const pcm = new ArrayBuffer(samples.length * 2);
      const bytes = new DataView(pcm);
      for (let index = 0; index < samples.length; index += 1) {
        const sample = Math.max(-1, Math.min(1, samples[index]));
        bytes.setInt16(index * 2, sample * (sample < 0 ? 32768 : 32767), true);
      }
      this.port.postMessage(pcm, [pcm]);
    }
    return true;
  }
}

registerProcessor("xvois-capture", XvoisCapture);
