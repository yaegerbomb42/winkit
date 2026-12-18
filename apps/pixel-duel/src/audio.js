// Pixel Duel — synthesised Web Audio SFX. No assets, created lazily on
// the first user gesture (browser autoplay policy). Safe to import in
// Node: every browser touchpoint is guarded.

const MUTE_KEY = "pixel-duel-muted";

function defaultStorage() {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export class Sfx {
  constructor(storage) {
    this.storage = storage === undefined ? defaultStorage() : storage;
    this.ctx = null;
    this.master = null;
    this.muted = false;
    try {
      this.muted = this.storage ? this.storage.getItem(MUTE_KEY) === "1" : false;
    } catch {
      this.muted = false;
    }
  }

  /** Call from a user-gesture handler. No-op if already running/muted ctx. */
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return this.ctx;
    }
    const AC =
      typeof window !== "undefined"
        ? window.AudioContext || window.webkitAudioContext
        : null;
    if (!AC) return null;
    try {
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.5;
      this.master.connect(this.ctx.destination);
    } catch {
      this.ctx = null;
      this.master = null;
    }
    return this.ctx;
  }

  setMuted(m) {
    this.muted = Boolean(m);
    try {
      if (this.storage) this.storage.setItem(MUTE_KEY, this.muted ? "1" : "0");
    } catch {
      /* storage unavailable — mute still applies for the session */
    }
    if (this.master && this.ctx) {
      this.master.gain.setValueAtTime(this.muted ? 0 : 0.5, this.ctx.currentTime);
    }
  }

  toggle() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  tone({ freq = 440, freqEnd = null, dur = 0.12, type = "square", vol = 0.5, when = 0 }) {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime + when;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + dur);
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g);
    g.connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  noise({ dur = 0.15, vol = 0.4, freq = 1200 }) {
    if (!this.ctx || !this.master || this.muted) return;
    const t0 = this.ctx.currentTime;
    const len = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    src.start(t0);
  }

  click() {
    this.tone({ freq: 660, dur: 0.06, type: "square", vol: 0.25 });
  }
  dash() {
    this.noise({ dur: 0.16, vol: 0.3, freq: 2200 });
    this.tone({ freq: 320, freqEnd: 720, dur: 0.14, type: "sawtooth", vol: 0.16 });
  }
  pickup(golden = false) {
    const base = golden ? 1320 : 880;
    this.tone({ freq: base, dur: 0.09, type: "sine", vol: 0.45 });
    this.tone({ freq: base * 1.5, dur: 0.12, type: "sine", vol: 0.35, when: 0.06 });
    if (golden) this.tone({ freq: base * 2, dur: 0.16, type: "sine", vol: 0.3, when: 0.12 });
  }
  hit() {
    this.noise({ dur: 0.18, vol: 0.5, freq: 700 });
    this.tone({ freq: 180, freqEnd: 60, dur: 0.18, type: "square", vol: 0.4 });
  }
  hurt() {
    this.tone({ freq: 220, freqEnd: 90, dur: 0.2, type: "sawtooth", vol: 0.35 });
    this.noise({ dur: 0.12, vol: 0.25, freq: 500 });
  }
  countdown(final = false) {
    if (final) {
      this.tone({ freq: 880, dur: 0.28, type: "square", vol: 0.4 });
      this.tone({ freq: 1318, dur: 0.3, type: "square", vol: 0.25, when: 0.02 });
    } else {
      this.tone({ freq: 440, dur: 0.12, type: "square", vol: 0.35 });
    }
  }
  roundEnd() {
    [523, 659, 784].forEach((f, i) =>
      this.tone({ freq: f, dur: 0.16, type: "triangle", vol: 0.35, when: i * 0.09 })
    );
  }
  win() {
    [523, 659, 784, 1046, 784, 1046].forEach((f, i) =>
      this.tone({ freq: f, dur: 0.18, type: "triangle", vol: 0.38, when: i * 0.11 })
    );
  }
  lose() {
    [392, 330, 262, 196].forEach((f, i) =>
      this.tone({ freq: f, dur: 0.2, type: "triangle", vol: 0.32, when: i * 0.12 })
    );
  }
  ringBurn() {
    this.tone({ freq: 140, freqEnd: 80, dur: 0.08, type: "sawtooth", vol: 0.12 });
  }
}

export function createSfx(storage) {
  return new Sfx(storage);
}
