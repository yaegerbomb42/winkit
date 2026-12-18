// Lazily-created Web Audio SFX (synthesized, no assets). Never throws.

export class Sfx {
  constructor(opts = {}) {
    this.muted = Boolean(opts.muted);
    this.ctx = null;
    this.master = null;
    this.thrustOsc = null;
    this.thrustGain = null;
    this.thrustFilter = null;
  }

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }
    try {
      const AC = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
      if (!AC) return null;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
      return this.ctx;
    } catch {
      return null;
    }
  }

  setMuted(m) {
    this.muted = Boolean(m);
    try {
      if (this.master && this.ctx) this.master.gain.setValueAtTime(this.muted ? 0 : 0.5, this.ctx.currentTime);
    } catch {}
  }

  tone(freq, dur, type = 'sine', vol = 0.18, slideTo = null, delay = 0) {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    try {
      const t0 = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(vol, t0 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain).connect(this.master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch {}
  }

  click() {
    this.tone(660, 0.07, 'triangle', 0.12);
  }

  checkpoint() {
    this.tone(880, 0.12, 'sine', 0.2);
    this.tone(1318, 0.18, 'sine', 0.18, null, 0.07);
  }

  fuel() {
    this.tone(520, 0.1, 'triangle', 0.18, 780);
    this.tone(1040, 0.14, 'sine', 0.14, null, 0.06);
  }

  countdown(final = false) {
    this.tone(final ? 1046 : 523, final ? 0.3 : 0.12, 'square', 0.1);
  }

  finish() {
    [659, 784, 988, 1319].forEach((f, i) => this.tone(f, 0.22, 'triangle', 0.18, null, i * 0.09));
  }

  crash() {
    const ctx = this.ensure();
    if (!ctx || this.muted) return;
    try {
      const dur = 0.45;
      const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(900, ctx.currentTime);
      filter.frequency.exponentialRampToValueAtTime(80, ctx.currentTime + dur);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.5, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
      src.connect(filter).connect(gain).connect(this.master);
      src.start();
      this.tone(110, 0.4, 'sawtooth', 0.22, 40);
    } catch {}
  }

  startThrust(boost = false) {
    const ctx = this.ensure();
    if (!ctx || this.muted || this.thrustOsc) return;
    try {
      this.stopThrust(true);
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = boost ? 118 : 82;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = boost ? 520 : 320;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(boost ? 0.11 : 0.07, ctx.currentTime + 0.06);
      osc.connect(filter).connect(gain).connect(this.master);
      osc.start();
      this.thrustOsc = osc;
      this.thrustGain = gain;
      this.thrustFilter = filter;
    } catch {}
  }

  setBoost(boost) {
    if (!this.thrustOsc || !this.ctx) return;
    try {
      this.thrustOsc.frequency.setTargetAtTime(boost ? 118 : 82, this.ctx.currentTime, 0.03);
      if (this.thrustFilter) this.thrustFilter.frequency.setTargetAtTime(boost ? 520 : 320, this.ctx.currentTime, 0.03);
    } catch {}
  }

  stopThrust(immediate = false) {
    if (!this.thrustOsc) return;
    const osc = this.thrustOsc;
    const gain = this.thrustGain;
    this.thrustOsc = null;
    this.thrustGain = null;
    this.thrustFilter = null;
    try {
      if (gain && this.ctx && !immediate) {
        gain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.04);
        osc.stop(this.ctx.currentTime + 0.15);
      } else {
        osc.stop();
      }
    } catch {}
  }
}
