// Web Audio SFX. Lazily created on first user gesture; fully offline-safe
// and a no-op when AudioContext is unavailable (e.g. Node tests).

export function createSfx() {
  let ctx = null;
  let muted = false;
  const lastPlayed = new Map();

  function ensureCtx() {
    if (ctx) return ctx;
    try {
      const AC = typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return null;
      ctx = new AC();
    } catch { return null; }
    return ctx;
  }

  function unlock() {
    const c = ensureCtx();
    if (c && c.state === "suspended") { try { c.resume(); } catch { /* noop */ } }
    return c;
  }

  function tone({ freq, freqEnd, type = "sine", dur = 0.12, vol = 0.15, delay = 0 }) {
    if (muted) return;
    const c = ensureCtx();
    if (!c) return;
    try {
      const t0 = c.currentTime + delay;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t0 + dur);
      gain.gain.setValueAtTime(vol, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain).connect(c.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch { /* audio must never break the game */ }
  }

  function noise({ dur = 0.25, vol = 0.2, freq = 800, delay = 0 }) {
    if (muted) return;
    const c = ensureCtx();
    if (!c) return;
    try {
      const t0 = c.currentTime + delay;
      const len = Math.max(1, Math.floor(c.sampleRate * dur));
      const buf = c.createBuffer(1, len, c.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = c.createBufferSource();
      src.buffer = buf;
      const filter = c.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = freq;
      const gain = c.createGain();
      gain.gain.setValueAtTime(vol, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      src.connect(filter).connect(gain).connect(c.destination);
      src.start(t0);
    } catch { /* noop */ }
  }

  // Throttle repeated shot sounds so 2x speed does not become a wall of noise.
  function throttled(key, minMs, fn) {
    const now = Date.now();
    if (now - (lastPlayed.get(key) || 0) < minMs) return;
    lastPlayed.set(key, now);
    fn();
  }

  return {
    unlock,
    setMuted(m) { muted = !!m; },
    isMuted() { return muted; },
    shot(towerType) {
      switch (towerType) {
        case "pulse": throttled("pulse", 55, () => tone({ freq: 880, freqEnd: 520, type: "square", dur: 0.07, vol: 0.07 })); break;
        case "arc": throttled("arc", 90, () => { tone({ freq: 1400, freqEnd: 300, type: "sawtooth", dur: 0.12, vol: 0.08 }); noise({ dur: 0.08, vol: 0.05, freq: 4000 }); }); break;
        case "frost": throttled("frost", 110, () => tone({ freq: 620, freqEnd: 980, type: "sine", dur: 0.14, vol: 0.08 })); break;
        case "nova": throttled("nova", 140, () => { tone({ freq: 180, freqEnd: 60, type: "sine", dur: 0.22, vol: 0.16 }); }); break;
        default: throttled("shot", 80, () => tone({ freq: 700, freqEnd: 400, dur: 0.07, vol: 0.06 }));
      }
    },
    explosion() { throttled("boom", 120, () => noise({ dur: 0.35, vol: 0.22, freq: 500 })); },
    leak() { tone({ freq: 220, freqEnd: 90, type: "triangle", dur: 0.3, vol: 0.2 }); },
    waveStart(boss) {
      tone({ freq: 440, type: "triangle", dur: 0.14, vol: 0.12 });
      tone({ freq: 660, type: "triangle", dur: 0.18, vol: 0.12, delay: 0.1 });
      if (boss) tone({ freq: 110, freqEnd: 55, type: "sawtooth", dur: 0.7, vol: 0.16, delay: 0.15 });
    },
    waveClear() {
      [523, 659, 784].forEach((f, i) => tone({ freq: f, type: "triangle", dur: 0.18, vol: 0.11, delay: i * 0.09 }));
    },
    place() { tone({ freq: 330, freqEnd: 660, type: "triangle", dur: 0.12, vol: 0.12 }); },
    upgrade() { tone({ freq: 523, type: "triangle", dur: 0.12, vol: 0.12 }); tone({ freq: 1046, type: "triangle", dur: 0.2, vol: 0.12, delay: 0.08 }); },
    sell() { tone({ freq: 784, freqEnd: 392, type: "triangle", dur: 0.16, vol: 0.12 }); },
    error() { tone({ freq: 160, type: "square", dur: 0.14, vol: 0.1 }); },
    gameOver() { [392, 330, 262, 196].forEach((f, i) => tone({ freq: f, type: "triangle", dur: 0.3, vol: 0.13, delay: i * 0.16 })); },
    victory() { [523, 659, 784, 1046].forEach((f, i) => tone({ freq: f, type: "triangle", dur: 0.3, vol: 0.12, delay: i * 0.12 })); },
  };
}
