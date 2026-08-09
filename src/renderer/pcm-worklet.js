// AudioWorklet: plays queued interleaved-stereo Float32 PCM and reports how many
// output frames it has consumed, which the renderer uses as the master A/V clock.
class PCMPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];      // array of Float32Array (interleaved stereo)
    this.readOffset = 0;  // sample offset within queue[0]
    this.consumed = 0;    // total output frames (per-channel) consumed
    this.playing = false;
    this._tick = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'push') this.queue.push(new Float32Array(m.buffer));
      else if (m.type === 'play') this.playing = true;
      else if (m.type === 'pause') this.playing = false;
      else if (m.type === 'flush') { this.queue = []; this.readOffset = 0; this.consumed = 0; }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const left = out[0];
    const right = out[1] || out[0];
    const n = left.length;

    for (let i = 0; i < n; i++) {
      if (!this.playing || this.queue.length === 0) {
        left[i] = 0; if (out[1]) right[i] = 0;
        continue;
      }
      let chunk = this.queue[0];
      if (this.readOffset >= chunk.length) {
        this.queue.shift();
        this.readOffset = 0;
        if (this.queue.length === 0) { left[i] = 0; if (out[1]) right[i] = 0; continue; }
        chunk = this.queue[0];
      }
      left[i] = chunk[this.readOffset++];
      const r = this.readOffset < chunk.length ? chunk[this.readOffset++] : left[i];
      if (out[1]) right[i] = r;
      this.consumed++;
    }

    if (this.playing && (this._tick++ & 7) === 0) {
      this.port.postMessage({ type: 'clock', consumed: this.consumed });
    }
    return true;
  }
}
registerProcessor('pcm-player', PCMPlayer);
