// Core Chain Reaction-on-hex rules. Pure, DOM-free, serialisable state.
import { hexBoard, keyOf } from "./hex.js";

export const PLAYER_PRESETS = [
  { fill: "#f43f5e", deep: "#9f1239", text: "#ffffff", symbol: "●", shape: "circle", label: "Rose" },
  { fill: "#0891b2", deep: "#155e75", text: "#ffffff", symbol: "▲", shape: "triangle", label: "Cyan" },
  { fill: "#d97706", deep: "#92400e", text: "#ffffff", symbol: "◆", shape: "diamond", label: "Amber" },
  { fill: "#7c3aed", deep: "#5b21b6", text: "#ffffff", symbol: "■", shape: "square", label: "Violet" },
];

export const MAX_EXPLOSIONS = 10000;

export function cloneCells(cells) {
  const out = {};
  for (const [k, c] of Object.entries(cells)) out[k] = { ...c };
  return out;
}

export function makePlayers(defs) {
  return defs.map((d, i) => ({
    name: String(d.name || `Player ${i + 1}`).slice(0, 24),
    preset: i % PLAYER_PRESETS.length,
    alive: true,
    moved: false,
    moves: 0,
    human: d.human !== false,
    ai: d.ai || false,
    difficulty: d.difficulty || null,
    mpId: d.mpId || null,
  }));
}

/**
 * Create a fresh state.
 * playerDefs: [{name, human, ai, difficulty}]
 * initial: optional map key -> {owner, orbs} for daily puzzles.
 */
export function createState({ playerDefs, radius = 4, initial = null, moveLimit = null, kind = "free" } = {}) {
  const defs = playerDefs && playerDefs.length >= 2 ? playerDefs : [
    { name: "Player 1", human: true },
    { name: "Player 2", human: true },
  ];
  const cells = {};
  for (const c of hexBoard(radius)) {
    cells[c.key] = { q: c.q, r: c.r, key: c.key, owner: -1, orbs: 0, capacity: c.capacity, neighbors: [...c.neighbors] };
  }
  if (initial) {
    for (const [k, v] of Object.entries(initial)) {
      if (!cells[k]) continue;
      const cap = cells[k].capacity;
      cells[k].owner = v.owner ?? -1;
      cells[k].orbs = Math.max(0, Math.min(v.orbs ?? 0, Math.max(0, cap - 1)));
      if (cells[k].orbs === 0) cells[k].owner = -1;
    }
  }
  return {
    radius,
    cells,
    players: makePlayers(defs),
    current: 0,
    winner: null,
    status: "playing",
    moveLimit,
    kind,
    totalMoves: 0,
    initialSnapshot: null, // filled by caller if desired
  };
}

export function cloneState(state) {
  return {
    radius: state.radius,
    cells: cloneCells(state.cells),
    players: state.players.map((p) => ({ ...p })),
    current: state.current,
    winner: state.winner,
    status: state.status,
    moveLimit: state.moveLimit ?? null,
    kind: state.kind || "free",
    totalMoves: state.totalMoves || 0,
    initialSnapshot: state.initialSnapshot ? JSON.parse(JSON.stringify(state.initialSnapshot)) : null,
  };
}

export function snapshotCells(state) {
  return cloneCells(state.cells);
}

export function cellsOf(state, owner) {
  return Object.values(state.cells).filter((c) => c.owner === owner);
}

export function orbCount(state, owner) {
  return Object.values(state.cells).reduce((s, c) => (c.owner === owner ? s + c.orbs : s), 0);
}

export function cellCount(state, owner) {
  return Object.values(state.cells).filter((c) => c.owner === owner).length;
}

export function isLegalMove(state, key) {
  if (!state || state.status === "finished") return false;
  const cell = state.cells[key];
  if (!cell) return false;
  if (state.players[state.current] && !state.players[state.current].alive) return false;
  return cell.owner === -1 || cell.owner === state.current;
}

export function legalMoves(state) {
  if (!state || state.status === "finished") return [];
  return Object.values(state.cells)
    .filter((c) => c.owner === -1 || c.owner === state.current)
    .map((c) => c.key);
}

function nextAlive(state, from) {
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const idx = (from + i) % n;
    if (state.players[idx].alive) return idx;
  }
  return from;
}

function checkElimination(state) {
  // Only eliminate once everyone has moved at least once.
  const everyoneMoved = state.players.every((p) => p.moves > 0);
  if (everyoneMoved) {
    state.players.forEach((p, i) => {
      if (p.alive && cellCount(state, i) === 0) p.alive = false;
    });
  }
  const alive = state.players.map((p, i) => (p.alive ? i : -1)).filter((i) => i >= 0);
  if (everyoneMoved && alive.length === 1) {
    state.winner = alive[0];
    state.status = "finished";
  } else if (everyoneMoved && alive.length === 0) {
    // Degenerate; award most cells.
    let best = 0;
    let bestN = -1;
    state.players.forEach((_, i) => {
      const n = cellCount(state, i);
      if (n > bestN) { bestN = n; best = i; }
    });
    state.winner = best;
    state.status = "finished";
  }
  return everyoneMoved;
}

/**
 * Apply a move for state.current. Returns a NEW state plus animation steps.
 * steps[i] = {type:'place'|'explode', key, owner, wave, cells:{...snapshot}}
 * explosions: [{key, owner, wave}]
 * opts.recordSteps=false skips the per-step cell snapshots (steps=[]).
 * AI search simulates thousands of moves and only needs the final state;
 * snapshotting all 61 cells per explosion made Medium take ~1s per turn.
 */
export function applyMove(inputState, key, opts = {}) {
  const recordSteps = !opts || opts.recordSteps !== false;
  const state = cloneState(inputState);
  const steps = [];
  const explosions = [];
  if (!isLegalMove(state, key)) {
    return { state, steps, explosions, ok: false, error: "illegal" };
  }
  const mover = state.current;
  const cell = state.cells[key];
  cell.owner = mover;
  cell.orbs += 1;
  state.players[mover].moves += 1;
  state.players[mover].moved = true;
  state.totalMoves += 1;
  if (recordSteps) steps.push({ type: "place", key, owner: mover, wave: 0, cells: snapshotCells(state) });

  const queue = [key];
  const queued = new Set([key]);
  let wave = 0;
  let explosionCount = 0;
  let guardHit = false;

  while (queue.length > 0) {
    const curKey = queue.shift();
    queued.delete(curKey);
    const cur = state.cells[curKey];
    if (!cur) continue;
    // A cell may need to explode repeatedly if it holds >= 2*capacity.
    while (cur.orbs >= cur.capacity && cur.orbs > 0 && cur.capacity > 0) {
      if (explosionCount >= MAX_EXPLOSIONS) { guardHit = true; break; }
      const exploder = cur.owner;
      cur.orbs -= cur.capacity;
      if (cur.orbs === 0) cur.owner = -1;
      explosionCount += 1;
      wave = explosionCount; // monotonic; UI uses index for pitch/stagger
      explosions.push({ key: curKey, owner: exploder, wave: explosionCount });
      for (const nk of cur.neighbors) {
        const n = state.cells[nk];
        if (!n) continue;
        n.owner = exploder;
        n.orbs += 1;
        if (n.orbs >= n.capacity && !queued.has(nk)) {
          queue.push(nk);
          queued.add(nk);
        }
      }
      if (recordSteps) {
        steps.push({
          type: "explode",
          key: curKey,
          owner: exploder,
          wave: explosionCount,
          cells: snapshotCells(state),
        });
      }
      // If neighbours refilled this cell (same explosion batch via cycle),
      // loop continues while still over capacity.
      if (guardHit) break;
    }
    if (guardHit) break;
  }

  if (guardHit) {
    // Infinite-cascade guard: stop and crown cell leader (if all moved).
    state.players.forEach((p) => { p.moved = p.moves > 0; });
    if (state.players.every((p) => p.moves > 0)) {
      let best = 0; let bestN = -1;
      state.players.forEach((_, i) => { const n = cellCount(state, i); if (n > bestN) { bestN = n; best = i; } });
      state.winner = best;
      state.status = "finished";
      state.players.forEach((p, i) => { p.alive = i === best; });
    }
  } else {
    checkElimination(state);
  }

  if (state.status !== "finished") {
    state.current = nextAlive(state, mover);
  } else {
    state.current = state.winner;
  }
  return { state, steps, explosions, ok: true, guardHit };
}

export function serializeState(state) {
  return {
    v: 1,
    radius: state.radius,
    current: state.current,
    winner: state.winner,
    status: state.status,
    totalMoves: state.totalMoves || 0,
    moveLimit: state.moveLimit ?? null,
    kind: state.kind || "free",
    players: state.players.map((p) => ({ ...p })),
    cells: Object.values(state.cells).map((c) => ({ q: c.q, r: c.r, owner: c.owner, orbs: c.orbs })),
  };
}

export function deserializeState(data) {
  if (!data || typeof data !== "object") return null;
  const base = createState({
    playerDefs: (data.players || []).map((p) => ({ name: p.name, human: p.human, ai: p.ai, difficulty: p.difficulty })),
    radius: data.radius ?? 4,
    moveLimit: data.moveLimit ?? null,
    kind: data.kind || "free",
  });
  base.players = (data.players || base.players).map((p, i) => ({
    ...(base.players[i] || {}),
    ...p,
    preset: p.preset ?? i,
  }));
  if (!Array.isArray(data.cells)) return null;
  for (const c of data.cells) {
    const k = keyOf(c.q, c.r);
    if (!base.cells[k]) continue;
    base.cells[k].owner = c.owner ?? -1;
    base.cells[k].orbs = c.orbs ?? 0;
  }
  base.current = data.current ?? 0;
  base.winner = data.winner ?? null;
  base.status = data.status || (base.winner !== null && base.winner !== undefined ? "finished" : "playing");
  base.totalMoves = data.totalMoves || 0;
  return base;
}

export function keyToCoord(key) {
  const p = key.split(",").map(Number);
  return { q: p[0], r: p[1] };
}
