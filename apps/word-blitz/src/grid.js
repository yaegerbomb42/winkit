// Grid generation + path validation. Pure logic — no DOM access.
// Boards are 16 tiles, row-major. A tile is a lowercase letter or "qu".

import { createRng } from "./rng.js";
import { WORDS } from "./dictionary.js";
import { solveBoard, neighborsOf, tileText } from "./solver.js";

export const SIZE = 4;
export const CELL_COUNT = 16;

// Dice-like weighted letter frequencies (vowels are common, q/x/j rare).
export const LETTER_WEIGHTS = {
  a: 9, b: 2, c: 3, d: 4, e: 12, f: 2, g: 3, h: 2, i: 9, j: 1, k: 1,
  l: 5, m: 3, n: 6, o: 8, p: 3, qu: 2, r: 6, s: 6, t: 6, u: 4, v: 2,
  w: 2, x: 1, y: 2, z: 1,
};

const WEIGHTED_TILES = Object.entries(LETTER_WEIGHTS);
const TOTAL_WEIGHT = WEIGHTED_TILES.reduce((s, [, w]) => s + w, 0);

export function pickWeightedTile(rng) {
  let roll = rng.next() * TOTAL_WEIGHT;
  for (const [tile, w] of WEIGHTED_TILES) {
    roll -= w;
    if (roll < 0) return tile;
  }
  return "e";
}

export function randomBoard(rng) {
  return Array.from({ length: CELL_COUNT }, () => pickWeightedTile(rng));
}

export function tokenizeWord(word) {
  const w = String(word || "").toLowerCase();
  const out = [];
  for (let i = 0; i < w.length; i++) {
    if (w[i] === "q" && w[i + 1] === "u") { out.push("qu"); i++; }
    else out.push(w[i]);
  }
  return out;
}

export function areAdjacent(a, b, cols = SIZE) {
  if (a === b) return false;
  return neighborsOf(a, cols, CELL_COUNT / cols).includes(b);
}

export function neighbors(index, cols = SIZE) {
  return neighborsOf(index, cols, CELL_COUNT / cols);
}

export function pathWord(board, path) {
  return (path || []).map((i) => tileText(board[i])).join("");
}

// Structural validation: in-range, no reuse, consecutive adjacency.
export function validatePath(board, path) {
  if (!Array.isArray(path) || path.length === 0) {
    return { valid: false, reason: "empty", word: "" };
  }
  const seen = new Set();
  for (let k = 0; k < path.length; k++) {
    const cell = path[k];
    if (!Number.isInteger(cell) || cell < 0 || cell >= board.length) {
      return { valid: false, reason: "out-of-range", word: "" };
    }
    if (seen.has(cell)) return { valid: false, reason: "reused", word: pathWord(board, path) };
    seen.add(cell);
    if (k > 0 && !areAdjacent(path[k - 1], cell)) {
      return { valid: false, reason: "not-adjacent", word: pathWord(board, path) };
    }
  }
  return { valid: true, reason: "ok", word: pathWord(board, path) };
}

export function isValidPath(board, path) {
  return validatePath(board, path).valid;
}

function tryEmbedWords(rng, board) {
  let placed = 0;
  const candidates = [];
  for (let i = 0; i < 90 && candidates.length < 40; i++) {
    const w = rng.pick(WORDS);
    if (w.length >= 3 && w.length <= 5) candidates.push(w);
  }
  for (const word of candidates) {
    if (placed >= 7) break;
    const tokens = tokenizeWord(word);
    for (let attempt = 0; attempt < 24; attempt++) {
      const cells = [];
      let cur = rng.int(CELL_COUNT);
      let ok = true;
      for (let t = 0; t < tokens.length; t++) {
        if (cells.includes(cur)) { ok = false; break; }
        if (board[cur] !== null && board[cur] !== undefined && board[cur] !== tokens[t]) { ok = false; break; }
        cells.push(cur);
        if (t < tokens.length - 1) {
          const opts = neighborsOf(cur).filter((n) => !cells.includes(n));
          if (!opts.length) { ok = false; break; }
          cur = rng.pick(opts);
        }
      }
      if (ok && cells.length === tokens.length) {
        cells.forEach((c, idx) => { board[c] = tokens[idx]; });
        placed++;
        break;
      }
    }
  }
  return placed;
}

// Seeded generator guaranteeing at least `minWords` dictionary words when
// achievable within the attempt budget (keeps the best board otherwise).
export function generateBoard(seed, { minWords = 25, maxAttempts = 140 } = {}) {
  const rng = createRng(seed);
  let best = null;
  let bestWords = [];
  const consider = (board) => {
    const words = solveBoard(board);
    if (words.length > bestWords.length) { best = [...board]; bestWords = words; }
    return words;
  };
  for (let i = 0; i < maxAttempts; i++) {
    const board = randomBoard(rng);
    const words = consider(board);
    if (words.length >= minWords) {
      return { board, seed: String(seed), words, wordCount: words.length };
    }
  }
  for (let i = 0; i < 220; i++) {
    const board = new Array(CELL_COUNT).fill(null);
    tryEmbedWords(rng, board);
    for (let c = 0; c < CELL_COUNT; c++) if (board[c] === null) board[c] = pickWeightedTile(rng);
    const words = consider(board);
    if (words.length >= minWords) {
      return { board, seed: String(seed), words, wordCount: words.length };
    }
  }
  return { board: best, seed: String(seed), words: bestWords, wordCount: bestWords.length };
}
