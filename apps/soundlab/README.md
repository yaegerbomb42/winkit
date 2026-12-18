# SoundLab

A zero-dependency Web Audio step sequencer, drum machine, and live polyphonic
synth — a single static page (plus ES modules) that runs entirely in the
browser. No samples, no build step, no dependencies.

Open `index.html` from any static server (e.g. the repo root, served at
`/apps/soundlab/` on the Wonderments hub).

## Features

- **16-step grid, 8 synthesized tracks** — kick, snare, clap, closed hat, open
  hat, tom/percussion (all oscillators + filtered noise, no audio files), plus
  **bass** and **lead** melodic tracks with per-step pitch in a chosen
  scale/key (Minor, Major, Dorian, Mixolydian, Minor Pentatonic × 12 roots).
- **Transport** — Play/Stop (`Space`), 60–200 BPM, 0–60% swing, master volume,
  per-track volume/mute/solo, clear, and a tasteful randomize that always
  keeps a kick/snare backbone.
- **Accurate scheduling** — a 25 ms look-ahead scheduler (120 ms horizon)
  schedules against `AudioContext.currentTime`; the playing column is lit via
  `requestAnimationFrame`. Swing delays odd 16th steps only.
- **5 presets** — Boom Bap, House, Lo-fi, Synthwave, Trap. Melodic parts are
  stored as scale degrees, so changing key/scale transposes them musically.
- **Live synth** — polyphonic keyboard (`A W S E D F T G Y H U J K` piano
  layout, `Z`/`X` octave) and a touchable on-screen piano (multi-touch), with
  waveform, filter cutoff, and ADSR controls.
- **WAV export** — renders 1/2/4/8 bars through an `OfflineAudioContext` and
  downloads a 16-bit PCM WAV (`soundlab-<bpm>bpm.wav`) encoded by the in-repo
  encoder in `src/wav.js`.
- **Shareable URL** — the whole pattern (tempo, swing, key, mixer, synth
  settings) is compactly serialized (`v1.` + base64url) into `location.hash`;
  “Copy link” shares the exact groove.
- **Optional jam** — “Jam online” opens a WonderMP room (`../../assets/wonder-mp.js`):
  cell edits sync via `mp.send("cell", …)`, the host's tempo/transport via
  `mp.setState(…)`, with the standard status pill. Works fully solo offline.

The `AudioContext` is created/resumed only on the first user gesture.

## Layout

| File | What |
|---|---|
| `index.html` | The page (UI + styles) with the canonical `YAEGER_API_BRIDGE` in `<head>` |
| `src/pattern.js` | Pure pattern model: tracks, scales, presets, (de)serialization, randomize |
| `src/scheduler.js` | Pure step-timing math (step times + swing) |
| `src/drums.js` | Synthesized drum voices (oscillators + noise buffer) |
| `src/synth.js` | Melodic voices + the live polyphonic keyboard synth |
| `src/wav.js` | 16-bit PCM WAV encoder + channel mixing |
| `src/main.js` | DOM wiring: grid, transport, piano, export, hash, WonderMP |

## Tests

```bash
cd apps/soundlab
npm test   # node --test tests/*.test.js
```

Covers serialization round-trips and version/malformed-input handling, preset
validity, deterministic tasteful randomize, WAV header/byte layout and sample
clipping, and scheduler step timing/swing math.
