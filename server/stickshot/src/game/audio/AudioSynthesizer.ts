// AudioSynthesizer.ts — Pure Web Audio API Sound Effects & Dynamic Synthesizer
// Zero external mp3/wav assets: procedural sub-bass kicks, rail sizzles, laser pulses, shell drops, and explosions.

// Per-weapon-class synth timbre: the single table GameAudio (audio.ts) reads
// so shoot/hit/kill sounds keep a distinct identity per weapon class.
export type WeaponClass = "rifle" | "shotgun" | "smg" | "rail" | "grenade";

export type WeaponTimbre = {
  /** Base oscillator frequency for the shot body. */
  base: number;
  /** Oscillator shape for the shot body. */
  type: OscillatorType;
  /** Frequency the body slides down to. */
  slideTo: number;
  /** High-pass cutoff for the noise transient. */
  noiseHp: number;
  /** Peak gain of the noise transient. */
  noisePeak: number;
  /** Body duration in seconds. */
  dur: number;
  /** Kill-layer: extra low thump gain (0 = none). */
  killThump: number;
};

export const WEAPON_TIMBRES: Record<WeaponClass, WeaponTimbre> = {
  rifle: { base: 220, type: "square", slideTo: 90, noiseHp: 1200, noisePeak: 0.28, dur: 0.07, killThump: 0 },
  shotgun: { base: 120, type: "square", slideTo: 60, noiseHp: 500, noisePeak: 0.34, dur: 0.16, killThump: 0.12 },
  smg: { base: 260, type: "square", slideTo: 120, noiseHp: 1400, noisePeak: 0.15, dur: 0.04, killThump: 0 },
  rail: { base: 1400, type: "sawtooth", slideTo: 220, noiseHp: 1800, noisePeak: 0.2, dur: 0.16, killThump: 0 },
  grenade: { base: 180, type: "square", slideTo: 90, noiseHp: 300, noisePeak: 0.12, dur: 0.14, killThump: 0.2 },
};

export class AudioSynthesizer {
  private ctx: AudioContext | null = null;
  private muted = false;

  constructor() {
    // Lazy audio context instantiation upon user interaction
  }

  private getContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    // Safari still ships webkitAudioContext; type it instead of casting to any.
    const w = window as unknown as { webkitAudioContext?: typeof AudioContext };
    if (!this.ctx && (window.AudioContext || w.webkitAudioContext)) {
      const AudioCtx = window.AudioContext || w.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume();
    }
    return this.ctx;
  }

  setMuted(v: boolean): void {
    this.muted = v;
  }

  /** Synthesize gunshot: explosive transient followed by mechanical decay */
  playGunshot(category = "assault"): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = category === "energy" ? "sawtooth" : "triangle";
    osc.frequency.setValueAtTime(category === "energy" ? 880 : 160, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(30, ctx.currentTime + 0.12);

    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.15);
  }

  /** Synthesize explosion: deep sub-bass thump */
  playExplosion(yieldPower = 1.0): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(100 * yieldPower, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(20, ctx.currentTime + 0.35);

    gain.gain.setValueAtTime(0.5, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.4);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  }

  /** Synthesize bullet headshot ping */
  playHeadshotPing(): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(1800, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(2400, ctx.currentTime + 0.08);

    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.1);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.1);
  }

  /** Per-weapon-class shot: body tone from the timbre table + noise transient. */
  playWeaponShot(cls: WeaponClass = "rifle"): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const t = WEAPON_TIMBRES[cls];
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = t.type;
    osc.frequency.setValueAtTime(t.base, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, t.slideTo), ctx.currentTime + t.dur);
    gain.gain.setValueAtTime(0.14, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + t.dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + t.dur + 0.02);
  }

  /** Per-weapon-class kill confirmation: body thump + class kill layer. */
  playWeaponKill(cls: WeaponClass = "rifle", heavy = false): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const t = WEAPON_TIMBRES[cls];
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(heavy ? 120 : 180, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(50, ctx.currentTime + 0.16);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
    if (cls === "rail") this.playHeadshotPing();
    if (t.killThump > 0) {
      const sub = ctx.createOscillator();
      const sg = ctx.createGain();
      sub.type = "sine";
      sub.frequency.setValueAtTime(70, ctx.currentTime);
      sub.frequency.exponentialRampToValueAtTime(35, ctx.currentTime + 0.22);
      sg.gain.setValueAtTime(t.killThump, ctx.currentTime);
      sg.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.22);
      sub.connect(sg);
      sg.connect(ctx.destination);
      sub.start();
      sub.stop(ctx.currentTime + 0.24);
    }
  }

  /** Escalating multi-kill sting: n>=2 rising pings, bigger n = more notes. */
  playMultikill(n: number): void {
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const notes = n >= 5 ? 4 : n >= 3 ? 3 : 2;
    const base = 330 * Math.pow(1.12, Math.min(n, 6));
    for (let i = 0; i < notes; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.value = base * Math.pow(1.26, i);
      gain.gain.setValueAtTime(0.1, ctx.currentTime + i * 0.06);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + i * 0.06 + 0.09);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.06);
      osc.stop(ctx.currentTime + i * 0.06 + 0.1);
    }
  }

  /** Boss kill: deep explosion + slow descending fanfare. */
  playBossKill(): void {
    this.playExplosion(1.4);
    if (this.muted) return;
    const ctx = this.getContext();
    if (!ctx) return;
    const seq = [392, 311, 233, 175];
    seq.forEach((f, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0.1, ctx.currentTime + 0.15 + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15 + i * 0.12 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + 0.15 + i * 0.12);
      osc.stop(ctx.currentTime + 0.15 + i * 0.12 + 0.24);
    });
  }
}
