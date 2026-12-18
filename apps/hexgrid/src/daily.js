// Daily puzzle: deterministic seed from local date, seeded RNG, puzzle generation, streak math.
import { hexBoard, keyOf } from "./hex.js";

export function fnv1a(str) {
  let h = 2166136261 >>> 0;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function localDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function dailySeed(dateStr) {
  return fnv1a(`hexgrid-daily:${dateStr}`);
}

export function isValidDateString(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
}

export function previousDateString(dateStr, daysBack = 1) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - daysBack);
  return localDateString(dt);
}

export function nextDateString(dateStr, days = 1) {
  return previousDateString(dateStr, -days);
}

/**
 * Generate a deterministic puzzle for a date.
 * Player (0, Rose) has a home cluster west, AI (1, Cyan) east.
 * AI cells include near-critical cells so a chain can flip the board.
 */
export function generateDaily(dateStr) {
  const date = isValidDateString(dateStr) ? dateStr : localDateString();
  const seed = dailySeed(date);
  const rng = mulberry32(seed);
  const board = hexBoard(4);
  const byKey = new Map(board.map((c) => [c.key, c]));

  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  const west = board.filter((c) => c.q <= -1);
  const east = board.filter((c) => c.q >= 1);
  const centerA = pick(west);
  // AI centre roughly opposite: mirror q
  let centerB = byKey.get(keyOf(-centerA.q, centerA.r)) || pick(east);

  const cluster = (center, count) => {
    const keys = new Set([center.key]);
    // ring-1 neighbours first (shuffled)
    const ring1 = shuffled([...center.neighbors], rng);
    for (const k of ring1) {
      if (keys.size >= count) break;
      keys.add(k);
    }
    // expand outward if needed
    let frontier = [...keys];
    while (keys.size < count) {
      const cand = [];
      for (const k of frontier) {
        for (const nk of byKey.get(k)?.neighbors || []) if (!keys.has(nk)) cand.push(nk);
      }
      if (!cand.length) break;
      const c = pick([...new Set(cand)]);
      keys.add(c);
      frontier.push(c);
    }
    return [...keys];
  };

  const cellsA = cluster(centerA, 9);
  let cellsB = cluster(centerB, 8);
  // Resolve overlap: west wins, AI re-picks east-only extras.
  const setA = new Set(cellsA);
  cellsB = cellsB.filter((k) => !setA.has(k));
  while (cellsB.length < 8) {
    const cand = pick(east).key;
    if (!setA.has(cand) && !cellsB.includes(cand)) cellsB.push(cand);
  }

  const initial = {};
  const place = (keys, owner, criticalCount) => {
    // Choose which cells are critical (capacity-1) — at least one per side.
    const order = shuffled([...keys], rng);
    const critical = new Set(order.slice(0, Math.max(1, criticalCount)));
    for (const k of keys) {
      const cap = byKey.get(k).capacity;
      let orbs;
      if (critical.has(k)) orbs = Math.max(1, cap - 1);
      else orbs = 1 + Math.floor(rng() * Math.max(1, Math.min(2, cap - 1)));
      if (orbs >= cap) orbs = cap - 1;
      if (orbs < 1) orbs = 1;
      initial[k] = { owner, orbs };
    }
  };
  place(cellsA, 0, 2);
  place(cellsB, 1, 2);

  // Move limit scaled mildly by seed so days vary 10..15 (player moves).
  const moveLimit = 11 + Math.floor(rng() * 4); // 11..14

  return {
    date,
    seed,
    moveLimit,
    initial,
    playerDefs: [
      { name: "You", human: true },
      { name: "Daily AI", human: false, ai: true, difficulty: "medium" },
    ],
    kind: "daily",
  };
}

function shuffled(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Pure streak update.
 * prev: {streak, best, lastDate} | null
 * Returns new streak object for `today` given `won`.
 * Same-day replay does not change counters (first result of the day sticks).
 */
export function updateStreak(prev, today, won) {
  const base = prev && typeof prev === "object"
    ? { streak: prev.streak | 0, best: prev.best | 0, lastDate: prev.lastDate || null }
    : { streak: 0, best: 0, lastDate: null };
  if (base.lastDate === today) return { ...base };
  if (won) {
    const yesterday = previousDateString(today, 1);
    base.streak = base.lastDate === yesterday ? base.streak + 1 : 1;
  } else {
    base.streak = 0;
  }
  base.best = Math.max(base.best, base.streak);
  base.lastDate = today;
  return base;
}

/**
 * Daily win check. Elimination wins immediately, but it cannot be the only
 * path: on the radius-4 board a full elimination takes ~65+ player moves
 * (measured in AI self-play), so the original "eliminate within 11-14 moves"
 * daily was unwinnable — even Hard-as-player won 0/14. The daily is a
 * territory race instead: when the move limit runs out, holding more hexes
 * than the Daily AI wins (a tie does not).
 */
export function dailyOutcome({ status, winner, myCells = 0, oppCells = 0 }) {
  if (status === "finished") return winner === 0;
  return myCells > oppCells;
}

export function dailyScore({ won, movesUsed, moveLimit, myCells = 0, oppCells = 0, myOrbs = 0, oppOrbs = 0 }) {
  if (!won) {
    return Math.max(0, myCells * 10 + myOrbs * 2 - 20);
  }
  const remaining = Math.max(0, (moveLimit ?? movesUsed) - movesUsed);
  const bonus = (myCells - oppCells) * 15 + (myOrbs - oppOrbs) * 3 + remaining * 100;
  return Math.max(100, bonus);
}
