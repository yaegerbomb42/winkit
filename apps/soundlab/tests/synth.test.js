import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { midiToFreq } from "../src/synth.js";
import { createEmptyPattern, validatePattern } from "../src/pattern.js";
import { DRUM_PLAYERS, playDrum } from "../src/drums.js";

describe("synth pitch helpers", () => {
  test("midiToFreq matches equal temperament", () => {
    assert.ok(Math.abs(midiToFreq(69) - 440) < 1e-9);
    assert.ok(Math.abs(midiToFreq(60) - 261.6255653005986) < 1e-6);
    assert.ok(Math.abs(midiToFreq(72) - 523.2511306011972) < 1e-6);
  });

  test("each octave up doubles frequency", () => {
    for (let m = 36; m <= 84; m += 12) {
      assert.ok(Math.abs(midiToFreq(m + 12) - 2 * midiToFreq(m)) < 1e-6);
    }
  });
});

describe("drum player registry", () => {
  test("all six synthesized drums are registered", () => {
    for (const id of ["kick", "snare", "clap", "chat", "ohat", "tom"]) {
      assert.equal(typeof DRUM_PLAYERS[id], "function", id);
    }
  });

  test("playDrum with a missing/unknown track is a safe no-op", () => {
    assert.doesNotThrow(() => playDrum(null, null, "kick", 0, 1));
    assert.doesNotThrow(() => playDrum(null, null, "nope", 0, 1));
  });
});

describe("empty pattern sanity", () => {
  test("a fresh pattern validates and has 16 silent steps per track", () => {
    const p = createEmptyPattern();
    assert.ok(validatePattern(p));
    for (const id of Object.keys(p.tracks)) {
      assert.equal(p.tracks[id].cells.length, 16);
    }
  });
});
