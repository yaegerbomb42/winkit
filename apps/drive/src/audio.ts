// Procedural Web Audio: layered engine, tire slip / off-road rumble,
// wind rush, tunnel reverb, boost whine, landing thuds. Created on first user gesture.

function clamp(v: number, a: number, b: number) { return v < a ? a : v > b ? b : v; }

export class AudioEngine {
  ctx: AudioContext | null = null;
  master!: GainNode;
  private engineGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private engineBody!: BiquadFilterNode;
  private oscs: OscillatorNode[] = [];
  private subOsc!: OscillatorNode;
  private subGain!: GainNode;
  private roadGain!: GainNode;
  private roadFilter!: BiquadFilterNode;
  private slipGain!: GainNode;
  private slipFilter!: BiquadFilterNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private boostGain!: GainNode;
  private boostOsc!: OscillatorNode;
  private boostFilter!: BiquadFilterNode;
  private convolver!: ConvolverNode;
  private dry!: GainNode;
  private wet!: GainNode;
  muted = false;
  ready = false;

  init() {
    if (this.ready) return;
    const Ctx = (window.AudioContext || (window as any).webkitAudioContext);
    if (!Ctx) return;
    this.ctx = new Ctx();
    const ctx = this.ctx;
    if (ctx.state === 'suspended') { ctx.resume().catch(() => {}); }
    this.master = ctx.createGain(); this.master.gain.value = this.muted ? 0 : 0.62;
    this.master.connect(ctx.destination);

    this.dry = ctx.createGain(); this.dry.gain.value = 0.85;
    this.wet = ctx.createGain(); this.wet.gain.value = 0.0;
    this.convolver = ctx.createConvolver();
    this.convolver.buffer = this.impulse(2.4, 2.8);
    this.dry.connect(this.master);
    this.wet.connect(this.convolver); this.convolver.connect(this.master);

    // --- Engine: layered oscillators through filters for body ---
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass'; this.engineFilter.frequency.value = 900; this.engineFilter.Q.value = 2.5;
    this.engineBody = ctx.createBiquadFilter();
    this.engineBody.type = 'peaking'; this.engineBody.frequency.value = 240; this.engineBody.Q.value = 1.0; this.engineBody.gain.value = 6;
    this.engineGain = ctx.createGain(); this.engineGain.gain.value = 0.0;
    this.engineFilter.connect(this.engineBody); this.engineBody.connect(this.engineGain); this.engineGain.connect(this.dry);

    const makeOsc = (type: OscillatorType, freq: number, gain: number) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
      const g = ctx.createGain(); g.gain.value = gain;
      o.connect(g); g.connect(this.engineFilter); o.start();
      this.oscs.push(o);
      return o;
    };
    makeOsc('sawtooth', 55, 0.30); // main
    makeOsc('sawtooth', 110, 0.12); // harmonic
    makeOsc('square', 55, 0.06);    // grit

    // sub weight (bypasses the lowpass so it stays warm)
    this.subOsc = ctx.createOscillator(); this.subOsc.type = 'sine'; this.subOsc.frequency.value = 38;
    this.subGain = ctx.createGain(); this.subGain.gain.value = 0.08;
    this.subOsc.connect(this.subGain); this.subGain.connect(this.dry); this.subOsc.start();

    // --- Shared noise buffer ---
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const noise = () => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; return s; };

    // road / gravel rumble
    const roadSrc = noise();
    this.roadFilter = ctx.createBiquadFilter(); this.roadFilter.type = 'lowpass'; this.roadFilter.frequency.value = 220; this.roadFilter.Q.value = 0.7;
    this.roadGain = ctx.createGain(); this.roadGain.gain.value = 0;
    roadSrc.connect(this.roadFilter); this.roadFilter.connect(this.roadGain); this.roadGain.connect(this.dry); roadSrc.start();

    // tire slip / skid
    const slipSrc = noise();
    this.slipFilter = ctx.createBiquadFilter(); this.slipFilter.type = 'bandpass'; this.slipFilter.frequency.value = 1800; this.slipFilter.Q.value = 1.1;
    this.slipGain = ctx.createGain(); this.slipGain.gain.value = 0;
    slipSrc.connect(this.slipFilter); this.slipFilter.connect(this.slipGain); this.slipGain.connect(this.dry); slipSrc.start();

    // wind rush
    const windSrc = noise();
    this.windFilter = ctx.createBiquadFilter(); this.windFilter.type = 'highpass'; this.windFilter.frequency.value = 700; this.windFilter.Q.value = 0.2;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    windSrc.connect(this.windFilter); this.windFilter.connect(this.windGain); this.windGain.connect(this.dry); windSrc.start();

    // boost whine
    this.boostOsc = ctx.createOscillator(); this.boostOsc.type = 'sawtooth'; this.boostOsc.frequency.value = 220;
    this.boostFilter = ctx.createBiquadFilter(); this.boostFilter.type = 'bandpass'; this.boostFilter.frequency.value = 900; this.boostFilter.Q.value = 4.5;
    this.boostGain = ctx.createGain(); this.boostGain.gain.value = 0;
    this.boostOsc.connect(this.boostFilter); this.boostFilter.connect(this.boostGain); this.boostGain.connect(this.dry); this.boostOsc.start();

    this.ready = true;
  }

  private impulse(seconds: number, decay: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const b = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const ch = b.getChannelData(c);
      for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return b;
  }

  update(rpm: number, throttle: number, speed: number, alt: number, slip: number, offRoad: number, tunnel: number, boosting: boolean) {
    if (!this.ready || !this.ctx) return;
    const t = this.ctx.currentTime;
    const rpmN = clamp(rpm / 7600, 0, 1);
    const spdN = clamp(Math.abs(speed) / 260, 0, 1);
    const base = 42 + rpmN * 128;

    // engine layers
    if (this.oscs[0]) this.oscs[0].frequency.setTargetAtTime(base, t, 0.06);
    if (this.oscs[1]) this.oscs[1].frequency.setTargetAtTime(base * 2.01, t, 0.06);
    if (this.oscs[2]) this.oscs[2].frequency.setTargetAtTime(base * 1.0, t, 0.06);
    this.subOsc.frequency.setTargetAtTime(28 + rpmN * 55, t, 0.08);
    this.subGain.gain.setTargetAtTime(0.05 + throttle * 0.07 + rpmN * 0.03, t, 0.08);

    this.engineFilter.frequency.setTargetAtTime(420 + throttle * 2400 + rpmN * 1500, t, 0.07);
    this.engineFilter.Q.setTargetAtTime(1.8 + throttle * 3.5, t, 0.1);
    const load = 0.07 + throttle * 0.20 + rpmN * 0.05 + (boosting ? 0.07 : 0);
    this.engineGain.gain.setTargetAtTime(load, t, 0.09);

    // tire slip
    const slipAmt = clamp(slip, 0, 1);
    this.slipGain.gain.setTargetAtTime(slipAmt * 0.18, t, 0.05);
    this.slipFilter.frequency.setTargetAtTime(1400 + slipAmt * 1600 + spdN * 600, t, 0.08);

    // road rumble (off-road crunch or light asphalt roll)
    const roadAmt = offRoad > 0.05 ? clamp(0.04 + offRoad * 0.22, 0, 0.22) : clamp(spdN * 0.035, 0, 0.035);
    this.roadGain.gain.setTargetAtTime(roadAmt, t, 0.08);
    this.roadFilter.frequency.setTargetAtTime(offRoad > 0.05 ? 320 : 150, t, 0.1);

    // wind
    this.windGain.gain.setTargetAtTime(clamp(spdN * 0.18, 0, 0.18), t, 0.12);
    this.windFilter.frequency.setTargetAtTime(500 + spdN * 1400, t, 0.2);

    // boost whine
    this.boostGain.gain.setTargetAtTime(boosting ? 0.085 : 0.0, t, 0.06);
    this.boostOsc.frequency.setTargetAtTime(boosting ? 420 + rpmN * 520 : 220, t, 0.08);
    this.boostFilter.frequency.setTargetAtTime(boosting ? 1100 + rpmN * 900 : 700, t, 0.08);

    // tunnel reverb
    this.wet.gain.setTargetAtTime(tunnel > 0.5 ? 0.45 : 0.04, t, 0.2);
    this.dry.gain.setTargetAtTime(tunnel > 0.5 ? 0.72 : 0.85, t, 0.2);
    void alt;
  }

  impact(intensity: number) {
    if (!this.ready || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    // thump
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(95, t);
    o.frequency.exponentialRampToValueAtTime(32, t + 0.28);
    g.gain.setValueAtTime(Math.min(0.55, intensity * 0.6), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.38);
    // noise crack
    const len = Math.floor(ctx.sampleRate * 0.08);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const n = ctx.createBufferSource(); n.buffer = buf;
    const ng = ctx.createGain(); ng.gain.value = Math.min(0.25, intensity * 0.3);
    const nf = ctx.createBiquadFilter(); nf.type = 'lowpass'; nf.frequency.value = 900;
    n.connect(nf); nf.connect(ng); ng.connect(this.master); n.start(t);
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master) this.master.gain.value = m ? 0 : 0.62;
  }

  /** Short UI/race blip. Countdown uses beep(3|2|1). */
  private blip(freq: number, dur: number, type: OscillatorType = 'sine', gain = 0.16, delay = 0) {
    if (!this.ready || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + Math.max(0, delay);
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  }

  beep(n: number) { this.blip(n <= 1 ? 880 : n === 2 ? 700 : 560, 0.14, 'square', 0.1); }
  go() { this.blip(1040, 0.4, 'sawtooth', 0.13); this.blip(1560, 0.28, 'square', 0.06, 0.02); }
  checkpoint() { this.blip(880, 0.1, 'sine', 0.16); this.blip(1320, 0.16, 'sine', 0.14, 0.09); }
  finish() { [660, 880, 1100, 1320].forEach((f, i) => this.blip(f, 0.22, 'triangle', 0.15, i * 0.11)); }
}
