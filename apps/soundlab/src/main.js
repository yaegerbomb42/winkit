// SoundLab UI wiring: transport/look-ahead scheduler, grid, live synth,
// WAV export, shareable hash, and optional WonderMP jam sync.
// AudioContext is created/resumed only after a user gesture.

import {
  BPM_MAX, BPM_MIN, DRUM_IDS, MELODIC_IDS, MAX_DEGREE, PRESETS, ROOT_LABELS,
  SCALE_NAMES, SCALES, STEPS, TRACK_DEFS, WAVEFORMS,
  clearPattern, clonePattern, degreeToNoteName, isDrumTrack, isMelodicTrack,
  isTrackAudible, normalizePattern, patternFromHash, patternToHash,
  randomizePattern, trackDegreeToMidi,
} from "./pattern.js";
import { encodeWAV } from "./wav.js";
import { SCHEDULER, shouldSchedule, stepDurationSeconds, stepInBar, swingDelaySeconds } from "./scheduler.js";
import { playDrum } from "./drums.js";
import { LiveSynth, triggerMelodic } from "./synth.js";

const $ = (id) => document.getElementById(id);
const TRACK_COLORS = {
  kick: "#ffb02e", snare: "#ff7a59", clap: "#ff6ec7",
  chat: "#4caf7d", ohat: "#2dd4bf", tom: "#fb923c",
  bass: "#b388ff", lead: "#38e1ff",
};

// --------------------------------------------------------------- state
let pattern = null;
let activePresetName = null;
const selectedPitch = { bass: 0, lead: 7 };
let editTrack = "bass";
let liveOctave = 4;

let actx = null;
let masterGain = null;
let liveGain = null;
let liveSynth = null;
const trackGains = new Map();
let hasGestured = false;
let pendingPlay = false;

let playing = false;
let schedTimer = null;
let drawRaf = null;
let nextAbsStep = 0;
let nextStepTime = 0;
let playStartCtxTime = 0;
const scheduledQueue = []; // {abs, step, time}
let currentShownStep = -1;

let mp = null;
let pillMounted = false;
let applyingRemote = false;
let settingsBroadcastTimer = null;
let hashTimer = null;

const cellEls = new Map(); // trackId -> [button x16]
const trackRowEls = new Map();
const volEls = new Map(); // trackId -> {slider, val, muteBtn, soloBtn}

function setStatus(msg, ok = false) {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("ok", ok);
}
function setJamStatus(msg) { $("jamStatus").textContent = msg; }

async function ensureAudio() {
  if (actx) {
    if (actx.state === "suspended") {
      try { await actx.resume(); } catch { /* needs a gesture; stay suspended */ }
    }
    return actx;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  actx = new AC();
  const comp = actx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 22;
  comp.ratio.value = 8;
  comp.attack.value = 0.003;
  comp.release.value = 0.18;
  comp.connect(actx.destination);

  masterGain = actx.createGain();
  masterGain.gain.value = pattern.masterVolume;
  masterGain.connect(comp);

  for (const def of TRACK_DEFS) {
    const g = actx.createGain();
    g.gain.value = pattern.tracks[def.id].volume;
    g.connect(masterGain);
    trackGains.set(def.id, g);
  }
  liveGain = actx.createGain();
  liveGain.gain.value = 0.9;
  liveGain.connect(masterGain);
  liveSynth = new LiveSynth(actx, liveGain);
  syncLiveSynthParams();
  if (actx.state === "suspended") {
    try { await actx.resume(); } catch { /* stay suspended until gesture */ }
  }
  return actx;
}

function markGestured() {
  hasGestured = true;
  if (pendingPlay && !playing) {
    pendingPlay = false;
    void startPlayback();
  }
}
window.addEventListener("pointerdown", markGestured, { passive: true });
window.addEventListener("keydown", markGestured);

// --------------------------------------------------------------- hash share
function updateHashNow() {
  try {
    const hash = patternToHash(pattern);
    const url = `${location.pathname}${location.search}${hash}`;
    history.replaceState(null, "", url);
  } catch { /* non-fatal */ }
}
function scheduleHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(updateHashNow, 250);
}
function touchPattern() {
  activePresetName = null;
  refreshPresetButtons();
  scheduleHash();
}

// --------------------------------------------------------------- grid UI
function buildGrid() {
  const grid = $("grid");
  const nums = $("beatNums");
  for (let i = 0; i < STEPS; i++) {
    const s = document.createElement("span");
    s.textContent = String(i + 1);
    nums.appendChild(s);
  }
  for (const def of TRACK_DEFS) {
    const row = document.createElement("div");
    row.className = "track";
    row.style.setProperty("--tc", TRACK_COLORS[def.id]);
    trackRowEls.set(def.id, row);

    const head = document.createElement("div");
    head.className = "track-head";

    const top = document.createElement("div");
    top.className = "track-top";

    const preview = document.createElement("button");
    preview.type = "button";
    preview.className = "preview-btn";
    preview.textContent = "▶";
    preview.setAttribute("aria-label", `Preview ${def.label}`);
    preview.addEventListener("click", () => void previewTrack(def.id));

    const name = document.createElement("span");
    name.className = "track-name";
    name.textContent = def.label;

    const muteBtn = document.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = "ms-btn";
    muteBtn.textContent = "M";
    muteBtn.setAttribute("aria-label", `Mute ${def.label}`);
    muteBtn.addEventListener("click", () => {
      pattern.tracks[def.id].muted = !pattern.tracks[def.id].muted;
      refreshTrackRow(def.id);
      touchPattern();
      broadcastTrack(def.id);
    });

    const soloBtn = document.createElement("button");
    soloBtn.type = "button";
    soloBtn.className = "ms-btn";
    soloBtn.textContent = "S";
    soloBtn.setAttribute("aria-label", `Solo ${def.label}`);
    soloBtn.addEventListener("click", () => {
      pattern.tracks[def.id].solo = !pattern.tracks[def.id].solo;
      refreshTrackRow(def.id);
      touchPattern();
      broadcastTrack(def.id);
    });

    top.append(preview, name, muteBtn, soloBtn);

    const vol = document.createElement("div");
    vol.className = "vol";
    const volSlider = document.createElement("input");
    volSlider.type = "range";
    volSlider.min = "0"; volSlider.max = "100"; volSlider.step = "1";
    volSlider.setAttribute("aria-label", `${def.label} volume`);
    const volVal = document.createElement("span");
    volVal.className = "vol-val";
    volSlider.addEventListener("input", () => {
      const v = Number(volSlider.value) / 100;
      pattern.tracks[def.id].volume = v;
      volVal.textContent = `${volSlider.value}%`;
      const g = trackGains.get(def.id);
      if (g && actx) g.gain.setTargetAtTime(v, actx.currentTime, 0.02);
      touchPattern();
      broadcastTrack(def.id);
    });
    vol.append(volSlider, volVal);
    volEls.set(def.id, { slider: volSlider, val: volVal, muteBtn, soloBtn });
    head.append(top, vol);

    const stepsEl = document.createElement("div");
    stepsEl.className = "steps";
    stepsEl.setAttribute("role", "group");
    stepsEl.setAttribute("aria-label", `${def.label} steps`);
    const cells = [];
    for (let i = 0; i < STEPS; i++) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "cell" + (i % 4 === 0 ? " beat" : "") + (isMelodicTrack(def.id) ? " melodic" : "");
      cell.dataset.track = def.id;
      cell.dataset.step = String(i);
      cell.addEventListener("click", () => onCellClick(def.id, i));
      cell.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        setCell(def.id, i, isDrumTrack(def.id) ? false : -1, true);
      });
      if (isMelodicTrack(def.id)) {
        cell.addEventListener("wheel", (e) => {
          e.preventDefault();
          const cur = pattern.tracks[def.id].cells[i];
          const dir = e.deltaY < 0 ? 1 : -1;
          const next = Math.min(MAX_DEGREE, Math.max(-1, cur + dir));
          if (next !== cur) {
            setCell(def.id, i, next, true);
            if (next >= 0) void previewMelodic(def.id, next);
          }
        }, { passive: false });
      }
      cells.push(cell);
      stepsEl.appendChild(cell);
    }
    cellEls.set(def.id, cells);
    row.append(head, stepsEl);
    grid.appendChild(row);
  }
}

function refreshCell(trackId, step) {
  const el = cellEls.get(trackId)?.[step];
  if (!el) return;
  const def = TRACK_DEFS.find((t) => t.id === trackId);
  const cell = pattern.tracks[trackId].cells[step];
  const on = isDrumTrack(trackId) ? Boolean(cell) : cell >= 0;
  el.classList.toggle("on", on);
  el.setAttribute("aria-pressed", String(on));
  if (isDrumTrack(trackId)) {
    el.textContent = "●";
    el.setAttribute("aria-label", `${def.label} step ${step + 1}, ${on ? "on" : "off"}`);
  } else {
    el.textContent = on ? degreeToNoteName(cell, pattern.root, pattern.scale, trackId) : "";
    el.setAttribute("aria-label", `${def.label} step ${step + 1}, ${on ? degreeToNoteName(cell, pattern.root, pattern.scale, trackId) : "off"}`);
  }
}

function refreshTrackRow(trackId) {
  const t = pattern.tracks[trackId];
  const row = trackRowEls.get(trackId);
  const els = volEls.get(trackId);
  if (row) row.classList.toggle("is-muted", t.muted || (TRACK_DEFS.some((d) => pattern.tracks[d.id].solo) && !t.solo));
  if (els) {
    els.muteBtn.classList.toggle("m-on", t.muted);
    els.muteBtn.setAttribute("aria-pressed", String(t.muted));
    els.soloBtn.classList.toggle("s-on", t.solo);
    els.soloBtn.setAttribute("aria-pressed", String(t.solo));
    els.slider.value = String(Math.round(t.volume * 100));
    els.val.textContent = `${Math.round(t.volume * 100)}%`;
  }
}

function refreshAll() {
  for (const def of TRACK_DEFS) {
    refreshTrackRow(def.id);
    for (let i = 0; i < STEPS; i++) refreshCell(def.id, i);
  }
  renderPitchButtons();
}

function setCell(trackId, step, value, preview = false) {
  pattern.tracks[trackId].cells[step] = value;
  refreshCell(trackId, step);
  touchPattern();
  broadcastCell(trackId, step, value);
  if (preview) {
    if (isDrumTrack(trackId)) { if (value) void previewDrum(trackId); }
    else if (value >= 0) void previewMelodic(trackId, value);
  }
}

function onCellClick(trackId, step) {
  if (isDrumTrack(trackId)) {
    const next = !pattern.tracks[trackId].cells[step];
    setCell(trackId, step, next, next);
  } else {
    const cur = pattern.tracks[trackId].cells[step];
    const pitch = selectedPitch[trackId];
    const next = cur === pitch ? -1 : pitch;
    setCell(trackId, step, next, next >= 0);
  }
}

async function previewDrum(trackId) {
  const ctx = await ensureAudio();
  if (!ctx) return;
  playDrum(ctx, trackGains.get(trackId), trackId, ctx.currentTime + 0.01, 0.95);
}
async function previewMelodic(trackId, degree) {
  const ctx = await ensureAudio();
  if (!ctx) return;
  const midi = trackDegreeToMidi(trackId, degree, pattern.root, pattern.scale);
  const settings = trackId === "bass" ? pattern.bassSynth : pattern.synth;
  triggerMelodic(ctx, trackGains.get(trackId), {
    midi, time: ctx.currentTime + 0.01, duration: 0.32,
    waveform: settings.waveform, cutoff: settings.cutoff, adsr: settings, velocity: 0.9,
  });
}
async function previewTrack(trackId) {
  if (isDrumTrack(trackId)) void previewDrum(trackId);
  else void previewMelodic(trackId, selectedPitch[trackId]);
}

// --------------------------------------------------------------- pitch editor
function renderPitchButtons() {
  const row = $("pitchRow");
  row.innerHTML = "";
  row.style.setProperty("--tc", TRACK_COLORS[editTrack]);
  for (let d = 0; d <= MAX_DEGREE; d++) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "pitch-btn";
    b.textContent = degreeToNoteName(d, pattern.root, pattern.scale, editTrack);
    b.setAttribute("aria-label", `Pitch ${b.textContent}`);
    const sel = selectedPitch[editTrack] === d;
    b.classList.toggle("sel", sel);
    b.setAttribute("aria-pressed", String(sel));
    b.addEventListener("click", () => {
      selectedPitch[editTrack] = d;
      renderPitchButtons();
      void previewMelodic(editTrack, d);
    });
    row.appendChild(b);
  }
  $("editBassBtn").setAttribute("aria-pressed", String(editTrack === "bass"));
  $("editLeadBtn").setAttribute("aria-pressed", String(editTrack === "lead"));
}

// --------------------------------------------------------------- controls sync
function syncControlsFromPattern() {
  $("bpm").value = String(pattern.bpm);
  $("bpmNum").value = String(pattern.bpm);
  $("swing").value = String(Math.round(pattern.swing * 100));
  $("swingVal").textContent = `${Math.round(pattern.swing * 100)}%`;
  $("masterVol").value = String(Math.round(pattern.masterVolume * 100));
  $("masterVal").textContent = `${Math.round(pattern.masterVolume * 100)}%`;
  $("rootSel").value = String(pattern.root);
  $("scaleSel").value = pattern.scale;
  const s = pattern.synth;
  $("waveSel").value = WAVEFORMS.includes(s.waveform) ? s.waveform : "sawtooth";
  $("cutoff").value = String(Math.round(s.cutoff));
  $("cutoffVal").textContent = `${Math.round(s.cutoff)} Hz`;
  $("atk").value = String(Math.round(s.attack * 1000));
  $("atkVal").textContent = `${Math.round(s.attack * 1000)} ms`;
  $("dec").value = String(Math.round(s.decay * 100));
  $("decVal").textContent = `${s.decay.toFixed(2)} s`;
  $("sus").value = String(Math.round(s.sustain * 100));
  $("susVal").textContent = `${Math.round(s.sustain * 100)}%`;
  $("rel").value = String(Math.round(s.release * 100));
  $("relVal").textContent = `${s.release.toFixed(2)} s`;
  if (masterGain && actx) masterGain.gain.setTargetAtTime(pattern.masterVolume, actx.currentTime, 0.02);
  for (const id of trackGains.keys()) {
    const g = trackGains.get(id);
    if (g && actx) g.gain.setTargetAtTime(pattern.tracks[id].volume, actx.currentTime, 0.02);
  }
  syncLiveSynthParams();
  refreshPresetButtons();
}

function readSynthControls() {
  pattern.synth = {
    waveform: $("waveSel").value,
    cutoff: Number($("cutoff").value),
    attack: Number($("atk").value) / 1000,
    decay: Number($("dec").value) / 100,
    sustain: Number($("sus").value) / 100,
    release: Number($("rel").value) / 100,
  };
  $("cutoffVal").textContent = `${$("cutoff").value} Hz`;
  $("atkVal").textContent = `${$("atk").value} ms`;
  $("decVal").textContent = `${(Number($("dec").value) / 100).toFixed(2)} s`;
  $("susVal").textContent = `${$("sus").value}%`;
  $("relVal").textContent = `${(Number($("rel").value) / 100).toFixed(2)} s`;
  syncLiveSynthParams();
  scheduleHash();
  broadcastSettings();
}
function syncLiveSynthParams() {
  if (liveSynth) liveSynth.setParams({ ...pattern.synth });
}

function refreshPresetButtons() {
  for (const btn of document.querySelectorAll(".preset-btn")) {
    btn.classList.toggle("active", btn.dataset.preset === activePresetName);
  }
}

function loadPreset(name) {
  const p = PRESETS.find((x) => x.name === name);
  if (!p) return;
  pattern = clonePattern(p);
  activePresetName = name;
  syncControlsFromPattern();
  refreshAll();
  setStatus(`Preset “${name}” loaded — ${pattern.bpm} BPM, key of ${ROOT_LABELS[pattern.root]} ${SCALES[pattern.scale].label}.`, true);
  scheduleHash();
  broadcastSettings(true);
  if (mp?.online) mp.send("pattern", { pattern });
}

// --------------------------------------------------------------- scheduler
function scheduleStepAudio(absStep, time) {
  const step = stepInBar(absStep);
  const bpm = pattern.bpm;
  const stepDur = stepDurationSeconds(bpm);
  const velocity = step % 4 === 0 ? 1 : 0.88;
  for (const def of TRACK_DEFS) {
    if (!isTrackAudible(pattern, def.id)) continue;
    const cell = pattern.tracks[def.id].cells[step];
    const dest = trackGains.get(def.id);
    if (!dest) continue;
    if (isDrumTrack(def.id)) {
      if (cell) playDrum(actx, dest, def.id, time, velocity);
    } else if (cell >= 0) {
      const settings = def.id === "bass" ? pattern.bassSynth : pattern.synth;
      const midi = trackDegreeToMidi(def.id, cell, pattern.root, pattern.scale);
      triggerMelodic(actx, dest, {
        midi, time,
        duration: def.id === "bass" ? stepDur * 0.92 : stepDur * 1.7,
        waveform: settings.waveform, cutoff: settings.cutoff, adsr: settings, velocity,
      });
    }
  }
}

function schedulerTick() {
  if (!playing || !actx) return;
  while (shouldSchedule(nextStepTime, actx.currentTime, SCHEDULER.lookAheadSeconds)) {
    const t = nextStepTime + swingDelaySeconds(nextAbsStep, pattern.bpm, pattern.swing);
    scheduleStepAudio(nextAbsStep, t);
    scheduledQueue.push({ abs: nextAbsStep, step: stepInBar(nextAbsStep), time: t });
    nextStepTime += stepDurationSeconds(pattern.bpm);
    nextAbsStep += 1;
  }
}

function drawLoop() {
  if (!playing || !actx) return;
  const now = actx.currentTime;
  while (scheduledQueue.length && scheduledQueue[0].time <= now) {
    const item = scheduledQueue.shift();
    showStep(item.step, item.abs);
  }
  drawRaf = requestAnimationFrame(drawLoop);
}

function showStep(step, abs) {
  if (currentShownStep >= 0) {
    for (const id of cellEls.keys()) cellEls.get(id)[currentShownStep]?.classList.remove("is-now");
  }
  currentShownStep = step;
  for (const id of cellEls.keys()) cellEls.get(id)[step]?.classList.add("is-now");
  $("nowStep").textContent = String(step + 1);
  $("barCount").textContent = `Bar ${Math.floor(abs / 16) + 1}`;
}
function clearStepHighlight() {
  if (currentShownStep >= 0) {
    for (const id of cellEls.keys()) cellEls.get(id)[currentShownStep]?.classList.remove("is-now");
  }
  currentShownStep = -1;
  $("nowStep").textContent = "—";
  $("barCount").textContent = "Bar 1";
}

async function startPlayback() {
  if (playing) return;
  if (!hasGestured && !actx) { pendingPlay = true; return; }
  const ctx = await ensureAudio();
  if (!ctx) return;
  playing = true;
  nextAbsStep = 0;
  playStartCtxTime = ctx.currentTime + 0.07;
  nextStepTime = playStartCtxTime;
  scheduledQueue.length = 0;
  const btn = $("playBtn");
  btn.textContent = "■ STOP";
  btn.classList.add("playing");
  btn.setAttribute("aria-pressed", "true");
  schedTimer = setInterval(schedulerTick, SCHEDULER.tickMs);
  drawRaf = requestAnimationFrame(drawLoop);
  schedulerTick();
  broadcastSettings(true);
}

function stopPlayback() {
  if (!playing) return;
  playing = false;
  clearInterval(schedTimer);
  schedTimer = null;
  if (drawRaf) cancelAnimationFrame(drawRaf);
  drawRaf = null;
  scheduledQueue.length = 0;
  clearStepHighlight();
  const btn = $("playBtn");
  btn.textContent = "▶ PLAY";
  btn.classList.remove("playing");
  btn.setAttribute("aria-pressed", "false");
  broadcastSettings(true);
}

async function togglePlay() {
  hasGestured = true;
  pendingPlay = false;
  if (playing) stopPlayback();
  else await startPlayback();
}

// --------------------------------------------------------------- WAV export
async function exportWAV() {
  const btn = $("exportBtn");
  const status = $("exportStatus");
  const bars = Math.max(1, Math.min(8, Number($("barsSel").value) || 2));
  btn.disabled = true;
  status.textContent = "Rendering…";
  try {
    const bpm = pattern.bpm;
    const stepDur = stepDurationSeconds(bpm);
    const totalSteps = bars * STEPS;
    const tail = 0.35;
    const duration = totalSteps * stepDur + tail;
    const sampleRate = 44100;
    const offline = new OfflineAudioContext(2, Math.ceil(sampleRate * duration), sampleRate);
    const comp = offline.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 22; comp.ratio.value = 8;
    comp.attack.value = 0.003; comp.release.value = 0.18;
    comp.connect(offline.destination);
    const master = offline.createGain();
    master.gain.value = pattern.masterVolume;
    master.connect(comp);
    const gains = new Map();
    for (const def of TRACK_DEFS) {
      const g = offline.createGain();
      g.gain.value = isTrackAudible(pattern, def.id) ? pattern.tracks[def.id].volume : 0;
      g.connect(master);
      gains.set(def.id, g);
    }
    for (let abs = 0; abs < totalSteps; abs++) {
      const step = stepInBar(abs);
      const t = abs * stepDur + swingDelaySeconds(abs, bpm, pattern.swing);
      for (const def of TRACK_DEFS) {
        const cell = pattern.tracks[def.id].cells[step];
        const dest = gains.get(def.id);
        if (isDrumTrack(def.id)) {
          if (cell) playDrum(offline, dest, def.id, t, step % 4 === 0 ? 1 : 0.88);
        } else if (cell >= 0) {
          const settings = def.id === "bass" ? pattern.bassSynth : pattern.synth;
          triggerMelodic(offline, dest, {
            midi: trackDegreeToMidi(def.id, cell, pattern.root, pattern.scale),
            time: t,
            duration: def.id === "bass" ? stepDur * 0.92 : stepDur * 1.7,
            waveform: settings.waveform, cutoff: settings.cutoff, adsr: settings,
            velocity: step % 4 === 0 ? 1 : 0.88,
          });
        }
      }
    }
    const buffer = await offline.startRendering();
    const wav = encodeWAV({
      sampleRate: buffer.sampleRate,
      channelData: [buffer.getChannelData(0), buffer.getChannelData(1)],
    });
    const blob = new Blob([wav], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const fname = `soundlab-${bpm}bpm.wav`;
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    status.textContent = `Saved ${fname} (${bars} bar${bars === 1 ? "" : "s"}).`;
  } catch (err) {
    status.textContent = `Export failed: ${err && err.message ? err.message : err}`;
  } finally {
    btn.disabled = false;
  }
}

// --------------------------------------------------------------- piano + keyboard
const KEY_SEMITONES = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15 };
let baseOctaveMidi = () => (liveOctave + 1) * 12;
const pointerNotes = new Map(); // pointerId -> midi
const computerHeld = new Set();
const keyElsByMidi = new Map();

function midiName(midi) {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  return `${names[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function setKeyVisual(midi, on) {
  keyElsByMidi.get(midi)?.classList.toggle("active", on);
}

async function liveNoteOn(midi) {
  const ctx = await ensureAudio();
  if (!ctx || !liveSynth) return;
  syncLiveSynthParams();
  liveSynth.noteOn(midi, 0.92);
  setKeyVisual(midi, true);
}
function liveNoteOff(midi) {
  liveSynth?.noteOff(midi);
  setKeyVisual(midi, false);
}

function buildPiano() {
  liveSynth?.allNotesOff();
  pointerNotes.clear();
  computerHeld.clear();
  const piano = $("piano");
  piano.innerHTML = "";
  keyElsByMidi.clear();
  const start = baseOctaveMidi();
  const end = start + 24; // two octaves C..C
  let whiteCount = 0;
  const whites = [];
  for (let m = start; m <= end; m++) {
    const pc = ((m % 12) + 12) % 12;
    if (![1, 3, 6, 8, 10].includes(pc)) whites.push(m);
  }
  const whiteTotal = whites.length;
  let whiteIdx = -1;
  for (let m = start; m <= end; m++) {
    const pc = ((m % 12) + 12) % 12;
    const isBlack = [1, 3, 6, 8, 10].includes(pc);
    if (!isBlack) whiteIdx += 1;
    const key = document.createElement("button");
    key.type = "button";
    key.dataset.midi = String(m);
    key.className = "pkey" + (isBlack ? " black" : "");
    key.setAttribute("aria-label", `Piano key ${midiName(m)}`);
    if (isBlack) {
      const wPct = 100 / whiteTotal;
      key.style.width = `${wPct * 0.62}%`;
      key.style.left = `calc(${(whiteIdx * wPct) - (wPct * 0.31)}%)`;
    } else {
      key.textContent = midiName(m);
    }
    whiteCount += isBlack ? 0 : 1;
    key.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      hasGestured = true;
      pointerNotes.set(e.pointerId, m);
      void liveNoteOn(m);
    });
    key.addEventListener("pointerenter", (e) => {
      if (!pointerNotes.has(e.pointerId)) return;
      const prev = pointerNotes.get(e.pointerId);
      if (prev === m) return;
      liveNoteOff(prev);
      pointerNotes.set(e.pointerId, m);
      void liveNoteOn(m);
    });
    key.addEventListener("contextmenu", (e) => e.preventDefault());
    keyElsByMidi.set(m, key);
    piano.appendChild(key);
  }
  $("octaveLabel").textContent = `Octave ${liveOctave} (${midiName(start)}–${midiName(end)})`;
}

window.addEventListener("pointerup", (e) => {
  const m = pointerNotes.get(e.pointerId);
  if (m !== undefined) { pointerNotes.delete(e.pointerId); liveNoteOff(m); }
});
window.addEventListener("pointercancel", (e) => {
  const m = pointerNotes.get(e.pointerId);
  if (m !== undefined) { pointerNotes.delete(e.pointerId); liveNoteOff(m); }
});

function setOctave(delta) {
  liveOctave = Math.min(7, Math.max(1, liveOctave + delta));
  buildPiano();
}

function isTypingTarget(e) {
  const t = e.target;
  if (!t) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || t.isContentEditable;
}

window.addEventListener("keydown", (e) => {
  if (isTypingTarget(e)) return;
  if (e.code === "Space") {
    if (e.target && e.target.tagName === "BUTTON") return; // let focused button handle it
    e.preventDefault();
    if (!e.repeat) void togglePlay();
    return;
  }
  if (e.repeat) return;
  const key = (e.key || "").toLowerCase();
  if (key === "z") { setOctave(-1); return; }
  if (key === "x") { setOctave(1); return; }
  if (key in KEY_SEMITONES) {
    hasGestured = true;
    const midi = baseOctaveMidi() + KEY_SEMITONES[key];
    computerHeld.add(key);
    void liveNoteOn(midi);
  }
});
window.addEventListener("keyup", (e) => {
  if (isTypingTarget(e) && !computerHeld.size) return;
  const key = (e.key || "").toLowerCase();
  if (key in KEY_SEMITONES) {
    computerHeld.delete(key);
    liveNoteOff(baseOctaveMidi() + KEY_SEMITONES[key]);
  }
});
window.addEventListener("blur", () => {
  for (const k of [...computerHeld]) liveNoteOff(baseOctaveMidi() + KEY_SEMITONES[k]);
  computerHeld.clear();
  for (const m of [...pointerNotes.values()]) liveNoteOff(m);
  pointerNotes.clear();
});

// --------------------------------------------------------------- multiplayer
function transportPayload() {
  return {
    bpm: pattern.bpm, swing: pattern.swing, root: pattern.root, scale: pattern.scale,
    masterVolume: pattern.masterVolume, synth: { ...pattern.synth }, playing,
  };
}
function broadcastSettings(force = false) {
  if (!mp || !mp.online || applyingRemote) return;
  const send = () => {
    try {
      if (mp.isHost) mp.setState(transportPayload());
      else mp.send("settings", transportPayload());
    } catch { /* offline-safe */ }
  };
  if (force) { clearTimeout(settingsBroadcastTimer); send(); return; }
  clearTimeout(settingsBroadcastTimer);
  settingsBroadcastTimer = setTimeout(send, 180);
}
function broadcastCell(track, step, value) {
  if (!mp || !mp.online || applyingRemote) return;
  try { mp.send("cell", { track, step, value }); } catch { /* noop */ }
}
function broadcastTrack(trackId) {
  if (!mp || !mp.online || applyingRemote) return;
  const t = pattern.tracks[trackId];
  try { mp.send("track", { track: trackId, volume: t.volume, muted: t.muted, solo: t.solo }); } catch { /* noop */ }
}

function applyRemoteCell(data) {
  if (!data || typeof data !== "object") return;
  const { track, step, value } = data;
  if (!TRACK_DEFS.some((d) => d.id === track)) return;
  if (!Number.isInteger(step) || step < 0 || step >= STEPS) return;
  applyingRemote = true;
  try {
    if (isDrumTrack(track)) pattern.tracks[track].cells[step] = Boolean(value);
    else pattern.tracks[track].cells[step] = Math.min(MAX_DEGREE, Math.max(-1, Math.round(Number(value))));
    refreshCell(track, step);
  } finally { applyingRemote = false; }
  scheduleHash();
}
function applyRemoteTrack(data) {
  if (!data || typeof data !== "object") return;
  const t = pattern.tracks[data.track];
  if (!t) return;
  applyingRemote = true;
  try {
    if (data.volume !== undefined) t.volume = Math.min(1, Math.max(0, Number(data.volume)));
    if (data.muted !== undefined) t.muted = Boolean(data.muted);
    if (data.solo !== undefined) t.solo = Boolean(data.solo);
    refreshTrackRow(data.track);
  } finally { applyingRemote = false; }
  scheduleHash();
}

function applyRemoteTransport(state) {
  if (!state || typeof state !== "object") return;
  applyingRemote = true;
  try {
    if (state.bpm !== undefined) pattern.bpm = Math.min(BPM_MAX, Math.max(BPM_MIN, Math.round(Number(state.bpm)) || pattern.bpm));
    if (state.swing !== undefined) pattern.swing = Math.min(0.6, Math.max(0, Number(state.swing) || 0));
    if (state.root !== undefined) pattern.root = ((Math.round(Number(state.root)) || 0) % 12 + 12) % 12;
    if (state.scale !== undefined && SCALES[state.scale]) pattern.scale = state.scale;
    if (state.masterVolume !== undefined) pattern.masterVolume = Math.min(1, Math.max(0, Number(state.masterVolume)));
    if (state.synth && typeof state.synth === "object") pattern.synth = { ...pattern.synth, ...state.synth };
    syncControlsFromPattern();
    refreshAll();
  } finally { applyingRemote = false; }
  scheduleHash();
  if (typeof state.playing === "boolean") {
    if (state.playing && !playing) void startPlayback();
    else if (!state.playing && playing) stopPlayback();
  }
}

function handleMpMsg(msg) {
  if (!msg) return;
  const { event, data } = msg;
  if (event === "cell") applyRemoteCell(data);
  else if (event === "track") applyRemoteTrack(data);
  else if (event === "settings") applyRemoteTransport(data);
  else if (event === "pattern" && data && data.pattern) {
    applyingRemote = true;
    try {
      pattern = normalizePattern(data.pattern);
      syncControlsFromPattern();
      refreshAll();
    } finally { applyingRemote = false; }
    scheduleHash();
  }
}

async function joinJam(createNew) {
  if (mp && mp.online) {
    try { mp.leave(); } catch { /* noop */ }
    mp = null;
    $("jamBtn").textContent = "🎧 Jam online";
    setJamStatus("Left the jam room — back to solo.");
    return;
  }
  if (!window.WonderMP) {
    setJamStatus("Multiplayer unavailable: WonderMP failed to load. You can keep making music solo.");
    return;
  }
  const nameInput = $("mpName").value.trim().slice(0, 20) || "Player";
  try { localStorage.setItem("soundlab-name", nameInput); } catch { /* noop */ }
  setJamStatus(createNew ? "Creating a jam room…" : "Joining jam room…");
  $("jamBtn").disabled = true;
  try {
    const opts = {
      game: "soundlab",
      name: nameInput,
      maxPlayers: 4,
      onRoom(room) {
        const n = room && room.players ? room.players.filter((p) => p.connected !== false).length : 1;
        if (mp && mp.online) setJamStatus(`Room ${room.code || mp.code} · ${n} player${n === 1 ? "" : "s"} in the jam.`);
      },
      onMsg: handleMpMsg,
      onState(state) { applyRemoteTransport(state); },
      onStatus(s) {
        if (s && s.online) setJamStatus(`Online — room ${s.code}. Share the invite from the pill (bottom-right).`);
        else if (s && s.closed) setJamStatus("Room closed — solo mode.");
        else if (s && s.online === false) setJamStatus(`Solo (offline): ${s.reason || "VPS unreachable"}.`);
      },
    };
    mp = createNew ? await window.WonderMP.create(opts) : await window.WonderMP.join(opts);
    if (!pillMounted && window.WonderMP.mountPill) {
      try { window.WonderMP.mountPill(mp, { label: "SoundLab" }); pillMounted = true; } catch { /* pill is cosmetic */ }
    }
    $("jamBtn").textContent = mp.online ? "Leave jam" : "🎧 Jam online";
    if (mp.online) {
      setJamStatus(`Room ${mp.code} — invite link is in the pill. Edits sync live.`);
      if (mp.isHost) broadcastSettings(true);
    } else {
      setJamStatus("Solo (offline) — the VPS was unreachable, but the studio works fully offline.");
    }
  } catch (err) {
    setJamStatus(`Jam failed (${err && err.message ? err.message : err}) — continuing solo.`);
    mp = null;
  } finally {
    $("jamBtn").disabled = false;
  }
}

// --------------------------------------------------------------- init
function initControls() {
  const rootSel = $("rootSel");
  ROOT_LABELS.forEach((label, i) => {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = label;
    rootSel.appendChild(opt);
  });
  const scaleSel = $("scaleSel");
  for (const name of SCALE_NAMES) {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = SCALES[name].label;
    scaleSel.appendChild(opt);
  }
  const presetRow = $("presetRow");
  for (const p of PRESETS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "preset-btn";
    b.dataset.preset = p.name;
    b.textContent = p.name;
    b.addEventListener("click", () => loadPreset(p.name));
    presetRow.appendChild(b);
  }

  $("playBtn").addEventListener("click", () => void togglePlay());
  $("clearBtn").addEventListener("click", () => {
    pattern = clearPattern(pattern);
    refreshAll();
    touchPattern();
    setStatus("Pattern cleared (tempo, key and mixer kept).");
    if (mp?.online) mp.send("pattern", { pattern });
  });
  $("randomBtn").addEventListener("click", () => {
    pattern = randomizePattern(pattern);
    refreshAll();
    touchPattern();
    setStatus("Rolled a tasteful groove — kick/snare backbone kept, hats and melody shuffled.");
    if (mp?.online) mp.send("pattern", { pattern });
  });
  $("copyLinkBtn").addEventListener("click", async () => {
    updateHashNow();
    const url = location.href;
    try {
      await navigator.clipboard.writeText(url);
      setStatus("Link copied — anyone opening it hears this exact groove.", true);
    } catch {
      setStatus("Link is in the address bar — copy it from there.", true);
    }
  });
  $("exportBtn").addEventListener("click", () => void exportWAV());
  $("jamBtn").addEventListener("click", () => void joinJam(true));
  $("mpName").addEventListener("change", () => {
    try { localStorage.setItem("soundlab-name", $("mpName").value.trim().slice(0, 20)); } catch { /* noop */ }
  });

  $("bpm").addEventListener("input", () => {
    pattern.bpm = Math.min(BPM_MAX, Math.max(BPM_MIN, Number($("bpm").value) || 120));
    $("bpmNum").value = String(pattern.bpm);
    touchPattern();
    broadcastSettings();
  });
  $("bpmNum").addEventListener("change", () => {
    pattern.bpm = Math.min(BPM_MAX, Math.max(BPM_MIN, Number($("bpmNum").value) || 120));
    $("bpm").value = String(pattern.bpm);
    $("bpmNum").value = String(pattern.bpm);
    touchPattern();
    broadcastSettings();
  });
  $("swing").addEventListener("input", () => {
    pattern.swing = Number($("swing").value) / 100;
    $("swingVal").textContent = `${$("swing").value}%`;
    touchPattern();
    broadcastSettings();
  });
  $("masterVol").addEventListener("input", () => {
    pattern.masterVolume = Number($("masterVol").value) / 100;
    $("masterVal").textContent = `${$("masterVol").value}%`;
    if (masterGain && actx) masterGain.gain.setTargetAtTime(pattern.masterVolume, actx.currentTime, 0.02);
    touchPattern();
    broadcastSettings();
  });
  $("rootSel").addEventListener("change", () => {
    pattern.root = Number($("rootSel").value);
    refreshAll();
    touchPattern();
    broadcastSettings(true);
  });
  $("scaleSel").addEventListener("change", () => {
    pattern.scale = $("scaleSel").value;
    refreshAll();
    touchPattern();
    broadcastSettings(true);
  });
  for (const id of ["waveSel", "cutoff", "atk", "dec", "sus", "rel"]) {
    $(id).addEventListener("input", readSynthControls);
  }
  $("editBassBtn").addEventListener("click", () => { editTrack = "bass"; renderPitchButtons(); });
  $("editLeadBtn").addEventListener("click", () => { editTrack = "lead"; renderPitchButtons(); });
  $("octDown").addEventListener("click", () => setOctave(-1));
  $("octUp").addEventListener("click", () => setOctave(1));

  window.addEventListener("hashchange", () => {
    const fromHash = patternFromHash(location.hash);
    if (fromHash) {
      pattern = fromHash;
      activePresetName = null;
      syncControlsFromPattern();
      refreshAll();
      setStatus("Loaded pattern from link.", true);
    }
  });
}

function init() {
  const fromHash = patternFromHash(location.hash);
  if (fromHash) {
    pattern = fromHash;
    const match = PRESETS.find((p) => JSON.stringify(p) === JSON.stringify(pattern));
    activePresetName = match ? match.name : null;
    // Note: hash-loaded patterns rarely byte-match a preset; status explains anyway.
    if (!match) activePresetName = null;
  } else {
    pattern = clonePattern(PRESETS.find((p) => p.name === "House") || PRESETS[0]);
    activePresetName = "House";
  }
  try {
    const savedName = localStorage.getItem("soundlab-name");
    if (savedName) $("mpName").value = savedName.slice(0, 20);
  } catch { /* noop */ }

  initControls();
  buildGrid();
  syncControlsFromPattern();
  refreshAll();
  buildPiano();

  if (!fromHash) setStatus(`Preset “House” loaded — press Play (Space) or tap cells to build your groove.`, true);
  else setStatus("Loaded your shared groove from the link.", true);

  // Auto-join only when the URL explicitly carries ?room= (never on plain load).
  const roomCode = new URLSearchParams(location.search).get("room");
  if (roomCode) {
    void joinJam(false);
  }
}

init();
