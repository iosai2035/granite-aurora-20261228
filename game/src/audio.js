// Granite Aurora — procedural arena audio. No samples, no network: every
// sound is synthesised with WebAudio — the low rumble of granite on pebbled
// ice (filtered noise tracking stone speed), the crack of stone on stone,
// brush swishes while sweeping, and a soft chime when an end is scored.

export class ArenaAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.slideGain = null;
    this.sweepGain = null;
  }

  ensure() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    this.master.connect(ctx.destination);

    // Shared noise buffer (2 s of white noise, looped through filters).
    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noiseBuf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = last * 0.72 + white * 0.28; // brownish, for the rumble
      data[i] = last * 2.4;
    }
    const mkLoop = (type, freq, q) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf; src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = type; filter.frequency.value = freq; filter.Q.value = q;
      const gain = ctx.createGain(); gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.master);
      src.start();
      return { filter, gain };
    };
    this.slide = mkLoop('lowpass', 320, 1.1);   // granite rumble, slight resonance
    this.sweep = mkLoop('bandpass', 2600, 0.8); // brush on ice
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.9;
  }

  /** speed: fastest stone m/s; sweeping: 0..1 brush intensity. */
  update(speed, sweeping) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const slideLevel = Math.min(0.5, speed * 0.16);
    this.slide.gain.gain.setTargetAtTime(slideLevel, t, 0.08);
    this.slide.filter.frequency.setTargetAtTime(180 + speed * 130, t, 0.1);
    this.sweep.gain.gain.setTargetAtTime(sweeping * 0.22, t, 0.05);
    this.sweep.filter.frequency.setTargetAtTime(2100 + sweeping * 1400, t, 0.08);
  }

  clack(impact) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const vol = Math.min(0.85, 0.12 + impact * 0.4);
    // Granite crack: short noise burst + two ringing partials.
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1400;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    src.connect(hp).connect(g).connect(this.master);
    src.start(t, Math.random()); src.stop(t + 0.1);
    for (const [freq, amp, decay] of [[1180, 0.16, 0.16], [2630, 0.07, 0.07]]) {
      const osc = ctx.createOscillator(); osc.type = 'sine'; osc.frequency.value = freq;
      const og = ctx.createGain();
      og.gain.setValueAtTime(vol * amp, t);
      og.gain.exponentialRampToValueAtTime(0.0008, t + decay);
      osc.connect(og).connect(this.master);
      osc.start(t); osc.stop(t + decay + 0.02);
    }
  }

  release() {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const osc = ctx.createOscillator(); osc.type = 'sine';
    osc.frequency.setValueAtTime(210, t);
    osc.frequency.exponentialRampToValueAtTime(96, t + 0.16);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.10, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    osc.connect(g).connect(this.master);
    osc.start(t); osc.stop(t + 0.2);
  }

  score(points) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const notes = points > 0 ? [523.25, 659.25, 783.99] : [392, 329.63];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator(); osc.type = 'triangle'; osc.frequency.value = freq;
      const g = ctx.createGain();
      const start = t + i * 0.13;
      g.gain.setValueAtTime(0, start);
      g.gain.linearRampToValueAtTime(0.14, start + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.55);
      osc.connect(g).connect(this.master);
      osc.start(start); osc.stop(start + 0.6);
    });
  }

  ui() {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const osc = ctx.createOscillator(); osc.type = 'sine'; osc.frequency.value = 740;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.05, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    osc.connect(g).connect(this.master);
    osc.start(t); osc.stop(t + 0.08);
  }
}
