import { WEAPON_TIMBRES, type WeaponClass } from "./audio/AudioSynthesizer.ts";
import { AudioThemeSequencer } from "./audio/AudioThemeSequencer.ts";
import { feelDirector } from "./feel/FeelDirector.ts";

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfx: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private music: GainNode | null = null;
  private droneOscs: OscillatorNode[] = [];
  private droneLfo: OscillatorNode | null = null;
  private musicOn = false;
  private pluckTimer = 0;
  private reducedMotion = false;
  muted = false;
  /** Weapon class of the last shot fired — drives per-weapon hit/kill timbre. */
  private lastWeapon: WeaponClass = "rifle";
  /** Adaptive music: ambient/combat/boss/victory/game_over, real playback. */
  private sequencer = new AudioThemeSequencer();

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AC({ latencyHint: "interactive" });
      this.master = this.ctx.createGain();
      this.sfx = this.ctx.createGain();
      this.sfx.connect(this.master);
      const comp = this.ctx.createDynamicsCompressor();
      this.master.connect(comp);
      comp.connect(this.ctx.destination);
      this.master.gain.value = 0.72;
      this.sfx.gain.value = 0.9;
      if (this.muted) this.master.gain.value = 0;
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.sequencer.setMuted(m);
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(m ? 0 : 0.72, this.ctx.currentTime, 0.02);
    }
  }

  resume() {
    if (this.ctx?.state === "suspended") void this.ctx.resume();
  }

  /** Fully release the AudioContext (engine destroy). Safe to call anytime. */
  async close() {
    this.stopMusic();
    if (!this.ctx) return;
    try {
      await this.ctx.close();
    } catch (err) {
      // Teardown is best-effort (already closed), but log it: a failing
      // close used to vanish silently.
      console.warn("[audio] AudioContext.close failed:", err);
    }
    this.ctx = null;
    this.master = null;
    this.sfx = null;
    this.noiseBuf = null;
  }

  private env(gain: GainNode, peak: number, dur: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  }

  private tone(freq: number, dur: number, type: OscillatorType, peak: number, slide?: number) {
    if (!this.ctx || !this.sfx || this.muted) return;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, this.ctx.currentTime);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, slide), this.ctx.currentTime + dur);
    osc.connect(g);
    g.connect(this.sfx);
    this.env(g, peak, dur);
    osc.start();
    osc.stop(this.ctx.currentTime + dur + 0.02);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
  }

  private noise(dur: number, peak: number, hp = 800) {
    if (!this.ctx || !this.sfx || this.muted) return;
    if (!this.noiseBuf) {
      this.noiseBuf = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = hp;
    const g = this.ctx.createGain();
    src.connect(filter);
    filter.connect(g);
    g.connect(this.sfx);
    this.env(g, peak, dur);
    src.start(0, Math.random() * 0.6);
    src.stop(this.ctx.currentTime + dur + 0.02);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      g.disconnect();
    };
  }

  shoot() {
    this.lastWeapon = "rifle";
    const t = WEAPON_TIMBRES.rifle;
    const r = 0.92 + Math.random() * 0.16;
    this.noise(0.06, t.noisePeak, t.noiseHp);
    this.tone(t.base * r, t.dur, t.type, 0.12, t.slideTo);
  }

  /** Tick when a player bullet connects with an enemy. */
  marker() {
    this.tone(1100 + Math.random() * 160, 0.045, "square", 0.09);
  }

  /** Sharper two-tone tick for a confirmed headshot. */
  headshot() {
    this.tone(1400, 0.05, "square", 0.11);
    this.tone(1900, 0.07, "square", 0.08);
  }

  /** Soft meaty knock when a bullet tears into an enemy body. */
  thunk() {
    this.noise(0.05, 0.1, 350);
    this.tone(140, 0.07, "sine", 0.09, 70);
  }

  jump() {
    this.tone(240 + Math.random() * 30, 0.1, "square", 0.1, 420);
  }

  land() {
    this.noise(0.08, 0.16, 200);
    this.tone(90, 0.08, "sine", 0.08, 50);
  }

  bounce() {
    this.tone(180, 0.12, "square", 0.12, 520);
    this.noise(0.08, 0.12, 400);
  }

  dash() {
    this.noise(0.09, 0.16, 700);
    this.tone(160, 0.1, "square", 0.1, 360);
  }

  hit() {
    this.noise(0.09, 0.22, 400);
    this.tone(180, 0.1, "sawtooth", 0.1, 70);
    // Per-weapon hit identity: rail pings metallic, shotgun thuds low.
    if (this.lastWeapon === "rail") this.tone(1500, 0.05, "square", 0.05, 900);
    else if (this.lastWeapon === "shotgun") this.tone(90, 0.09, "sine", 0.1, 50);
    else if (this.lastWeapon === "smg") this.tone(900, 0.03, "square", 0.05);
  }

  /** Hit with an explicit weapon class (coordinator wiring; sets lastWeapon). */
  hitFor(weaponId: string) {
    if (weaponId in WEAPON_TIMBRES) this.lastWeapon = weaponId as WeaponClass;
    this.hit();
  }

  hurt() {
    this.tone(220, 0.18, "sawtooth", 0.14, 70);
    this.noise(0.12, 0.18, 300);
    feelDirector.notePlayerHurt();
  }

  pickup() {
    this.tone(520, 0.08, "square", 0.1);
    this.tone(780, 0.12, "square", 0.08);
  }

  intel() {
    this.tone(440, 0.08, "square", 0.1);
    this.tone(660, 0.12, "square", 0.09);
    this.tone(880, 0.16, "square", 0.07);
  }

  die() {
    this.tone(180, 0.45, "sawtooth", 0.16, 40);
    this.noise(0.3, 0.2, 200);
    this.sequencer.setTrack("game_over");
  }

  win() {
    this.tone(392, 0.16, "square", 0.1);
    this.tone(494, 0.18, "square", 0.1);
    this.tone(587, 0.28, "square", 0.12);
    this.sequencer.setTrack("victory");
  }

  enemyShot() {
    this.tone(160, 0.08, "square", 0.07, 80);
    this.noise(0.05, 0.1, 900);
  }

  unlockDoor() {
    this.tone(220, 0.1, "square", 0.08);
    this.tone(330, 0.16, "square", 0.1);
  }

  wave() {
    this.tone(90, 0.18, "sine", 0.08, 60);
    this.noise(0.12, 0.1, 250);
    this.sequencer.pokeCombat(8);
  }

  /** Double-thump heartbeat, played while the player is at 1 HP. */
  heartbeat() {
    this.tone(70, 0.1, "sine", 0.16, 45);
    window.setTimeout(() => this.tone(60, 0.12, "sine", 0.12, 40), 140);
  }

  /** Rising fanfare for a kill streak; bigger streak = bigger fanfare. */
  streak(n: number) {
    const base = 330 * Math.pow(1.12, Math.min(n, 6));
    const notes = n >= 5 ? 4 : n >= 3 ? 3 : 2;
    for (let i = 0; i < notes; i++) {
      window.setTimeout(() => this.tone(base * Math.pow(1.26, i), 0.09, "square", 0.1), i * 60);
    }
    this.noise(0.12, 0.1, 600);
    if (n >= 3) {
      this.multikill(n);
      this.sequencer.pokeCombat(8);
    }
  }

  /** Escalating multi-kill sting (n>=2): rising pings, more notes when bigger. */
  multikill(n: number) {
    const base = 520 * Math.pow(1.12, Math.min(n, 6));
    const notes = n >= 5 ? 4 : n >= 3 ? 3 : 2;
    for (let i = 0; i < notes; i++) {
      window.setTimeout(() => this.tone(base * Math.pow(1.26, i), 0.08, "triangle", 0.09), 90 + i * 55);
    }
    this.noise(0.1, 0.08, 2000);
  }

  /** Boss kill: deep explosion + slow descending fanfare. */
  bossKill() {
    this.explosionBig();
    const seq = [392, 311, 233, 175];
    seq.forEach((f, i) => {
      window.setTimeout(() => this.tone(f, 0.22, "square", 0.1), 150 + i * 120);
    });
    this.sequencer.setTrack("ambient");
  }

  /** Bigger explosion than explode(): sub thump + long noise tail. */
  explosionBig() {
    this.explode();
    this.tone(55, 0.5, "sine", 0.2, 30);
    this.noise(0.5, 0.2, 120);
  }

  /** Sparkly chime when a pickup is grabbed. */
  chime() {
    this.tone(880, 0.07, "triangle", 0.1);
    this.tone(1320, 0.11, "triangle", 0.08);
  }

  /** Sharp clink when a bullet ricochets off a shield trooper's plate. */
  clink() {
    this.tone(2400 + Math.random() * 300, 0.05, "square", 0.08);
    this.noise(0.04, 0.1, 2600);
  }

  /** Harsh plate snap when armor absorbs a hit. */
  armorBreak() {
    this.tone(900, 0.06, "square", 0.12);
    this.tone(300, 0.1, "sawtooth", 0.1, 120);
    this.noise(0.08, 0.14, 800);
  }

  /** Low electrical hum when overdrive dual-fire kicks in. */
  boost() {
    this.tone(160, 0.14, "sawtooth", 0.09, 520);
    this.tone(260, 0.2, "sawtooth", 0.07, 790);
  }

  /** Wobbling defeat tone for a timed-out race. */
  timeout() {
    this.tone(320, 0.22, "square", 0.1, 180);
    window.setTimeout(() => this.tone(180, 0.4, "sawtooth", 0.14, 40), 220);
  }

  /** Fireworks crackle for the victory moment. */
  firework() {
    this.noise(0.25, 0.16, 500);
    this.tone(200 + Math.random() * 300, 0.2, "triangle", 0.08, 60);
  }

  step() {
    this.noise(0.04, 0.05, 600);
    this.tone(110 + Math.random() * 20, 0.04, "sine", 0.03, 80);
  }

  kill(heavy: boolean) {
    const t = WEAPON_TIMBRES[this.lastWeapon];
    this.noise(0.09, 0.16, 500);
    this.tone(heavy ? 120 : 180, 0.16, "square", 0.12, 50);
    // Per-weapon kill identity, from the last shot fired.
    if (this.lastWeapon === "shotgun" || this.lastWeapon === "grenade") {
      this.tone(70, 0.22, "sine", t.killThump, 40);
      if (this.lastWeapon === "grenade") this.explosionBig();
    } else if (this.lastWeapon === "rail") {
      this.tone(1800, 0.09, "sine", 0.07, 2400);
    } else if (this.lastWeapon === "smg") {
      this.tone(1500, 0.04, "square", 0.06, 1100);
      window.setTimeout(() => this.tone(1900, 0.05, "square", 0.05), 45);
    }
    this.sequencer.pokeCombat(6);
    feelDirector.noteKillFlash(heavy);
  }

  /** Kill with an explicit weapon class (coordinator wiring; sets lastWeapon). */
  killFor(weaponId: string, heavy: boolean) {
    if (weaponId in WEAPON_TIMBRES) this.lastWeapon = weaponId as WeaponClass;
    this.kill(heavy);
  }

  /** Weapon class of the last shot fired (tests + coordinator wiring). */
  getLastWeapon(): WeaponClass {
    return this.lastWeapon;
  }

  /** Current adaptive-music state (tests + HUD). */
  getMusicState(): string {
    return this.sequencer.getCurrentTrack();
  }

  /** Heavy shotgun: a chesty thump with a long tail. */
  shotgun() {
    this.lastWeapon = "shotgun";
    this.noise(0.16, 0.34, 500);
    this.tone(120, 0.16, "square", 0.14, 60);
    this.tone(70, 0.22, "sine", 0.12, 40);
  }

  /** Railgun: capacitor whine collapsing into a crack. */
  rail() {
    this.lastWeapon = "rail";
    this.tone(1400, 0.16, "sawtooth", 0.1, 220);
    this.noise(0.1, 0.2, 1800);
    this.tone(80, 0.2, "sine", 0.08, 50);
  }

  /** Ricochet SMG: quick dry chatter. */
  smg() {
    this.lastWeapon = "smg";
    const r = 0.92 + Math.random() * 0.16;
    this.noise(0.035, 0.15, 1400);
    this.tone(260 * r, 0.04, "square", 0.07, 120);
  }

  /** Grenade launcher: hollow tube pop. */
  launch() {
    this.lastWeapon = "grenade";
    this.tone(180, 0.14, "square", 0.1, 90);
    this.noise(0.1, 0.12, 300);
  }

  explode() {
    this.noise(0.4, 0.38, 180);
    this.tone(70, 0.5, "sawtooth", 0.2, 30);
  }

  /** Spang of a round bouncing off hard geometry. */
  ricochet() {
    this.tone(1700 + Math.random() * 700, 0.05, "square", 0.05, 900);
    this.noise(0.03, 0.05, 2800);
  }

  /** Weapon swap: two mechanical clicks. */
  reload() {
    this.tone(620, 0.03, "square", 0.06);
    window.setTimeout(() => this.tone(420, 0.04, "square", 0.05), 55);
  }

  wallJump() {
    this.noise(0.06, 0.12, 700);
    this.tone(300, 0.09, "square", 0.08, 520);
  }

  slide() {
    this.noise(0.2, 0.1, 320);
    this.tone(140, 0.16, "sine", 0.05, 90);
  }

  plate() {
    this.tone(520, 0.05, "sine", 0.06, 560);
  }

  gate() {
    this.tone(180, 0.12, "square", 0.08);
    window.setTimeout(() => this.tone(320, 0.18, "square", 0.08), 110);
  }

  coreHit() {
    this.tone(90, 0.2, "sawtooth", 0.12, 50);
    this.noise(0.12, 0.12, 300);
  }

  /** Boss phase change: a low horn that says the rules just changed. */
  bossPhase() {
    this.tone(70, 0.5, "sawtooth", 0.16, 50);
    this.tone(105, 0.6, "square", 0.09, 70);
    this.noise(0.3, 0.12, 200);
    this.sequencer.setTrack("boss");
  }

  missiles() {
    this.noise(0.18, 0.14, 900);
    this.tone(300, 0.18, "sawtooth", 0.08, 140);
  }

  stomp() {
    this.noise(0.3, 0.26, 150);
    this.tone(55, 0.35, "sine", 0.18, 35);
  }

  shieldDown() {
    this.tone(900, 0.3, "square", 0.1, 180);
    this.tone(1320, 0.22, "triangle", 0.07, 300);
    this.noise(0.2, 0.12, 1200);
  }

  /** Bullet-time sting. */
  slowmo() {
    this.tone(600, 0.4, "sine", 0.06, 120);
  }

  setReducedMotion(r: boolean) {
    this.reducedMotion = r;
    feelDirector.setReducedMotion(r);
  }

  startMusic() {
    if (!this.ctx || !this.master || this.musicOn) return;
    this.musicOn = true;
    this.music = this.ctx.createGain();
    this.music.gain.value = 0.14;
    this.music.connect(this.master);
    const drone = this.ctx.createGain();
    drone.gain.value = 0.5;
    drone.connect(this.music);
    for (const f of [55, 55.6]) {
      const o = this.ctx.createOscillator();
      o.type = "triangle";
      o.frequency.value = f;
      o.connect(drone);
      o.start();
      this.droneOscs.push(o);
    }
    this.droneLfo = this.ctx.createOscillator();
    this.droneLfo.type = "sine";
    this.droneLfo.frequency.value = 0.07;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 0.25;
    this.droneLfo.connect(lfoGain);
    lfoGain.connect(drone.gain);
    this.droneLfo.start();
    // Adaptive music replaces the old random pluck loop: the sequencer plays
    // the same noir arpeggio layer, and switches to combat/boss/victory on
    // live engine->audio calls (kill/wave/bossPhase/win/die).
    this.sequencer.attach(this.ctx, this.music);
    this.sequencer.start();
  }

  stopMusic() {
    this.musicOn = false;
    this.sequencer.stop();
    if (this.pluckTimer) window.clearTimeout(this.pluckTimer);
    this.pluckTimer = 0;
    for (const o of this.droneOscs) {
      try {
        o.stop();
      } catch (err) {
        console.warn("[audio] drone oscillator stop failed (already stopped?):", err);
      }
    }
    this.droneOscs = [];
    if (this.droneLfo) {
      try {
        this.droneLfo.stop();
      } catch (err) {
        console.warn("[audio] drone LFO stop failed (already stopped?):", err);
      }
      this.droneLfo = null;
    }
    if (this.music) {
      try {
        this.music.disconnect();
      } catch (err) {
        console.warn("[audio] music disconnect failed (already disconnected?):", err);
      }
      this.music = null;
    }
  }

}
