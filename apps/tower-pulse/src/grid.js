// Grid/board model + map generation. Pure, no DOM.
import { createRng } from "./rng.js";
import { findPath } from "./path.js";

export const COLS = 16;
export const ROWS = 10;

export function tileKey(x, y) { return x + "," + y; }
export function parseKey(k) { const [x, y] = k.split(",").map(Number); return { x, y }; }
export function inBounds(grid, x, y) {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < grid.cols && y < grid.rows;
}

// grid: { cols, rows, entry:{x,y}, exit:{x,y}, blocked:Set<string> }
export function createGrid({ cols = COLS, rows = ROWS, entry, exit, blocked = [] } = {}) {
  const b = new Set();
  for (const t of blocked) {
    const k = typeof t === "string" ? t : tileKey(t.x, t.y);
    b.add(k);
  }
  return {
    cols, rows,
    entry: entry || { x: 0, y: Math.floor(rows / 2) },
    exit: exit || { x: cols - 1, y: Math.floor(rows / 2) },
    blocked: b,
  };
}

export function isBlockedTile(grid, x, y) { return grid.blocked.has(tileKey(x, y)); }
export function isPortal(grid, x, y) {
  return (x === grid.entry.x && y === grid.entry.y) || (x === grid.exit.x && y === grid.exit.y);
}

export function isBuildable(grid, x, y, occupied = new Set()) {
  if (!inBounds(grid, x, y)) return false;
  if (isPortal(grid, x, y)) return false;
  if (isBlockedTile(grid, x, y)) return false;
  if (occupied.has(tileKey(x, y))) return false;
  return true;
}

// ---- Hand-authored maps: blocked "rock" tiles form interesting bends. ----
function rowsToBlocked(rows) {
  const out = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === "#") out.push({ x, y });
  });
  return out;
}

export const HAND_MAPS = [
  {
    id: "serpent", name: "Serpent Run",
    entry: { x: 0, y: 2 }, exit: { x: 15, y: 7 },
    rows: [
      "................",
      "....####........",
      "................",
      "........####....",
      "..####..........",
      "..........####..",
      "................",
      "....####........",
      "................",
      "................",
    ],
  },
  {
    id: "crossfire", name: "Crossfire",
    entry: { x: 0, y: 5 }, exit: { x: 15, y: 4 },
    rows: [
      "................",
      ".......##.......",
      "..##...##...##..",
      "..##.......##...",
      "................",
      "................",
      "...##.......##..",
      "...##...##...##.",
      ".......##.......",
      "................",
    ],
  },
  {
    id: "fortress", name: "Fortress Gates",
    entry: { x: 0, y: 1 }, exit: { x: 15, y: 8 },
    rows: [
      "................",
      "................",
      ".....###..###...",
      ".....#.....#....",
      ".....#..##.#....",
      ".....#.....#....",
      ".....###..###...",
      "................",
      "................",
      "................",
    ],
  },
];

export function handMap(index = 0) {
  const def = HAND_MAPS[((index % HAND_MAPS.length) + HAND_MAPS.length) % HAND_MAPS.length];
  const grid = createGrid({
    cols: def.rows[0].length, rows: def.rows.length,
    entry: def.entry, exit: def.exit, blocked: rowsToBlocked(def.rows),
  });
  return { grid, name: def.name, id: def.id };
}

// Procedural seeded map. Entry on left edge, exit on right edge, ~15% rocks,
// regenerated (deterministically from the seed) until a path exists that is
// not absurdly short. Throws never: falls back to a clear board.
export function generateMap(seed = "seed-1", cols = COLS, rows = ROWS) {
  const rng = createRng("map:" + String(seed));
  for (let attempt = 0; attempt < 200; attempt++) {
    const ey = rng.int(1, rows - 2);
    const xy = rng.int(1, rows - 2);
    const blocked = [];
    const density = 0.13 + rng() * 0.06;
    for (let y = 0; y < rows; y++) {
      for (let x = 1; x < cols - 1; x++) {
        if ((x === 0 || x === cols - 1)) continue;
        if (rng() < density) blocked.push({ x, y });
      }
    }
    const grid = createGrid({ cols, rows, entry: { x: 0, y: ey }, exit: { x: cols - 1, y: xy }, blocked });
    const path = findPath(grid);
    // Require a reasonably long route so the map is interesting.
    if (path && path.length >= cols + 4) {
      return { grid, name: "Procedural", id: "proc" };
    }
    if (attempt === 199 && path) return { grid, name: "Procedural", id: "proc" };
  }
  // Deterministic fallback: empty board.
  const grid = createGrid({ cols, rows, entry: { x: 0, y: 2 }, exit: { x: cols - 1, y: rows - 3 }, blocked: [] });
  return { grid, name: "Procedural", id: "proc" };
}
