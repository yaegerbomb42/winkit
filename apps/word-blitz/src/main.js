// Word Blitz UI wiring. Pure logic lives in the sibling modules; this
// file owns the DOM, timers, WonderMP multiplayer and WonderID.

import { generateBoard, validatePath, pathWord } from "./grid.js";
import { solveBoardWithPaths, findPathForWord } from "./solver.js";
import { isWord, normalizeWord } from "./dictionary.js";
import { pointsForWord, scoreWordList, scorePlayers } from "./scoring.js";
import { aiPlan, DIFFICULTIES } from "./ai.js";
import { dailySeed } from "./rng.js";
import { createSoundFX } from "./audio.js";

const $ = (id) => document.getElementById(id);
const els = {
  board: $("board"), feedback: $("feedback"), currentWord: $("currentWord"),
  timerText: $("timerText"), timerBar: $("timerBar"), scoreText: $("scoreText"),
  aiScoreText: $("aiScoreText"), aiHud: $("aiHud"), foundList: $("foundList"),
  foundCount: $("foundCount"), noWords: $("noWords"), aiWords: $("aiWords"),
  aiPanel: $("aiPanel"), aiMeta: $("aiMeta"), wordInput: $("wordInput"),
  wordForm: $("wordForm"), seedLabel: $("seedLabel"), dailyBest: $("dailyBest"),
  toast: $("toast"), revealWrap: $("revealWrap"), revealTitle: $("revealTitle"),
  revealSummary: $("revealSummary"), allWordsList: $("allWordsList"),
  leaderboardList: $("leaderboardList"), onlinePanel: $("onlinePanel"),
  mpStatus: $("mpStatus"), mpPlayers: $("mpPlayers"), mpStartBtn: $("mpStartBtn"),
  playerName: $("playerName"), difficultySel: $("difficultySel"),
  cancelShared: $("cancelShared"), startBtn: $("startBtn"), muteBtn: $("muteBtn"),
  comboText: $("comboText"),
};

const ROUND_SECONDS = 90;
const LS_SETTINGS = "wordblitz:settings";
const LS_SCORES = "wordblitz:scores";

const state = {
  mode: "solo",
  board: [],
  seed: "",
  playing: false,
  endsAt: 0,
  timerId: null,
  lastWarnSec: -1,
  path: [],
  found: [],
  foundSet: new Set(),
  aiFound: [],
  aiTimers: [],
  solution: new Map(),
  streak: 0,
  submittedScore: false,
  difficulty: "normal",
  cancelShared: true,
  mp: null,
  mpPillMounted: false,
  onlineWords: new Map(), // playerId -> {name, words:Set}
  previewSeed: String(Date.now()),
};

function lsGet(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}
function lsSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}

const settings = Object.assign(
  { name: "", difficulty: "normal", muted: false, cancelShared: true },
  lsGet(LS_SETTINGS, {}),
);
const sfx = createSoundFX({ muted: Boolean(settings.muted) });

function saveSettings() {
  settings.name = els.playerName.value.trim();
  settings.difficulty = els.difficultySel.value || "normal";
  settings.muted = sfx.muted;
  settings.cancelShared = els.cancelShared.checked;
  lsSet(LS_SETTINGS, settings);
  if (window.WonderID) {
    try {
      const r = window.WonderID.saveSettings({ ...settings });
      if (r && r.catch) r.catch(() => {});
    } catch { /* offline-safe */ }
  }
}

let toastTimer = null;
function toast(msg, ms = 4200) {
  els.toast.textContent = msg;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), ms);
}

function feedback(msg, kind = "info") {
  els.feedback.textContent = msg;
  els.feedback.className = kind;
}

function playerName() {
  const n = els.playerName.value.trim().slice(0, 24);
  return n || "Player";
}

function achievement(id, title) {
  if (!window.WonderID) return;
  try {
    const r = window.WonderID.achievement(id, title);
    if (r && r.catch) r.catch(() => {});
  } catch { /* never throws by contract; belt and braces */ }
}

function applySettingsToUI() {
  if (settings.name && !els.playerName.value) els.playerName.value = settings.name;
  if (settings.difficulty && DIFFICULTIES[settings.difficulty]) {
    els.difficultySel.value = settings.difficulty;
  }
  els.cancelShared.checked = settings.cancelShared !== false;
  state.difficulty = els.difficultySel.value;
  state.cancelShared = els.cancelShared.checked;
  updateMuteBtn();
}

function updateMuteBtn() {
  els.muteBtn.textContent = sfx.muted ? "🔇 Sound off" : "🔊 Sound on";
  els.muteBtn.setAttribute("aria-pressed", String(sfx.muted));
}

/* ---------------- board rendering & path tracing ---------------- */

function renderBoard() {
  els.board.innerHTML = "";
  state.board.forEach((tile, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tile";
    btn.dataset.i = String(i);
    btn.setAttribute("aria-label", `Tile ${i + 1}: ${tile === "qu" ? "Qu" : tile}`);
    btn.textContent = tile === "qu" ? "Qu" : tile;
    els.board.appendChild(btn);
  });
  renderPath();
}

function renderPath() {
  const word = state.path.length ? pathWord(state.board, state.path) : "";
  els.currentWord.textContent = word || "—";
  els.board.querySelectorAll(".tile").forEach((el) => {
    const i = Number(el.dataset.i);
    const pos = state.path.indexOf(i);
    el.classList.toggle("inpath", pos >= 0);
    const old = el.querySelector(".step");
    if (old) old.remove();
    if (pos >= 0) {
      const s = document.createElement("span");
      s.className = "step";
      s.textContent = String(pos + 1);
      s.setAttribute("aria-hidden", "true");
      el.appendChild(s);
    }
  });
}

function clearPath() {
  state.path = [];
  renderPath();
}

function tilePush(i) {
  state.path.push(i);
  sfx.tick(state.path.length);
  renderPath();
}

// Add tile i to the traced path by adjacency rules; dragging onto the
// previous tile backtracks, dragging onto an earlier tile truncates.
function pathEnter(i) {
  if (!state.playing) return;
  const p = state.path;
  const at = p.indexOf(i);
  if (at >= 0) {
    if (at === p.length - 2) { p.pop(); renderPath(); sfx.tick(p.length); }
    else if (at < p.length - 1) { p.length = at + 1; renderPath(); sfx.tick(p.length); }
    return;
  }
  if (p.length === 0) { tilePush(i); return; }
  const last = p[p.length - 1];
  const lr = Math.floor(last / 4), lc = last % 4;
  const r = Math.floor(i / 4), c = i % 4;
  if (Math.abs(lr - r) <= 1 && Math.abs(lc - c) <= 1) tilePush(i);
}

let pointerDown = false;
let dragMoved = false;

els.board.addEventListener("pointerdown", (e) => {
  const tile = e.target.closest(".tile");
  if (!tile || !state.playing) return;
  e.preventDefault();
  pointerDown = true;
  dragMoved = false;
  const i = Number(tile.dataset.i);
  if (state.path.length && !state.path.includes(i)) {
    const before = state.path.length;
    pathEnter(i);
    if (state.path.length > before) dragMoved = false; // tap-sequence append
  } else if (state.path.includes(i)) {
    pathEnter(i);
  } else {
    state.path = [];
    tilePush(i);
  }
});

els.board.addEventListener("pointermove", (e) => {
  if (!pointerDown || !state.playing) return;
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const tile = el && el.closest ? el.closest(".tile") : null;
  if (!tile) return;
  const before = state.path.join(",");
  pathEnter(Number(tile.dataset.i));
  if (state.path.join(",") !== before) dragMoved = true;
});

window.addEventListener("pointerup", () => {
  if (!pointerDown) return;
  pointerDown = false;
  // A drag (moved across tiles) submits on release; a simple tap keeps
  // building a tap-sequence that Submit / Enter will send.
  if (dragMoved && state.playing && state.path.length) submitPath();
  dragMoved = false;
});

// Keyboard activation of a focused tile (Enter/Space) arrives as click
// with detail === 0; pointer clicks were already handled on pointerdown.
els.board.addEventListener("click", (e) => {
  if (e.detail !== 0) return;
  const tile = e.target.closest(".tile");
  if (tile && state.playing) pathEnter(Number(tile.dataset.i));
});

/* ---------------- word evaluation ---------------- */

function reject(msg) {
  state.streak = 0;
  updateCombo();
  feedback(msg, "bad");
  sfx.invalid();
}

function updateCombo(pop = false) {
  els.comboText.textContent = state.streak >= 2 ? `🔥 streak ×${state.streak}` : "";
  if (pop && state.streak >= 2) {
    els.comboText.classList.remove("pop");
    void els.comboText.offsetWidth;
    els.comboText.classList.add("pop");
  }
}

function acceptWord(word, path) {
  state.found.push(word);
  state.foundSet.add(word);
  state.streak += 1;
  const pts = pointsForWord(word);
  feedback(`✓ “${word}” +${pts}${pts >= 5 ? " — big word!" : ""}`, "good");
  sfx.valid();
  updateCombo(true);
  if (state.path.length === 0 && path) {
    state.path = [...path];
    renderPath();
    els.board.querySelectorAll(".tile.inpath").forEach((t) => t.classList.add("flash"));
    setTimeout(() => clearPath(), 450);
  } else {
    clearPath();
  }
  renderFound();
  updateScoreHud();
  achievement("first-word", "First word");
  if (word.length >= 7) achievement("long-word", "Long word (7+)");
  if (state.mode === "online" && state.mp && state.mp.online) {
    const me = state.mp.playerId;
    ensureOnlinePlayer(me, playerName());
    state.onlineWords.get(me).words.add(word);
    try { state.mp.send("word", { word }); } catch { /* offline-safe */ }
    renderOnlinePlayers();
  }
}

function submitPath() {
  if (!state.playing || !state.path.length) return;
  const check = validatePath(state.board, state.path);
  const word = check.word || pathWord(state.board, state.path);
  if (word.length < 3) { reject(`“${word || "?"}” is too short — words need 3+ letters.`); return; }
  if (state.foundSet.has(word)) { reject(`Already found “${word}”.`); return; }
  if (!isWord(word)) { reject(`“${word}” is not a word.`); return; }
  acceptWord(word, null);
}

function submitTyped(raw) {
  if (!state.playing) { feedback("Start a round first — press ▶ Start.", "info"); return; }
  const word = normalizeWord(raw);
  if (word.length < 3) { reject("Too short — words need 3+ letters."); return; }
  if (state.foundSet.has(word)) { reject(`Already found “${word}”.`); return; }
  if (!isWord(word)) { reject(`“${word}” is not a word.`); return; }
  const path = findPathForWord(state.board, word);
  if (!path) { reject(`“${word}” is a word, but it is not on this board.`); return; }
  acceptWord(word, path);
}

function renderFound() {
  els.foundList.innerHTML = "";
  [...state.found].reverse().forEach((w) => {
    const li = document.createElement("li");
    li.textContent = `${w} `;
    const s = document.createElement("span");
    s.className = "pts";
    s.textContent = `+${pointsForWord(w)}`;
    li.appendChild(s);
    els.foundList.appendChild(li);
  });
  els.foundCount.textContent = state.found.length ? `(${state.found.length})` : "";
  els.noWords.classList.toggle("hidden", state.found.length > 0);
}

function updateScoreHud() {
  if (state.mode === "online" && state.onlineWords.size) {
    const scores = onlineScores();
    const mine = state.mp ? (scores.get(state.mp.playerId) || 0) : scoreWordList(state.found);
    els.scoreText.textContent = String(mine);
  } else if (state.mode === "ai") {
    const scores = scorePlayers(
      { you: state.found, ai: state.aiFound },
      { cancelShared: state.cancelShared },
    );
    els.scoreText.textContent = String(scores.get("you") || 0);
    els.aiScoreText.textContent = String(scores.get("ai") || 0);
  } else {
    els.scoreText.textContent = String(scoreWordList(state.found));
  }
}

els.wordForm.addEventListener("submit", (e) => {
  e.preventDefault();
  submitTyped(els.wordInput.value);
  els.wordInput.value = "";
});
$("submitBtn").addEventListener("click", submitPath);
$("clearBtn").addEventListener("click", () => { clearPath(); els.wordInput.value = ""; });

window.addEventListener("keydown", (e) => {
  const target = e.target;
  const inInput = target === els.wordInput || target === els.playerName
    || (target && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName));
  if (e.key === "Escape") { clearPath(); els.wordInput.value = ""; return; }
  if (inInput) return;
  if ((e.key === "m" || e.key === "M") && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    toggleMute();
    return;
  }
  if (!state.playing) return;
  if (e.key === "Backspace") {
    els.wordInput.value = els.wordInput.value.slice(0, -1);
    e.preventDefault();
  } else if (e.key === "Enter" && state.path.length) {
    e.preventDefault();
    submitPath();
  } else if (/^[a-zA-Z]$/.test(e.key)) {
    els.wordInput.value += e.key.toLowerCase();
    els.wordInput.focus();
  }
});

function toggleMute() {
  sfx.setMuted(!sfx.muted);
  updateMuteBtn();
  saveSettings();
  if (!sfx.muted) sfx.tick(3);
}
els.muteBtn.addEventListener("click", toggleMute);

/* ---------------- round lifecycle ---------------- */

function stopTimers() {
  if (state.timerId) clearInterval(state.timerId);
  state.timerId = null;
  state.aiTimers.forEach(clearTimeout);
  state.aiTimers = [];
}

function fmtTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function tickTimer() {
  const remaining = Math.max(0, Math.ceil((state.endsAt - Date.now()) / 1000));
  els.timerText.textContent = fmtTime(remaining);
  els.timerBar.style.width = `${(remaining / ROUND_SECONDS) * 100}%`;
  els.timerBar.classList.toggle("low", remaining <= 15);
  if (remaining <= 10 && remaining > 0 && remaining !== state.lastWarnSec) {
    state.lastWarnSec = remaining;
    sfx.warning();
  }
  if (remaining <= 0) endRound();
}

function scheduleAi(plan) {
  els.aiWords.innerHTML = "";
  els.aiMeta.textContent = `${DIFFICULTIES[state.difficulty].name} AI is hunting…`;
  for (const item of plan.words) {
    const t = setTimeout(() => {
      if (!state.playing) return;
      state.aiFound.push(item.word);
      const li = document.createElement("li");
      li.textContent = item.word;
      els.aiWords.appendChild(li);
      updateScoreHud();
    }, item.atMs);
    state.aiTimers.push(t);
  }
}

function startRound({ seedValue, mode }) {
  stopTimers();
  state.mode = mode;
  state.seed = String(seedValue);
  const gen = generateBoard(state.seed);
  state.board = gen.board;
  state.solution = solveBoardWithPaths(state.board);
  state.found = [];
  state.foundSet = new Set();
  state.aiFound = [];
  state.streak = 0;
  state.submittedScore = false;
  state.lastWarnSec = -1;
  state.playing = true;
  state.endsAt = Date.now() + ROUND_SECONDS * 1000;
  if (mode === "online") {
    state.onlineWords = new Map();
    if (state.mp && state.mp.playerId) ensureOnlinePlayer(state.mp.playerId, playerName());
  }
  els.revealWrap.classList.add("hidden");
  renderBoard();
  clearPath();
  renderFound();
  els.wordInput.value = "";
  els.aiWords.innerHTML = "";
  els.seedLabel.textContent = `Seed: ${state.seed} · board has ${gen.wordCount} words hiding in it.`;
  els.aiHud.classList.toggle("hidden", mode !== "ai");
  els.aiPanel.classList.toggle("hidden", mode !== "ai");
  feedback(mode === "daily" ? "Daily board — same for everyone today. Go!" : "Find words! Drag, tap, or type.", "info");
  updateCombo();
  updateScoreHud();
  if (mode === "ai") {
    const plan = aiPlan(state.board, state.difficulty, `${state.seed}:ai`);
    scheduleAi(plan);
  }
  if (mode === "online") renderOnlinePlayers();
  sfx.start();
  tickTimer();
  state.timerId = setInterval(tickTimer, 200);
}

function ensureOnlinePlayer(id, name) {
  if (!id) return null;
  if (!state.onlineWords.has(id)) state.onlineWords.set(id, { name: name || "Player", words: new Set() });
  else if (name) state.onlineWords.get(id).name = name;
  return state.onlineWords.get(id);
}

function onlineScores() {
  const lists = new Map();
  for (const [id, p] of state.onlineWords) lists.set(id, [...p.words]);
  return scorePlayers(lists, { cancelShared: state.cancelShared });
}

function ownersByWord() {
  const owners = new Map();
  const add = (word, label, cls) => {
    if (!owners.has(word)) owners.set(word, []);
    owners.get(word).push({ label, cls });
  };
  for (const w of state.found) add(w, "You", "you");
  for (const w of state.aiFound) add(w, "AI", "ai");
  if (state.mode === "online") {
    for (const [id, p] of state.onlineWords) {
      const mine = state.mp && id === state.mp.playerId;
      for (const w of p.words) if (!(mine && state.foundSet.has(w))) add(w, mine ? "You" : p.name, mine ? "you" : "ai");
    }
  }
  return owners;
}

function endRound() {
  if (!state.playing) return;
  state.playing = false;
  stopTimers();
  sfx.end();
  clearPath();
  const mode = state.mode;
  let myScore = scoreWordList(state.found);
  let summary = "";
  if (mode === "ai") {
    const scores = scorePlayers({ you: state.found, ai: state.aiFound }, { cancelShared: state.cancelShared });
    myScore = scores.get("you") || 0;
    const aiScore = scores.get("ai") || 0;
    const verdict = myScore > aiScore ? "🏆 You win!" : myScore < aiScore ? "🤖 AI wins." : "🤝 Draw!";
    if (verdict.startsWith("🏆") && state.difficulty === "hard") achievement("beat-hard-ai", "Beat Hard AI");
    summary = `${verdict} You ${myScore} — AI ${aiScore} (${state.cancelShared ? "shared words cancelled" : "shared words counted"}). You found ${state.found.length}, AI found ${state.aiFound.length}.`;
  } else if (mode === "online") {
    const scores = onlineScores();
    myScore = state.mp ? (scores.get(state.mp.playerId) || 0) : myScore;
    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
    const top = ranked[0];
    const won = top && state.mp && top[0] === state.mp.playerId && ranked.length > 0
      && (ranked.length === 1 || top[1] > ranked[1][1]);
    if (won) achievement("online-win", "Online win");
    summary = `Online final: you scored ${myScore}. ${won ? "🏆 You topped the room!" : "Top score took the room this time."}`;
    if (state.mp && state.mp.online && state.mp.isHost) {
      try { state.mp.setState({ type: "end" }); } catch { /* offline-safe */ }
    }
  } else {
    summary = `You scored ${myScore} with ${state.found.length} word${state.found.length === 1 ? "" : "s"}.`;
  }
  if (mode === "daily") {
    achievement("daily-player", "Daily player");
    const key = `wordblitz:dailyBest:${dailySeed()}`;
    const prev = Number(lsGet(key, 0)) || 0;
    if (myScore > prev) lsSet(key, myScore);
    renderDailyBest();
    summary += ` Daily best on this device: ${Math.max(prev, myScore)}.`;
  }
  els.scoreText.textContent = String(myScore);
  updateScoreHud();
  submitScore(myScore);
  showReveal(summary);
}

function showReveal(summary) {
  els.revealTitle.textContent = "⏰ Time!";
  els.revealSummary.textContent = summary;
  const owners = ownersByWord();
  const words = [...state.solution.keys()].sort((a, b) => b.length - a.length || a.localeCompare(b));
  els.allWordsList.innerHTML = "";
  for (const w of words) {
    const li = document.createElement("li");
    const mine = owners.get(w) || [];
    const shared = mine.length > 1;
    li.appendChild(document.createTextNode(`${w} +${pointsForWord(w)} `));
    if (!mine.length) {
      const b = document.createElement("span"); b.className = "badge missed"; b.textContent = "missed"; li.appendChild(b);
    } else {
      for (const o of mine) {
        const b = document.createElement("span");
        b.className = `badge ${o.cls}`;
        b.textContent = shared && state.cancelShared ? `${o.label} · shared` : o.label;
        if (shared && state.cancelShared) b.classList.add("shared");
        li.appendChild(document.createTextNode(" "));
        li.appendChild(b);
      }
    }
    els.allWordsList.appendChild(li);
  }
  const extra = document.createElement("li");
  extra.textContent = `${words.length} words were hiding on this board · seed ${state.seed}`;
  els.allWordsList.appendChild(extra);
  els.revealWrap.classList.remove("hidden");
  $("againBtn").disabled = state.mode === "online" && !(state.mp && state.mp.isHost);
  $("closeRevealBtn").focus();
}

$("closeRevealBtn").addEventListener("click", () => els.revealWrap.classList.add("hidden"));
$("againBtn").addEventListener("click", () => {
  els.revealWrap.classList.add("hidden");
  if (state.mode === "online") hostStartOnline();
  else startCurrentMode();
});

/* ---------------- leaderboard ---------------- */

async function fetchJsonTimeout(url, opts = {}, ms = 4000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

function localScores() {
  const v = lsGet(LS_SCORES, []);
  return Array.isArray(v) ? v : [];
}

async function submitScore(score) {
  if (state.submittedScore || !score) return;
  state.submittedScore = true;
  const entry = {
    game: "word-blitz",
    player: playerName().slice(0, 24),
    score: Number(score),
    meta: `${state.mode}:${state.seed}`.slice(0, 40),
  };
  let saved = null;
  const api = window.YAEGER_API;
  if (api) {
    try {
      const res = await fetchJsonTimeout(`${api}/games/scores`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
      });
      if (res && res.entry) saved = res.entry;
    } catch { /* fall through to local fallback */ }
  }
  const cache = localScores();
  cache.unshift(saved || { ...entry, id: `local-${Date.now()}`, createdAt: new Date().toISOString() });
  lsSet(LS_SCORES, cache.slice(0, 60));
  loadLeaderboard();
}

// The remote board is fetched only after the first user gesture (or a score
// submit) so a cold page load never makes a cross-origin request.
let remoteBoardEnabled = false;

async function loadLeaderboard() {
  let rows = [];
  const api = window.YAEGER_API;
  if (api && remoteBoardEnabled) {
    try {
      const data = await fetchJsonTimeout(`${api}/games/scores?game=word-blitz`, {}, 4000);
      if (data && Array.isArray(data.scores)) rows = data.scores;
    } catch { rows = []; }
  }
  const seen = new Set(rows.map((r) => r.id));
  for (const r of localScores()) if (!seen.has(r.id)) rows.push(r);
  rows.sort((a, b) => (b.score || 0) - (a.score || 0));
  rows = rows.slice(0, 10);
  els.leaderboardList.innerHTML = "";
  if (!rows.length) {
    const li = document.createElement("li");
    li.textContent = "No scores yet — be the first!";
    els.leaderboardList.appendChild(li);
    return;
  }
  for (const r of rows) {
    const li = document.createElement("li");
    li.textContent = `${r.player || "Player"} — ${r.score} pts`;
    if (r.meta) {
      const s = document.createElement("span");
      s.className = "small";
      s.textContent = ` (${String(r.meta).slice(0, 40)})`;
      li.appendChild(s);
    }
    els.leaderboardList.appendChild(li);
  }
}

/* ---------------- online (WonderMP) ---------------- */

function renderOnlinePlayers() {
  const names = new Map();
  if (state.mp && state.mp.room && Array.isArray(state.mp.room.players)) {
    for (const p of state.mp.room.players) if (p && p.id) names.set(p.id, p.name || "Player");
  }
  for (const [id, p] of state.onlineWords) if (!names.has(id)) names.set(id, p.name);
  if (state.mp && state.mp.playerId && !names.has(state.mp.playerId)) names.set(state.mp.playerId, playerName());
  const scores = onlineScores();
  els.mpPlayers.innerHTML = "";
  if (!names.size) {
    els.mpPlayers.innerHTML = '<div class="row"><span>No players yet.</span><span>—</span></div>';
    return;
  }
  for (const [id, name] of names) {
    const row = document.createElement("div");
    row.className = "row";
    const who = document.createElement("span");
    who.textContent = state.mp && id === state.mp.playerId ? `${name} (you)` : name;
    const pts = document.createElement("strong");
    pts.textContent = `${scores.get(id) || 0} pts · ${(state.onlineWords.get(id)?.words.size) || 0} words`;
    row.append(who, pts);
    els.mpPlayers.appendChild(row);
  }
  updateScoreHud();
}

function hostStartOnline() {
  if (!state.mp || !state.mp.online) { toast("You are not connected — press Play online first."); return; }
  if (!state.mp.isHost) { toast("Waiting for the host to start…"); return; }
  const seed = `online-${Date.now()}`;
  try { state.mp.setState({ type: "start", seed, cancelShared: state.cancelShared }); } catch { /* noop */ }
  startRound({ seedValue: seed, mode: "online" });
  toast("Round started for the room — good luck!");
}

async function joinOnline({ create = true } = {}) {
  els.onlinePanel.classList.remove("hidden");
  if (!window.WonderMP) {
    toast("Multiplayer is unavailable here — playing solo instead.");
    setMode("solo");
    startRound({ seedValue: String(Date.now()), mode: "solo" });
    return;
  }
  state.mp = null;
  els.mpStatus.textContent = "Connecting…";
  let mp;
  try {
    const opts = {
      game: "word-blitz",
      name: playerName(),
      maxPlayers: 6,
      onRoom(room) {
        const count = room && Array.isArray(room.players) ? room.players.length : 0;
        els.mpStatus.textContent = `Room ${room ? room.code : ""} · ${count} player${count === 1 ? "" : "s"}${mp && mp.isHost ? " · you are host" : " · waiting for host"}`;
        els.mpStartBtn.disabled = !(mp && mp.isHost);
        if (mp && mp.playerId && room) {
          for (const p of room.players || []) ensureOnlinePlayer(p.id, p.name);
        }
        renderOnlinePlayers();
      },
      onMsg(m) {
        if (!m || m.event !== "word" || !m.data || !m.data.word) return;
        const p = ensureOnlinePlayer(m.from, m.fromName || "Player");
        if (p) p.words.add(String(m.data.word).toLowerCase());
        renderOnlinePlayers();
      },
      onState(s) {
        if (!s || typeof s !== "object") return;
        if (s.type === "start" && s.seed) {
          state.cancelShared = s.cancelShared !== false;
          els.cancelShared.checked = state.cancelShared;
          setMode("online", { silent: true });
          startRound({ seedValue: String(s.seed), mode: "online" });
          toast("Host started the round — 90 seconds, go!");
        } else if (s.type === "end" && state.playing) {
          endRound();
        }
      },
      onStatus(s) {
        if (!s) return;
        if (s.online === false) toast("Connection lost — you can keep playing locally.");
        else if (s.hostLeft) toast(`Host left${s.newHostId ? " — a new host was chosen" : ""}.`);
        else if (s.closed) toast("The room closed.");
        else if (s.online) renderOnlinePlayers();
      },
    };
    mp = create ? await window.WonderMP.create(opts) : await window.WonderMP.join(opts);
  } catch {
    mp = null;
  }
  state.mp = mp || null;
  if (!mp || !mp.online) {
    els.mpStatus.textContent = "Offline — multiplayer server unreachable. Solo fallback is on.";
    els.mpStartBtn.disabled = true;
    if (window.WonderMP) {
      try { window.WonderMP.mountPill && mp && window.WonderMP.mountPill(mp, { label: "Word Blitz" }); } catch { /* noop */ }
    }
    toast("Couldn't reach the multiplayer server — solo fallback: enjoy a blitz!");
    setMode("solo");
    startRound({ seedValue: String(Date.now()), mode: "solo" });
    return;
  }
  els.onlinePanel.classList.remove("hidden");
  els.mpStatus.textContent = `Room ${mp.code || ""} · share the invite link, then ${mp.isHost ? "press start when ready" : "wait for the host"}.`;
  els.mpStartBtn.disabled = !mp.isHost;
  if (!state.mpPillMounted) {
    try { window.WonderMP.mountPill(mp, { label: "Word Blitz" }); state.mpPillMounted = true; } catch { /* noop */ }
  }
  ensureOnlinePlayer(mp.playerId, playerName());
  renderOnlinePlayers();
  toast(mp.isHost ? "Room created — copy the invite link and press start!" : "Joined the room — waiting for the host to start.");
}

$("mpStartBtn").addEventListener("click", hostStartOnline);
$("mpLeaveBtn").addEventListener("click", () => {
  try { state.mp && state.mp.leave(); } catch { /* noop */ }
  state.mp = null;
  els.onlinePanel.classList.add("hidden");
  setMode("solo");
});
$("copyInviteBtn").addEventListener("click", async () => {
  const url = state.mp && state.mp.inviteUrl ? state.mp.inviteUrl() : location.href;
  try {
    await navigator.clipboard.writeText(url);
    toast("Invite link copied!");
  } catch {
    toast(`Invite link: ${url}`);
  }
});

/* ---------------- modes & init ---------------- */

function setMode(mode, { silent = false } = {}) {
  state.mode = mode;
  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  });
  els.aiPanel.classList.toggle("hidden", mode !== "ai");
  els.aiHud.classList.toggle("hidden", mode !== "ai");
  const labels = {
    solo: "▶ Start round · 90s",
    ai: "▶ Start vs AI · 90s",
    daily: "▶ Start daily · 90s",
    online: "▶ Start online round",
  };
  els.startBtn.textContent = labels[mode] || labels.solo;
  if (!silent && mode === "online" && (!state.mp || !state.mp.online)) {
    joinOnline({ create: !new URLSearchParams(location.search).get("room") });
  }
  if (mode === "daily" && !silent) previewBoard(dailySeed());
  saveSettings();
}

function previewBoard(seedValue) {
  stopTimers();
  state.playing = false;
  state.seed = String(seedValue);
  const gen = generateBoard(state.seed);
  state.board = gen.board;
  state.solution = solveBoardWithPaths(state.board);
  state.found = [];
  state.foundSet = new Set();
  state.aiFound = [];
  renderBoard();
  clearPath();
  renderFound();
  els.timerText.textContent = fmtTime(ROUND_SECONDS);
  els.timerBar.style.width = "100%";
  els.timerBar.classList.remove("low");
  els.scoreText.textContent = "0";
  els.aiScoreText.textContent = "0";
  els.seedLabel.textContent = `Preview board · seed ${state.seed} · ${gen.wordCount} words hiding. Press Start when ready.`;
}

function renderDailyBest() {
  const best = Number(lsGet(`wordblitz:dailyBest:${dailySeed()}`, 0)) || 0;
  els.dailyBest.textContent = best ? `⭐ Today's daily best (this device): ${best} pts` : "⭐ No daily score yet today — the board resets at midnight UTC.";
}

function startCurrentMode() {
  els.revealWrap.classList.add("hidden");
  if (state.mode === "online") { hostStartOnline(); return; }
  const seedValue = state.mode === "daily" ? dailySeed() : String(Date.now());
  startRound({ seedValue, mode: state.mode });
}

document.querySelectorAll(".mode-btn").forEach((b) => {
  b.addEventListener("click", () => setMode(b.dataset.mode));
});
els.startBtn.addEventListener("click", startCurrentMode);
els.difficultySel.addEventListener("change", () => {
  state.difficulty = els.difficultySel.value;
  saveSettings();
});
els.cancelShared.addEventListener("change", () => {
  state.cancelShared = els.cancelShared.checked;
  saveSettings();
  updateScoreHud();
});
els.playerName.addEventListener("change", saveSettings);

async function initWonderId() {
  if (!window.WonderID) return;
  try {
    await window.WonderID.init({ appId: "word-blitz", appName: "Word Blitz" });
    try {
      const remote = await window.WonderID.settings();
      if (remote && typeof remote === "object") {
        Object.assign(settings, remote);
        applySettingsToUI();
      }
    } catch { /* local mirror already applied */ }
    if (window.WonderID.user && window.WonderID.user.name && !els.playerName.value) {
      els.playerName.value = String(window.WonderID.user.name).slice(0, 24);
      saveSettings();
    }
    if (window.WonderID.mountProfilePill) {
      try { window.WonderID.mountProfilePill(); } catch { /* noop */ }
    }
  } catch { /* WonderID is optional — the game runs fully without it */ }
}

applySettingsToUI();
state.difficulty = els.difficultySel.value;
state.cancelShared = els.cancelShared.checked;
previewBoard(state.previewSeed);
renderDailyBest();
loadLeaderboard();
const enableRemoteBoard = () => {
  window.removeEventListener("pointerdown", enableRemoteBoard);
  window.removeEventListener("keydown", enableRemoteBoard);
  if (remoteBoardEnabled) return;
  remoteBoardEnabled = true;
  loadLeaderboard();
};
window.addEventListener("pointerdown", enableRemoteBoard);
window.addEventListener("keydown", enableRemoteBoard);
initWonderId();

// Share-a-link: only auto-join when the URL carries ?room=CODE.
if (new URLSearchParams(location.search).get("room")) {
  setMode("online", { silent: true });
  joinOnline({ create: false });
}

