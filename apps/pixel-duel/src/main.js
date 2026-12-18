// Pixel Duel — UI wiring, fixed-timestep loop, solo/online orchestration.
// All gameplay rules live in engine.js; this file owns DOM, input,
// rendering glue, audio triggers, leaderboard calls and WonderMP sync.

import {
  createMatch,
  stepMatch,
  timeLeftSeconds,
  normalizeInput,
  BOT_NAMES,
  DASH_COOLDOWN_TICKS,
  WORLD_W,
  WORLD_H,
  CENTER_X,
  CENTER_Y,
} from "./engine.js";
import { createBrain, botInput } from "./ai.js";
import { createRng } from "./rng.js";
import { packInput, unpackInput, encodeSnapshot, decodeSnapshot, interpolateSnapshots } from "./net.js";
import { createSfx } from "./audio.js";
import {
  createParticles,
  burst,
  ringBurst,
  updateParticles,
  fitScale,
  cameraTarget,
  stepCamera,
  drawScene,
} from "./render.js";

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const canvas = $("game");
const ctx = canvas.getContext("2d");
const els = {
  hud: $("hud"), hudTimer: $("hud-timer"), hudRound: $("hud-round"),
  hudScores: $("hud-scores"), hudDash: $("hud-dash"), dashFill: $("dash-fill"),
  btnMute: $("btn-mute"), btnPause: $("btn-pause"),
  banner: $("banner"), toast: $("toast"),
  title: $("title-screen"), lobby: $("lobby-screen"), pause: $("pause-screen"), results: $("results-screen"),
  name: $("inp-name"), botsSel: $("sel-bots"),
  btnPlay: $("btn-play"), btnOnline: $("btn-online"),
  lobbyCode: $("lobby-code"), lobbyPlayers: $("lobby-players"), lobbyStatus: $("lobby-status"),
  btnCopyInvite: $("btn-copy-invite"), btnLobbyStart: $("btn-lobby-start"),
  btnLobbyReady: $("btn-lobby-ready"), btnLobbyLeave: $("btn-lobby-leave"),
  btnResume: $("btn-resume"), btnRestart: $("btn-restart"), btnQuit: $("btn-quit"),
  resultsTitle: $("results-title"), resultsSub: $("results-sub"), resultsList: $("results-list"),
  btnAgain: $("btn-again"), btnHome: $("btn-home"),
  lbList: $("leaderboard-list"), lbStatus: $("lb-status"), btnLbRefresh: $("btn-lb-refresh"),
  joystick: $("joystick"), joyKnob: $("joystick-knob"), btnDashTouch: $("btn-dash-t"),
};

const NAME_KEY = "pixel-duel-name";
const LB_KEY = "pixel-duel-scores-v1";
const LS = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

const sfx = createSfx();
const reducedMotion = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const STEP_MS = 1000 / 60;

// ---------- mutable session state ----------
let screen = "title"; // title | lobby | playing | paused | results
let mode = "demo"; // demo | solo | host | client
let match = null; // authoritative engine state (demo/solo/host)
let localId = "p1";
let difficulty = "normal";
let brains = new Map();
let botRng = createRng("demo-bots");
let particles = createParticles();
let trails = {};
let cam = { x: CENTER_X, y: CENTER_Y };
let shake = 0;
let hitFlash = 0;
let viewW = 800;
let viewH = 600;
let isTouch = false;

let mp = null;
let pillMounted = false;
let connecting = false;
let readyFlag = false;
let remoteInputs = new Map();
let remotePrev = null;
let remoteCurr = null;
let remoteAt = 0;
let pendingNetEvents = [];
let netTick = 0;

let resultsShown = false;
let scorePosted = false;
let lastPhaseSeen = "";
let bannerTimer = null;
let toastTimer = null;

const keys = new Set();
const joy = { active: false, id: null, x: 0, y: 0 };
let dashQueued = false;

// ---------- small helpers ----------
function readName() {
  const v = (els.name.value || "").trim().slice(0, 24);
  if (v) LS.set(NAME_KEY, v);
  return v || LS.get(NAME_KEY) || "ACE";
}

function toast(msg, ms = 3600) {
  els.toast.textContent = msg;
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), ms);
}

function banner(text, ms = 1700) {
  els.banner.textContent = text;
  els.banner.classList.add("show");
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => els.banner.classList.remove("show"), ms);
}

function updateMuteBtn() {
  els.btnMute.textContent = sfx.muted ? "♪ OFF" : "♪ ON";
  els.btnMute.setAttribute("aria-pressed", String(sfx.muted));
  els.btnMute.setAttribute("aria-label", sfx.muted ? "Unmute sound" : "Mute sound");
}

function setScreen(next) {
  screen = next;
  els.title.hidden = next !== "title";
  els.lobby.hidden = next !== "lobby";
  els.pause.hidden = next !== "paused";
  els.results.hidden = next !== "results";
  els.hud.hidden = !(next === "playing" || next === "paused" || next === "results");
  document.body.classList.toggle("playing", next === "playing" || next === "results");
}

function playerColor(state, id) {
  const p = state && state.players ? state.players.find((x) => x.id === id) : null;
  return p ? p.color : "#38e1ff";
}

function addShake(amount) {
  if (!reducedMotion) shake = Math.min(18, shake + amount);
}

// ---------- demo / attract mode behind the title ----------
function botSpecs(seed, names) {
  const rng = createRng(`${seed}-names`);
  const pool = [...BOT_NAMES];
  const specs = [];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  for (const name of names) specs.push({ name: pool[specs.length % pool.length] });
  return specs;
}

function botInputsFor(state) {
  const inputs = {};
  for (const p of state.players) {
    if (!p.isBot) continue;
    // Online bots follow the difficulty chosen on the title screen too.
    const d = mode === "host" || mode === "client" ? state.difficulty || difficulty : difficulty;
    if (!brains.has(p.id)) brains.set(p.id, createBrain(d));
    inputs[p.id] = botInput(state, p.id, d, botRng, brains.get(p.id));
  }
  return inputs;
}

function startDemo() {
  const seed = `demo-${Math.floor(Math.random() * 1e9)}`;
  const specs = ["BYTE", "NOVA", "VOLT", "ECHO"].map((name, i) => ({
    id: `bot${i + 1}`, name, isBot: true,
  }));
  match = createMatch({ seed, difficulty: "normal", players: specs });
  match.phase = "playing"; // attract mode skips the countdown
  mode = "demo";
  localId = "__demo__";
  brains = new Map();
  botRng = createRng(`${seed}-bots`);
  trails = {};
  remotePrev = remoteCurr = null;
}

function newSeed() {
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9)}`;
}

function startSoloMatch() {
  sfx.ensure();
  const seed = newSeed();
  const nBots = clamp(parseInt(els.botsSel.value, 10) || 2, 1, 3);
  const names = botSpecs(seed, Array.from({ length: nBots }, () => ""));
  const players = [{ id: "p1", name: readName() }];
  names.forEach((s, i) => players.push({ id: `bot${i + 1}`, name: s.name, isBot: true }));
  match = createMatch({ seed, difficulty, players });
  mode = "solo";
  localId = "p1";
  brains = new Map();
  botRng = createRng(`${seed}-bots`);
  trails = {};
  particles = createParticles();
  resultsShown = false;
  scorePosted = false;
  lastPhaseSeen = "";
  remotePrev = remoteCurr = null;
  setScreen("playing");
  banner(`ROUND 1`, 1200);
}

// ---------- juice: particles / shake / sound from engine events ----------
function processEvents(events, state) {
  if (!events || !events.length) return;
  for (const e of events) {
    const mine = e.playerId === localId || e.attackerId === localId || e.victimId === localId;
    switch (e.type) {
      case "pickup": {
        const col = playerColor(state, e.playerId);
        ringBurst(particles, e.x, e.y, e.golden ? "#ffd166" : col, e.golden ? 22 : 12);
        burst(particles, e.x, e.y, "#ffffff", 5, 120, 14);
        if (mine) { sfx.pickup(e.golden); if (e.golden) addShake(3); }
        break;
      }
      case "dash": {
        burst(particles, e.x, e.y, playerColor(state, e.playerId), 6, 140, 12);
        if (e.playerId === localId) sfx.dash();
        break;
      }
      case "hit": {
        burst(particles, e.x, e.y, "#ff5da2", 16, 260, 22);
        burst(particles, e.x, e.y, "#ffffff", 6, 160, 14);
        if (e.victimId === localId) { addShake(9); hitFlash = 0.3; sfx.hit(); }
        else if (e.attackerId === localId) { addShake(4); sfx.hit(); }
        break;
      }
      case "hazardHit": {
        burst(particles, e.x, e.y, "#ff3355", 16, 240, 22);
        if (e.playerId === localId) { addShake(8); hitFlash = 0.28; sfx.hurt(); }
        break;
      }
      case "ringBurn": {
        burst(particles, e.x, e.y, "#ff8098", 5, 90, 14);
        if (e.playerId === localId) sfx.ringBurn();
        break;
      }
      case "gemSpawn": {
        if (mode !== "demo") burst(particles, e.x, e.y, e.golden ? "#ffd166" : "#38e1ff", 4, 70, 12);
        break;
      }
      case "countdown": {
        if (mode !== "demo") sfx.countdown(false);
        break;
      }
      case "go": {
        if (mode !== "demo") { sfx.countdown(true); banner("GO!", 800); }
        break;
      }
      case "roundStart": {
        if (mode !== "demo") banner(`ROUND ${e.round}`, 1300);
        break;
      }
      case "roundEnd": {
        if (mode === "demo") break;
        banner(e.winnerName ? `${e.winnerName} TAKES ROUND ${e.round}!` : `ROUND ${e.round} OVER`, 2600);
        if (e.winnerId === localId) sfx.win(); else sfx.roundEnd();
        break;
      }
      case "matchEnd": {
        if (mode === "demo") break;
        // Results screen is shown by the mode-specific watcher below.
        break;
      }
      default:
        break;
    }
  }
}

function updateTrails(state) {
  for (const p of state.players || []) {
    const arr = trails[p.id] || (trails[p.id] = []);
    if (p.dashTicks > 0) {
      arr.push({ x: p.x, y: p.y, life: 14 });
      if (arr.length > 16) arr.shift();
    }
    for (let i = arr.length - 1; i >= 0; i--) {
      arr[i].life -= 1;
      if (arr[i].life <= 0) arr.splice(i, 1);
    }
  }
}

// ---------- input ----------
function gatherLocalInput() {
  let mx = 0;
  let my = 0;
  if (keys.has("a") || keys.has("arrowleft")) mx -= 1;
  if (keys.has("d") || keys.has("arrowright")) mx += 1;
  if (keys.has("w") || keys.has("arrowup")) my -= 1;
  if (keys.has("s") || keys.has("arrowdown")) my += 1;
  if (joy.active) { mx += joy.x; my += joy.y; }
  const dash = keys.has(" ") || keys.has("shift") || dashQueued;
  dashQueued = false;
  return normalizeInput({ mx, my, dash });
}

function isTypingTarget(e) {
  const t = e.target;
  return t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}

window.addEventListener("keydown", (e) => {
  if (isTypingTarget(e)) return;
  const k = e.key.toLowerCase();
  if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k) && screen === "playing") {
    e.preventDefault();
  }
  if (k === "m") {
    sfx.ensure();
    sfx.toggle();
    updateMuteBtn();
    toast(sfx.muted ? "Sound off" : "Sound on", 1200);
    return;
  }
  if ((k === "p" || k === "escape") && (screen === "playing" || screen === "paused")) {
    togglePause();
    return;
  }
  keys.add(k === " " ? " " : k);
  if (e.key === "Shift") keys.add("shift");
  if ([" ", "spacebar"].includes(k)) keys.add(" ");
});

window.addEventListener("keyup", (e) => {
  const k = e.key.toLowerCase();
  keys.delete(k);
  if (e.key === "Shift") keys.delete("shift");
});

window.addEventListener("blur", () => keys.clear());
document.addEventListener("visibilitychange", () => {
  if (document.hidden && screen === "playing" && mode === "solo") togglePause(true);
});

// ---------- pause ----------
function togglePause(forcePause = false) {
  if (mode === "client" || mode === "host") {
    if (screen === "playing") toast("Online matches can't pause — the host runs the clock.", 2400);
    return;
  }
  if (screen === "playing" || forcePause === true) {
    if (screen !== "playing") return;
    setScreen("paused");
    sfx.click();
  } else if (screen === "paused") {
    setScreen("playing");
    sfx.ensure();
    sfx.click();
  }
}

// ---------- results + leaderboard ----------
function standingsForResults(state) {
  return [...state.players].sort((a, b) =>
    (b.wins - a.wins) || (b.matchScore - a.matchScore) || String(a.id).localeCompare(String(b.id)));
}

function showResults(state) {
  if (resultsShown || !state) return;
  resultsShown = true;
  const winnerId = state.matchWinnerId || (state.players.find((p) => p.wins >= 2) || {}).id;
  const winner = state.players.find((p) => p.id === winnerId) || standingsForResults(state)[0];
  const iWon = winner && winner.id === localId;

  els.resultsTitle.textContent = iWon ? "YOU WIN!" : `${winner ? winner.name : "—"} WINS`;
  els.resultsSub.textContent = iWon
    ? "Champion of the arena. The pixels bow to you."
    : mode === "solo" || mode === "host" || mode === "client"
      ? "Rematch? Run it back."
      : "";

  els.resultsList.textContent = "";
  standingsForResults(state).forEach((p, i) => {
    const li = document.createElement("li");
    const rank = document.createElement("span"); rank.className = "rank"; rank.textContent = `${i + 1}`;
    const dot = document.createElement("span");
    dot.style.cssText = `width:12px;height:12px;border-radius:3px;background:${p.color};flex:none`;
    const nm = document.createElement("span"); nm.className = "rname"; nm.textContent = p.name + (p.id === localId ? " (you)" : "");
    const meta = document.createElement("span"); meta.className = "rmeta";
    meta.textContent = `${p.wins} round${p.wins === 1 ? "" : "s"} won`;
    const sc = document.createElement("span"); sc.className = "rscore"; sc.textContent = String(p.matchScore);
    li.append(rank, dot, nm, meta, sc);
    els.resultsList.appendChild(li);
  });

  setScreen("results");
  if (mode === "solo" || mode === "host" || mode === "client") {
    if (iWon) sfx.win(); else sfx.lose();
    postMatchScore(state);
  }
  els.btnAgain.textContent = mode === "client" ? "Request rematch" : "Play again";
}

// ---------- leaderboard API + local fallback ----------
function localScores() {
  try {
    const raw = JSON.parse(LS.get(LB_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((e) => e && typeof e.score === "number") : [];
  } catch {
    return [];
  }
}

function saveLocalScore(entry) {
  const list = localScores();
  list.push(entry);
  list.sort((a, b) => b.score - a.score);
  LS.set(LB_KEY, JSON.stringify(list.slice(0, 30)));
  return list;
}

function renderLeaderboard(entries, sourceLabel) {
  els.lbList.textContent = "";
  const top = (entries || []).slice(0, 10);
  if (!top.length) {
    const li = document.createElement("li");
    li.textContent = "No scores yet — be the first legend.";
    els.lbList.appendChild(li);
  } else {
    top.forEach((e, i) => {
      const li = document.createElement("li");
      const rank = document.createElement("span"); rank.className = "rank"; rank.textContent = `${i + 1}.`;
      const nm = document.createElement("span"); nm.className = "pname"; nm.textContent = String(e.player || "?").slice(0, 24);
      const meta = document.createElement("span"); meta.className = "pmeta";
      meta.textContent = e.meta ? String(e.meta).slice(0, 40) : "";
      const sc = document.createElement("span"); sc.className = "pscore"; sc.textContent = String(Math.round(e.score));
      li.append(rank, nm, meta, sc);
      els.lbList.appendChild(li);
    });
  }
  els.lbStatus.textContent = sourceLabel;
}

async function fetchWithTimeout(url, opts = {}, ms = 4000) {
  const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
  try {
    return await fetch(url, { ...opts, signal: ctl ? ctl.signal : undefined });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// The live leaderboard API only allows the production origin (CORS), so
// from localhost we skip remote calls entirely (a fetch there would log
// an unavoidable CORS console error) and use the localStorage board.
// On the real site the remote board is fetched/posted as normal.
function remoteApiUsable() {
  if (!window.YAEGER_API) return false;
  const h = location.hostname;
  return h !== "localhost" && h !== "127.0.0.1" && h !== "::1" && h !== "";
}

async function refreshLeaderboard() {
  const api = window.YAEGER_API;
  if (api && remoteApiUsable()) {
    try {
      const res = await fetchWithTimeout(`${api}/games/scores?game=pixel-duel`);
      const data = await res.json();
      if (data && Array.isArray(data.scores) && data.scores.length) {
        renderLeaderboard(data.scores, "Live · yaeger leaderboard");
        return;
      }
    } catch { /* fall through to local scores */ }
  }
  renderLeaderboard(localScores(), "Local scores (offline fallback)");
}

async function postMatchScore(state) {
  if (scorePosted) return;
  scorePosted = true;
  const me = state.players.find((p) => p.id === localId);
  if (!me) return;
  const entry = {
    game: "pixel-duel",
    player: readName().slice(0, 24),
    score: Math.round(me.matchScore),
    meta: `${me.wins} win${me.wins === 1 ? "" : "s"} · ${me.matchGems || me.gems} gems`.slice(0, 40),
    createdAt: new Date().toISOString(),
  };
  saveLocalScore(entry);
  const api = window.YAEGER_API;
  if (!api || !remoteApiUsable()) { renderLeaderboard(localScores(), "Local scores (offline fallback)"); return; }
  try {
    const res = await fetchWithTimeout(`${api}/games/scores?game=pixel-duel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
    });
    if (res.ok) await refreshLeaderboard();
    else renderLeaderboard(localScores(), "Local scores (offline fallback)");
  } catch {
    renderLeaderboard(localScores(), "Local scores (offline fallback)");
  }
}

// ---------- HUD ----------
let hudCache = "";
function updateHUD(state) {
  if (!state || screen === "title" || screen === "lobby") return;
  const phase = state.phase;
  let timerText;
  if (phase === "countdown") {
    const rem = state.phaseTick != null ? Math.max(0, Math.ceil((180 - state.phaseTick) / 60)) : 3;
    timerText = `▶ ${rem}`;
  } else if (phase === "playing") {
    timerText = `${timeLeftSeconds(state)}s`;
  } else if (phase === "roundEnd") {
    timerText = "ROUND!";
  } else {
    timerText = "END";
  }

  const local = state.players.find((p) => p.id === localId);
  const dashFrac = local ? clamp(1 - (local.dashCd || 0) / DASH_COOLDOWN_TICKS, 0, 1) : 1;
  const sig = [
    timerText, state.roundNumber,
    state.players.map((p) => `${p.id}:${p.score}:${p.wins}`).join(","),
    Math.round(dashFrac * 20),
  ].join("|");
  if (sig === hudCache) return;
  hudCache = sig;

  els.hudTimer.textContent = timerText;
  els.hudTimer.classList.toggle("danger", phase === "playing" && timeLeftSeconds(state) <= 10);
  els.hudRound.textContent = `ROUND ${state.roundNumber || 1}/3`;
  if (els.dashFill) els.dashFill.style.width = `${Math.round(dashFrac * 100)}%`;
  els.hudDash.firstChild.textContent = dashFrac >= 1 ? "DASH READY" : "DASH …";

  els.hudScores.textContent = "";
  for (const p of [...state.players].sort((a, b) => b.score - a.score)) {
    const chip = document.createElement("span");
    chip.className = "score-chip" + (p.id === localId ? " me" : "");
    const dot = document.createElement("span"); dot.className = "dot"; dot.style.background = p.color;
    const nm = document.createElement("span"); nm.textContent = `${p.name} `;
    const sc = document.createElement("span"); sc.textContent = String(p.score);
    chip.append(dot, nm, sc);
    if (p.wins > 0) {
      const w = document.createElement("span"); w.className = "wins";
      w.textContent = "●".repeat(Math.min(2, p.wins));
      w.setAttribute("aria-label", `${p.wins} round wins`);
      chip.appendChild(w);
    }
    els.hudScores.appendChild(chip);
  }
}

// ---------- online (WonderMP) ----------
function onRoomUpdate(room) {
  if (!mp) return;
  updateLobby(room);
}

function updateLobby(room) {
  if (screen !== "lobby" || !mp) return;
  els.lobbyCode.textContent = mp.code || room?.code || "····";
  const players = (room?.players || mp.room?.players || []).filter((p) => p.connected !== false);
  els.lobbyPlayers.textContent = "";
  if (!players.length) {
    const li = document.createElement("li");
    li.textContent = "Waiting for players…";
    els.lobbyPlayers.appendChild(li);
  }
  for (const p of players) {
    const li = document.createElement("li");
    const nm = document.createElement("span"); nm.textContent = p.name || "Player";
    li.appendChild(nm);
    if (p.host || room?.hostId === p.id) {
      const b = document.createElement("span"); b.className = "badge"; b.textContent = "HOST";
      li.appendChild(b);
    }
    if (p.id === mp.playerId) {
      const b = document.createElement("span"); b.className = "badge"; b.textContent = "YOU";
      li.appendChild(b);
    }
    const r = document.createElement("span"); r.className = "ready";
    r.textContent = p.ready ? "✓ ready" : "…";
    li.appendChild(r);
    els.lobbyPlayers.appendChild(li);
  }
  els.btnLobbyStart.hidden = !mp.isHost;
  els.btnLobbyReady.hidden = mp.isHost;
  els.btnLobbyReady.setAttribute("aria-pressed", String(readyFlag));
  els.lobbyStatus.textContent = mp.isHost
    ? "You're host — start the duel whenever you're ready. Empty slots fill with bots."
    : "Waiting for the host to start. Share the invite so friends can join!";
}

function onMpMsg(msg) {
  if (!msg) return;
  const { event, data, from } = msg;
  if (event === "input" && mode === "host" && from) {
    remoteInputs.set(from, unpackInput(data));
  } else if (event === "start" && mode !== "host" && data && Array.isArray(data.players)) {
    beginOnlineMatch(data.seed, data.players, data.difficulty || "normal");
  } else if (event === "rematch" && mp && mp.isHost && (screen === "results" || (match && match.phase === "matchEnd"))) {
    startOnlineMatch();
  }
}

function onMpState(state) {
  if (mode === "host" || mode === "demo") return;
  const decoded = decodeSnapshot(state);
  if (!decoded) return;
  remotePrev = remoteCurr;
  remoteCurr = decoded;
  remoteAt = performance.now();
  if (decoded.events && decoded.events.length) processEvents(decoded.events, decoded);
  if (decoded.phase === "matchEnd" && !resultsShown) showResults(decoded);
  if (decoded.phase === "roundEnd" && lastPhaseSeen !== "roundEnd") {
    const w = decoded.players.find((p) => p.id === decoded.roundWinnerId);
    if (w) banner(`${w.name} TAKES ROUND ${decoded.roundNumber}!`, 2400);
  }
  lastPhaseSeen = decoded.phase;
}

function onMpStatus(s) {
  if (!s) return;
  if (s.hostLeft) {
    toast(s.newHostId === mp?.playerId ? "Host left — you're the new host!" : "Host left the room.", 3000);
  } else if (s.closed) {
    toast("Room closed by the host.", 3000);
    leaveToTitle();
  }
  // {online:false} during connect is handled by connectOnline's await.
}

function beginOnlineMatch(seed, specs, diff) {
  match = createMatch({ seed, difficulty: diff, players: specs });
  mode = mp && mp.isHost ? "host" : "client";
  localId = mp ? mp.playerId : "p1";
  brains = new Map();
  botRng = createRng(`${seed}-bots`);
  trails = {};
  particles = createParticles();
  remoteInputs = new Map();
  remotePrev = remoteCurr = null;
  pendingNetEvents = [];
  netTick = 0;
  resultsShown = false;
  scorePosted = false;
  lastPhaseSeen = "";
  hudCache = "";
  if (mode === "host") {
    // Announce the authoritative starting snapshot immediately.
    mp.setState(encodeSnapshot(match, []));
  }
  setScreen("playing");
  banner("ROUND 1", 1200);
  toast(mode === "host" ? "You're hosting — good luck!" : "Connected! Good luck!", 2200);
}

function startOnlineMatch() {
  if (!mp || !mp.online) return;
  const roomPlayers = ((mp.room && mp.room.players) || []).filter((p) => p.connected !== false);
  const specs = roomPlayers.map((p) => ({ id: p.id, name: p.name }));
  if (!specs.some((s) => s.id === mp.playerId)) {
    specs.unshift({ id: mp.playerId, name: readName() });
  }
  let bi = 0;
  while (specs.length < 4) {
    const name = BOT_NAMES[(bi * 2 + specs.length) % BOT_NAMES.length] || `BOT${bi + 1}`;
    specs.push({ id: `bot${bi + 1}`, name, isBot: true });
    bi += 1;
  }
  const seed = newSeed();
  mp.send("start", { seed, difficulty, players: specs });
  beginOnlineMatch(seed, specs, difficulty);
}

async function connectOnline(fromAutoJoin = false) {
  if (connecting || (mp && mp.online)) return;
  sfx.ensure();
  const W = window.WonderMP;
  if (!W) {
    toast("Online isn't available in this browser — solo duel it is!", 3600);
    if (!fromAutoJoin) startSoloMatch();
    return;
  }
  connecting = true;
  els.btnOnline.disabled = true;
  els.btnOnline.textContent = "Connecting…";
  const urlRoom = new URLSearchParams(location.search).get("room");
  const opts = {
    game: "pixel-duel",
    name: readName(),
    maxPlayers: 4,
    onRoom: onRoomUpdate,
    onMsg: onMpMsg,
    onState: onMpState,
    onStatus: onMpStatus,
  };
  try {
    mp = urlRoom ? await W.join({ ...opts, code: urlRoom.toUpperCase() }) : await W.create(opts);
  } catch {
    mp = null;
  }
  connecting = false;
  els.btnOnline.disabled = false;
  els.btnOnline.textContent = "Play online";

  if (!mp || !mp.online) {
    mp = null;
    toast("Couldn't reach the online arena — playing solo vs bots instead!", 4200);
    if (!fromAutoJoin) startSoloMatch();
    return;
  }

  // Online! Mount the shared status pill (also wraps our room/status hooks).
  if (!pillMounted) {
    try {
      W.mountPill(mp, { label: "Pixel Duel" });
      pillMounted = true;
    } catch { /* pill is cosmetic */ }
  }
  readyFlag = false;
  mode = "lobby";
  setScreen("lobby");
  updateLobby(mp.room);
  toast(`Room ${mp.code} is open — share the invite!`, 3600);
}

function leaveToTitle() {
  if (mp) { try { mp.leave(); } catch { /* already gone */ } }
  mp = null;
  const pill = document.getElementById("wondermp-pill");
  if (pill) pill.remove();
  pillMounted = false;
  readyFlag = false;
  remoteInputs = new Map();
  remotePrev = remoteCurr = null;
  pendingNetEvents = [];
  resultsShown = false;
  scorePosted = false;
  hudCache = "";
  startDemo();
  setScreen("title");
}

// ---------- simulation tick (fixed 60Hz) ----------
function tickSim() {
  if (screen === "paused") return;

  if (mode === "demo") {
    if (!match) return;
    const evs = stepMatch(match, botInputsFor(match));
    updateTrails(match);
    updateParticles(particles);
    // Quiet attract-mode sparkle only — no sound before a user gesture.
    processEvents(evs.filter((e) => e.type === "pickup" || e.type === "dash"), match);
    if (match.phase === "matchEnd") startDemo();
    return;
  }

  if (screen === "lobby" || screen === "title") return;

  if (mode === "solo") {
    if (!match) return;
    const inputs = { ...botInputsFor(match), [localId]: gatherLocalInput() };
    const evs = stepMatch(match, inputs);
    processEvents(evs, match);
    updateTrails(match);
    updateParticles(particles);
    if (match.phase === "matchEnd") showResults(match);
    return;
  }

  if (mode === "host") {
    if (!match || !mp) return;
    const inputs = { ...botInputsFor(match) };
    for (const p of match.players) {
      if (p.isBot) continue;
      inputs[p.id] = p.id === localId ? gatherLocalInput() : (remoteInputs.get(p.id) || { mx: 0, my: 0, dash: false });
    }
    const evs = stepMatch(match, inputs);
    processEvents(evs, match);
    pendingNetEvents.push(...evs);
    updateTrails(match);
    updateParticles(particles);
    netTick += 1;
    if (netTick % 3 === 0) {
      // ~20Hz authoritative snapshots; juice events ride along.
      mp.setState(encodeSnapshot(match, pendingNetEvents));
      pendingNetEvents = [];
    }
    if (match.phase === "matchEnd") showResults(match);
    return;
  }

  if (mode === "client") {
    netTick += 1;
    if (mp && mp.online && netTick % 2 === 0) {
      mp.send("input", packInput(gatherLocalInput()));
    } else if (netTick % 2 === 0) {
      gatherLocalInput(); // drain a queued dash rather than firing it late
    }
    const rs = currentRenderState();
    if (rs) { updateTrails(rs); updateParticles(particles); }
    return;
  }
}

function currentRenderState() {
  if (mode === "client" && remoteCurr) {
    const alpha = clamp((performance.now() - remoteAt) / 50, 0, 1);
    return interpolateSnapshots(remotePrev, remoteCurr, alpha);
  }
  return match;
}

// ---------- resize (DPR-aware) ----------
function resize() {
  const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
  viewW = window.innerWidth;
  viewH = window.innerHeight;
  canvas.width = Math.round(viewW * dpr);
  canvas.height = Math.round(viewH * dpr);
  canvas.style.width = `${viewW}px`;
  canvas.style.height = `${viewH}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
}
window.addEventListener("resize", resize);
window.orientationchange = () => setTimeout(resize, 60);

// ---------- main loop ----------
let lastTs = 0;
let accumulator = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  if (!lastTs) lastTs = ts;
  let dt = ts - lastTs;
  lastTs = ts;
  if (dt > 250) dt = 250; // tab-switch guard
  accumulator += dt;
  let guard = 0;
  while (accumulator >= STEP_MS && guard < 5) {
    tickSim();
    accumulator -= STEP_MS;
    guard += 1;
  }
  if (guard >= 5) accumulator = 0;

  const state = currentRenderState();
  if (!state) return;

  // Portrait phones get a follow-cam zoom (the whole arena would be a
  // postage stamp); landscape/desktop fit the full arena as designed.
  let camScale = fitScale(viewW, viewH);
  let camLocalId = mode === "demo" ? "__none__" : localId;
  if (viewH > viewW && mode !== "demo") {
    camScale *= 1.55;
    const me = state.players.find((p) => p.id === localId);
    if (me) {
      const halfW = viewW / camScale / 2;
      const halfH = viewH / camScale / 2;
      const fx = halfW < WORLD_W / 2 ? clamp(me.x, halfW, WORLD_W - halfW) : CENTER_X;
      const fy = halfH < WORLD_H / 2 ? clamp(me.y, halfH, WORLD_H - halfH) : CENTER_Y;
      stepCamera(cam, { x: fx, y: fy }, 0.09);
    } else {
      stepCamera(cam, cameraTarget(state, camLocalId), 0.07);
    }
  } else {
    stepCamera(cam, cameraTarget(state, camLocalId), 0.07);
  }
  shake = Math.max(0, shake - dt * 0.04);
  hitFlash = Math.max(0, hitFlash - dt * 0.0012);
  const shakeX = reducedMotion ? 0 : (Math.random() * 2 - 1) * shake;
  const shakeY = reducedMotion ? 0 : (Math.random() * 2 - 1) * shake;

  ctx.setTransform(clamp(window.devicePixelRatio || 1, 1, 2), 0, 0, clamp(window.devicePixelRatio || 1, 1, 2), 0, 0);
  ctx.imageSmoothingEnabled = false;
  drawScene(ctx, state, {
    width: viewW,
    height: viewH,
    localId: mode === "demo" ? null : localId,
    particles,
    trails,
    hitFlash,
    camera: { x: cam.x, y: cam.y, scale: camScale, shakeX, shakeY },
  });
  updateHUD(state);
}

// ---------- touch controls ----------
function refreshTouchMode() {
  isTouch = isTouch || (typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches)
    || "ontouchstart" in window;
  document.body.classList.toggle("touch", isTouch);
}
window.addEventListener("touchstart", () => { isTouch = true; refreshTouchMode(); }, { passive: true });

function joySetFromEvent(e) {
  const r = els.joystick.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  let dx = e.clientX - cx;
  let dy = e.clientY - cy;
  const max = r.width / 2 - 8;
  const len = Math.hypot(dx, dy);
  if (len > max) { dx = (dx / len) * max; dy = (dy / len) * max; }
  els.joyKnob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
  joy.x = dx / max;
  joy.y = dy / max;
}
function joyReset() {
  joy.active = false;
  joy.id = null;
  joy.x = 0; joy.y = 0;
  els.joyKnob.style.transform = "translate(-50%,-50%)";
}
els.joystick.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  sfx.ensure();
  els.joystick.setPointerCapture(e.pointerId);
  joy.active = true;
  joy.id = e.pointerId;
  joySetFromEvent(e);
});
els.joystick.addEventListener("pointermove", (e) => {
  if (joy.active && e.pointerId === joy.id) joySetFromEvent(e);
});
for (const ev of ["pointerup", "pointercancel"]) {
  els.joystick.addEventListener(ev, (e) => { if (e.pointerId === joy.id) joyReset(); });
}
els.btnDashTouch.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  sfx.ensure();
  dashQueued = true;
});

// ---------- wire up controls ----------
for (const btn of document.querySelectorAll("[data-diff]")) {
  btn.addEventListener("click", () => {
    difficulty = btn.dataset.diff || "normal";
    for (const b of document.querySelectorAll("[data-diff]")) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    sfx.ensure(); sfx.click();
  });
}

els.name.value = LS.get(NAME_KEY) || "";
els.name.addEventListener("input", () => LS.set(NAME_KEY, els.name.value.slice(0, 24)));

els.btnPlay.addEventListener("click", () => { sfx.ensure(); sfx.click(); startSoloMatch(); });
els.btnOnline.addEventListener("click", () => { sfx.ensure(); connectOnline(false); });

els.btnMute.addEventListener("click", () => {
  sfx.ensure(); sfx.toggle(); updateMuteBtn();
});
els.btnPause.addEventListener("click", () => togglePause());

els.btnResume.addEventListener("click", () => togglePause());
els.btnRestart.addEventListener("click", () => {
  if (mode === "solo") { setScreen("playing"); startSoloMatch(); }
  else togglePause();
});
els.btnQuit.addEventListener("click", () => leaveToTitle());

els.btnCopyInvite.addEventListener("click", async () => {
  if (!mp) return;
  const url = mp.inviteUrl();
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(url);
    toast("Invite link copied!");
  } catch {
    toast(`Invite: ${url}`, 5000);
  }
});
els.btnLobbyStart.addEventListener("click", () => { sfx.ensure(); sfx.click(); startOnlineMatch(); });
els.btnLobbyReady.addEventListener("click", () => {
  readyFlag = !readyFlag;
  if (mp) mp.setReady(readyFlag);
  els.btnLobbyReady.setAttribute("aria-pressed", String(readyFlag));
  els.btnLobbyReady.textContent = readyFlag ? "Ready ✓" : "Ready";
});
els.btnLobbyLeave.addEventListener("click", () => leaveToTitle());

els.btnAgain.addEventListener("click", () => {
  sfx.ensure(); sfx.click();
  if (mode === "solo") startSoloMatch();
  else if (mode === "host") startOnlineMatch();
  else if (mode === "client" && mp) {
    mp.send("rematch", {});
    toast("Rematch requested — waiting for the host…", 2600);
  }
});
els.btnHome.addEventListener("click", () => leaveToTitle());
els.btnLbRefresh.addEventListener("click", () => { refreshLeaderboard(); });

// First-gesture audio unlock (autoplay policy) without starting any sound.
window.addEventListener("pointerdown", () => sfx.ensure(), { passive: true });

// ---------- init ----------
updateMuteBtn();
refreshTouchMode();
resize();
startDemo();
setScreen("title");
renderLeaderboard(localScores(), "Local scores (offline fallback)");
refreshLeaderboard();

// Share-link play: ?room=CODE auto-joins (the one case where we connect
// without a button click, per the WonderMP contract).
if (new URLSearchParams(location.search).get("room")) {
  connectOnline(true);
}

requestAnimationFrame(frame);

// Exposed for debugging / smoke tests.
window.__pixelDuel = {
  getState: () => currentRenderState(),
  getMode: () => mode,
  getScreen: () => screen,
  startSolo: startSoloMatch,
};
