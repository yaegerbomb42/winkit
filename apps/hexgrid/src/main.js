// HexGrid UI wiring: modes, SVG rendering, animation, AI turns, daily,
// online (host-authoritative WonderMP), sound, undo, replay, leaderboard.
import {
  createState, applyMove, legalMoves, isLegalMove, cloneState, cloneCells,
  serializeState, deserializeState, cellCount, orbCount, PLAYER_PRESETS,
} from "./game.js";
import { chooseMove } from "./ai.js";
import { axialToPixel, hexCorners, hexBoard, keyOf } from "./hex.js";
import { generateDaily, localDateString, updateStreak, dailyScore, dailyOutcome } from "./daily.js";
import {
  buildSnapshot, parseSnapshot, validateIncomingMove, parseRoomCode,
  slotForPlayerId, playerDefsFromRoom, GAME_SLUG,
} from "./net.js";

const $ = (id) => document.getElementById(id);
const SVGNS = "http://www.w3.org/2000/svg";
const SIZE = 36;
const REDUCED = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const STEP_MS = REDUCED ? 50 : 260;

const boardEl = $("board");
const replayBoardEl = $("replayBoard");
const msgEl = $("msg");
const turnEl = $("turnText");
const scoresEl = $("scoresList");

let mode = "solo";
let state = null;
let displayCells = null;
let animating = false;
let session = 0;
let replayFrames = [];
let moveLog = [];
let undoStack = [];
let dailyMovesUsed = 0;
let dailyDate = localDateString();
let dailyRecorded = false;
let dailyLimitReached = false;
let startedOnline = false;
let myReady = false;
let mp = null;
let pillMounted = false;
let replayIdx = 0;
let replayTimer = null;

// ---------- tiny helpers ----------
function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }
function setMsg(text) { if (msgEl) msgEl.textContent = text; }
function playerName(i) { return state && state.players[i] ? state.players[i].name : `Player ${i + 1}`; }
function preset(i) { return PLAYER_PRESETS[i % PLAYER_PRESETS.length]; }
function getName(fallback = "Player") {
  const v = ($("nameInput") && $("nameInput").value || "").trim();
  return (v || localStorage.getItem("hexgrid_name") || fallback).slice(0, 24);
}
function mySlot() {
  if (!mp || !mp.room) return -1;
  return slotForPlayerId(mp.room, mp.playerId);
}
function isMyTurnOnline() {
  return mode === "online" && startedOnline && state && state.status !== "finished" && mySlot() === state.current;
}

// ---------- audio ----------
let audioCtx = null;
let muted = false;
try { muted = localStorage.getItem("hexgrid_muted") === "1"; } catch { muted = false; }
function ensureAudio() {
  if (audioCtx) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  } catch { audioCtx = null; }
}
function tone(freq, dur = 0.12, type = "sine", gain = 0.12, slideTo = null, when = 0) {
  if (muted || !audioCtx) return;
  try {
    const t0 = audioCtx.currentTime + when;
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t0 + dur);
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(audioCtx.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.02);
  } catch { /* audio is best-effort */ }
}
function sfxPlace() { ensureAudio(); tone(540, 0.09, "sine", 0.12, 700); }
function sfxPop(wave) {
  ensureAudio();
  const base = Math.min(920, 280 + (wave || 1) * 55);
  tone(base, 0.16, "sawtooth", 0.10, 130);
  tone(base * 1.5, 0.10, "triangle", 0.07, 240);
}
function sfxWin() { ensureAudio(); [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.18, "triangle", 0.12, null, i * 0.11)); }
function sfxLose() { ensureAudio(); [392, 330, 262].forEach((f, i) => tone(f, 0.18, "triangle", 0.10, null, i * 0.12)); }
function sfxClick() { ensureAudio(); tone(660, 0.05, "sine", 0.06); }
function updateMuteBtn() {
  const b = $("btnMute");
  if (b) { b.textContent = muted ? "🔇 Sound off" : "🔊 Sound on"; b.setAttribute("aria-pressed", String(muted)); }
}

// ---------- SVG board rendering ----------
function boardViewBox(radius = 4) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of hexBoard(radius)) {
    const p = axialToPixel(c.q, c.r, SIZE);
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const pad = SIZE * 1.15;
  return `${minX - pad} ${minY - pad} ${maxX - minX + pad * 2} ${maxY - minY + pad * 2}`;
}

const ORB_PATTERNS = {
  1: [[0, 0]],
  2: [[-0.30, 0], [0.30, 0]],
  3: [[0, -0.30], [-0.28, 0.24], [0.28, 0.24]],
  4: [[-0.28, -0.28], [0.28, -0.28], [-0.28, 0.28], [0.28, 0.28]],
  5: [[-0.30, -0.28], [0.30, -0.28], [0, 0], [-0.30, 0.30], [0.30, 0.30]],
  6: [[-0.32, -0.30], [0, -0.34], [0.32, -0.30], [-0.32, 0.30], [0, 0.34], [0.32, 0.30]],
};

function el(tag, attrs = {}) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

function orbShape(shape, cx, cy, s, fill) {
  if (shape === "triangle") {
    const pts = `${cx},${cy - s} ${cx - s * 0.9},${cy + s * 0.75} ${cx + s * 0.9},${cy + s * 0.75}`;
    return el("polygon", { points: pts, fill, stroke: "rgba(0,0,0,.45)", "stroke-width": 1.2 });
  }
  if (shape === "diamond") {
    const pts = `${cx},${cy - s} ${cx + s * 0.85},${cy} ${cx},${cy + s} ${cx - s * 0.85},${cy}`;
    return el("polygon", { points: pts, fill, stroke: "rgba(0,0,0,.45)", "stroke-width": 1.2 });
  }
  if (shape === "square") {
    return el("rect", { x: cx - s * 0.8, y: cy - s * 0.8, width: s * 1.6, height: s * 1.6, rx: 2, fill, stroke: "rgba(0,0,0,.45)", "stroke-width": 1.2 });
  }
  return el("circle", { cx, cy, r: s, fill, stroke: "rgba(0,0,0,.45)", "stroke-width": 1.2 });
}

/**
 * Render a cells map into an SVG. interactive=true wires hover/click via delegation attrs.
 */
function renderBoard(svgEl, cells, { interactive = false, highlightKey = null, forState = null } = {}) {
  if (!svgEl || !cells) return;
  svgEl.setAttribute("viewBox", boardViewBox((forState && forState.radius) || 4));
  while (svgEl.firstChild) svgEl.removeChild(svgEl.firstChild);

  const sorted = Object.values(cells).sort((a, b) => (a.r - b.r) || (a.q - b.q));
  const currentOwner = forState && forState.status !== "finished" ? forState.current : -1;

  for (const cell of sorted) {
    const p = axialToPixel(cell.q, cell.r, SIZE);
    const g = el("g", { class: "cell", "data-key": cell.key });
    if (interactive) {
      g.setAttribute("tabindex", "0");
      g.setAttribute("role", "button");
      const who = cell.owner >= 0 ? ` owned by ${playerName(cell.owner)}, ${cell.orbs} orb${cell.orbs === 1 ? "" : "s"}` : ", empty";
      const legalHint = forState && isLegalForHuman(cell) ? " Tap to play here." : "";
      g.setAttribute("aria-label", `Hex ${cell.q},${cell.r}${who}, capacity ${cell.capacity}.${legalHint}`);
      g.setAttribute("focusable", "true");
    }
    const corners = hexCorners(p.x, p.y, SIZE * 0.96);
    const pts = corners.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
    let fill = "#182032";
    let stroke = "#2b3a55";
    let strokeWidth = 1.4;
    if (cell.owner >= 0) {
      fill = preset(cell.owner).fill;
      stroke = preset(cell.owner).deep;
    }
    const critical = cell.owner >= 0 && cell.orbs === cell.capacity - 1 && cell.capacity > 1;
    if (critical) { stroke = "#ffffff"; strokeWidth = 2.4; }
    if (highlightKey === cell.key) { stroke = "#ffffff"; strokeWidth = 3.4; }

    const poly = el("polygon", {
      points: pts, fill, stroke, "stroke-width": strokeWidth, class: critical ? "hexcrit" : "hex",
      "stroke-linejoin": "round",
    });
    g.appendChild(poly);
    if (critical) poly.classList.add("critical");

    // Orbs as shape markers (colourblind-friendly).
    if (cell.owner >= 0 && cell.orbs > 0) {
      const pr = preset(cell.owner);
      const pat = ORB_PATTERNS[Math.min(6, cell.orbs)] || ORB_PATTERNS[6];
      for (const [ox, oy] of pat) {
        g.appendChild(orbShape(pr.shape, p.x + ox * SIZE, p.y + oy * SIZE, SIZE * 0.20, "#ffffff"));
      }
      // capacity label tiny in corner for critical cells
      if (critical) {
        const t = el("text", { x: p.x + SIZE * 0.52, y: p.y - SIZE * 0.52, class: "captext" });
        t.textContent = "!";
        g.appendChild(t);
      }
    }
    // Ghost preview for the player to move.
    if (interactive && forState && isLegalForHuman(cell) && cell.owner === currentOwner && cell.orbs >= 1) {
      const pr = preset(currentOwner);
      const ghost = orbShape(pr.shape, p.x, p.y, SIZE * 0.20, pr.fill);
      ghost.setAttribute("class", "ghost");
      g.appendChild(ghost);
    }
    const title = el("title", {});
    title.textContent = `(${cell.q}, ${cell.r}) ${cell.owner >= 0 ? `${playerName(cell.owner)} · ${cell.orbs}/${cell.capacity}` : `empty · capacity ${cell.capacity}`}`;
    g.appendChild(title);
    svgEl.appendChild(g);
  }
}

function isLegalForHuman(cell) {
  if (!state || state.status === "finished" || animating) return false;
  if (mode === "online") return isMyTurnOnline() && (cell.owner === -1 || cell.owner === state.current);
  const cur = state.players[state.current];
  if (cur && cur.ai) return false;
  return cell.owner === -1 || cell.owner === state.current;
}

function currentCells() {
  return displayCells || (state ? state.cells : null);
}

function renderAll(highlightKey = null) {
  renderBoard(boardEl, currentCells(), { interactive: true, highlightKey, forState: state });
  renderScores();
  renderTurn();
  updateButtons();
}

function renderScores() {
  if (!state || !scoresEl) return;
  scoresEl.innerHTML = "";
  const everyoneMoved = state.players.every((p) => p.moves > 0);
  state.players.forEach((p, i) => {
    const pr = preset(i);
    const li = document.createElement("li");
    li.className = "score" + (state.current === i && state.status !== "finished" ? " active" : "") + (!p.alive && everyoneMoved ? " out" : "");
    const tag = p.ai ? "AI" : (mode === "online" ? (i === mySlot() ? "You" : "Online") : "Human");
    const hostTag = mode === "online" && mp && mp.room && i === slotForPlayerId(mp.room, mp.room.hostId) ? " · host" : "";
    li.innerHTML = "";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = pr.fill;
    dot.textContent = pr.symbol;
    dot.setAttribute("aria-hidden", "true");
    const main = document.createElement("span");
    main.className = "score-main";
    const nameLine = document.createElement("strong");
    nameLine.textContent = `${p.name}`;
    const sub = document.createElement("span");
    sub.className = "score-sub";
    sub.textContent = `${tag}${hostTag} · ${cellCount(state, i)} cells · ${orbCount(state, i)} orbs`;
    main.append(nameLine, sub);
    li.append(dot, main);
    if (state.status === "finished" && state.winner === i) {
      const badge = document.createElement("span"); badge.className = "badge win"; badge.textContent = "Winner";
      li.append(badge);
    } else if (everyoneMoved && !p.alive) {
      const badge = document.createElement("span"); badge.className = "badge outb"; badge.textContent = "Out";
      li.append(badge);
    } else if (state.current === i && state.status !== "finished") {
      const badge = document.createElement("span"); badge.className = "badge turnb"; badge.textContent = "Turn";
      li.append(badge);
    }
    scoresEl.append(li);
  });
}

function renderTurn() {
  if (!turnEl || !state) return;
  if (state.status === "finished") {
    const w = state.winner;
    turnEl.textContent = w !== null && w !== undefined ? `🏆 ${playerName(w)} wins!` : "Game over";
    return;
  }
  if (mode === "online" && !startedOnline) {
    turnEl.textContent = "Online lobby — waiting for the host to start.";
    return;
  }
  const cur = state.players[state.current];
  const pr = preset(state.current);
  let suffix = "";
  if (mode === "online") suffix = isMyTurnOnline() ? " — your move!" : " — waiting…";
  else if (cur && cur.ai) suffix = " (AI thinking…)";
  else suffix = " to move";
  turnEl.textContent = `${pr.symbol} ${cur ? cur.name : ""}${suffix}`;
  if (mode === "daily" && state.status !== "finished") {
    const left = Math.max(0, (state.moveLimit || 0) - dailyMovesUsed);
    turnEl.textContent += ` · ${left} move${left === 1 ? "" : "s"} left`;
  }
}

function updateButtons() {
  const btnUndo = $("btnUndo");
  const canUndo = !animating && undoStack.length > 0 && state && state.status !== "finished"
    && (mode === "solo" || mode === "hotseat")
    && !(mode === "solo" && state.players[state.current] && state.players[state.current].ai);
  if (btnUndo) btnUndo.disabled = !canUndo;
  const btnReplay = $("btnReplay");
  if (btnReplay) btnReplay.disabled = replayFrames.length < 2 || animating;
  const btnNew = $("btnNewGame");
  if (btnNew) btnNew.style.display = mode === "online" ? "none" : "";
}

// ---------- animation ----------
async function playSteps(steps, sessionToken) {
  animating = true;
  updateButtons();
  let first = true;
  for (const step of steps) {
    if (sessionToken !== session) return false;
    displayCells = cloneCells(step.cells || {});
    renderAll(step.type === "explode" ? step.key : null);
    if (step.type === "place") sfxPlace();
    else sfxPop(step.wave);
    await delay(first ? 90 : STEP_MS);
    first = false;
  }
  animating = false;
  return true;
}

// ---------- game flow (local modes) ----------
function recordFrame() {
  replayFrames.push(cloneCells(state.cells));
}

function pushUndo(kind /* 'human'|'any' */) {
  if (mode === "online" || mode === "daily") return;
  if (mode === "solo" && kind !== "human") return;
  undoStack.push({
    snapshot: serializeState(state),
    framesLen: replayFrames.length,
    logLen: moveLog.length,
  });
  if (undoStack.length > 60) undoStack.shift();
}

async function performLocalMove(key, { byAI = false } = {}) {
  const sess = session;
  const mover = state.current;
  const result = applyMove(state, key);
  if (!result.ok) { setMsg("That cell is not yours to play."); return false; }
  if (!byAI) pushUndo("human");
  const finished = result.state.status === "finished";
  const okPlay = await playSteps(result.steps, sess);
  if (!okPlay || sess !== session) return false;
  state = result.state;
  displayCells = cloneCells(state.cells);
  moveLog.push({ player: mover, key });
  recordFrame();
  if (mode === "daily" && mover === 0 && !byAI) {
    dailyMovesUsed += 1;
    if (!finished && dailyMovesUsed >= (state.moveLimit || 999)) dailyLimitReached = true;
  }
  renderAll();
  return true;
}

async function maybeAiTurns() {
  const sess = session;
  while (state && state.status !== "finished" && state.players[state.current] && state.players[state.current].ai) {
    if (sess !== session) return;
    renderTurn();
    await delay(REDUCED ? 60 : 520);
    if (sess !== session || !state || state.status === "finished") return;
    const diff = state.players[state.current].difficulty || "medium";
    const pick = chooseMove(state, diff, Math.random);
    if (!pick) break;
    const ok = await performLocalMove(pick, { byAI: true });
    if (!ok) break;
    if (state.status === "finished") break;
  }
  if (sess !== session || !state) return;
  if (state.status === "finished") { await finishLocalGame(); return; }
  if (mode === "daily" && dailyLimitReached) {
    await finishLocalGame();
    return;
  }
  renderAll();
}

async function handleCellPlay(key) {
  if (animating || !state || state.status === "finished") return;
  ensureAudio();
  // Fire-and-forget resume: awaiting it can hang in headless/no-audio browsers.
  if (audioCtx && audioCtx.state === "suspended") { try { const p = audioCtx.resume(); if (p && p.catch) p.catch(() => {}); } catch { /* noop */ } }

  if (mode === "online") { await onlineCellPlay(key); return; }

  const sess = session;
  const cur = state.players[state.current];
  if (cur && cur.ai) { setMsg("Wait for the AI to move."); return; }
  if (!isLegalMove(state, key)) {
    const owner = state.cells[key] ? state.cells[key].owner : -2;
    setMsg(owner >= 0 ? `That hex belongs to ${playerName(owner)}.` : "You can't play there.");
    return;
  }
  const ok = await performLocalMove(key);
  if (!ok || sess !== session) return;
  if (state.status === "finished") { await finishLocalGame(); return; }
  await maybeAiTurns();
}

async function finishLocalGame() {
  renderAll();
  if (state.status === "finished") {
    const won = state.winner === 0;
    if (mode === "solo") setMsg(won ? "You captured the board — victory!" : `${playerName(state.winner)} wins this one.`);
    else if (mode === "hotseat") setMsg(`${playerName(state.winner)} wins! Use Replay to relive the chain reactions.`);
    else if (mode === "daily") await recordDailyResult(state.winner === 0);
    if (won || mode !== "solo") sfxWin(); else sfxLose();
  } else if (mode === "daily" && dailyLimitReached) {
    // Move limit reached without an elimination: territory decides.
    const won = dailyOutcome({
      status: state.status, winner: state.winner,
      myCells: cellCount(state, 0), oppCells: cellCount(state, 1),
    });
    if (!dailyRecorded) {
      await recordDailyResult(won);
      if (won) sfxWin(); else sfxLose();
    }
  }
  renderAll();
  renderDailyInfo();
}

// ---------- daily ----------
function loadDailyStreak() {
  try {
    const raw = localStorage.getItem("hexgrid_streak");
    return raw ? JSON.parse(raw) : { streak: 0, best: 0, lastDate: null };
  } catch { return { streak: 0, best: 0, lastDate: null }; }
}
function saveDailyStreak(s) {
  try { localStorage.setItem("hexgrid_streak", JSON.stringify(s)); } catch { /* noop */ }
}
function dailyResultKey(date) { return `hexgrid_daily_result:${date}`; }

function renderDailyInfo() {
  const info = $("dailyInfo");
  const streak = loadDailyStreak();
  const recorded = (() => { try { return localStorage.getItem(dailyResultKey(dailyDate)); } catch { return null; } })();
  if (info) {
    info.textContent = `Puzzle ${dailyDate} · ${state && mode === "daily" ? state.moveLimit : generateDaily(dailyDate).moveLimit} of your moves vs the Daily AI — hold more hexes than it when moves run out (or eliminate it sooner). Chain flips near-critical (pulsing white) hexes to engulf it.`;
  }
  const stEl = $("dailyStreak");
  if (stEl) stEl.textContent = `Streak: ${streak.streak} day${streak.streak === 1 ? "" : "s"} · Best: ${streak.best}${recorded ? " · Result recorded today ✓" : ""}`;
}

async function recordDailyResult(won) {
  if (dailyRecorded) return;
  dailyRecorded = true;
  const myCells = cellCount(state, 0);
  const oppCells = cellCount(state, 1);
  const score = dailyScore({
    won, movesUsed: dailyMovesUsed, moveLimit: state.moveLimit,
    myCells, oppCells, myOrbs: orbCount(state, 0), oppOrbs: orbCount(state, 1),
  });
  const prev = loadDailyStreak();
  const next = updateStreak(prev, dailyDate, won);
  saveDailyStreak(next);
  try { localStorage.setItem(dailyResultKey(dailyDate), JSON.stringify({ won, score, movesUsed: dailyMovesUsed })); } catch { /* noop */ }
  const eliminated = state.status === "finished";
  setMsg(won
    ? (eliminated
      ? `Daily puzzle solved — Daily AI eliminated in ${dailyMovesUsed} moves! Score ${score}. Streak ${next.streak} 🔥`
      : `Daily won on territory ${myCells}–${oppCells} hexes! Score ${score}. Streak ${next.streak} 🔥`)
    : (eliminated
      ? `The Daily AI eliminated you. Score ${score}. Try tomorrow's puzzle.`
      : `Out of moves — Daily AI holds more territory ${oppCells}–${myCells}. Score ${score}. Try tomorrow's puzzle.`));
  await postScore(score, `Daily ${dailyDate}`, won);
  renderLocalLeaderboard();
}

function loadLocalScores() {
  try {
    const raw = localStorage.getItem("hexgrid_local_scores");
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function saveLocalScore(entry) {
  const arr = loadLocalScores();
  arr.unshift(entry);
  const trimmed = arr.slice(0, 30);
  try { localStorage.setItem("hexgrid_local_scores", JSON.stringify(trimmed)); } catch { /* noop */ }
  return trimmed;
}

async function postScore(score, meta, won) {
  const entry = {
    game: GAME_SLUG,
    player: getName("Player").slice(0, 24),
    score: Math.round(score),
    meta: String(meta).slice(0, 40),
    createdAt: new Date().toISOString(),
  };
  const api = window.YAEGER_API;
  if (!api) { saveLocalScore(entry); return entry; }
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(`${api}/games/scores?game=${GAME_SLUG}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game: entry.game, player: entry.player, score: entry.score, meta: entry.meta }),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json().catch(() => ({}));
    // The API bridge resolves unreachable-API calls with a synthetic offline
    // payload instead of rejecting; treat that as offline so the local
    // fallback leaderboard below is what actually persists the score.
    if (data && data.offline) { saveLocalScore(entry); return entry; }
    return (data && data.entry) || entry;
  } catch {
    saveLocalScore(entry);
    return entry;
  }
}

function renderLeaderboardRows(list) {
  const ul = $("lbList");
  if (!ul) return;
  ul.innerHTML = "";
  const rows = (list || []).slice(0, 10);
  if (!rows.length) {
    const li = document.createElement("li"); li.className = "lb-empty"; li.textContent = "No daily scores yet — solve today's puzzle!";
    ul.append(li); return;
  }
  rows.forEach((e, i) => {
    const li = document.createElement("li");
    li.className = "lb-row";
    const rank = document.createElement("span"); rank.className = "lb-rank"; rank.textContent = `${i + 1}.`;
    const who = document.createElement("span"); who.className = "lb-who";
    who.textContent = `${e.player || "Player"}${e.meta ? ` · ${e.meta}` : ""}`;
    const sc = document.createElement("strong"); sc.className = "lb-score"; sc.textContent = `${Math.round(e.score || 0)}`;
    li.append(rank, who, sc);
    ul.append(li);
  });
}
function renderLocalLeaderboard() {
  renderLeaderboardRows(loadLocalScores());
}

async function refreshLeaderboard() {
  const api = window.YAEGER_API;
  const status = $("lbStatus");
  if (!api) { renderLocalLeaderboard(); if (status) status.textContent = "Offline — showing saved scores."; return; }
  if (status) status.textContent = "Loading…";
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(`${api}/games/scores?game=${GAME_SLUG}`, { signal: ctrl.signal });
    clearTimeout(t);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data && data.offline) {
      renderLocalLeaderboard();
      if (status) status.textContent = "Offline — showing saved scores.";
      return;
    }
    const scores = Array.isArray(data.scores) ? data.scores : [];
    // Merge local-only entries so offline results stay visible.
    const merged = [...scores, ...loadLocalScores()].sort((a, b) => (b.score || 0) - (a.score || 0));
    renderLeaderboardRows(merged);
    if (status) status.textContent = scores.length ? "Live leaderboard" : "No live scores yet — showing saved.";
  } catch {
    renderLocalLeaderboard();
    if (status) status.textContent = "Offline — showing saved scores.";
  }
}

// ---------- starting games ----------
function freshLocalState(playerDefs, opts = {}) {
  session += 1;
  state = createState({ playerDefs, radius: 4, ...opts });
  displayCells = cloneCells(state.cells);
  replayFrames = [cloneCells(state.cells)];
  moveLog = [];
  undoStack = [];
  animating = false;
  startedOnline = false;
  dailyMovesUsed = 0;
  dailyLimitReached = false;
  dailyRecorded = false;
  renderAll();
}

function startSolo() {
  ensureAudio();
  const you = getName("You");
  const nOpp = parseInt($("soloOpponents").value || "1", 10);
  const diff = $("soloDifficulty").value || "medium";
  const diffLabel = diff[0].toUpperCase() + diff.slice(1);
  const defs = [{ name: you, human: true }];
  for (let i = 0; i < nOpp; i++) defs.push({ name: `${diffLabel} AI ${i + 1}`, human: false, ai: true, difficulty: diff });
  freshLocalState(defs, { kind: "solo" });
  setMsg(`New game: ${you} vs ${nOpp} AI. Tap a hex to place an orb.`);
}

function hotNames() {
  const n = parseInt($("hotPlayerCount").value || "2", 10);
  const names = [];
  for (let i = 0; i < n; i++) {
    const inp = $(`hotName${i}`);
    const fallback = `Player ${i + 1}`;
    names.push(((inp && inp.value || "").trim() || fallback).slice(0, 24));
  }
  return names;
}

function startHotseat() {
  ensureAudio();
  const defs = hotNames().map((name) => ({ name, human: true }));
  freshLocalState(defs, { kind: "hotseat" });
  setMsg("Hot-seat game started. Pass the device each turn.");
}

function startDaily() {
  ensureAudio();
  dailyDate = localDateString();
  const puzzle = generateDaily(dailyDate);
  const defs = puzzle.playerDefs.map((d, i) => i === 0 ? { ...d, name: getName("You") } : d);
  freshLocalState(defs, { initial: puzzle.initial, moveLimit: puzzle.moveLimit, kind: "daily" });
  try { dailyRecorded = !!localStorage.getItem(dailyResultKey(dailyDate)); } catch { dailyRecorded = false; }
  renderDailyInfo();
  setMsg(dailyRecorded
    ? "Daily puzzle restarted for practice — today's recorded result stands."
    : `Daily puzzle ${dailyDate}: hold more hexes than the Daily AI after ${puzzle.moveLimit} of your moves — or eliminate it sooner.`);
}

function renderHotNameInputs() {
  const wrap = $("hotNames");
  if (!wrap) return;
  const n = parseInt($("hotPlayerCount").value || "2", 10);
  const prev = [];
  for (let i = 0; i < 4; i++) { const inp = $(`hotName${i}`); if (inp) prev[i] = inp.value; }
  wrap.innerHTML = "";
  for (let i = 0; i < n; i++) {
    const label = document.createElement("label");
    label.className = "field";
    label.htmlFor = `hotName${i}`;
    const pr = preset(i);
    label.innerHTML = `<span class="dot sm" style="background:${pr.fill}">${pr.symbol}</span> Player ${i + 1}`;
    const inp = document.createElement("input");
    inp.type = "text"; inp.id = `hotName${i}`; inp.maxLength = 24; inp.autocomplete = "off";
    inp.placeholder = `Player ${i + 1}`;
    if (prev[i]) inp.value = prev[i];
    label.append(inp);
    wrap.append(label);
  }
}

// ---------- undo ----------
function doUndo() {
  if (!undoStack.length || animating) return;
  ensureAudio();
  const entry = undoStack.pop();
  session += 1;
  const restored = deserializeState(entry.snapshot);
  if (!restored) return;
  state = restored;
  displayCells = cloneCells(state.cells);
  replayFrames = replayFrames.slice(0, entry.framesLen);
  moveLog = moveLog.slice(0, entry.logLen);
  animating = false;
  renderAll();
  setMsg("Undone — back to just before that move.");
  sfxClick();
}

// ---------- replay ----------
function openReplay() {
  if (replayFrames.length < 2) { setMsg("No moves to replay yet."); return; }
  replayIdx = replayFrames.length - 1;
  $("replayModal").hidden = false;
  renderReplayFrame();
  $("btnReplayClose").focus();
}
function closeReplay() {
  stopReplayPlay();
  $("replayModal").hidden = true;
}
function renderReplayFrame() {
  const frame = replayFrames[replayIdx];
  const desc = replayIdx === 0 ? "Start position" : (() => {
    const m = moveLog[replayIdx - 1];
    return m ? `${playerName(m.player)} played (${m.key.replace(",", ", ")})` : "Move";
  })();
  const label = $("replayLabel");
  if (label) label.textContent = `Step ${replayIdx} of ${replayFrames.length - 1} — ${desc}`;
  renderBoard(replayBoardEl, frame, { interactive: false, forState: state });
}
function stepReplay(dir) {
  replayIdx = Math.max(0, Math.min(replayFrames.length - 1, replayIdx + dir));
  renderReplayFrame();
}
function stopReplayPlay() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; }
  const b = $("btnReplayPlay"); if (b) b.textContent = "▶ Play";
}
function toggleReplayPlay() {
  if (replayTimer) { stopReplayPlay(); return; }
  if (replayIdx >= replayFrames.length - 1) replayIdx = 0;
  const b = $("btnReplayPlay"); if (b) b.textContent = "⏸ Pause";
  replayTimer = setInterval(() => {
    if (replayIdx >= replayFrames.length - 1) { stopReplayPlay(); return; }
    stepReplay(1);
  }, REDUCED ? 400 : 850);
}

// ---------- online ----------
function showLobby(show) {
  const box = $("lobbyBox");
  if (box) box.hidden = !show;
}

function renderLobby() {
  if (!mp || !mp.room) return;
  const room = mp.room;
  const codeEl = $("lobbyCode");
  if (codeEl) codeEl.textContent = mp.code || room.code || "—";
  const list = $("lobbyPlayers");
  if (list) {
    list.innerHTML = "";
    (room.players || []).forEach((p, i) => {
      const pr = preset(i);
      const li = document.createElement("li");
      li.className = "lobby-row";
      const dot = document.createElement("span");
      dot.className = "dot"; dot.style.background = pr.fill; dot.textContent = pr.symbol;
      const name = document.createElement("span");
      name.className = "lobby-name";
      const mine = p.id === mp.playerId;
      name.textContent = `${p.name || `Player ${i + 1}`}${mine ? " (you)" : ""}${p.host || room.hostId === p.id ? " · host" : ""}`;
      const st = document.createElement("span");
      st.className = "lobby-state";
      if (p.connected === false) st.textContent = "offline";
      else st.textContent = p.ready ? "ready ✓" : "not ready";
      li.append(dot, name, st);
      list.append(li);
    });
    for (let i = (room.players || []).length; i < 4; i++) {
      const li = document.createElement("li");
      li.className = "lobby-row empty";
      li.textContent = `Open slot ${i + 1} — share the invite link`;
      list.append(li);
    }
  }
  const me = (room.players || []).find((p) => p.id === mp.playerId);
  myReady = !!(me && me.ready);
  const btnReady = $("btnReady");
  if (btnReady) btnReady.textContent = myReady ? "✓ Ready — tap to unready" : "Set ready";
  const btnStart = $("btnStartOnline");
  if (btnStart) {
    const n = (room.players || []).filter((p) => p.connected !== false).length;
    const isHost = room.hostId === mp.playerId || mp.isHost;
    btnStart.disabled = !(isHost && n >= 2 && mp.online);
    btnStart.title = isHost ? (n >= 2 ? "Start the game for everyone in the room" : "Need at least 2 players") : "Only the host can start";
    btnStart.style.display = isHost ? "" : "none";
  }
  renderScores();
  renderTurn();
}

function setOnlineStatus(text) {
  const el = $("onlineStatus");
  if (el) el.textContent = text;
  if (mode === "online") setMsg(text);
}

async function joinOnline({ create = false, code = null } = {}) {
  ensureAudio();
  if (!window.WonderMP) { setOnlineStatus("Multiplayer client unavailable in this browser."); return; }
  if (mp) { try { mp.leave(); } catch { /* noop */ } mp = null; }
  const name = getName("Player");
  try { localStorage.setItem("hexgrid_name", name); } catch { /* noop */ }
  setOnlineStatus(create ? "Creating a room…" : "Joining room…");
  showLobby(true);
  const opts = {
    game: GAME_SLUG,
    name,
    maxPlayers: 4,
    onRoom(room) {
      renderLobby();
      // If I just became host mid-game, re-broadcast authoritative state.
      if (mp && mp.isHost && startedOnline && state && mode === "online") {
        const sig = `${state.totalMoves}:${(room.players || []).length}`;
        if (joinOnline._lastSig !== sig) {
          joinOnline._lastSig = sig;
          mp.setState(buildSnapshot(state, { phase: state.status === "finished" ? "finished" : "playing" }));
        }
      }
    },
    onMsg(m) { handleOnlineMsg(m); },
    onState(data, from) { handleOnlineState(data, from); },
    onStatus(s) { handleOnlineStatus(s); },
  };
  if (code) opts.code = code;
  mp = create ? await window.WonderMP.create(opts) : await window.WonderMP.join(opts);
  if (!pillMounted && window.WonderMP.mountPill) {
    try { window.WonderMP.mountPill(mp, { label: "HexGrid" }); pillMounted = true; } catch { /* noop */ }
  }
  if (!mp.online) {
    setOnlineStatus("Multiplayer server unreachable — you're playing solo locally. Use the Solo tab to start a game vs AI.");
    renderLobby();
    return;
  }
  setOnlineStatus(`In room ${mp.code} — set ready, then the host starts when everyone's in.`);
  renderLobby();
}

function handleOnlineStatus(s) {
  if (!s) return;
  if (s.hostLeft) {
    setOnlineStatus(s.newHostId === (mp && mp.playerId)
      ? "The host left — you are now the host. Continuing the game."
      : "The host left; a new host was chosen. Continuing…");
    if (mp && s.newHostId === mp.playerId && startedOnline && state && mode === "online") {
      mp.setState(buildSnapshot(state, { phase: state.status === "finished" ? "finished" : "playing" }));
    }
    renderLobby();
  } else if (s.closed) {
    setOnlineStatus("Room closed by the host.");
  } else if (s.online === false) {
    setOnlineStatus("Connection lost — continuing locally with the current board.");
  } else if (s.online) {
    setOnlineStatus(`Connected · room ${s.code || (mp && mp.code) || ""}`);
  }
  renderLobby();
}

async function handleOnlineMsg(m) {
  if (!m || m.event !== "move") return;
  if (!mp || !mp.isHost || mode !== "online" || !startedOnline || !state) return;
  // Queue behind any in-flight host animation so turn checks use the settled board.
  while (animating) await delay(80);
  if (!state || state.status === "finished") return;
  const data = m.data || {};
  const senderSlot = slotForPlayerId(mp.room, m.from);
  // Host is authoritative: the sender must be the player whose turn it is.
  if (senderSlot < 0 || senderSlot !== state.current) {
    mp.setState(buildSnapshot(state, {}));
    return;
  }
  const key = validateIncomingMove(state, { ...data, playerIndex: senderSlot });
  if (!key) { mp.setState(buildSnapshot(state, {})); return; }
  await performHostMove(key, data);
}

async function performHostMove(key, moveData) {
  const sess = session;
  const mover = state.current;
  const result = applyMove(state, key);
  if (!result.ok) return;
  const okPlay = await playSteps(result.steps, sess);
  if (!okPlay || sess !== session) return;
  state = result.state;
  displayCells = cloneCells(state.cells);
  moveLog.push({ player: mover, key });
  recordFrame();
  renderAll();
  if (mp && mp.online && mp.isHost) {
    mp.setState(buildSnapshot(state, {
      phase: state.status === "finished" ? "finished" : "playing",
      lastMove: { q: state.cells[key] ? state.cells[key].q : (moveData.q ?? 0), r: state.cells[key] ? state.cells[key].r : (moveData.r ?? 0), key, player: mover },
    }));
  }
  if (state.status === "finished") {
    setMsg(state.winner === mySlot() ? "🏆 You win online!" : `${playerName(state.winner)} wins online.`);
    sfxWin();
  }
}

function handleOnlineState(data, from) {
  const parsed = parseSnapshot(data);
  if (!parsed || !parsed.state) return;
  // Only accept snapshots from the room host (or when I am not host).
  if (mp && mp.room && mp.room.hostId && from && from !== mp.room.hostId && !mp.isHost) {
    // Unexpected sender; ignore to stay authoritative-safe.
    return;
  }
  const prevCells = state ? state.cells : null;
  state = parsed.state;
  startedOnline = true;
  displayCells = cloneCells(state.cells);
  if (!prevCells || JSON.stringify(Object.values(prevCells).map((c) => [c.key, c.owner, c.orbs])) !== JSON.stringify(Object.values(state.cells).map((c) => [c.key, c.owner, c.orbs]))) {
    if (replayFrames.length === 0) replayFrames = [cloneCells(state.cells)];
    else recordFrame();
    if (parsed.lastMove) moveLog.push({ player: parsed.lastMove.player ?? state.current, key: parsed.lastMove.key || keyOf(parsed.lastMove.q, parsed.lastMove.r) });
  }
  renderAll();
  if (state.status === "finished") {
    setMsg(state.winner === mySlot() ? "🏆 You win online!" : `${playerName(state.winner)} wins online.`);
  }
}

async function onlineCellPlay(key) {
  if (!startedOnline || !state) { setMsg("Waiting for the host to start the online game."); return; }
  if (!isMyTurnOnline()) { setMsg(`It's ${playerName(state.current)}'s turn — waiting.`); return; }
  if (!isLegalMove(state, key)) { setMsg("That cell is not yours to play."); return; }
  const cell = state.cells[key];
  if (mp && mp.isHost) {
    await performHostMove(key, { q: cell.q, r: cell.r });
  } else if (mp && mp.online) {
    const sent = mp.send("move", { q: cell.q, r: cell.r, key, playerIndex: mySlot() });
    setMsg(sent ? "Move sent to the host…" : "Couldn't send your move — host unreachable.");
  } else {
    setMsg("Multiplayer offline — start a Solo game instead.");
  }
}

function startOnlineGame() {
  if (!mp || !mp.room) return;
  const defs = playerDefsFromRoom(mp.room);
  if (!defs) { setOnlineStatus("Need at least 2 players in the room to start."); return; }
  session += 1;
  state = createState({ playerDefs: defs, radius: 4, kind: "online" });
  displayCells = cloneCells(state.cells);
  replayFrames = [cloneCells(state.cells)];
  moveLog = []; undoStack = []; animating = false;
  startedOnline = true;
  joinOnline._lastSig = null;
  if (mp.isHost) mp.setState(buildSnapshot(state, { phase: "playing" }));
  renderAll();
  setOnlineStatus("Game started — good luck!");
  setMsg(`${playerName(state.current)} moves first.`);
}

// ---------- mode switching ----------
function setMode(next) {
  mode = next;
  document.querySelectorAll("[data-mode-tab]").forEach((b) => {
    const active = b.dataset.modeTab === next;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });
  ["solo", "hotseat", "daily", "online"].forEach((m) => {
    const panel = $(`panel-${m}`);
    if (panel) panel.hidden = m !== next;
  });
  const undoBtn = $("btnUndo");
  if (undoBtn) undoBtn.style.display = (next === "solo" || next === "hotseat") ? "" : "none";
  if (next === "daily") renderDailyInfo();
  if (next === "online") renderLobby();
  renderTurn();
  updateButtons();
}

// ---------- board interaction (delegation) ----------
function cellFromEvent(ev) {
  const t = ev.target;
  const g = t && t.closest ? t.closest("[data-key]") : null;
  return g ? g.getAttribute("data-key") : null;
}

boardEl.addEventListener("click", (ev) => {
  const key = cellFromEvent(ev);
  if (key) handleCellPlay(key);
});
boardEl.addEventListener("keydown", (ev) => {
  if (ev.key !== "Enter" && ev.key !== " ") return;
  const key = cellFromEvent(ev);
  if (key) { ev.preventDefault(); handleCellPlay(key); }
});
boardEl.addEventListener("mouseover", (ev) => {
  const key = cellFromEvent(ev);
  boardEl.querySelectorAll(".cell.preview").forEach((n) => n.classList.remove("preview"));
  if (key && state) {
    const cell = state.cells[key];
    if (cell && isLegalForHuman(cell)) {
      const g = boardEl.querySelector(`[data-key="${key}"]`);
      if (g) g.classList.add("preview");
    }
  }
});

// ---------- wiring ----------
function wire() {
  document.querySelectorAll("[data-mode-tab]").forEach((b) => {
    b.addEventListener("click", () => { ensureAudio(); sfxClick(); setMode(b.dataset.modeTab); });
  });
  $("btnStartSolo").addEventListener("click", startSolo);
  $("btnStartHot").addEventListener("click", startHotseat);
  $("btnStartDaily").addEventListener("click", startDaily);
  $("hotPlayerCount").addEventListener("change", renderHotNameInputs);
  $("btnUndo").addEventListener("click", doUndo);
  $("btnReplay").addEventListener("click", openReplay);
  $("btnNewGame").addEventListener("click", () => {
    if (mode === "solo") startSolo();
    else if (mode === "hotseat") startHotseat();
    else if (mode === "daily") startDaily();
  });
  $("btnMute").addEventListener("click", () => {
    muted = !muted;
    try { localStorage.setItem("hexgrid_muted", muted ? "1" : "0"); } catch { /* noop */ }
    updateMuteBtn();
    if (!muted) { ensureAudio(); sfxClick(); }
  });
  $("nameInput").addEventListener("change", (e) => {
    try { localStorage.setItem("hexgrid_name", e.target.value.trim().slice(0, 24)); } catch { /* noop */ }
  });
  $("btnRefreshLb").addEventListener("click", refreshLeaderboard);

  // Replay controls
  $("btnReplayClose").addEventListener("click", closeReplay);
  $("btnReplayPrev").addEventListener("click", () => { stopReplayPlay(); stepReplay(-1); });
  $("btnReplayNext").addEventListener("click", () => { stopReplayPlay(); stepReplay(1); });
  $("btnReplayPlay").addEventListener("click", toggleReplayPlay);
  $("replayModal").addEventListener("click", (ev) => { if (ev.target.id === "replayModal") closeReplay(); });

  // Online controls
  $("btnCreateRoom").addEventListener("click", () => joinOnline({ create: true }));
  $("btnJoinRoom").addEventListener("click", () => {
    const code = ($("joinCode").value || "").trim().toUpperCase();
    if (!code) { setOnlineStatus("Enter a room code to join."); return; }
    joinOnline({ code });
  });
  $("btnReady").addEventListener("click", () => {
    if (!mp) { setOnlineStatus("Join or create a room first."); return; }
    myReady = !myReady;
    mp.setReady(myReady);
    renderLobby();
  });
  $("btnStartOnline").addEventListener("click", startOnlineGame);
  $("btnLeaveRoom").addEventListener("click", () => {
    if (mp) { try { mp.leave(); } catch { /* noop */ } mp = null; }
    startedOnline = false;
    showLobby(false);
    setOnlineStatus("Left the room.");
    setMsg("Left the online room. Start a Solo or Hot-seat game any time.");
  });
  $("btnCopyInvite").addEventListener("click", async () => {
    const url = mp && mp.inviteUrl ? mp.inviteUrl() : location.href;
    try { await navigator.clipboard.writeText(url); setOnlineStatus("Invite link copied ✓"); }
    catch { setOnlineStatus(`Invite link: ${url}`); }
  });

  // Unlock audio on first interaction (no console noise).
  const unlock = () => { ensureAudio(); if (audioCtx && audioCtx.state === "suspended") audioCtx.resume().catch(() => {}); };
  document.addEventListener("pointerdown", unlock, { once: true });
  document.addEventListener("keydown", unlock, { once: true });
}

// ---------- init ----------
function init() {
  wire();
  updateMuteBtn();
  const savedName = (() => { try { return localStorage.getItem("hexgrid_name"); } catch { return null; } })();
  if (savedName && $("nameInput").value === "") $("nameInput").value = savedName;
  renderHotNameInputs();
  try { dailyDate = localDateString(); } catch { dailyDate = new Date().toISOString().slice(0, 10); }
  // Daily result sticks for first completion of the day.
  try { dailyRecorded = !!localStorage.getItem(dailyResultKey(dailyDate)); } catch { dailyRecorded = false; }
  renderDailyInfo();
  renderLocalLeaderboard();
  // Default board on load: solo vs Medium AI.
  startSolo();

  // Auto-join an invited room only when ?room= is present (never on plain load).
  const roomCode = parseRoomCode(window.location.search);
  if (roomCode) {
    setMode("online");
    const jc = $("joinCode"); if (jc) jc.value = roomCode;
    joinOnline({ code: roomCode });
  }
}

init();
export { serializeState, legalMoves };
