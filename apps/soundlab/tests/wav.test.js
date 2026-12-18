import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { encodeWAV, floatToInt16, mixChannels } from "../src/wav.js";

function view(buf) { return new DataView(buf); }
function ascii(v, off, len) {
  let s = "";
  for (let i = 0; i < len; i++) s += String.fromCharCode(v.getUint8(off + i));
  return s;
}

describe("floatToInt16 clipping", () => {
  test("silence, unity and mid-scale values", () => {
    assert.equal(floatToInt16(0), 0);
    assert.equal(floatToInt16(1), 32767);
    assert.equal(floatToInt16(-1), -32768);
    assert.equal(floatToInt16(0.5), 16384); // round(0.5*32767)=16384 (banker's? JS rounds .5 up)
    assert.equal(floatToInt16(-0.5), -16384);
  });

  test("out-of-range samples hard-clip instead of wrapping", () => {
    assert.equal(floatToInt16(2), 32767);
    assert.equal(floatToInt16(100), 32767);
    assert.equal(floatToInt16(-2), -32768);
    assert.equal(floatToInt16(-100), -32768);
  });

  test("non-finite samples become silence", () => {
    assert.equal(floatToInt16(NaN), 0);
    assert.equal(floatToInt16(Infinity), 0);
    assert.equal(floatToInt16(undefined), 0);
  });
});

describe("encodeWAV header and layout", () => {
  test("mono 8000Hz: RIFF/WAVE/fmt/data fields are correct", () => {
    const buf = encodeWAV({ sampleRate: 8000, channelData: [Float32Array.from([0, 0.5, -0.5, 1])] });
    const v = view(buf);
    assert.equal(buf.byteLength, 44 + 4 * 2);
    assert.equal(ascii(v, 0, 4), "RIFF");
    assert.equal(v.getUint32(4, true), 36 + 8);
    assert.equal(ascii(v, 8, 4), "WAVE");
    assert.equal(ascii(v, 12, 4), "fmt ");
    assert.equal(v.getUint32(16, true), 16);
    assert.equal(v.getUint16(20, true), 1, "PCM format tag");
    assert.equal(v.getUint16(22, true), 1, "mono");
    assert.equal(v.getUint32(24, true), 8000, "sample rate");
    assert.equal(v.getUint32(28, true), 8000 * 2, "byte rate");
    assert.equal(v.getUint16(32, true), 2, "block align");
    assert.equal(v.getUint16(34, true), 16, "bits per sample");
    assert.equal(ascii(v, 36, 4), "data");
    assert.equal(v.getUint32(40, true), 8);
    // Samples, little-endian.
    assert.equal(v.getInt16(44, true), 0);
    assert.equal(v.getInt16(46, true), floatToInt16(0.5));
    assert.equal(v.getInt16(48, true), floatToInt16(-0.5));
    assert.equal(v.getInt16(50, true), 32767);
  });

  test("stereo: channels interleave L,R,L,R and header doubles rates", () => {
    const left = Float32Array.from([1, 0]);
    const right = Float32Array.from([0, -1]);
    const buf = encodeWAV({ sampleRate: 44100, channelData: [left, right] });
    const v = view(buf);
    assert.equal(buf.byteLength, 44 + 2 * 2 * 2);
    assert.equal(v.getUint16(22, true), 2);
    assert.equal(v.getUint32(28, true), 44100 * 4);
    assert.equal(v.getUint16(32, true), 4);
    assert.equal(v.getInt16(44, true), 32767); // L0
    assert.equal(v.getInt16(46, true), 0); // R0
    assert.equal(v.getInt16(48, true), 0); // L1
    assert.equal(v.getInt16(50, true), -32768); // R1
  });

  test("clipping is applied inside the encoded data", () => {
    const buf = encodeWAV({ sampleRate: 44100, channelData: [Float32Array.from([5, -5])] });
    const v = view(buf);
    assert.equal(v.getInt16(44, true), 32767);
    assert.equal(v.getInt16(46, true), -32768);
  });

  test("plain arrays are accepted as channels", () => {
    const buf = encodeWAV({ sampleRate: 22050, channelData: [[0.25]] });
    assert.equal(view(buf).getUint32(24, true), 22050);
    assert.equal(buf.byteLength, 46);
  });

  test("rejects empty channels and mismatched lengths", () => {
    assert.throws(() => encodeWAV({ sampleRate: 44100, channelData: [] }));
    assert.throws(() => encodeWAV({ sampleRate: 44100, channelData: [new Float32Array(3), new Float32Array(2)] }));
  });

  test("empty (zero-frame) signal still yields a valid 44-byte header", () => {
    const buf = encodeWAV({ sampleRate: 44100, channelData: [new Float32Array(0)] });
    assert.equal(buf.byteLength, 44);
    assert.equal(view(buf).getUint32(40, true), 0);
  });
});

describe("mixChannels", () => {
  test("sums pairs and soft-clips extreme peaks below/at 1", () => {
    const a = [Float32Array.from([0.8, 0.1]), Float32Array.from([0.2, 0])];
    const b = [Float32Array.from([0.8, 0.1]), Float32Array.from([0.2, 0])];
    const [l, r] = mixChannels([a, b], 2);
    assert.ok(l[0] <= 1 && l[0] > 0.99, `peak soft-clipped, got ${l[0]}`);
    assert.ok(Math.abs(l[1] - 0.2) < 1e-6);
    assert.ok(Math.abs(r[0] - 0.4) < 1e-6);
  });
});
