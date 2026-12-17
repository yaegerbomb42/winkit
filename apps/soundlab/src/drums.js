// Synthesized drums — oscillators + shared noise buffer, no samples.
// Every function takes an AudioContext (or OfflineAudioContext), a
// destination node, a start time on that context's clock, and velocity 0..1.

const noiseCache = new WeakMap();

export function getNoiseBuffer(ctx) {
  let buf = noiseCache.get(ctx);
  if (buf) return buf;
  const len = Math.floor(ctx.sampleRate * 2);
  buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  noiseCache.set(ctx, buf);
  return buf;
}

function noiseSource(ctx, time, dur) {
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  src.loop = true;
  src.start(time, Math.random() * 0.5);
  src.stop(time + dur + 0.05);
  return src;
}

function envGain(ctx, dest, time, peak, decay) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(peak, time);
  g.gain.exponentialRampToValueAtTime(0.001, time + decay);
  g.connect(dest);
  return g;
}

function tone(ctx, dest, time, { type = "sine", f0, f1, dur, peak }) {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(f0, time);
  if (f1 !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), time + dur);
  const g = envGain(ctx, dest, time, peak, dur);
  osc.connect(g);
  osc.start(time);
  osc.stop(time + dur + 0.05);
  return osc;
}

function filteredNoise(ctx, dest, time, { dur, peak, filterType, freq, q = 0.8 }) {
  const src = noiseSource(ctx, time, dur);
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(freq, time);
  filter.Q.value = q;
  const g = envGain(ctx, dest, time, peak, dur);
  src.connect(filter).connect(g);
  return src;
}

export function playKick(ctx, dest, time, velocity = 1) {
  const v = clampVel(velocity);
  // Pitch-dropping sine body + click transient.
  tone(ctx, dest, time, { type: "sine", f0: 155, f1: 42, dur: 0.28, peak: 1.0 * v });
  filteredNoise(ctx, dest, time, { dur: 0.03, peak: 0.35 * v, filterType: "highpass", freq: 1200 });
}

export function playSnare(ctx, dest, time, velocity = 1) {
  const v = clampVel(velocity);
  filteredNoise(ctx, dest, time, { dur: 0.18, peak: 0.75 * v, filterType: "bandpass", freq: 1900, q: 0.6 });
  filteredNoise(ctx, dest, time, { dur: 0.1, peak: 0.4 * v, filterType: "highpass", freq: 5000 });
  tone(ctx, dest, time, { type: "triangle", f0: 190, f1: 120, dur: 0.11, peak: 0.5 * v });
}

export function playClap(ctx, dest, time, velocity = 1) {
  const v = clampVel(velocity);
  // Three rapid noise bursts then a tail — classic 3-pulse clap.
  for (const dt of [0, 0.015, 0.03]) {
    filteredNoise(ctx, dest, time + dt, { dur: 0.04, peak: 0.6 * v, filterType: "bandpass", freq: 1400, q: 1.4 });
  }
  filteredNoise(ctx, dest, time + 0.045, { dur: 0.22, peak: 0.5 * v, filterType: "bandpass", freq: 1400, q: 1.2 });
}

export function playClosedHat(ctx, dest, time, velocity = 1) {
  filteredNoise(ctx, dest, time, { dur: 0.05, peak: 0.45 * clampVel(velocity), filterType: "highpass", freq: 8000 });
}

export function playOpenHat(ctx, dest, time, velocity = 1) {
  filteredNoise(ctx, dest, time, { dur: 0.35, peak: 0.4 * clampVel(velocity), filterType: "highpass", freq: 8000 });
}

export function playTom(ctx, dest, time, velocity = 1, pitch = 165) {
  const v = clampVel(velocity);
  tone(ctx, dest, time, { type: "sine", f0: pitch, f1: pitch * 0.55, dur: 0.28, peak: 0.85 * v });
  tone(ctx, dest, time, { type: "triangle", f0: pitch * 2.02, f1: pitch * 1.1, dur: 0.08, peak: 0.25 * v });
}

function clampVel(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0.05, n)) : 0.9;
}

export const DRUM_PLAYERS = {
  kick: playKick,
  snare: playSnare,
  clap: playClap,
  chat: playClosedHat,
  ohat: playOpenHat,
  tom: playTom,
};

export function playDrum(ctx, dest, trackId, time, velocity = 1) {
  const fn = DRUM_PLAYERS[trackId];
  if (fn && ctx && dest) fn(ctx, dest, time, velocity);
}
