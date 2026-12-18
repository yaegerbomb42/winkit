// Deterministic seeded RNG (mulberry32). Pure logic — no DOM access.
// Same seed + same call sequence always produces the same stream,
// which keeps bots, gem spawns and hazard paths testable/replayable.

export function hashSeed(seed) {
  const s = String(seed ?? "pixel-duel");
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // Numeric seeds: mix the value in directly too so "42" and 42 agree-ish
  // and nearby numeric seeds still diverge well.
  const n = Number(s);
  if (Number.isFinite(n)) h ^= Math.imul(Math.trunc(n) + 0x9e3779b9, 2654435761);
  return h >>> 0;
}

export function createRng(seed = "pixel-duel") {
  let a = hashSeed(seed);
  function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const rng = {
    next,
    range(min, max) {
      return min + next() * (max - min);
    },
    // integer in [min, max] inclusive
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    pick(arr) {
      if (!arr || arr.length === 0) return undefined;
      return arr[Math.floor(next() * arr.length)];
    },
    chance(p) {
      return next() < p;
    },
    // signed unit-ish noise in [-amt, amt]
    noise(amt) {
      return (next() * 2 - 1) * amt;
    },
  };
  return rng;
}
