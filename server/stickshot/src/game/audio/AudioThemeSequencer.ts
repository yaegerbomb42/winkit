// AudioThemeSequencer.ts — Dynamic Procedural Music Generator for Combat, Exploration & Boss Battles
// Uses Web Audio API oscillators to generate adaptive noir arpeggios, tension drones, and rhythmic combat pulses without external music tracks.
//
// Was a stub (setTrack only stored state, nothing ever sounded). Now it really
// plays: GameAudio attaches it to the music bus in startMusic(), and state
// changes come from live engine->audio calls — bossPhase() -> boss,
// win() -> victory, die() -> game_over, wave()/kill()/streak() -> combat
// (pokeCombat), which decays back to ambient after a quiet window.
// Note selection is counter-driven (step index), never Math.random, so the
// pattern is identical every run.

export type SoundtrackState = "ambient" | "combat" | "boss" | "victory" | "game_over";

// A minor, noir: root 110 Hz (A2). Degrees in semitones.
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const ROOT = 110;

const TEMPO: Record<SoundtrackState, number> = {
  ambient: 100,
  combat: 130,
  boss: 145,
  victory: 112,
  game_over: 72,
};

/** Step patterns: scale-degree indexes, one per scheduler step. */
const PATTERNS: Record<SoundtrackState, number[]> = {
  // Sparse, wandering plucks.
  ambient: [0, 4, 2, 6, 3, 5, 1, 4],
  // Driving 8th-note pulse: root bass on evens, pluck on odds.
  combat: [0, 3, 0, 5, 0, 4, 0, 6],
  // Tense: tritone lean (degree 6 over a flattened walk) + faster steps.
  boss: [0, 6, 1, 6, 0, 5, 6, 3],
  // Rising major lift.
  victory: [0, 2, 4, 6, 4, 2, 6, 7],
  // Low, slow descent.
  game_over: [0, 0, 6, 5, 3, 3, 1, 0],
};

export class AudioThemeSequencer {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private currentTrack: SoundtrackState = "ambient";
  private isPlaying = false;
  private tempo = 100; // BPM
  private step = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private combatUntil = 0;
  private muted = false;

  constructor() {
    // Lazy initialization on user interaction
  }

  /** Attach to a live AudioContext + music bus (called by GameAudio.startMusic). */
  attach(ctx: AudioContext, bus: GainNode): void {
    this.ctx = ctx;
    this.bus = bus;
    if (this.isPlaying) this.scheduleNext();
  }

  setTrack(state: SoundtrackState): void {
    this.currentTrack = state;
    this.tempo = TEMPO[state];
    if (state === "combat") this.combatUntil = this.nowSeconds() + 8;
  }

  getCurrentTrack(): SoundtrackState {
    return this.currentTrack;
  }

  getTempo(): number {
    return this.tempo;
  }

  isRunning(): boolean {
    return this.isPlaying && this.ctx !== null && this.bus !== null;
  }

  /** Enter combat music for `seconds` (default 8); decays to ambient after. */
  pokeCombat(seconds = 8): void {
    this.combatUntil = this.nowSeconds() + seconds;
    if (this.currentTrack === "ambient" || this.currentTrack === "victory") {
      this.setTrack("combat");
    } else if (this.currentTrack === "combat") {
      this.tempo = TEMPO.combat;
    }
    // Boss / game_over are sticky: combat pings only extend the timer.
  }

  setMuted(m: boolean): void {
    this.muted = m;
  }

  start(): void {
    if (this.isPlaying) return;
    this.isPlaying = true;
    if (this.ctx && this.bus) this.scheduleNext();
  }

  stop(): void {
    this.isPlaying = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private nowSeconds(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  private stepMs(): number {
    // 8th notes at the current tempo.
    return 60000 / this.tempo / 2;
  }

  private scheduleNext(): void {
    if (!this.isPlaying || !this.ctx || !this.bus) return;
    this.timer = setTimeout(() => this.tick(), this.stepMs());
  }

  /** One scheduler step: decay combat -> ambient, then sound the pattern note. */
  private tick(): void {
    this.timer = null;
    if (!this.isPlaying || !this.ctx || !this.bus) return;
    if (this.currentTrack === "combat" && this.nowSeconds() >= this.combatUntil) {
      this.currentTrack = "ambient";
      this.tempo = TEMPO.ambient;
    }
    this.playStep(this.step);
    this.step += 1;
    this.scheduleNext();
  }

  private playStep(step: number): void {
    if (!this.ctx || !this.bus || this.muted) return;
    const state = this.currentTrack;
    const pattern = PATTERNS[state];
    if (!pattern || pattern.length === 0) return;
    const degree = pattern[step % pattern.length] ?? 0;
    const scale = state === "victory" ? MAJOR : MINOR;
    const base = scale[degree % scale.length] ?? 0;
    const semitone = base + 12 * Math.floor(degree / scale.length);
    const freq = ROOT * Math.pow(2, semitone / 12);
    // Combat/boss: even steps are a low root pulse, odd steps the pluck.
    const isPulse = (state === "combat" || state === "boss") && step % 2 === 0;
    const f = isPulse ? ROOT / 2 : freq * 2;
    const dur = state === "game_over" ? 1.4 : state === "ambient" ? 1.6 : 0.5;
    const peak = isPulse ? 0.075 : state === "boss" ? 0.05 : 0.04;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = isPulse ? "sine" : "triangle";
    osc.frequency.value = f;
    const t = this.ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g);
    g.connect(this.bus);
    osc.start(t);
    osc.stop(t + dur + 0.05);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
  }
}
