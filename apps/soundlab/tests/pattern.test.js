import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_DEGREE, PRESETS, SCALE_NAMES, STEPS, TRACK_IDS,
  createEmptyPattern, deserializePattern, normalizePattern, patternFromHash,
  patternToHash, randomizePattern, serializePattern, validatePattern,
  degreeToMidi, midiToFreq, scaleDegreeToSemitone, clearPattern, isTrackAudible,
} from "../src/pattern.js";

describe("serialization round-trip", () => {
  test("every preset survives serialize->deserialize", () => {
    for (const p of PRESETS) {
      const s = serializePattern(p);
      assert.ok(s.startsWith("v1."), `expected version prefix: ${s.slice(0, 20)}`);
      assert.ok(!/[+/=]/.test(s.slice(3)), "payload must be base64url (no +, /, =)");
      const back = deserializePattern(s);
      assert.ok(back, `deserialize returned null for ${p.name}`);
      assert.equal(back.bpm, p.bpm);
      assert.ok(Math.abs(back.swing - p.swing) < 0.011, `swing ${back.swing} vs ${p.swing}`);
      assert.equal(back.root, p.root);
      assert.equal(back.scale, p.scale);
      assert.equal(back.name, p.name);
      for (const id of TRACK_IDS) {
        assert.deepEqual(back.tracks[id].cells, p.tracks[id].cells, `${id} cells (${p.name})`);
        assert.ok(Math.abs(back.tracks[id].volume - p.tracks[id].volume) < 0.011);
      }
      assert.equal(back.synth.waveform, p.synth.waveform);
      assert.ok(Math.abs(back.synth.cutoff - p.synth.cutoff) < 1);
      assert.ok(Math.abs(back.synth.attack - p.synth.attack) < 0.002);
    }
  });

  test("empty pattern round-trips", () => {
    const p = createEmptyPattern({ bpm: 99, swing: 0.33, root: 9, scale: "dorian" });
    const back = deserializePattern(serializePattern(p));
    assert.equal(back.bpm, 99);
    assert.equal(back.root, 9);
    assert.equal(back.scale, "dorian");
  });

  test("hash helpers round-trip", () => {
    const p = PRESETS[0];
    const h = patternToHash(p);
    assert.ok(h.startsWith("#p=v1."));
    const back = patternFromHash(h);
    assert.ok(back);
    assert.equal(back.name, p.name);
    assert.equal(patternFromHash(""), null);
    assert.equal(patternFromHash("#foo"), null);
    assert.equal(patternFromHash("#p=garbage"), null);
  });

  test("mute/solo/master flags survive", () => {
    const p = normalizePattern({ ...PRESETS[0], masterVolume: 0.4 });
    p.tracks.kick.muted = true;
    p.tracks.lead.solo = true;
    const back = deserializePattern(serializePattern(p));
    assert.equal(back.masterVolume, 0.4);
    assert.equal(back.tracks.kick.muted, true);
    assert.equal(back.tracks.lead.solo, true);
    assert.equal(isTrackAudible(back, "kick"), false);
    assert.equal(isTrackAudible(back, "lead"), true);
    assert.equal(isTrackAudible(back, "snare"), false); // non-solo tracks silenced when a solo exists
  });
});

describe("version + malformed input", () => {
  test("unknown versions are rejected, never thrown", () => {
    const good = serializePattern(PRESETS[0]);
    assert.equal(deserializePattern(good.replace(/^v1\./, "v2.")), null);
    assert.equal(deserializePattern(good.replace(/^v1\./, "v99.")), null);
    assert.equal(deserializePattern("v0." + good.slice(3)), null);
  });

  test("malformed inputs return null", () => {
    for (const bad of [null, undefined, "", "   ", 42, {}, [], "hello", "v1.", "v1.!!!not-base64!!!", "v1.aGVsbG8"]) {
      assert.equal(deserializePattern(bad), null, `input: ${String(bad)}`);
    }
  });

  test("truncated / tampered payload is rejected", () => {
    const good = serializePattern(PRESETS[1]);
    const truncated = good.slice(0, Math.floor(good.length / 2));
    assert.equal(deserializePattern(truncated), null);
    // Flip characters in the middle: JSON will almost certainly not parse/validate.
    const tampered = good.slice(0, 10) + "AAAA" + good.slice(14);
    const out = deserializePattern(tampered);
    // Either rejected outright or (astronomically unlikely) still a valid
    // clamped pattern — but it must never throw and never equals the original.
    if (out) assert.notDeepEqual(out.tracks.kick.cells, PRESETS[1].tracks.kick.cells);
  });

  test("normalize clamps out-of-range values", () => {
    const p = normalizePattern({ bpm: 9999, swing: 9, root: 25, scale: "nope", tracks: { kick: { volume: 7 } } });
    assert.equal(p.bpm, 200);
    assert.equal(p.swing, 0.6);
    assert.equal(p.root, 1);
    assert.equal(p.scale, "minor");
    assert.equal(p.tracks.kick.volume, 1);
    const p2 = normalizePattern({ bpm: 1, swing: -3, root: -1 });
    assert.equal(p2.bpm, 60);
    assert.equal(p2.swing, 0);
    assert.equal(p2.root, 11);
  });
});

describe("presets validity", () => {
  test("at least four presets, all valid and distinct", () => {
    assert.ok(PRESETS.length >= 4);
    const names = new Set(PRESETS.map((p) => p.name));
    assert.equal(names.size, PRESETS.length);
    for (const p of PRESETS) {
      assert.ok(validatePattern(p), `preset ${p.name} must validate`);
      assert.ok(p.bpm >= 60 && p.bpm <= 200);
      for (const id of TRACK_IDS) assert.equal(p.tracks[id].cells.length, STEPS);
    }
  });

  test("named presets exist", () => {
    const names = PRESETS.map((p) => p.name);
    for (const expected of ["Boom Bap", "House", "Lo-fi", "Synthwave", "Trap"]) {
      assert.ok(names.includes(expected), `missing preset ${expected}`);
    }
  });

  test("every preset has kick+snare/clap backbone and some melodic content", () => {
    for (const p of PRESETS) {
      const kickCount = p.tracks.kick.cells.filter(Boolean).length;
      assert.ok(kickCount >= 1, `${p.name} needs kick`);
      const snareLike = p.tracks.snare.cells.filter(Boolean).length + p.tracks.clap.cells.filter(Boolean).length;
      assert.ok(snareLike >= 1, `${p.name} needs snare or clap`);
      const melodic = [...p.tracks.bass.cells, ...p.tracks.lead.cells].filter((d) => d >= 0).length;
      assert.ok(melodic >= 2, `${p.name} needs melodic steps`);
    }
  });

  test("melodic degrees stay in range in all presets", () => {
    for (const p of PRESETS) {
      for (const id of ["bass", "lead"]) {
        for (const d of p.tracks[id].cells) assert.ok(d >= -1 && d <= MAX_DEGREE);
      }
    }
  });
});

describe("randomize + clear", () => {
  // Deterministic rng (mulberry32) so the test is stable.
  function seeded(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  test("randomize is deterministic with a seeded rng and keeps backbone", () => {
    const base = PRESETS[0];
    const a = randomizePattern(base, seeded(42));
    const b = randomizePattern(base, seeded(42));
    assert.deepEqual(a.tracks, b.tracks);
    assert.ok(validatePattern(a));
    assert.equal(a.tracks.kick.cells[0], true, "kick on step 1");
    assert.equal(a.tracks.snare.cells[4], true);
    assert.equal(a.tracks.snare.cells[12], true);
    assert.ok(a.tracks.bass.cells[0] >= 0, "bass starts on tonic area");
    // Different seed -> (very likely) different hat pattern.
    const c = randomizePattern(base, seeded(7));
    assert.notDeepEqual(c.tracks.chat.cells, a.tracks.chat.cells);
  });

  test("randomize does not mutate the input", () => {
    const base = clonePresetSnapshot();
    const before = JSON.stringify(base);
    randomizePattern(base, seeded(1));
    assert.equal(JSON.stringify(base), before);
  });

  function clonePresetSnapshot() {
    return normalizePattern(JSON.parse(JSON.stringify(PRESETS[2])));
  }

  test("clear empties cells but keeps transport settings", () => {
    const p = clearPattern(PRESETS[3]);
    assert.equal(p.bpm, PRESETS[3].bpm);
    for (const id of TRACK_IDS) {
      const empty = id === "bass" || id === "lead"
        ? p.tracks[id].cells.every((c) => c === -1)
        : p.tracks[id].cells.every((c) => c === false);
      assert.ok(empty, `${id} cleared`);
    }
    assert.ok(validatePattern(p));
  });
});

describe("music helpers", () => {
  test("midiToFreq: A4 = 440, octaves double", () => {
    assert.ok(Math.abs(midiToFreq(69) - 440) < 1e-9);
    assert.ok(Math.abs(midiToFreq(81) - 880) < 1e-9);
    assert.ok(Math.abs(midiToFreq(57) - 220) < 1e-9);
  });

  test("scale degrees map to expected semitones", () => {
    assert.equal(scaleDegreeToSemitone(0, "minor"), 0);
    assert.equal(scaleDegreeToSemitone(1, "minor"), 2);
    assert.equal(scaleDegreeToSemitone(2, "minor"), 3);
    assert.equal(scaleDegreeToSemitone(7, "minor"), 12);
    assert.equal(scaleDegreeToSemitone(4, "major"), 7);
    assert.equal(scaleDegreeToSemitone(5, "minor-pent"), 12);
    for (const s of SCALE_NAMES) assert.ok(Number.isFinite(scaleDegreeToSemitone(3, s)));
  });

  test("degreeToMidi transposes with root", () => {
    assert.equal(degreeToMidi(0, 0, "minor", 60), 60);
    assert.equal(degreeToMidi(0, 2, "minor", 60), 62); // D
    assert.equal(degreeToMidi(7, 0, "minor", 60), 72); // octave up
  });
});
