import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FRAME_DT, createRecorder, recordFrame, encodeGhost, decodeGhost,
  sampleGhost, ghostDuration, bytesToBase64Url, base64UrlToBytes,
} from '../src/ghost.js';
import {
  encodePose, decodePose, encodeFinish, decodeFinish,
  computeStandings, colorForId, cleanPlayerName, formatMs, PLAYER_COLORS,
} from '../src/net.js';

test('base64url helpers round-trip arbitrary bytes', () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255, 42, 7]);
  const encoded = bytesToBase64Url(bytes);
  assert.ok(!/[+/=]/.test(encoded), 'url-safe alphabet, no padding');
  assert.deepEqual([...base64UrlToBytes(encoded)], [...bytes]);
  assert.deepEqual([...base64UrlToBytes(bytesToBase64Url(new Uint8Array(0)))], []);
});

test('ghost encode/decode round-trips within quantization tolerance', () => {
  const rec = createRecorder();
  const frames = [];
  for (let i = 0; i <= 200; i++) {
    const t = i * FRAME_DT;
    const ship = {
      x: 300 + Math.sin(t * 1.3) * 500 + i * 0.7,
      y: 800 + Math.cos(t * 0.9) * 300,
      angle: t * 0.8 - 1.2,
    };
    if (recordFrame(rec, ship, t)) frames.push({ ...ship });
  }
  assert.ok(rec.frames.length > 150);
  const encoded = encodeGhost({ seed: 'daily:2026-12-16', timeMs: 10050, frames: rec.frames });
  assert.ok(encoded.startsWith('ODG1.'));
  const decoded = decodeGhost(encoded);
  assert.ok(decoded);
  assert.equal(decoded.seed, 'daily:2026-12-16');
  assert.equal(decoded.timeMs, 10050);
  assert.equal(decoded.frames.length, rec.frames.length);
  decoded.frames.forEach((f, i) => {
    assert.ok(Math.abs(f.x - rec.frames[i].x) <= 0.13, `frame ${i} x ${f.x} vs ${rec.frames[i].x}`);
    assert.ok(Math.abs(f.y - rec.frames[i].y) <= 0.13, `frame ${i} y`);
    let da = Math.abs(f.angle - (rec.frames[i].angle % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2));
    da = Math.min(da, Math.PI * 2 - da);
    assert.ok(da <= 0.0015, `frame ${i} angle diff ${da}`);
  });
  // Re-encoding the decoded ghost is byte-stable after the first pass.
  assert.equal(encodeGhost(decoded), encoded);
});

test('recorder buckets frames at the fixed rate', () => {
  const rec = createRecorder();
  const ship = { x: 1, y: 2, angle: 0 };
  assert.equal(recordFrame(rec, ship, 0.001), true);
  assert.equal(recordFrame(rec, ship, 0.01), false, 'same bucket skipped');
  assert.equal(recordFrame(rec, ship, 0.051), true);
  assert.equal(rec.frames.length, 2);
});

test('sampleGhost interpolates and returns null outside the run', () => {
  const ghost = {
    dt: 0.05,
    frames: [
      { x: 0, y: 0, angle: 0 },
      { x: 100, y: 50, angle: Math.PI / 2 },
      { x: 200, y: 50, angle: Math.PI },
    ],
  };
  assert.equal(ghostDuration(ghost), 0.1);
  const mid = sampleGhost(ghost, 0.025);
  assert.ok(Math.abs(mid.x - 50) < 1e-9 && Math.abs(mid.y - 25) < 1e-9);
  assert.ok(Math.abs(mid.angle - Math.PI / 4) < 1e-9);
  assert.equal(sampleGhost(ghost, -1), null);
  assert.equal(sampleGhost(ghost, 5), null);
  assert.equal(sampleGhost(ghost, 0.1).x, 200);
  assert.equal(sampleGhost({ frames: [] }, 0), null);
  assert.equal(sampleGhost(null, 0), null);
});

test('decodeGhost rejects garbage', () => {
  assert.equal(decodeGhost(''), null);
  assert.equal(decodeGhost('hello world'), null);
  assert.equal(decodeGhost('ODG1.@@@.@@@'), null);
  assert.equal(decodeGhost(null), null);
  assert.equal(decodeGhost('ODG2.a.b'), null);
});

test('pose encode/decode round-trips and validates', () => {
  const pose = { x: 1234.4, y: 987.6, vx: -210.3, vy: 88.8, angle: 2.35, gate: 4, finished: false, timeMs: 45231.7, fuel: 63.2 };
  const decoded = decodePose(encodePose(pose));
  assert.ok(Math.abs(decoded.x - 1234) <= 1);
  assert.ok(Math.abs(decoded.y - 988) <= 1);
  assert.ok(Math.abs(decoded.vx - -210) <= 1);
  assert.ok(Math.abs(decoded.angle - 2.35) < 0.002);
  assert.equal(decoded.gate, 4);
  assert.equal(decoded.finished, false);
  assert.equal(decoded.timeMs, 45232);
  assert.equal(decoded.fuel, 63);
  assert.equal(decodePose(encodePose({ ...pose, finished: true })).finished, true);
  assert.equal(decodePose(null), null);
  assert.equal(decodePose('nope'), null);
  assert.equal(decodePose({ x: 'abc', y: 3 }), null);
  assert.equal(decodePose({}), null);
});

test('finish encode/decode round-trips and validates', () => {
  const fin = decodeFinish(encodeFinish({ timeMs: 83456.4, gate: 7 }));
  assert.equal(fin.timeMs, 83456);
  assert.equal(fin.gate, 7);
  assert.equal(decodeFinish(null), null);
  assert.equal(decodeFinish({ gate: 2 }), null);
});

test('standings: finished first by time, then gate desc, then elapsed asc', () => {
  const entries = [
    { id: 'c', name: 'C', gate: 5, finished: false, timeMs: 50000 },
    { id: 'b', name: 'B', gate: 7, finished: true, timeMs: 90000 },
    { id: 'a', name: 'A', gate: 7, finished: true, timeMs: 80000 },
    { id: 'd', name: 'D', gate: 6, finished: false, timeMs: 61000 },
    { id: 'e', name: 'E', gate: 6, finished: false, timeMs: 59000 },
  ];
  const ranked = computeStandings(entries);
  assert.deepEqual(ranked.map((r) => r.id), ['a', 'b', 'e', 'd', 'c']);
  assert.deepEqual(ranked.map((r) => r.rank), [1, 2, 3, 4, 5]);
  // Input order preserved (no mutation of the caller's array order).
  assert.deepEqual(entries.map((e) => e.id), ['c', 'b', 'a', 'd', 'e']);
  assert.deepEqual(computeStandings([]), []);
  assert.deepEqual(computeStandings(null), []);
});

test('player colours are stable per id and from the palette', () => {
  assert.ok(PLAYER_COLORS.includes(colorForId('player-1')));
  assert.equal(colorForId('player-1'), colorForId('player-1'));
  assert.equal(cleanPlayerName('  Nova   Star  '), 'Nova Star');
  assert.equal(cleanPlayerName(''), 'Pilot');
  assert.equal(cleanPlayerName('x'.repeat(40)).length, 24);
});

test('formatMs renders race times', () => {
  assert.equal(formatMs(0), '0.00s');
  assert.equal(formatMs(45230), '45.23s');
  assert.equal(formatMs(83456), '1:23.45');
  assert.equal(formatMs(-500), '0.00s');
});
