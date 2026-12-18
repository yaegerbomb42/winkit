// Polyphonic synth voices (Web Audio) + pure helpers.
// No DOM access in this module.

export { midiToFreq } from "./pattern.js";

function clampNum(v, lo, hi, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

/**
 * Create a single voice. Returns controls to release it.
 * dest: GainNode (track/master), params: {waveform, cutoff, attack, decay, sustain, release}
 */
export function createVoice(ctx, dest, { midi, waveform = "sawtooth", cutoff = 3200, velocity = 0.9 } = {}) {
  const freq = 440 * Math.pow(2, (midi - 69) / 12);
  const osc = ctx.createOscillator();
  osc.type = waveform;
  osc.frequency.setValueAtTime(freq, ctx.currentTime);

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(clampNum(cutoff, 80, 16000, 3200), ctx.currentTime);
  filter.Q.value = 0.7;

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, ctx.currentTime);

  osc.connect(filter).connect(gain).connect(dest);
  return { osc, filter, gain, midi, freq, velocity: clampNum(velocity, 0, 1, 0.9) };
}

function scheduleEnvelope(gain, time, params, velocity) {
  const attack = clampNum(params.attack, 0.001, 1, 0.01);
  const decay = clampNum(params.decay, 0.01, 2, 0.25);
  const sustain = clampNum(params.sustain, 0, 1, 0.45);
  const peak = 0.32 * clampNum(velocity, 0, 1, 0.9);
  gain.gain.cancelScheduledValues(time);
  gain.gain.setValueAtTime(0, time);
  gain.gain.linearRampToValueAtTime(peak, time + attack);
  gain.gain.linearRampToValueAtTime(Math.max(0.0001, peak * sustain), time + attack + decay);
}

function scheduleRelease(gain, osc, time, releaseSeconds) {
  const rel = clampNum(releaseSeconds, 0.02, 3, 0.3);
  gain.gain.cancelScheduledValues(time);
  gain.gain.setValueAtTime(Math.max(gain.gain.value, 0.0001), time);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + rel);
  try { osc.stop(time + rel + 0.05); } catch { /* already stopped */ }
}

/** One-shot melodic note for the sequencer (fixed gate duration). */
export function triggerMelodic(ctx, dest, { midi, time, duration = 0.25, waveform = "sawtooth", cutoff = 3200, adsr = {}, velocity = 0.9 } = {}) {
  const params = {
    attack: adsr.attack ?? 0.01,
    decay: adsr.decay ?? 0.25,
    sustain: adsr.sustain ?? 0.45,
    release: adsr.release ?? 0.3,
  };
  const osc = ctx.createOscillator();
  const freq = 440 * Math.pow(2, (midi - 69) / 12);
  osc.type = waveform;
  osc.frequency.setValueAtTime(freq, time);

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(clampNum(cutoff, 80, 16000, 3200), time);
  filter.Q.value = 0.7;

  const gain = ctx.createGain();
  osc.connect(filter).connect(gain).connect(dest);

  const attack = clampNum(params.attack, 0.001, 1, 0.01);
  const decay = clampNum(params.decay, 0.01, 2, 0.25);
  const sustain = clampNum(params.sustain, 0, 1, 0.45);
  const peak = 0.3 * clampNum(velocity, 0, 1, 0.9);
  const gateEnd = time + Math.max(0.03, duration);
  const rel = clampNum(params.release, 0.02, 3, 0.3);

  gain.gain.setValueAtTime(0, time);
  gain.gain.linearRampToValueAtTime(peak, time + attack);
  gain.gain.linearRampToValueAtTime(Math.max(0.0001, peak * sustain), time + attack + decay);
  // Hold sustain until gate end, then release.
  gain.gain.setValueAtTime(Math.max(0.0001, peak * sustain), gateEnd);
  gain.gain.exponentialRampToValueAtTime(0.0001, gateEnd + rel);

  osc.start(time);
  osc.stop(gateEnd + rel + 0.05);
  return { osc, filter, gain };
}

/** Live polyphonic keyboard synth: noteOn/noteOff per MIDI pitch. */
export class LiveSynth {
  constructor(ctx, dest) {
    this.ctx = ctx;
    this.dest = dest;
    this.voices = new Map(); // midi -> voice
    this.params = { waveform: "sawtooth", cutoff: 3200, attack: 0.01, decay: 0.25, sustain: 0.45, release: 0.35 };
  }

  setParams(params) {
    if (params) this.params = { ...this.params, ...params };
    // Live-update cutoff of sounding voices for a tweaky feel.
    for (const v of this.voices.values()) {
      try { v.filter.frequency.setTargetAtTime(clampNum(this.params.cutoff, 80, 16000, 3200), this.ctx.currentTime, 0.03); } catch { /* noop */ }
    }
  }

  noteOn(midi, velocity = 0.9) {
    if (!this.ctx || !this.dest) return;
    if (this.voices.has(midi)) this.noteOff(midi, true);
    const voice = createVoice(this.ctx, this.dest, {
      midi,
      waveform: this.params.waveform,
      cutoff: this.params.cutoff,
      velocity,
    });
    scheduleEnvelope(voice.gain, this.ctx.currentTime, this.params, velocity);
    voice.osc.start(this.ctx.currentTime);
    this.voices.set(midi, voice);
  }

  noteOff(midi, immediate = false) {
    const voice = this.voices.get(midi);
    if (!voice) return;
    this.voices.delete(midi);
    const t = this.ctx.currentTime;
    if (immediate) {
      try { voice.osc.stop(t + 0.02); } catch { /* noop */ }
      return;
    }
    scheduleRelease(voice.gain, voice.osc, t, this.params.release);
  }

  allNotesOff() {
    for (const midi of [...this.voices.keys()]) this.noteOff(midi);
  }

  get activeCount() {
    return this.voices.size;
  }
}
