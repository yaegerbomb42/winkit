// Seeded RNG (mulberry32) + string hashing. Pure, no DOM.

export function hashSeed(str) {
  let h = 2166136261 >>> 0;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Accepts a number seed or a string seed.
export function normalizeSeed(seed) {
  if (typeof seed === "number" && Number.isFinite(seed)) return seed >>> 0;
  return hashSeed(String(seed ?? "tower-pulse"));
}

export function createRng(seed) {
  let a = normalizeSeed(seed) >>> 0;
  function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  next.int = (min, max) => Math.floor(next() * (max - min + 1)) + min; // inclusive
  next.range = (min, max) => min + next() * (max - min);
  next.pick = (arr) => arr[Math.floor(next() * arr.length)];
  next.chance = (p) => next() < p;
  next.shuffle = (arr) => {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  return next;
}

// UTC date string YYYY-MM-DD for a Date (or now).
export function utcDateString(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function dailySeed(date = new Date()) {
  const dateStr = typeof date === "string" ? date : utcDateString(date);
  return { dateStr, seed: "daily:" + dateStr, numeric: hashSeed("daily:" + dateStr) };
}

export function randomSeedString(rng = Math.random) {
  const n = Math.floor(rng() * 0xffffffff) >>> 0;
  return "seed-" + n.toString(36);
}
