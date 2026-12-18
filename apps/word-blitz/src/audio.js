// Tiny Web Audio SFX. Safe to construct/call anywhere (no-ops silently
// when there is no AudioContext, e.g. under Node tests).

export function createSoundFX({ muted = false } = {}) {
  let ctx = null;
  let isMuted = Boolean(muted);

  function ensureCtx() {
    if (typeof window === "undefined") return null;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) {
      try { ctx = new AC(); } catch { return null; }
    }
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  function tone(freq, dur = 0.08, type = "sine", gain = 0.08, when = 0) {
    if (isMuted) return;
    const ac = ensureCtx();
    if (!ac) return;
    try {
      const t0 = ac.currentTime + when;
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(gain, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(g).connect(ac.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    } catch { /* audio must never break the game */ }
  }

  return {
    get muted() { return isMuted; },
    isMuted: () => isMuted,
    setMuted(m) { isMuted = Boolean(m); },
    // Rising-pitch tick while tracing a path (step = path length so far).
    tick(step = 0) { tone(520 + Math.min(step, 10) * 45, 0.045, "triangle", 0.05); },
    valid() { tone(660, 0.09, "sine", 0.09); tone(880, 0.14, "sine", 0.09, 0.07); },
    invalid() { tone(160, 0.16, "sawtooth", 0.06); },
    warning() { tone(880, 0.09, "square", 0.05); tone(880, 0.09, "square", 0.05, 0.14); },
    end() {
      [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.16, "sine", 0.08, i * 0.11));
    },
    start() { tone(440, 0.08, "sine", 0.07); tone(660, 0.12, "sine", 0.07, 0.08); },
  };
}
