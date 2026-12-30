// Granite Aurora — procedural arena audio.
//
// No samples and no network: every sound is synthesised with WebAudio.
//   * the low rumble of granite on pebbled ice — looped brownish noise
//     through a resonant lowpass whose level and brightness track the
//     fastest stone on the sheet;
//   * brush swishes while sweeping — the same noise through a bandpass
//     that opens up with brush intensity;
//   * the crack of stone on stone — a short highpassed noise burst over
//     two ringing granite partials, scaled by impact;
//   * small UI and scoring chimes built from enveloped oscillators.
// A dynamics compressor sits on the master bus so a hard takeout in a
// crowded house cannot clip over the rumble, and every one-shot voice
// disconnects itself when it ends so a long match leaks no nodes.

export class ArenaAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.slide = null; // {filter, gain} granite rumble loop
    this.sweep = null; // {filter, gain} brush loop
    this.muted = false;
  }

  /** Create the graph on first user gesture; resume it if suspended. */
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    const ctx = this.ctx;

    // Master chain: gain -> compressor -> destination. The compressor is
    // gentle (4:1 above -18 dB) — glue, not loudness maximising.
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.24;
    this.master.connect(compressor).connect(ctx.destination);

    this.noiseBuf = this.#makeNoiseBuffer(ctx);
    this.slide = this.#makeLoop(ctx, 'lowpass', 320, 1.1);
    this.sweep = this.#makeLoop(ctx, 'bandpass', 2600, 0.8);
  }

  // Two seconds of brownish noise: white noise through a one-pole lowpass
  // in the sample domain, which is what gives the rumble its body. The same
  // buffer feeds both loops and every noise burst, at random offsets.
  #makeNoiseBuffer(ctx) {
    const len = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = last * 0.72 + white * 0.28;
      data[i] = last * 2.4;
    }
    return buffer;
  }

  #makeLoop(ctx, type, freq, q) {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(this.master);
    src.start();
    return { filter, gain };
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) this.master.gain.value = muted ? 0 : 0.9;
  }

  /**
   * Per-frame levels. speed is the fastest stone in m/s; sweeping is 0..1
   * brush intensity. setTargetAtTime smoothing keeps both loops zipper-free
   * at any frame rate.
   */
  update(speed, sweeping) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const slideLevel = Math.min(0.5, speed * 0.16);
    this.slide.gain.gain.setTargetAtTime(slideLevel, t, 0.08);
    this.slide.filter.frequency.setTargetAtTime(180 + speed * 130, t, 0.1);
    this.sweep.gain.gain.setTargetAtTime(sweeping * 0.22, t, 0.05);
    this.sweep.filter.frequency.setTargetAtTime(2100 + sweeping * 1400, t, 0.08);
  }

  // One enveloped oscillator voice. freq may be [from, to] for a pitch
  // glide; the voice stops and disconnects itself after its decay.
  #tone({ type = 'sine', freq, at = 0, peak, attack = 0.004, decay }) {
    const ctx = this.ctx;
    const start = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    osc.type = type;
    if (Array.isArray(freq)) {
      osc.frequency.setValueAtTime(freq[0], start);
      osc.frequency.exponentialRampToValueAtTime(freq[1], start + decay * 0.9);
    } else {
      osc.frequency.value = freq;
    }
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0008, start + decay);
    osc.connect(gain).connect(this.master);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    osc.start(start);
    osc.stop(start + decay + 0.02);
  }

  // A short burst of the shared noise buffer through a highpass — the
  // transient "crack" component of a stone collision.
  #noiseBurst({ freq, peak, decay }) {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(peak, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + decay);
    src.connect(hp).connect(gain).connect(this.master);
    src.onended = () => { src.disconnect(); hp.disconnect(); gain.disconnect(); };
    src.start(t, Math.random()); // random offset: no two cracks identical
    src.stop(t + decay + 0.01);
  }

  /** Stone-on-stone impact; impact is closing speed in m/s. */
  clack(impact) {
    if (!this.ctx || this.muted) return;
    const vol = Math.min(0.85, 0.12 + impact * 0.4);
    this.#noiseBurst({ freq: 1400, peak: vol, decay: 0.09 });
    // Two ringing partials of struck granite, the higher one dying faster.
    this.#tone({ freq: 1180, peak: vol * 0.16, decay: 0.16 });
    this.#tone({ freq: 2630, peak: vol * 0.07, decay: 0.07 });
  }

  /** The soft thock of a clean release from the hand. */
  release() {
    if (!this.ctx || this.muted) return;
    this.#tone({ freq: [210, 96], peak: 0.10, decay: 0.18 });
  }

  /** End-of-end chime: rising triad for a score, falling pair for a blank. */
  score(points) {
    if (!this.ctx || this.muted) return;
    const notes = points > 0 ? [523.25, 659.25, 783.99] : [392, 329.63];
    notes.forEach((freq, i) => {
      this.#tone({
        type: 'triangle', freq, at: i * 0.13,
        peak: 0.14, attack: 0.02, decay: 0.55,
      });
    });
  }

  /** Interface tick. */
  ui() {
    if (!this.ctx || this.muted) return;
    this.#tone({ freq: 740, peak: 0.05, decay: 0.07 });
  }
}
