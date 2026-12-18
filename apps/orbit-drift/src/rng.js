// Seeded RNG utilities (pure, no DOM). mulberry32 + FNV-1a string hashing.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(str) {
  const s = String(str ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function normalizeSeed(input) {
  if (typeof input === 'number' && Number.isFinite(input)) return Math.floor(input) >>> 0;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (/^-?\d+$/.test(trimmed)) return Number(trimmed) >>> 0;
    return hashSeed(trimmed);
  }
  return hashSeed(String(input ?? ''));
}

export function dailyString(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return dailyString(new Date());
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function dailySeed(date = new Date()) {
  return hashSeed(`orbit-drift:daily:${dailyString(date)}`);
}

export function createRng(seed) {
  const next = mulberry32(normalizeSeed(seed));
  return {
    next,
    range(min, max) {
      return min + next() * (max - min);
    },
    int(min, maxInclusive) {
      return Math.floor(min + next() * (maxInclusive - min + 1));
    },
    pick(arr) {
      return arr[Math.floor(next() * arr.length) % arr.length];
    },
    chance(p) {
      return next() < p;
    },
    sign() {
      return next() < 0.5 ? -1 : 1;
    },
  };
}
