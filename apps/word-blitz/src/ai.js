// AI opponent: deterministic, seeded plans derived from the solver.
// Pure logic — no DOM access, no timers (main.js schedules playback).

import { solveBoard } from "./solver.js";
import { createRng, hashString } from "./rng.js";
import { pointsForWord } from "./scoring.js";

export const DIFFICULTIES = {
  easy: { name: "Easy", minLength: 3, maxLength: 4, fraction: 0.45, intervalMs: 6500 },
  normal: { name: "Normal", minLength: 3, maxLength: 6, fraction: 0.65, intervalMs: 4200 },
  hard: { name: "Hard", minLength: 3, maxLength: 8, fraction: 0.92, intervalMs: 2600 },
};

export function aiPlan(board, difficulty = "normal", seed = 1) {
  const cfg = DIFFICULTIES[difficulty] || DIFFICULTIES.normal;
  const all = solveBoard(board);
  // One roll per word, in sorted-word order, from a difficulty-independent
  // stream: higher difficulty is a superset of lower difficulty for a seed.
  const rollRng = createRng(seed);
  const timeRng = createRng(hashString(`ai-time:${seed}`));
  const words = [];
  let clock = 1200;
  for (const word of all) {
    const roll = rollRng.next();
    const len = word.length;
    if (len < cfg.minLength || len > cfg.maxLength) continue;
    if (roll >= cfg.fraction) continue;
    clock += Math.round(cfg.intervalMs * (0.55 + timeRng.next() * 0.9));
    if (clock > 88000) break;
    words.push({ word, atMs: clock, points: pointsForWord(word) });
  }
  return {
    difficulty,
    config: cfg,
    words,
    count: words.length,
    totalPoints: words.reduce((s, w) => s + w.points, 0),
  };
}

export function aiFindWords(board, difficulty = "normal", seed = 1) {
  return aiPlan(board, difficulty, seed).words.map((w) => w.word);
}
