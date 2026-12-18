// Round state machine for QuickDraw. Pure logic over a plain state object:
// no DOM, no timers, no network. The host owns an instance; the clock feeds
// it dt seconds via tick(), players feed it guesses via submitGuess().
//
// Phases: lobby -> choosing -> drawing -> roundEnd -> choosing ... -> gameEnd
// The secret word lives only in state.word. publicSnapshot() strips it for
// everyone except the drawer (and after the round ends, when it is revealed).

import { pickWords } from "./words.js";
import { checkGuess, containsWord, canonicalForm } from "./guess.js";
import { guessPoints, drawerPoints, DEFAULT_ROUND_TIME_SEC } from "./scoring.js";

export const HINT_FRACTIONS = [0.25, 0.5, 0.75];
export const PHASES = ["lobby", "choosing", "drawing", "roundEnd", "gameEnd"];

/** Create a fresh game in the lobby. players: [{id, name}] (join order). */
export function createGame({ players = [], roundsPerPlayer = 1, roundTimeSec = DEFAULT_ROUND_TIME_SEC } = {}) {
  const ps = (players || []).map((p) => ({
    id: String(p.id),
    name: String(p.name || "Player").slice(0, 24),
    score: 0,
  }));
  const rpp = Math.max(1, Math.floor(Number(roundsPerPlayer) || 1));
  return {
    phase: "lobby",
    players: ps,
    roundsPerPlayer: rpp,
    roundTimeSec: Math.max(5, Number(roundTimeSec) || DEFAULT_ROUND_TIME_SEC),
    totalRounds: ps.length * rpp,
    roundIndex: -1,
    drawerQueue: ps.map((p) => p.id),
    drawerId: null,
    word: null,
    wordChoices: null,
    timeLeftSec: Math.max(5, Number(roundTimeSec) || DEFAULT_ROUND_TIME_SEC),
    elapsedSec: 0,
    hintCount: 0,
    guessedIds: [],
    guessLog: [],
    roundEndReason: null,
  };
}

function setupRound(state, rng) {
  const queue = state.drawerQueue;
  state.drawerId = queue.length ? queue[state.roundIndex % queue.length] : null;
  state.word = null;
  state.wordChoices = pickWords(3, rng).map((w) => w.word);
  state.guessedIds = [];
  state.guessLog = [];
  state.hintCount = 0;
  state.elapsedSec = 0;
  state.timeLeftSec = state.roundTimeSec;
  state.roundEndReason = null;
  state.phase = "choosing";
}

/** lobby -> choosing (first drawer). Resets scores. */
export function startGame(state, rng = Math.random) {
  if (!state || state.players.length < 2) return { ok: false, reason: "need at least 2 players" };
  for (const p of state.players) p.score = 0;
  state.drawerQueue = state.players.map((p) => p.id);
  state.totalRounds = state.players.length * state.roundsPerPlayer;
  state.roundIndex = 0;
  setupRound(state, rng);
  return { ok: true };
}

/** The drawer picks one of the offered words. */
export function chooseWord(state, playerId, word) {
  if (!state || state.phase !== "choosing") return { ok: false, reason: "not choosing" };
  if (String(playerId) !== state.drawerId) return { ok: false, reason: "only the drawer chooses" };
  const wanted = canonicalForm(word);
  const match = (state.wordChoices || []).find((c) => canonicalForm(c) === wanted);
  if (!match) return { ok: false, reason: "word not among choices" };
  state.word = match;
  state.phase = "drawing";
  state.timeLeftSec = state.roundTimeSec;
  state.elapsedSec = 0;
  state.hintCount = 0;
  return { ok: true, word: match };
}

/** How many hint letters should be visible at this elapsed time? */
export function hintRevealCount(word, elapsedSec, roundTimeSec) {
  const letters = letterIndices(word).length;
  if (letters === 0) return 0;
  let count = 0;
  for (const f of HINT_FRACTIONS) {
    if (elapsedSec >= f * roundTimeSec) count++;
  }
  return Math.min(count, Math.max(0, letters - 1));
}

function letterIndices(word) {
  const idx = [];
  const w = String(word || "");
  for (let i = 0; i < w.length; i++) if (/[a-z]/i.test(w[i])) idx.push(i);
  return idx;
}

/**
 * Reveal order: vowels first (left to right), then consonants (left to right).
 * Deterministic, and never reveals every letter via hintRevealCount's cap.
 */
export function hintRevealOrder(word) {
  const idx = letterIndices(word);
  const w = String(word || "").toLowerCase();
  const vowels = idx.filter((i) => "aeiou".includes(w[i]));
  const consonants = idx.filter((i) => !"aeiou".includes(w[i]));
  return [...vowels, ...consonants];
}

/** Pattern like "_a_a_a" for banana with 1 hint; spaces stay spaces. */
export function hintPattern(word, revealedCount = 0) {
  const w = String(word || "");
  const order = hintRevealOrder(w);
  const revealed = new Set(order.slice(0, Math.max(0, Math.floor(revealedCount) || 0)));
  let out = "";
  for (let i = 0; i < w.length; i++) {
    if (w[i] === " ") out += " ";
    else if (revealed.has(i)) out += w[i];
    else out += "_";
  }
  return out;
}

/** End the current drawing round. reason: "time" | "all-guessed". */
export function endRound(state, reason = "time") {
  if (!state || state.phase !== "drawing") return { ok: false };
  state.phase = "roundEnd";
  state.roundEndReason = reason;
  state.timeLeftSec = 0;
  return { ok: true, reason };
}

/**
 * Advance the clock. Returns events: [{type:"hint",count} | {type:"roundEnd",reason}].
 * No-op outside the drawing phase.
 */
export function tick(state, dtSec) {
  const events = [];
  if (!state || state.phase !== "drawing") return events;
  const dt = Math.max(0, Number(dtSec) || 0);
  state.elapsedSec += dt;
  state.timeLeftSec = Math.max(0, state.roundTimeSec - state.elapsedSec);
  const want = hintRevealCount(state.word, state.elapsedSec, state.roundTimeSec);
  if (want > state.hintCount) {
    state.hintCount = want;
    events.push({ type: "hint", count: want });
  }
  if (state.timeLeftSec <= 0) {
    endRound(state, "time");
    events.push({ type: "roundEnd", reason: "time" });
  }
  return events;
}

/**
 * Submit a guess (or chat line during drawing).
 * Returns { result } where result is one of:
 *  correct | close | wrong | already | blocked | chat | ignored
 * `chat` means "not a guess attempt" (drawer chatting, or outside drawing);
 * `blocked` means the drawer typed the secret word.
 */
export function submitGuess(state, playerId, rawText) {
  if (!state || !playerId) return { result: "ignored" };
  const pid = String(playerId);
  const text = String(rawText ?? "").trim();
  if (!text) return { result: "ignored" };
  if (state.phase !== "drawing") return { result: "chat" };

  if (pid === state.drawerId) {
    return { result: containsWord(text, state.word) ? "blocked" : "chat" };
  }
  // Late joiners who are not in this game's player list spectate/chat only.
  if (!state.players.some((p) => p.id === pid)) return { result: "chat" };
  if (state.guessedIds.includes(pid)) return { result: "already" };

  const chk = checkGuess(text, state.word);
  if (!chk.correct) return { result: chk.close ? "close" : "wrong" };

  const points = guessPoints(state.elapsedSec, state.roundTimeSec);
  const dPoints = drawerPoints(1);
  addScore(state, pid, points);
  addScore(state, state.drawerId, dPoints);
  state.guessedIds.push(pid);
  state.guessLog.push({ playerId: pid, points, drawerPoints: dPoints, elapsedSec: state.elapsedSec });

  const guessers = state.players.filter((p) => p.id !== state.drawerId);
  if (guessers.length > 0 && guessers.every((p) => state.guessedIds.includes(p.id))) {
    endRound(state, "all-guessed");
    return { result: "correct", points, drawerPoints: dPoints, roundEnded: true };
  }
  return { result: "correct", points, drawerPoints: dPoints };
}

function addScore(state, playerId, points) {
  const p = state.players.find((x) => x.id === playerId);
  if (p) p.score += points;
}

/**
 * Move on after roundEnd: next drawer (rotation) or gameEnd.
 * Returns { ok, gameEnd }.
 */
export function nextRound(state, rng = Math.random) {
  if (!state || state.phase !== "roundEnd") return { ok: false, gameEnd: false };
  if (state.roundIndex + 1 >= state.totalRounds) {
    state.phase = "gameEnd";
    return { ok: true, gameEnd: true };
  }
  state.roundIndex++;
  setupRound(state, rng);
  return { ok: true, gameEnd: false };
}

/** Drawer player object or null. */
export function drawerOf(state) {
  if (!state) return null;
  return state.players.find((p) => p.id === state.drawerId) || null;
}

/**
 * Snapshot safe to broadcast to everyone. The word is included ONLY when
 * `forDrawer` is true or the round/game has ended (the reveal). Word choices
 * are included only for the drawer during the choosing phase.
 * `nowMs` (Date.now()-style) adds deadlineAt so late joiners can sync timers.
 */
export function publicSnapshot(state, { forDrawer = false, nowMs = null } = {}) {
  const ended = state.phase === "roundEnd" || state.phase === "gameEnd";
  const drawer = drawerOf(state);
  const snap = {
    phase: state.phase,
    roundIndex: state.roundIndex,
    totalRounds: state.totalRounds,
    roundsPerPlayer: state.roundsPerPlayer,
    drawerId: state.drawerId,
    drawerName: drawer ? drawer.name : null,
    roundTimeSec: state.roundTimeSec,
    timeLeftSec: Math.round(state.timeLeftSec),
    elapsedSec: Math.round(state.elapsedSec),
    players: state.players.map((p) => ({ id: p.id, name: p.name, score: p.score })),
    guessedIds: [...state.guessedIds],
    hintCount: state.hintCount,
    wordLength: state.word ? state.word.length : 0,
    hintPattern: null,
    roundEndReason: state.roundEndReason,
  };
  if (state.word && state.phase === "drawing") {
    snap.hintPattern = hintPattern(state.word, state.hintCount);
  }
  if (state.word && (forDrawer || ended)) snap.word = state.word;
  if (forDrawer && state.phase === "choosing") snap.wordChoices = [...(state.wordChoices || [])];
  if (ended && state.word) snap.hintPattern = state.word;
  if (state.phase === "drawing" && nowMs != null) {
    snap.deadlineAt = nowMs + Math.round(state.timeLeftSec * 1000);
  }
  return snap;
}
