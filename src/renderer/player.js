'use strict';
// Playback engine: ffmpeg decodes on demand into raw frames (drawn to a 2D canvas
// that lives inside the DOM so the Liquid Glass backdrop-filter can frost over it)
// plus a raw PCM audio stream fed to an AudioWorklet that acts as the master clock.
const { spawn } = require('child_process');
const { FFMPEG } = require('../main/ffmpeg');

class PlayerEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    this.meta = null;

    this.playing = false;
    this.speed = 1;
    this.volume = 1;
    this.muted = false;

    this.baseSec = 0;          // source position at the current spawn's t=0
    this.outFps = 30;
    this.decodeW = 0;
    this.decodeH = 0;
    this.frameBytes = 0;

    this.videoProc = null;
    this.audioProc = null;
    this.frameQueue = [];      // { time, bytes }
    this._vchunks = [];
    this._vlen = 0;
    this._frameIndex = 0;
    this._abuf = Buffer.alloc(0);
    this._imageData = null;

    this.audioCtx = null;
    this.worklet = null;
    this.gain = null;
    this.audioConsumed = 0;    // output frames consumed by the worklet
    this.sampleRate = 48000;
    this._wallStart = 0;
    this._ended = false;
    this._rafId = null;
    this._grabGen = 0;
    this._grabProc = null;
    this._videoEnded = false;
    this._audioEnded = false;

    // callbacks
    this.onTime = null;
    this.onEnded = null;
    this.onPlayStateChange = null;
    this.onReady = null;

    this._loop = this._loop.bind(this);
  }

  async load(meta) {
    this.meta = meta;
    this.baseSec = 0;
    this._ended = false;
    this.outFps = Math.min(60, Math.max(1, Math.round(meta.fps || 30)));
    this._computeDecodeSize();
    await this._initAudio();
    // Draw the first frame as a poster.
    await this.grabFrame(0);
    if (this.onReady) this.onReady();
    this._startRaf();

    // Re-decode at the new resolution when the window size changes (debounced).
    this._onResize = () => {
      clearTimeout(this._resizeTimer);
      this._resizeTimer = setTimeout(() => {
        const prevW = this.decodeW, prevH = this.decodeH;
        this._computeDecodeSize();
        if (this.decodeW === prevW && this.decodeH === prevH) return;
        const pos = this.currentTime();
        if (this.playing) this._spawnStreams(pos);
        else this.grabFrame(pos);
      }, 250);
    };
    window.addEventListener('resize', this._onResize);
  }

  _computeDecodeSize() {
    const dpr = window.devicePixelRatio || 1;
    // Measure the stage container, not the canvas (an unpainted canvas is 300x150).
    const box = this.canvas.parentElement || this.canvas;
    const maxW = Math.min(1920, Math.round((box.clientWidth || 1100) * dpr));
    const maxH = Math.min(1080, Math.round((box.clientHeight || 620) * dpr));
    const sw = this.meta.width || maxW;
    const sh = this.meta.height || maxH;
    const scale = Math.min(maxW / sw, maxH / sh, 1);
    let w = Math.max(2, Math.round((sw * scale) / 2) * 2);
    let h = Math.max(2, Math.round((sh * scale) / 2) * 2);
    this.decodeW = w;
    this.decodeH = h;
    this.frameBytes = w * h * 4;
    this.canvas.width = w;
    this.canvas.height = h;
    this._imageData = this.ctx.createImageData(w, h);
  }

  async _initAudio() {
    if (this.audioCtx) return;
    if (!this.meta.hasAudio) return;
    this.audioCtx = new AudioContext({ sampleRate: this.sampleRate });
    await this.audioCtx.audioWorklet.addModule('pcm-worklet.js');
    this.worklet = new AudioWorkletNode(this.audioCtx, 'pcm-player', { outputChannelCount: [2] });
    this.gain = this.audioCtx.createGain();
    this.gain.gain.value = this.muted ? 0 : this.volume;
    this.worklet.connect(this.gain).connect(this.audioCtx.destination);
    this.worklet.port.onmessage = (e) => {
      if (e.data.type === 'clock') this.audioConsumed = e.data.consumed;
    };
  }

  // Common video filter for a given decode size and speed.
  _vfilter() {
    const parts = [`scale=${this.decodeW}:${this.decodeH}:flags=fast_bilinear`, `fps=${this.outFps}`];
    if (this.speed !== 1) parts.unshift(`setpts=${(1 / this.speed).toFixed(6)}*PTS`);
    return parts.join(',');
  }

  // Extract and draw a single frame at `sec` (used for posters and paused seeks).
  // Scrubbing while paused fires these rapidly; without a generation token the
  // processes can finish out of order and leave an older frame on screen.
  grabFrame(sec) {
    const gen = ++this._grabGen;
    if (this._grabProc) { try { this._grabProc.kill('SIGKILL'); } catch (_) {} }
    return new Promise((resolve) => {
      const args = [
        '-hide_banner', '-loglevel', 'error',
        '-ss', String(Math.max(0, sec)),
        '-i', this.meta.path,
        '-frames:v', '1',
        '-vf', `scale=${this.decodeW}:${this.decodeH}:flags=fast_bilinear`,
        '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1',
      ];
      const p = spawn(FFMPEG, args, { windowsHide: true });
      this._grabProc = p;
      const chunks = [];
      p.stdout.on('data', (d) => chunks.push(d));
      p.on('close', () => {
        if (this._grabProc === p) this._grabProc = null;
        // A newer grab superseded this one -- discard its frame.
        if (gen !== this._grabGen) return resolve();
        const buf = Buffer.concat(chunks);
        if (buf.length >= this.frameBytes) this._draw(buf.subarray(0, this.frameBytes));
        resolve();
      });
      p.on('error', () => resolve());
    });
  }

  _draw(bytes) {
    this._imageData.data.set(bytes);
    this.ctx.putImageData(this._imageData, 0, 0);
  }

  _spawnStreams(fromSec) {
    this._killProcs();
    this.baseSec = Math.max(0, fromSec);
    this.frameQueue = [];
    this._vchunks = []; this._vlen = 0; this._frameIndex = 0;
    this._abuf = Buffer.alloc(0);
    this.audioConsumed = 0;
    this._wallStart = performance.now();
    this._ended = false;
    this._videoEnded = false;
    this._audioEnded = false;

    // ---- Video ----
    const vargs = [
      '-hide_banner', '-loglevel', 'error',
      '-ss', String(this.baseSec),
      '-i', this.meta.path,
      '-an',
      '-vf', this._vfilter(),
      '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1',
    ];
    // Data already queued from a previous (killed) process can still be
    // delivered after a respawn. Tag every handler with the process it belongs
    // to and drop anything that isn't from the current one, or stale frames from
    // the old position get spliced into the new stream after a seek.
    const vproc = spawn(FFMPEG, vargs, { windowsHide: true });
    this.videoProc = vproc;
    vproc.stdout.on('data', (d) => { if (this.videoProc === vproc) this._onVideoData(d); });
    vproc.stdout.on('end', () => { if (this.videoProc === vproc) this._videoEnded = true; });
    vproc.on('error', () => {});

    // ---- Audio ----
    if (this.meta.hasAudio) {
      const aFilter = this.speed !== 1 ? ['-filter:a', `atempo=${this.speed.toFixed(6)}`] : [];
      const aargs = [
        '-hide_banner', '-loglevel', 'error',
        '-ss', String(this.baseSec),
        '-i', this.meta.path,
        '-vn', '-ac', '2', '-ar', String(this.sampleRate),
        ...aFilter,
        '-f', 's16le', 'pipe:1',
      ];
      const aproc = spawn(FFMPEG, aargs, { windowsHide: true });
      this.audioProc = aproc;
      aproc.stdout.on('data', (d) => { if (this.audioProc === aproc) this._onAudioData(d); });
      aproc.stdout.on('end', () => { if (this.audioProc === aproc) this._audioEnded = true; });
      aproc.on('error', () => {});
      this.worklet.port.postMessage({ type: 'flush' });
      this.worklet.port.postMessage({ type: 'play' });
    }
  }

  _onVideoData(chunk) {
    this._vchunks.push(chunk);
    this._vlen += chunk.length;
    if (this._vlen < this.frameBytes) return;
    const buf = Buffer.concat(this._vchunks, this._vlen);
    let off = 0;
    while (off + this.frameBytes <= buf.length) {
      const frame = Buffer.from(buf.subarray(off, off + this.frameBytes));
      this.frameQueue.push({ time: this._frameIndex / this.outFps, bytes: frame });
      this._frameIndex++;
      off += this.frameBytes;
    }
    const rem = buf.subarray(off);
    this._vchunks = rem.length ? [Buffer.from(rem)] : [];
    this._vlen = rem.length;

    // Backpressure: don't let the decode run too far ahead.
    if (this.frameQueue.length > 90) this.videoProc && this.videoProc.stdout.pause();
  }

  _onAudioData(chunk) {
    let buf = this._abuf.length ? Buffer.concat([this._abuf, chunk]) : chunk;
    const usable = buf.length - (buf.length % 4); // whole stereo frames
    if (usable > 0) {
      const n = usable / 2; // int16 samples
      const f32 = new Float32Array(n);
      for (let i = 0; i < n; i++) f32[i] = buf.readInt16LE(i * 2) / 32768;
      this.worklet.port.postMessage({ type: 'push', buffer: f32.buffer }, [f32.buffer]);
      this._abuf = Buffer.from(buf.subarray(usable));
    } else {
      this._abuf = Buffer.from(buf);
    }
  }

  // Output-domain seconds played since the current spawn.
  // Must be 0 while paused: pause() folds the elapsed time into baseSec, so
  // continuing to add the audio counter here would double-count it and make the
  // displayed time jump forward on every pause.
  _outputPlayed() {
    if (!this.playing) return 0;
    if (this.meta.hasAudio) return this.audioConsumed / this.sampleRate;
    return (performance.now() - this._wallStart) / 1000;
  }

  currentTime() {
    if (!this.meta) return 0;
    return Math.min(this.meta.durationSec, this.baseSec + this._outputPlayed() * this.speed);
  }

  _startRaf() {
    if (this._rafId == null) this._rafId = requestAnimationFrame(this._loop);
  }

  _loop() {
    this._rafId = requestAnimationFrame(this._loop);
    if (this.playing) {
      const played = this._outputPlayed();
      // Present the newest frame whose time has arrived; drop older ones.
      let drew = false;
      while (this.frameQueue.length && this.frameQueue[0].time <= played) {
        const f = this.frameQueue.shift();
        this._lastBytes = f.bytes;
        drew = true;
      }
      if (drew) this._draw(this._lastBytes);

      // Resume decode when the queue drains.
      if (this.frameQueue.length < 40 && this.videoProc) this.videoProc.stdout.resume();

      // End detection: ffmpeg has closed its stream(s) and every decoded frame
      // has been presented. Don't also require the clock to reach duration --
      // the audio clock stops advancing once the worklet drains, so a
      // near-the-end freeze would otherwise hang playback forever.
      if (this._videoEnded && this.frameQueue.length === 0 &&
          (!this.meta.hasAudio || this._audioEnded)) {
        this._onReachEnd();
      }
    }
    if (this.onTime) this.onTime(this.currentTime());
  }

  _onReachEnd() {
    this.pause();
    this.baseSec = this.meta.durationSec;
    this._ended = true;
    if (this.onEnded) this.onEnded();
  }

  // ---------------- public transport ----------------

  async play() {
    if (this.playing) return;
    // Restarting after the clip finished must rewind BOTH the base position and
    // the resume marker, otherwise playback respawns at the end and stops again.
    if (this._ended || this.currentTime() >= this.meta.durationSec - 0.1) {
      this.baseSec = 0;
      this._resumeFrom = 0;
      this._ended = false;
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') await this.audioCtx.resume();
    this.playing = true;
    this._spawnStreams(this.currentTimeForResume());
    if (this.onPlayStateChange) this.onPlayStateChange(true);
  }

  currentTimeForResume() {
    // When resuming, start from the last known source position.
    return this._resumeFrom != null ? this._resumeFrom : this.baseSec;
  }

  pause() {
    if (!this.playing) { return; }
    this._resumeFrom = this.currentTime();
    this.baseSec = this._resumeFrom;
    this.playing = false;
    this._killProcs();
    if (this.worklet) this.worklet.port.postMessage({ type: 'pause' });
    if (this.onPlayStateChange) this.onPlayStateChange(false);
  }

  async seek(sec) {
    sec = Math.max(0, Math.min(this.meta.durationSec, sec));
    this._ended = false;
    this._resumeFrom = sec;
    this.baseSec = sec;
    if (this.playing) {
      this._spawnStreams(sec);
    } else {
      this._killProcs();
      await this.grabFrame(sec);
    }
    if (this.onTime) this.onTime(sec);
  }

  async setSpeed(s) {
    this.speed = s;
    if (this.playing) {
      const pos = this.currentTime();
      this._spawnStreams(pos);
    }
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.gain) this.gain.gain.value = this.muted ? 0 : this.volume;
  }

  setMuted(m) {
    this.muted = m;
    if (this.gain) this.gain.gain.value = this.muted ? 0 : this.volume;
  }

  _killProcs() {
    if (this.videoProc) { try { this.videoProc.kill('SIGKILL'); } catch (_) {} this.videoProc = null; }
    if (this.audioProc) { try { this.audioProc.kill('SIGKILL'); } catch (_) {} this.audioProc = null; }
  }

  destroy() {
    // Bump the token so any in-flight grabFrame can't draw onto the next file's
    // canvas after this engine is discarded.
    this._grabGen++;
    this._killProcs();
    if (this._grabProc) { try { this._grabProc.kill('SIGKILL'); } catch (_) {} this._grabProc = null; }
    clearTimeout(this._resizeTimer);
    if (this._onResize) window.removeEventListener('resize', this._onResize);
    if (this._rafId != null) cancelAnimationFrame(this._rafId);
    this._rafId = null;
    if (this.audioCtx) { try { this.audioCtx.close(); } catch (_) {} this.audioCtx = null; }
  }
}

module.exports = { PlayerEngine };
