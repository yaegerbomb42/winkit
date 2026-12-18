// AI: Easy (biased random), Medium (greedy 1-ply), Hard (2-ply alpha-beta minimax).
import { applyMove, legalMoves, cellCount, orbCount, cloneState } from "./game.js";

function mulberryFallback(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(rng) {
  if (typeof rng === "function") return rng;
  if (typeof rng === "number") return mulberryFallback(rng);
  return Math.random;
}

/** Heuristic from `root` perspective. Higher is better for root. */
export function evaluate(state, root) {
  if (state.status === "finished") {
    if (state.winner === root) return 100000;
    return -100000;
  }
  let score = 0;
  const myCells = cellCount(state, root);
  const myOrbs = orbCount(state, root);
  score += myCells * 30 + myOrbs * 12;

  for (let i = 0; i < state.players.length; i++) {
    if (i === root) continue;
    if (!state.players[i]) continue;
    // Opponents weigh slightly less with more players so 1v1 balances.
    const w = state.players.length === 2 ? 1 : 0.85;
    score -= w * (cellCount(state, i) * 30 + orbCount(state, i) * 12);
    if (!state.players[i].alive && state.players.every((p) => p.moves > 0)) score += 200;
  }

  // Critical / near-critical cells and vulnerable neighbours.
  for (const cell of Object.values(state.cells)) {
    if (cell.owner === -1 || cell.orbs === 0) continue;
    const cap = cell.capacity;
    const sign = cell.owner === root ? 1 : -1;
    const w = state.players.length === 2 || cell.owner === root ? 1 : 0.85;
    if (cell.orbs === cap - 1) score += sign * w * 45;
    else if (cell.orbs === cap - 2 && cap >= 4) score += sign * w * 16;
    // Orbs next to enemy cells that are one away from exploding are dangerous/valuable.
    if (cell.orbs === cap - 1) {
      let hostile = 0;
      let friendly = 0;
      for (const nk of cell.neighbors) {
        const n = state.cells[nk];
        if (!n || n.owner === -1) continue;
        if (n.owner === cell.owner) friendly++;
        else hostile++;
      }
      score += sign * w * (hostile * 6 - friendly * 2);
    }
  }
  // Tempo: prefer being alive obviously; small bonus for having moved.
  if (state.players[root] && state.players[root].moves === 0) score -= 5;
  return score;
}

function shuffled(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function winningMove(state, root, moves) {
  for (const m of moves) {
    // applyMove uses state.current; ensure root is current for evaluation moves.
    const s = cloneState(state);
    s.current = root;
    const r = applyMove(s, m);
    if (r.ok && r.state.status === "finished" && r.state.winner === root) return m;
  }
  return null;
}

export function chooseMove(state, difficulty = "medium", rng) {
  const rand = makeRng(rng);
  const moves = legalMoves(state);
  if (moves.length === 0) return null;
  const root = state.current;
  const diff = String(difficulty || "medium").toLowerCase();

  // Any difficulty prefers an immediate win except Easy sometimes misses on purpose?
  // Spec test: AI picks winning move when one exists — guarantee for medium/hard,
  // and make Easy take it 70% of the time via bias below if not outright.
  const win = winningMove(state, root, moves);
  if (win && diff !== "easy") return win;

  if (diff === "easy") {
    if (win && rand() < 0.7) return win;
    const order = shuffled(moves, rand);
    // Slight bias: 55% chance to take the best of first few sampled moves.
    if (rand() < 0.55) {
      const sample = order.slice(0, Math.min(6, order.length));
      let best = sample[0]; let bestScore = -Infinity;
      for (const m of sample) {
        const s = cloneState(state); s.current = root;
        const r = applyMove(s, m);
        const sc = r.ok ? evaluate(r.state, root) + rand() * 20 : -Infinity;
        if (sc > bestScore) { bestScore = sc; best = m; }
      }
      return best;
    }
    return order[0];
  }

  if (diff === "hard") {
    return hardMove(state, root, moves, rand);
  }

  // Medium: greedy 1-ply.
  let best = moves[0]; let bestScore = -Infinity;
  for (const m of shuffled(moves, rand)) {
    const s = cloneState(state); s.current = root;
    const r = applyMove(s, m);
    if (!r.ok) continue;
    let sc = evaluate(r.state, root);
    // Avoid handing opponent immediate win on next ply (cheap 1.5-ply guard).
    if (r.state.status !== "finished") {
      const oppMoves = legalMoves(r.state);
      let oppBest = -Infinity;
      for (const om of oppMoves.slice(0, 40)) {
        const or2 = applyMove(r.state, om);
        if (or2.ok) oppBest = Math.max(oppBest, evaluate(or2.state, root));
      }
      if (oppBest !== -Infinity) sc -= Math.max(0, (oppBest - sc)) * 0.15;
    }
    if (sc > bestScore) { bestScore = sc; best = m; }
  }
  return best;
}

function nextPlayerIndex(state, from) {
  const n = state.players.length;
  for (let i = 1; i <= n; i++) {
    const idx = (from + i) % n;
    if (state.players[idx].alive) return idx;
  }
  return from;
}

function minimax(state, depth, alpha, beta, root) {
  if (state.status === "finished") return evaluate(state, root);
  if (depth === 0) return evaluate(state, root);
  const moves = legalMoves(state);
  if (moves.length === 0) return evaluate(state, root);
  const isRootTurn = state.current === root;
  if (isRootTurn) {
    let value = -Infinity;
    for (const m of moves) {
      const r = applyMove(state, m);
      if (!r.ok) continue;
      value = Math.max(value, minimax(r.state, depth - 1, alpha, beta, root));
      alpha = Math.max(alpha, value);
      if (beta <= alpha) break;
    }
    return value;
  }
  // Opponent minimises root's score (for >2 players, the next opponent acts as minimiser).
  let value = Infinity;
  for (const m of moves) {
    const r = applyMove(state, m);
    if (!r.ok) continue;
    value = Math.min(value, minimax(r.state, depth - 1, alpha, beta, root));
    beta = Math.min(beta, value);
    if (beta <= alpha) break;
  }
  return value;
}

export function hardMove(state, root, moves, rand) {
  // 2-ply alpha-beta: our move + opponent's best reply.
  let best = moves[0];
  let bestScore = -Infinity;
  let alpha = -Infinity;
  const beta = Infinity;
  for (const m of shuffled(moves, rand)) {
    const s = cloneState(state); s.current = root;
    const r = applyMove(s, m);
    if (!r.ok) continue;
    let sc;
    if (r.state.status === "finished") sc = evaluate(r.state, root);
    else sc = minimax(r.state, 1, alpha, beta, root);
    if (sc > bestScore) { bestScore = sc; best = m; }
    alpha = Math.max(alpha, bestScore);
  }
  return best;
}

export { nextPlayerIndex };
