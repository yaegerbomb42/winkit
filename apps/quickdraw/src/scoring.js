// Scoring rules for QuickDraw rounds. Pure functions.

export const GUESS_BASE_POINTS = 100;
export const GUESS_TIME_BONUS = 400;
export const DRAWER_POINTS_PER_GUESS = 150;
export const DEFAULT_ROUND_TIME_SEC = 80;

/**
 * Points for a correct guess: 500 for an instant guess, decaying linearly
 * to the 100-point base at the time limit. Never below the base.
 */
export function guessPoints(elapsedSec, roundTimeSec = DEFAULT_ROUND_TIME_SEC) {
  const limit = Math.max(1, Number(roundTimeSec) || DEFAULT_ROUND_TIME_SEC);
  const elapsed = Math.max(0, Number(elapsedSec) || 0);
  const ratio = Math.min(1, elapsed / limit);
  return Math.round(GUESS_BASE_POINTS + GUESS_TIME_BONUS * (1 - ratio));
}

/** Points the drawer earns for each guesser who gets the word. */
export function drawerPoints(correctGuesserCount = 1) {
  const n = Math.max(0, Math.floor(Number(correctGuesserCount) || 0));
  return n * DRAWER_POINTS_PER_GUESS;
}

/** Entries [{id,name,score}] sorted by score desc, then name A-Z. New array. */
export function sortedScores(entries) {
  return [...(entries || [])].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return String(a.name).localeCompare(String(b.name));
  });
}

/** Top entry or null. */
export function winnerOf(entries) {
  const s = sortedScores(entries);
  return s.length ? s[0] : null;
}

/** Add points to one player's score object in an entries array. Returns entry or null. */
export function addPoints(entries, playerId, points) {
  const entry = (entries || []).find((e) => e.id === playerId);
  if (!entry) return null;
  entry.score = (Number(entry.score) || 0) + (Number(points) || 0);
  return entry;
}
