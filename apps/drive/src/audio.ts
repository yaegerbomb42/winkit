// Procedural Web Audio: multi-layer engine, tire slip / off-road rumble,
// wind rush, tunnel reverb, landing thuds. Created on first user gesture.
export class AudioEngine {
  ctx: AudioContext | null = null;
  master!: GainNode;
  engineGain!: GainNode;
  private oscs: OscillatorNode[] = [];
  private oscGains: GainNode[] = [];
  private noise!: AudioBufferSourceNode;
  private noiseGain!: GainNode;
  private slipGain!: GainNode;
  private windGain!: GainNode;
  private convolver!: ConvolverNode;
  private dry!: GainNode;
  private wet!: GainNode;
  private filter!: BiquadFilterNode;
  muted = false;
  ready = false;

  init() {
    if (this.ready) return;
    const Ctx = (window.AudioContext || (window as any).webkitAudioContext);
    if (!Ctx) return;
    this.ctx = new Ctx();
    const ctx = this.ctx;
    this.master = ctx.createGain(); this.master.gain.value = 0.55;
    this.master.connect(ctx.destination);

    this.dry = ctx.createGain(); this.dry.gain.value = 0.75;
    this.wet = ctx.createGain(); this.wet.gain.value = 0.0;
    this.convolver = ctx.createConvolver();
    this.convolver.buffer = this.impulse(2.2, 2.5);
    this.dry.connect(this.master);
    this.wet.connect(this.convolver); this.convolver.connect(this.master);

    // engine: 3 detuned saw/square layers through a lowpass
    this.filter = ctx.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.frequency.value = 900; this.filter.Q.value = 6;
    this.engineGain = ctx.createGain(); this.engineGain.gain.value = 0.0;
    this.filter.connect(this.engineGain); this.engineGain.connect(this.dry);
    for (let i = 0; i < 3; i++) {
      const o = ctx.createOscillator();
      o.type = i === 0 ? 'sawtooth' : 'square';
      o.frequency.value = 60 + i * 7;
      const g = ctx.createGain();
      g.gain.value = i === 0 ? 0.5 : i === 1 ? 0.22 : 0.12;
      o.connect(g); g.connect(this.filter); o.start();
      this.oscs.push(o); this.oscGains.push(g);
    }
    // shared noise buffer for wind / gravel / wind
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.noise = ctx.createBufferSource(); this.noise.buffer = buf; this.noise.loop = true;
    const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 1200; nf.Q.value = 0.7;
    this.noiseGain = ctx.createGain(); this.noiseGain.gain.value = 0;
    this.noise.connect(nf); nf.connect(this.noiseGain); this.noiseGain.connect(this.dry); this.noise.start();

    this.slipGain = ctx.createGain(); this.slipGain.gain.value = 0;
    const sq = ctx.createBiquadFilter(); sq.type = 'bandpass'; sq.frequency.value = 2400; sq.Q.value = 2.5;
    const slipSrc = ctx.createBufferSource(); slipSrc.buffer = buf; slipSrc.loop = true;
    slipSrc.connect(sq); sq.connect(this.slipGain); this.slipGain.connect(this.dry); slipSrc.start();

    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    const wf = ctx.createBiquadFilter(); wf.type = 'highpass'; wf.frequency.value = 500;
    const windSrc = ctx.createBufferSource(); windSrc.buffer = buf; windSrc.loop = true;
    windSrc.connect(wf); wf.connect(this.windGain); this.windGain.connect(this.dry); windSrc.start();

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
    const f = 32 + (rpm / 7600) * 150;
    for (let i = 0; i < this.oscs.length; i++) this.oscs[i].frequency.setTargetAtTime(f * (1 + i * 0.5), t, 0.05);
    this.filter.frequency.setTargetAtTime(500 + throttle * 2400 + (rpm / 7600) * 1200, t, 0.06);
    this.engineGain.gain.setTargetAtTime(0.10 + throttle * 0.16 + (boosting ? 0.05 : 0), t, 0.08);
    this.slipGain.gain.setTargetAtTime(Math.min(0.22, slip * 0.5), t, 0.05);
    this.noiseGain.gain.setTargetAtTime(offRoad > 0.05 ? Math.min(0.16, offRoad * 0.2) : 0, t, 0.08);
    this.windGain.gain.setTargetAtTime(Math.min(0.14, speed / 900), t, 0.1);
    this.wet.gain.setTargetAtTime(tunnel > 0.5 ? 0.5 : 0.06, t, 0.15);
    void alt;
  }

  impact(intensity: number) {
    if (!this.ready || !this.ctx) return;
    const ctx = this.ctx; const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(90, ctx.currentTime);
    o.frequency.exponentialRampToValueAtTime(38, ctx.currentTime + 0.25);
    g.gain.setValueAtTime(Math.min(0.4, intensity * 0.5), ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    o.connect(g); g.connect(this.master); o.start(); o.stop(ctx.currentTime + 0.38);
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.55;
    return this.muted;
  }
}
