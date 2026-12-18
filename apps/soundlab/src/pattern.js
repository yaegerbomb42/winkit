// SoundLab pattern model: pure logic, no DOM / Web Audio access.
// A pattern has 16 steps and 8 tracks (6 drums + bass + lead).

export const STEPS = 16;
export const BPM_MIN = 60;
export const BPM_MAX = 200;
export const SWING_MAX = 0.6;
export const MAX_DEGREE = 14; // scale degrees 0..14 (two octaves + root)
export const VERSION = 1;

export const SCALES = {
  minor: { label: "Minor", intervals: [0, 2, 3, 5, 7, 8, 10] },
  major: { label: "Major", intervals: [0, 2, 4, 5, 7, 9, 11] },
  dorian: { label: "Dorian", intervals: [0, 2, 3, 5, 7, 9, 10] },
  mixolydian: { label: "Mixolydian", intervals: [0, 2, 4, 5, 7, 9, 10] },
  "minor-pent": { label: "Minor Pentatonic", intervals: [0, 3, 5, 7, 10] },
};
export const SCALE_NAMES = Object.keys(SCALES);

export const ROOT_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
// Display names use flats where nicer for labels.
export const ROOT_LABELS = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];

export const DRUM_TRACKS = [
  { id: "kick", label: "Kick", short: "KK" },
  { id: "snare", label: "Snare", short: "SN" },
  { id: "clap", label: "Clap", short: "CL" },
  { id: "chat", label: "Closed Hat", short: "CH" },
  { id: "ohat", label: "Open Hat", short: "OH" },
  { id: "tom", label: "Tom / Perc", short: "TM" },
];
export const MELODIC_TRACKS = [
  { id: "bass", label: "Bass", short: "BS" },
  { id: "lead", label: "Lead", short: "LD" },
];
export const TRACK_DEFS = [...DRUM_TRACKS, ...MELODIC_TRACKS];
export const TRACK_IDS = TRACK_DEFS.map((t) => t.id);
export const DRUM_IDS = DRUM_TRACKS.map((t) => t.id);
export const MELODIC_IDS = MELODIC_TRACKS.map((t) => t.id);
export const WAVEFORMS = ["sawtooth", "square", "triangle", "sine"];

export function isDrumTrack(id) {
  return DRUM_IDS.includes(id);
}
export function isMelodicTrack(id) {
  return MELODIC_IDS.includes(id);
}

export function clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

export function scaleDegreeToSemitone(degree, scaleName) {
  const scale = SCALES[scaleName] || SCALES.minor;
  const len = scale.intervals.length;
  const d = Math.max(0, Math.floor(degree) || 0);
  const octave = Math.floor(d / len);
  return scale.intervals[d % len] + octave * 12;
}

/** MIDI note for a scale degree. baseMidi is the tonic MIDI in octave 4 area. */
export function degreeToMidi(degree, root, scaleName, baseMidi) {
  const r = ((Math.floor(Number(root) || 0) % 12) + 12) % 12;
  return baseMidi + r + scaleDegreeToSemitone(degree, scaleName);
}

/** Bass sits an octave below lead by default. */
export function trackDegreeToMidi(trackId, degree, root, scaleName) {
  const base = trackId === "bass" ? 36 : 60;
  return degreeToMidi(degree, root, scaleName, base);
}

export function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function degreeToNoteName(degree, root, scaleName, trackId) {
  const midi = trackDegreeToMidi(trackId, degree, root, scaleName);
  const name = ROOT_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${name}${octave}`;
}

function drumCells(onSteps = []) {
  const cells = new Array(STEPS).fill(false);
  for (const s of onSteps) if (s >= 0 && s < STEPS) cells[s] = true;
  return cells;
}
function melodicCells(map = {}) {
  const cells = new Array(STEPS).fill(-1);
  for (const [k, v] of Object.entries(map)) {
    const i = Number(k);
    if (i >= 0 && i < STEPS) cells[i] = clamp(Math.round(v), -1, MAX_DEGREE);
  }
  return cells;
}

export function defaultSynthSettings(trackId) {
  if (trackId === "bass") {
    return { waveform: "sawtooth", cutoff: 900, attack: 0.01, decay: 0.18, sustain: 0.55, release: 0.22 };
  }
  return { waveform: "sawtooth", cutoff: 3200, attack: 0.01, decay: 0.25, sustain: 0.45, release: 0.35 };
}

export function createEmptyPattern(overrides = {}) {
  const tracks = {};
  for (const id of DRUM_IDS) {
    tracks[id] = { volume: 0.9, muted: false, solo: false, cells: drumCells() };
  }
  for (const id of MELODIC_IDS) {
    tracks[id] = { volume: 0.85, muted: false, solo: false, cells: melodicCells() };
  }
  const p = {
    version: VERSION,
    name: "Untitled",
    bpm: 120,
    swing: 0,
    root: 0,
    scale: "minor",
    masterVolume: 0.85,
    tracks,
    synth: { ...defaultSynthSettings("lead") },
    bassSynth: { ...defaultSynthSettings("bass") },
  };
  return normalizePattern({ ...p, ...overrides, tracks: { ...p.tracks, ...(overrides.tracks || {}) } });
}

function normalizeSynth(raw, fallback) {
  const s = raw && typeof raw === "object" ? raw : {};
  return {
    waveform: WAVEFORMS.includes(s.waveform) ? s.waveform : fallback.waveform,
    cutoff: clamp(s.cutoff ?? fallback.cutoff, 120, 12000),
    attack: clamp(s.attack ?? fallback.attack, 0.001, 1),
    decay: clamp(s.decay ?? fallback.decay, 0.01, 2),
    sustain: clamp(s.sustain ?? fallback.sustain, 0, 1),
    release: clamp(s.release ?? fallback.release, 0.02, 3),
  };
}

/** Validate + clamp an unknown object into a usable pattern. Throws only via deserialize callers handling null. */
export function normalizePattern(raw) {
  if (!raw || typeof raw !== "object") return createEmptyPattern();
  const tracks = {};
  const srcTracks = raw.tracks && typeof raw.tracks === "object" ? raw.tracks : {};
  for (const def of TRACK_DEFS) {
    const src = srcTracks[def.id] && typeof srcTracks[def.id] === "object" ? srcTracks[def.id] : {};
    const srcCells = Array.isArray(src.cells) ? src.cells : [];
    let cells;
    if (isDrumTrack(def.id)) {
      cells = Array.from({ length: STEPS }, (_, i) => Boolean(srcCells[i]));
    } else {
      cells = Array.from({ length: STEPS }, (_, i) => {
        const v = srcCells[i];
        if (v === null || v === undefined || v === false) return -1;
        const n = clamp(Math.round(Number(v)), -1, MAX_DEGREE);
        return n;
      });
    }
    tracks[def.id] = {
      volume: clamp(src.volume ?? 0.9, 0, 1),
      muted: Boolean(src.muted),
      solo: Boolean(src.solo),
      cells,
    };
  }
  return {
    version: VERSION,
    name: typeof raw.name === "string" ? raw.name.slice(0, 40) : "Untitled",
    bpm: clamp(Math.round(raw.bpm ?? 120), BPM_MIN, BPM_MAX),
    swing: clamp(Number(raw.swing ?? 0) || 0, 0, SWING_MAX),
    root: ((Math.round(Number(raw.root ?? 0)) || 0) % 12 + 12) % 12,
    scale: SCALES[raw.scale] ? raw.scale : "minor",
    masterVolume: clamp(raw.masterVolume ?? 0.85, 0, 1),
    tracks,
    synth: normalizeSynth(raw.synth, defaultSynthSettings("lead")),
    bassSynth: normalizeSynth(raw.bassSynth, defaultSynthSettings("bass")),
  };
}

export function clonePattern(p) {
  return normalizePattern(JSON.parse(JSON.stringify(p)));
}

export function validatePattern(p) {
  if (!p || typeof p !== "object") return false;
  if (p.version !== VERSION) return false;
  if (!(p.bpm >= BPM_MIN && p.bpm <= BPM_MAX)) return false;
  if (!(p.swing >= 0 && p.swing <= SWING_MAX)) return false;
  if (!SCALES[p.scale]) return false;
  if (!Number.isInteger(p.root) || p.root < 0 || p.root > 11) return false;
  for (const def of TRACK_DEFS) {
    const t = p.tracks && p.tracks[def.id];
    if (!t || !Array.isArray(t.cells) || t.cells.length !== STEPS) return false;
    if (!(t.volume >= 0 && t.volume <= 1)) return false;
    if (isDrumTrack(def.id)) {
      if (!t.cells.every((c) => typeof c === "boolean")) return false;
    } else if (!t.cells.every((c) => Number.isInteger(c) && c >= -1 && c <= MAX_DEGREE)) {
      return false;
    }
  }
  return true;
}

/** Effective audibility: if any track is soloed, only soloed tracks play. */
export function isTrackAudible(pattern, trackId) {
  const tracks = pattern.tracks;
  const anySolo = TRACK_IDS.some((id) => tracks[id] && tracks[id].solo);
  const t = tracks[trackId];
  if (!t || t.muted) return false;
  if (anySolo) return Boolean(t.solo);
  return true;
}

export function clearPattern(p) {
  const out = clonePattern(p);
  for (const id of TRACK_IDS) {
    out.tracks[id].cells = isDrumTrack(id) ? drumCells() : melodicCells();
  }
  return out;
}

/**
 * Tasteful randomize: guarantees a backbone (kick on 0, snare/clap on 4 & 12),
 * then probabilistically fills the rest. Bass follows the tonic / minor-ish
 * degrees; lead is sparse pentatonic-ish over whatever scale is selected.
 * rng defaults to Math.random; pass a seeded rng for determinism.
 */
export function randomizePattern(p, rng = Math.random) {
  const out = clonePattern(p);
  const rnd = typeof rng === "function" ? rng : Math.random;
  const chance = (prob) => rnd() < prob;

  const kick = drumCells([0]);
  for (let i = 1; i < STEPS; i++) {
    if (i % 4 === 0) { if (chance(0.55)) kick[i] = true; }
    else if (chance(0.16)) kick[i] = true;
  }
  out.tracks.kick.cells = kick;

  const snare = drumCells([4, 12]);
  if (chance(0.35)) snare[15] = true;
  if (chance(0.18)) snare[7] = true;
  out.tracks.snare.cells = snare;

  const clap = drumCells();
  if (chance(0.4)) { clap[4] = true; clap[12] = true; }
  if (chance(0.15)) clap[14] = true;
  out.tracks.clap.cells = clap;

  const chat = drumCells();
  for (let i = 0; i < STEPS; i++) {
    chat[i] = i % 2 === 0 ? chance(0.8) : chance(0.35);
  }
  chat[0] = true;
  out.tracks.chat.cells = chat;

  const ohat = drumCells();
  if (chance(0.6)) ohat[2] = true;
  if (chance(0.45)) ohat[10] = true;
  if (chance(0.2)) ohat[14] = true;
  out.tracks.ohat.cells = ohat;

  const tom = drumCells();
  if (chance(0.35)) tom[14] = true;
  if (chance(0.25)) tom[6] = true;
  out.tracks.tom.cells = tom;

  // Bass: tonic-anchored, mostly on kicks / quarters, occasional walk.
  const bass = melodicCells();
  const bassChoices = [0, 0, 0, 3, 4, 7]; // root-heavy (scale degrees)
  for (let i = 0; i < STEPS; i++) {
    const onQuarter = i % 4 === 0;
    const onKick = kick[i];
    const prob = onQuarter ? 0.85 : onKick ? 0.55 : chance(0.12) ? 0.9 : 0;
    if (chance(prob)) {
      bass[i] = bassChoices[Math.floor(rnd() * bassChoices.length) % bassChoices.length];
    }
  }
  if (bass[0] < 0) bass[0] = 0;
  out.tracks.bass.cells = bass;

  // Lead: sparse, syncopated, mid-to-high degrees.
  const lead = melodicCells();
  const leadChoices = [4, 7, 9, 11, 12, 14];
  for (let i = 0; i < STEPS; i++) {
    const prob = i % 4 === 2 ? 0.4 : i % 2 === 0 ? 0.18 : 0.08;
    if (chance(prob)) lead[i] = leadChoices[Math.floor(rnd() * leadChoices.length) % leadChoices.length];
  }
  out.tracks.lead.cells = lead;

  return normalizePattern(out);
}

// ---------------------------------------------------------------------------
// Presets — patterns tuned by hand, degrees are scale-relative so re-keying
// the root/scale transposes them musically.
// ---------------------------------------------------------------------------

function preset({ name, bpm, swing, root, scale, drums, bass, lead, synth, bassSynth, volumes }) {
  const p = createEmptyPattern({ name, bpm, swing, root, scale });
  for (const id of DRUM_IDS) {
    p.tracks[id].cells = drumCells(drums[id] || []);
    if (volumes && volumes[id] !== undefined) p.tracks[id].volume = volumes[id];
  }
  p.tracks.bass.cells = melodicCells(bass);
  p.tracks.lead.cells = melodicCells(lead);
  if (volumes) {
    if (volumes.bass !== undefined) p.tracks.bass.volume = volumes.bass;
    if (volumes.lead !== undefined) p.tracks.lead.volume = volumes.lead;
  }
  if (synth) p.synth = normalizeSynth(synth, p.synth);
  if (bassSynth) p.bassSynth = normalizeSynth(bassSynth, p.bassSynth);
  return normalizePattern(p);
}

export const PRESETS = [
  preset({
    name: "Boom Bap",
    bpm: 86, swing: 0.14, root: 2, scale: "minor", // D minor
    drums: {
      kick: [0, 7, 10],
      snare: [4, 12],
      clap: [],
      chat: [0, 2, 4, 6, 8, 10, 12, 14],
      ohat: [15],
      tom: [],
    },
    bass: { 0: 0, 7: 0, 10: 3, 14: 4 },
    lead: { 2: 7, 6: 9, 11: 7, 14: 4 },
    synth: { waveform: "triangle", cutoff: 2600, attack: 0.01, decay: 0.3, sustain: 0.4, release: 0.4 },
    bassSynth: { waveform: "sine", cutoff: 700, attack: 0.01, decay: 0.22, sustain: 0.7, release: 0.25 },
    volumes: { kick: 1, snare: 0.95, clap: 0.8, chat: 0.65, ohat: 0.6, tom: 0.8, bass: 0.95, lead: 0.7 },
  }),
  preset({
    name: "House",
    bpm: 124, swing: 0.05, root: 0, scale: "minor", // C minor, four-on-the-floor
    drums: {
      kick: [0, 4, 8, 12],
      snare: [],
      clap: [4, 12],
      chat: [2, 6, 10, 14],
      ohat: [2, 6, 10, 14],
      tom: [],
    },
    bass: { 2: 0, 6: 0, 10: 0, 14: 0, 15: 3 },
    lead: { 0: 7, 4: 10, 8: 7, 12: 9 },
    synth: { waveform: "sawtooth", cutoff: 3400, attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.3 },
    bassSynth: { waveform: "sawtooth", cutoff: 1000, attack: 0.005, decay: 0.15, sustain: 0.6, release: 0.18 },
    volumes: { kick: 1, snare: 0.9, clap: 0.9, chat: 0.7, ohat: 0.55, tom: 0.8, bass: 0.9, lead: 0.65 },
  }),
  preset({
    name: "Lo-fi",
    bpm: 74, swing: 0.22, root: 5, scale: "major", // F major
    drums: {
      kick: [0, 10],
      snare: [4, 12],
      clap: [],
      chat: [0, 4, 8, 12],
      ohat: [],
      tom: [14],
    },
    bass: { 0: 0, 4: 2, 8: 4, 10: 0, 12: 3 },
    lead: { 2: 9, 6: 11, 9: 9, 13: 12 },
    synth: { waveform: "sine", cutoff: 1800, attack: 0.02, decay: 0.35, sustain: 0.5, release: 0.5 },
    bassSynth: { waveform: "triangle", cutoff: 650, attack: 0.015, decay: 0.3, sustain: 0.65, release: 0.3 },
    volumes: { kick: 0.95, snare: 0.85, clap: 0.8, chat: 0.55, ohat: 0.5, tom: 0.7, bass: 0.9, lead: 0.75 },
  }),
  preset({
    name: "Synthwave",
    bpm: 104, swing: 0, root: 9, scale: "minor", // A minor, driving 8ths
    drums: {
      kick: [0, 4, 8, 12],
      snare: [4, 12],
      clap: [4, 12],
      chat: [0, 2, 4, 6, 8, 10, 12, 14],
      ohat: [],
      tom: [12, 14, 15],
    },
    bass: { 0: 0, 2: 0, 4: 0, 6: 0, 8: 0, 10: 0, 12: 0, 14: 0 },
    lead: { 0: 7, 4: 9, 8: 10, 12: 12 },
    synth: { waveform: "sawtooth", cutoff: 4200, attack: 0.01, decay: 0.22, sustain: 0.55, release: 0.3 },
    bassSynth: { waveform: "square", cutoff: 1200, attack: 0.005, decay: 0.12, sustain: 0.7, release: 0.15 },
    volumes: { kick: 1, snare: 0.9, clap: 0.75, chat: 0.6, ohat: 0.5, tom: 0.8, bass: 0.85, lead: 0.7 },
  }),
  preset({
    name: "Trap",
    bpm: 142, swing: 0.08, root: 3, scale: "minor", // Eb minor, half-time feel
    drums: {
      kick: [0, 10],
      snare: [8],
      clap: [8],
      chat: [0, 2, 3, 6, 8, 11, 12, 14, 15],
      ohat: [6],
      tom: [],
    },
    bass: { 0: 0, 10: 0, 11: 0 },
    lead: { 3: 14, 7: 12, 13: 11 },
    synth: { waveform: "sine", cutoff: 2800, attack: 0.01, decay: 0.28, sustain: 0.4, release: 0.45 },
    bassSynth: { waveform: "sine", cutoff: 500, attack: 0.008, decay: 0.4, sustain: 0.6, release: 0.3 },
    volumes: { kick: 1, snare: 0.9, clap: 0.7, chat: 0.75, ohat: 0.6, tom: 0.8, bass: 1, lead: 0.8 },
  }),
];

export function getPreset(name) {
  return PRESETS.find((p) => p.name === name) || null;
}

// ---------------------------------------------------------------------------
// Serialization: "v1." + base64url(utf8(JSON compact array)).
// Compact array layout (v1):
// [version, bpm, swingPct, root, scaleIdx, name,
//  drumBits(kick,snare,clap,chat,ohat,tom) as 16-bit ints,
//  bassDeg+1[16], leadDeg+1[16],
//  volumesPct[8], flags[8] (1=muted,2=solo), masterPct,
//  synth[wIdx,cutoff,aMs,dMs,sPct,rMs], bassSynth[same]]
// ---------------------------------------------------------------------------

function bytesToBase64Url(bytes) {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64");
  return b64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlToBytes(str) {
  let b64 = String(str).replaceAll("-", "+").replaceAll("_", "/");
  while (b64.length % 4) b64 += "=";
  if (typeof atob === "function") {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  return new Uint8Array(Buffer.from(b64, "base64"));
}

function synthToCompact(s) {
  return [
    Math.max(0, WAVEFORMS.indexOf(s.waveform)),
    Math.round(s.cutoff),
    Math.round(s.attack * 1000),
    Math.round(s.decay * 1000),
    Math.round(s.sustain * 100),
    Math.round(s.release * 1000),
  ];
}
function synthFromCompact(arr, fallback) {
  if (!Array.isArray(arr) || arr.length < 6) return { ...fallback };
  return normalizeSynth(
    {
      waveform: WAVEFORMS[clamp(Math.round(arr[0]), 0, WAVEFORMS.length - 1)] || fallback.waveform,
      cutoff: arr[1],
      attack: Number(arr[2]) / 1000,
      decay: Number(arr[3]) / 1000,
      sustain: Number(arr[4]) / 100,
      release: Number(arr[5]) / 1000,
    },
    fallback,
  );
}

export function serializePattern(pattern) {
  const p = normalizePattern(pattern);
  const drumBits = DRUM_IDS.map((id) => {
    let bits = 0;
    p.tracks[id].cells.forEach((on, i) => { if (on) bits |= 1 << i; });
    return bits;
  });
  const melodic = (id) => p.tracks[id].cells.map((d) => d + 1); // -1 -> 0
  const compact = [
    VERSION,
    p.bpm,
    Math.round(p.swing * 100),
    p.root,
    SCALE_NAMES.indexOf(p.scale),
    p.name || "Untitled",
    drumBits,
    melodic("bass"),
    melodic("lead"),
    TRACK_IDS.map((id) => Math.round(p.tracks[id].volume * 100)),
    TRACK_IDS.map((id) => (p.tracks[id].muted ? 1 : 0) + (p.tracks[id].solo ? 2 : 0)),
    Math.round(p.masterVolume * 100),
    synthToCompact(p.synth),
    synthToCompact(p.bassSynth),
  ];
  const bytes = new TextEncoder().encode(JSON.stringify(compact));
  return `v${VERSION}.${bytesToBase64Url(bytes)}`;
}

/**
 * Parse a serialized pattern. Returns null on any malformed input
 * (wrong type, unknown version, bad base64, bad JSON, wrong shape)
 * so callers can safely fall back to a preset. Never throws.
 */
export function deserializePattern(str) {
  try {
    if (typeof str !== "string" || !str) return null;
    const m = str.trim().match(/^v(\d+)\.(.+)$/);
    if (!m) return null;
    if (Number(m[1]) !== VERSION) return null;
    const payload = m[2].trim();
    if (!/^[A-Za-z0-9\-_]+={0,2}$/.test(payload)) return null;
    const text = new TextDecoder().decode(base64UrlToBytes(payload));
    const compact = JSON.parse(text);
    if (!Array.isArray(compact) || compact.length < 14) return null;
    if (compact[0] !== VERSION) return null;
    const drumBits = compact[6];
    const bassArr = compact[7];
    const leadArr = compact[8];
    if (!Array.isArray(drumBits) || drumBits.length !== 6) return null;
    if (!Array.isArray(bassArr) || bassArr.length !== STEPS) return null;
    if (!Array.isArray(leadArr) || leadArr.length !== STEPS) return null;

    const p = createEmptyPattern();
    p.bpm = clamp(Math.round(compact[1]), BPM_MIN, BPM_MAX);
    p.swing = clamp(Number(compact[2]) / 100 || 0, 0, SWING_MAX);
    p.root = ((Math.round(Number(compact[3]) || 0) % 12) + 12) % 12;
    const scaleIdx = clamp(Math.round(Number(compact[4]) || 0), 0, SCALE_NAMES.length - 1);
    p.scale = SCALE_NAMES[scaleIdx];
    p.name = typeof compact[5] === "string" ? compact[5].slice(0, 40) : "Untitled";

    DRUM_IDS.forEach((id, ti) => {
      const bits = Number(drumBits[ti]) | 0;
      p.tracks[id].cells = Array.from({ length: STEPS }, (_, i) => Boolean(bits & (1 << i)));
    });
    const toDegrees = (arr) => arr.map((v) => clamp(Math.round(Number(v) || 0) - 1, -1, MAX_DEGREE));
    p.tracks.bass.cells = toDegrees(bassArr);
    p.tracks.lead.cells = toDegrees(leadArr);

    const vols = Array.isArray(compact[9]) ? compact[9] : [];
    const flags = Array.isArray(compact[10]) ? compact[10] : [];
    TRACK_IDS.forEach((id, i) => {
      if (vols[i] !== undefined) p.tracks[id].volume = clamp(Number(vols[i]) / 100, 0, 1);
      const f = Number(flags[i]) | 0;
      p.tracks[id].muted = Boolean(f & 1);
      p.tracks[id].solo = Boolean(f & 2);
    });
    if (compact[11] !== undefined) p.masterVolume = clamp(Number(compact[11]) / 100, 0, 1);
    p.synth = synthFromCompact(compact[12], p.synth);
    p.bassSynth = synthFromCompact(compact[13], p.bassSynth);
    return normalizePattern(p);
  } catch {
    return null;
  }
}

/** Extract a pattern string from a location.hash value like "#p=v1...." or "#v1....". */
export function patternFromHash(hash) {
  if (typeof hash !== "string" || !hash) return null;
  const h = hash.replace(/^#/, "");
  let candidate = null;
  const kv = h.match(/(?:^|&)p=([^&]+)/);
  if (kv) candidate = kv[1];
  else if (/^v\d+\./.test(h)) candidate = h.split("&")[0];
  if (!candidate) return null;
  try { candidate = decodeURIComponent(candidate); } catch { /* keep raw */ }
  return deserializePattern(candidate);
}

export function patternToHash(pattern) {
  return `#p=${serializePattern(pattern)}`;
}
