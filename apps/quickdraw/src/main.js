// QuickDraw UI wiring: canvas drawing, solo modes, and the WonderMP party
// game (host-authoritative rounds). Pure game logic lives in the sibling
// modules; this file only touches the DOM, canvas and network.

import { randomWord, describeWord } from "./words.js";
import { containsWord } from "./guess.js";
import { sortedScores, winnerOf } from "./scoring.js";
import {
  PALETTE, BRUSH_SIZES, BRUSH_LABELS, PAPER_COLOR,
  createStroke, encodeBatch, decodeBatch, applyPacket, mergeStrokes,
  removeStrokeById, undoLastStroke, StrokeBatcher, clamp01,
} from "./strokes.js";
import {
  createGame, startGame, chooseWord, tick, submitGuess, nextRound,
  publicSnapshot, drawerOf,
} from "./game.js";
import { fetchLeaderboard, submitScore, loadLocalScores } from "./net.js";

const $ = (id) => document.getElementById(id);
const els = {
  nameInput: $("nameInput"), homeView: $("homeView"), playView: $("playView"),
  modeTitle: $("modeTitle"), modeSub: $("modeSub"),
  timerPill: $("timerPill"), timerText: $("timerText"),
  promptBar: $("promptBar"), promptText: $("promptText"), hintText: $("hintText"),
  wordChoiceBar: $("wordChoiceBar"), wordChoices: $("wordChoices"),
  palette: $("palette"), brushSizes: $("brushSizes"),
  btnEraser: $("btnEraser"), btnUndo: $("btnUndo"), btnClear: $("btnClear"), btnDownload: $("btnDownload"),
  canvasWrap: $("canvasWrap"), canvas: $("drawCanvas"),
  canvasOverlay: $("canvasOverlay"), canvasOverlayText: $("canvasOverlayText"),
  lobbyPanel: $("lobbyPanel"), offlineBanner: $("offlineBanner"), lobbyOnline: $("lobbyOnline"),
  roomCodeText: $("roomCodeText"), btnCopyInvite: $("btnCopyInvite"), readyToggle: $("readyToggle"),
  playerList: $("playerList"), hostControls: $("hostControls"), roundsSelect: $("roundsSelect"),
  btnStartGame: $("btnStartGame"), lobbyStatus: $("lobbyStatus"), btnLeaveRoom: $("btnLeaveRoom"),
  scorePanel: $("scorePanel"), scoreList: $("scoreList"), scoreNote: $("scoreNote"),
  chatPanel: $("chatPanel"), chatTitle: $("chatTitle"), chatLog: $("chatLog"),
  chatForm: $("chatForm"), chatInput: $("chatInput"),
  timedPanel: $("timedPanel"), timedDuration: $("timedDuration"),
  btnTimedNew: $("btnTimedNew"), btnTimedFinish: $("btnTimedFinish"), timedStatus: $("timedStatus"),
  galleryPanel: $("galleryPanel"), galleryGrid: $("galleryGrid"), galleryEmpty: $("galleryEmpty"),
  leaderboardList: $("leaderboardList"), leaderboardNote: $("leaderboardNote"),
};
const ctx = els.canvas.getContext("2d");

// ---------- persistent bits ----------
const NAME_KEY = "quickdraw_name";
const GALLERY_KEY = "quickdraw_gallery_v1";
function storageGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function storageSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
function getPlayerName() {
  const v = (els.nameInput.value || "").trim().slice(0, 20);
  return v || "Artist";
}

// ---------- app state ----------
let mode = "home"; // home | free | timed | online
let strokes = [];
const tool = { colorIdx: 0, sizeIdx: 1, eraser: false };
let activeStroke = null;
let batcher = null;
let batchTimer = null;
let lastPoint = null;
let lastMid = null;
let drawPointerId = null;

let mp = null;
let pillEl = null;
let roomPlayers = [];
let G = null; // host-authoritative game state (only on the host client)
let view = null; // latest public snapshot (clients), or host mirror
let myWord = null;
let myChoices = null;
let hostTimer = null;
let lastHostMs = 0;
let lastBroadcastMs = 0;
let choosingSinceMs = 0;
let roundEndAtMs = 0;
let broadcastSoonTimer = null;
let postedGameEndKey = null;

let timedPrompt = null;
let timedEndsAt = 0;
let timedRunning = false;
let timedSaved = false;

let gallery = loadGallery();

// ---------- canvas ----------
function fitCanvas() {
  const w = els.canvasWrap.clientWidth;
  const h = els.canvasWrap.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(w * dpr);
  const H = Math.round(h * dpr);
  if (els.canvas.width !== W || els.canvas.height !== H) {
    els.canvas.width = W;
    els.canvas.height = H;
  }
  redrawAll();
}

function strokePaint(s) { return s.erase ? PAPER_COLOR : s.color; }

function drawStroke(c2, s, W, H) {
  const pts = s.points || [];
  if (!pts.length || !c2) return;
  const paint = strokePaint(s);
  c2.strokeStyle = paint;
  c2.fillStyle = paint;
  c2.lineWidth = Math.max(1, s.size * W);
  c2.lineCap = "round";
  c2.lineJoin = "round";
  const X = (p) => p.x * W;
  const Y = (p) => p.y * H;
  if (pts.length === 1) {
    c2.beginPath();
    c2.arc(X(pts[0]), Y(pts[0]), c2.lineWidth / 2, 0, Math.PI * 2);
    c2.fill();
    return;
  }
  c2.beginPath();
  c2.moveTo(X(pts[0]), Y(pts[0]));
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (X(pts[i]) + X(pts[i + 1])) / 2;
    const my = (Y(pts[i]) + Y(pts[i + 1])) / 2;
    c2.quadraticCurveTo(X(pts[i]), Y(pts[i]), mx, my);
  }
  c2.lineTo(X(pts[pts.length - 1]), Y(pts[pts.length - 1]));
  c2.stroke();
}

function redrawAll() {
  if (!ctx || !els.canvas.width) return;
  const W = els.canvas.width;
  const H = els.canvas.height;
  ctx.fillStyle = PAPER_COLOR;
  ctx.fillRect(0, 0, W, H);
  for (const s of strokes) drawStroke(ctx, s, W, H);
  syncTools();
}

function setOverlay(text) {
  if (text) {
    els.canvasOverlay.hidden = false;
    els.canvasOverlayText.textContent = text;
  } else {
    els.canvasOverlay.hidden = true;
    els.canvasOverlayText.textContent = "";
  }
}

function toNorm(e) {
  const r = els.canvas.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  return {
    x: clamp01((e.clientX - r.left) / r.width),
    y: clamp01((e.clientY - r.top) / r.height),
  };
}

function liveDot(p) {
  if (!ctx || !activeStroke) return;
  const W = els.canvas.width;
  const H = els.canvas.height;
  ctx.fillStyle = strokePaint(activeStroke);
  ctx.beginPath();
  ctx.arc(p.x * W, p.y * H, Math.max(1, activeStroke.size * W) / 2, 0, Math.PI * 2);
  ctx.fill();
}

function liveSegment(fromMid, ctrl, toMid) {
  if (!ctx || !activeStroke) return;
  const W = els.canvas.width;
  const H = els.canvas.height;
  ctx.strokeStyle = strokePaint(activeStroke);
  ctx.lineWidth = Math.max(1, activeStroke.size * W);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(fromMid.x * W, fromMid.y * H);
  ctx.quadraticCurveTo(ctrl.x * W, ctrl.y * H, toMid.x * W, toMid.y * H);
  ctx.stroke();
}

function addLivePoint(p) {
  if (!activeStroke || !lastPoint) return;
  activeStroke.points.push(p);
  if (batcher) batcher.addPoint(p.x, p.y);
  const mid = { x: (lastPoint.x + p.x) / 2, y: (lastPoint.y + p.y) / 2 };
  liveSegment(lastMid, lastPoint, mid);
  lastMid = mid;
  lastPoint = p;
}

function startStroke(p, pointerId) {
  drawPointerId = pointerId;
  activeStroke = createStroke({
    color: tool.eraser ? PAPER_COLOR : PALETTE[tool.colorIdx],
    size: BRUSH_SIZES[tool.sizeIdx],
    erase: tool.eraser,
    points: [p],
    done: false,
  });
  strokes.push(activeStroke);
  lastPoint = p;
  lastMid = p;
  liveDot(p);
  batcher = new StrokeBatcher({
    intervalMs: 50,
    send: (packets) => {
      if (mode === "online" && mp && mp.online) mp.send("stroke", { packets });
    },
  });
  batcher.begin(activeStroke);
  batcher.addPoint(p.x, p.y);
  batchTimer = setInterval(() => { if (batcher) batcher.tick(); }, 50);
}

function finishStroke() {
  if (batcher) batcher.end();
  batcher = null;
  if (batchTimer) { clearInterval(batchTimer); batchTimer = null; }
  if (activeStroke) activeStroke.done = true;
  activeStroke = null;
  lastPoint = null;
  lastMid = null;
  drawPointerId = null;
  redrawAll();
  if (mode === "online" && mp && mp.online && mp.isHost && G) scheduleBroadcast();
}

els.canvas.addEventListener("pointerdown", (e) => {
  if (activeStroke || !canDraw()) return;
  const p = toNorm(e);
  if (!p) return;
  e.preventDefault();
  try { els.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  startStroke(p, e.pointerId);
});
els.canvas.addEventListener("pointermove", (e) => {
  if (!activeStroke || e.pointerId !== drawPointerId) return;
  e.preventDefault();
  let events = [e];
  try {
    const list = e.getCoalescedEvents && e.getCoalescedEvents();
    if (list && list.length) events = [...list];
  } catch (err) { /* fall back to the raw event */ }
  for (const ev of events) {
    const p = toNorm(ev);
    if (!p || !lastPoint) continue;
    const dx = p.x - lastPoint.x;
    const dy = p.y - lastPoint.y;
    if (dx * dx + dy * dy < 0.0015 * 0.0015) continue;
    addLivePoint(p);
  }
});
function endPointer(e) {
  if (activeStroke && e.pointerId === drawPointerId) finishStroke();
}
els.canvas.addEventListener("pointerup", endPointer);
els.canvas.addEventListener("pointercancel", endPointer);

// ---------- toolbar ----------
const COLOR_NAMES = ["Ink", "White", "Red", "Orange", "Yellow", "Green", "Teal", "Sky", "Indigo", "Purple", "Pink", "Brown"];
const BRUSH_SHORT = ["S", "M", "L", "XL"];

function buildToolbar() {
  PALETTE.forEach((c, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "swatch";
    b.style.background = c;
    b.setAttribute("aria-label", `Colour ${COLOR_NAMES[i] || c}`);
    b.dataset.idx = String(i);
    b.addEventListener("click", () => {
      tool.colorIdx = i;
      tool.eraser = false;
      syncTools();
    });
    els.palette.appendChild(b);
  });
  BRUSH_SIZES.forEach((s, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn brush-btn";
    b.textContent = BRUSH_SHORT[i];
    b.setAttribute("aria-label", `Brush size ${BRUSH_LABELS[i]}`);
    b.dataset.idx = String(i);
    b.addEventListener("click", () => {
      tool.sizeIdx = i;
      tool.eraser = false;
      syncTools();
    });
    els.brushSizes.appendChild(b);
  });
  els.btnEraser.addEventListener("click", () => {
    tool.eraser = !tool.eraser;
    syncTools();
  });
  els.btnUndo.addEventListener("click", doUndo);
  els.btnClear.addEventListener("click", doClear);
  els.btnDownload.addEventListener("click", downloadPNG);
}

function syncTools() {
  els.palette.querySelectorAll("button").forEach((b) => {
    b.setAttribute("aria-pressed", String(Number(b.dataset.idx) === tool.colorIdx && !tool.eraser));
  });
  els.brushSizes.querySelectorAll("button").forEach((b) => {
    b.setAttribute("aria-pressed", String(Number(b.dataset.idx) === tool.sizeIdx && !tool.eraser));
  });
  els.btnEraser.setAttribute("aria-pressed", String(tool.eraser));
  const en = canDraw();
  els.palette.querySelectorAll("button").forEach((b) => { b.disabled = !en; });
  els.brushSizes.querySelectorAll("button").forEach((b) => { b.disabled = !en; });
  els.btnEraser.disabled = !en;
  els.btnUndo.disabled = !en || strokes.length === 0;
  els.btnClear.disabled = !en || strokes.length === 0;
  els.btnDownload.disabled = strokes.length === 0;
}

function doUndo() {
  if (!canDraw() || !strokes.length) return;
  const removed = undoLastStroke(strokes);
  if (!removed) return;
  redrawAll();
  if (mode === "online" && mp && mp.online) {
    mp.send("undo", { strokeId: removed.id });
    if (mp.isHost && G) scheduleBroadcast();
  }
}

function doClear() {
  if (!canDraw() || !strokes.length) return;
  strokes = [];
  redrawAll();
  if (mode === "online" && mp && mp.online) {
    mp.send("clear", {});
    if (mp.isHost && G) scheduleBroadcast();
  }
}

function downloadPNG() {
  if (!strokes.length) return;
  const W = 1200;
  const ratio = els.canvas.width > 0 ? els.canvas.height / els.canvas.width : 0.75;
  const H = Math.max(200, Math.round(W * ratio) || 900);
  const off = document.createElement("canvas");
  off.width = W;
  off.height = H;
  const c2 = off.getContext("2d");
  if (!c2) return;
  c2.fillStyle = PAPER_COLOR;
  c2.fillRect(0, 0, W, H);
  for (const s of strokes) drawStroke(c2, s, W, H);
  const trigger = (href) => {
    const a = document.createElement("a");
    a.href = href;
    a.download = "quickdraw.png";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  if (typeof off.toBlob === "function") {
    off.toBlob((blob) => {
      if (blob) {
        const url = URL.createObjectURL(blob);
        trigger(url);
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      } else {
        trigger(off.toDataURL("image/png"));
      }
    }, "image/png");
  } else {
    trigger(off.toDataURL("image/png"));
  }
}

// ---------- online state helpers ----------
function myId() { return mp ? mp.playerId : null; }
function isHost() { return Boolean(mp && mp.isHost); }
function currentPhase() {
  if (isHost() && G) return G.phase;
  if (view) return view.phase;
  if (G) return G.phase;
  return "lobby";
}
function currentDrawerId() {
  if (isHost() && G) return G.drawerId;
  if (view) return view.drawerId;
  return G ? G.drawerId : null;
}
function isMeDrawer() {
  const id = myId();
  return Boolean(id) && currentDrawerId() === id;
}
function currentWord() {
  if (isHost() && G) return G.word;
  return myWord || (view && view.word) || null;
}
function drawerNameNow() {
  if (view && view.drawerName) return view.drawerName;
  const d = G ? drawerOf(G) : null;
  if (d) return d.name;
  const list = (view && view.players) || (G && G.players) || [];
  const found = list.find((p) => p.id === currentDrawerId());
  return found ? found.name : "Someone";
}
function canDraw() {
  if (mode === "free" || mode === "timed") return true;
  if (mode === "online") return currentPhase() === "drawing" && isMeDrawer();
  return false;
}
function formatHint(pattern) {
  return String(pattern || "").split("").join(" ");
}
function setLobbyStatus(text) {
  els.lobbyStatus.textContent = text || "";
}

// ---------- chat ----------
function addChat({ name = "", text = "", kind = "chat", mine = false } = {}) {
  const div = document.createElement("div");
  div.className = "chat-msg" + (kind === "system" ? " system" : kind === "good" ? " good" : "") + (mine ? " mine" : "");
  if (kind === "system" || kind === "good") {
    div.textContent = text;
  } else {
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = `${name || "Someone"}: `;
    const span = document.createElement("span");
    span.textContent = text;
    div.append(who, span);
  }
  els.chatLog.appendChild(div);
  while (els.chatLog.children.length > 120) els.chatLog.firstChild.remove();
  els.chatLog.scrollTop = els.chatLog.scrollHeight;
}
function addChatSys(text, kind = "system") {
  addChat({ text, kind });
}

function sendChat(text) {
  if (mode !== "online" || !mp || !mp.online) return;
  const name = getPlayerName();
  if (mp.isHost) {
    if (G) { hostReceiveGuess(mp.playerId, name, text); return; }
    addChat({ name, text, mine: true });
    mp.send("chat", { text, name, fromId: mp.playerId });
    return;
  }
  const ph = view ? view.phase : "lobby";
  if (ph === "drawing" && isMeDrawer()) {
    if (containsWord(text, myWord || "")) {
      addChatSys("You can't type the word you're drawing!");
      return;
    }
    addChat({ name, text, mine: true });
    mp.send("chat", { text, name, fromId: mp.playerId });
    return;
  }
  if (ph === "drawing") {
    // Guess attempt: only the host evaluates it (and echoes wrong guesses
    // to the room as chat). The correct guess text is never broadcast.
    mp.send("guess", { text });
    return;
  }
  addChat({ name, text, mine: true });
  mp.send("chat", { text, name, fromId: mp.playerId });
}

// ---------- host authority ----------
function scheduleBroadcast() {
  if (broadcastSoonTimer) return;
  broadcastSoonTimer = setTimeout(() => {
    broadcastSoonTimer = null;
    broadcastSnapshot();
  }, 150);
}

function broadcastSnapshot() {
  if (!mp || !mp.online || !mp.isHost || !G) return;
  const snap = publicSnapshot(G, { forDrawer: false, nowMs: Date.now() });
  snap.strokes = encodeBatch(strokes);
  mp.setState(snap);
  view = snap;
  lastBroadcastMs = Date.now();
  renderFromView();
}

function sendWordChoicesToDrawer() {
  if (!G) return;
  if (G.drawerId === mp.playerId) myChoices = [...G.wordChoices];
  if (mp && mp.online) {
    mp.send("wordChoices", {
      drawerId: G.drawerId,
      roundIndex: G.roundIndex,
      choices: [...G.wordChoices],
    });
  }
  renderFromView();
}

function hostApplyChoice(word, drawerId) {
  if (!G) return false;
  const res = chooseWord(G, drawerId || G.drawerId, word);
  if (!res.ok) return false;
  strokes = [];
  redrawAll();
  if (G.drawerId === mp.playerId) myWord = G.word;
  myChoices = null;
  if (mp && mp.online) mp.send("yourWord", { drawerId: G.drawerId, word: G.word });
  broadcastSnapshot();
  return true;
}

function hostReceiveGuess(from, fromName, text) {
  if (!G) return;
  const res = submitGuess(G, from, text);
  const isSelf = from === mp.playerId;
  if (res.result === "correct") {
    const line = `🎉 ${fromName} guessed the word! +${res.points} pts`;
    addChatSys(line, "good");
    mp.send("chatSystem", { text: line, kind: "good" });
    mp.send("guessResult", { playerId: from, result: "correct", points: res.points });
    if (res.roundEnded) roundEndAtMs = Date.now();
    broadcastSnapshot();
  } else if (res.result === "close") {
    addChat({ name: fromName, text, mine: isSelf });
    mp.send("chat", { text, name: fromName, fromId: from });
    mp.send("guessResult", { playerId: from, result: "close" });
    if (isSelf) addChatSys("So close! One letter off.");
  } else if (res.result === "wrong") {
    addChat({ name: fromName, text, mine: isSelf });
    mp.send("chat", { text, name: fromName, fromId: from });
  } else if (res.result === "blocked") {
    mp.send("guessResult", { playerId: from, result: "blocked" });
    if (isSelf) addChatSys("You can't type the word you're drawing!");
  } else if (res.result === "already") {
    if (isSelf) addChatSys("You already guessed it — nice!");
  } else if (res.result === "chat") {
    addChat({ name: fromName, text, mine: isSelf });
    mp.send("chat", { text, name: fromName, fromId: from });
  }
}

function ensureHostLoop() {
  if (hostTimer) return;
  lastHostMs = Date.now();
  hostTimer = setInterval(hostLoopTick, 250);
}
function stopHostLoop() {
  if (hostTimer) { clearInterval(hostTimer); hostTimer = null; }
  if (broadcastSoonTimer) { clearTimeout(broadcastSoonTimer); broadcastSoonTimer = null; }
}

function hostLoopTick() {
  if (!mp || !mp.isHost || !G) return;
  const now = Date.now();
  const dt = Math.min(1, Math.max(0, (now - lastHostMs) / 1000));
  lastHostMs = now;
  if (G.phase === "drawing") {
    const events = tick(G, dt);
    const hasHint = events.some((e) => e.type === "hint");
    if (G.phase === "roundEnd") {
      roundEndAtMs = now;
      broadcastSnapshot();
    } else if (hasHint || now - lastBroadcastMs >= 1000) {
      broadcastSnapshot();
    }
  } else if (G.phase === "choosing") {
    if (choosingSinceMs && now - choosingSinceMs > 45000) {
      choosingSinceMs = 0;
      hostApplyChoice(G.wordChoices[0], G.drawerId);
      addChatSys("Picking took too long — the word was auto-picked!");
    }
  } else if (G.phase === "roundEnd") {
    if (!roundEndAtMs) roundEndAtMs = now;
    if (now - roundEndAtMs >= 4000) {
      roundEndAtMs = 0;
      const r = nextRound(G);
      if (r.gameEnd) {
        broadcastSnapshot();
        if (mp && mp.online) mp.send("gameEnd", {});
        postGameEndOnce();
      } else {
        strokes = [];
        redrawAll();
        myWord = null;
        myChoices = G.drawerId === mp.playerId ? [...G.wordChoices] : null;
        choosingSinceMs = now;
        sendWordChoicesToDrawer();
        broadcastSnapshot();
      }
    }
  }
  updateOnlineTimerText();
}

function postGameEndOnce() {
  if (!G) return;
  const key = `end-${G.roundIndex}-${G.totalRounds}-${G.players.length}`;
  if (postedGameEndKey === key) return;
  postedGameEndKey = key;
  const winner = winnerOf(G.players);
  if (!winner) return;
  submitScore({ player: winner.name, score: winner.score, meta: "party winner" })
    .then((res) => {
      addChatSys(
        `🏆 ${winner.name} wins the game with ${winner.score} points! (${res.saved === "api" ? "leaderboard updated" : "saved on this device — offline"})`,
        "good",
      );
      refreshLeaderboard();
    })
    .catch(() => { /* submitScore already falls back locally */ });
}

function hostStartGame() {
  if (!mp || !mp.isHost) return;
  const players = roomPlayers
    .filter((p) => p.connected !== false)
    .map((p) => ({ id: p.id, name: p.name }));
  if (players.length < 2) {
    setLobbyStatus("Need at least 2 players to start.");
    return;
  }
  G = createGame({ players, roundsPerPlayer: Number(els.roundsSelect.value) || 1 });
  const r = startGame(G);
  if (!r.ok) {
    setLobbyStatus(r.reason || "Could not start.");
    return;
  }
  strokes = [];
  redrawAll();
  myWord = null;
  myChoices = G.drawerId === mp.playerId ? [...G.wordChoices] : null;
  postedGameEndKey = null;
  roundEndAtMs = 0;
  choosingSinceMs = Date.now();
  ensureHostLoop();
  broadcastSnapshot();
  sendWordChoicesToDrawer();
  addChatSys("Game started — good luck, artists!");
}

// ---------- WonderMP handlers ----------
function handleRoom(room) {
  roomPlayers = (room && room.players) || [];
  if (mp && mp.code) els.roomCodeText.textContent = mp.code;
  else if (room && room.code) els.roomCodeText.textContent = room.code;
  renderLobby();
}

function handleStatus(s) {
  if (!s) return;
  if (s.online === false) {
    if (mode === "online") showOfflineSandbox();
  } else if (s.hostLeft) {
    if (s.newHostId && s.newHostId === myId()) {
      G = null;
      if (view) view = { ...view, phase: "lobby" };
      myWord = null;
      myChoices = null;
      addChatSys("The host left — you're the new host. Start a fresh game from the lobby.");
    } else {
      addChatSys("The host left; a new host was chosen. Scores are frozen — start a new game from the lobby.");
    }
    renderLobby();
    renderFromView();
  } else if (s.closed) {
    setLobbyStatus("This room was closed."); // room code is a string like "ABCD"
  }
}

function handleState(state) {
  if (!state || typeof state !== "object") return;
  if (mp && mp.isHost && G) return; // I am the authoritative host
  const prevPhase = view ? view.phase : null;
  view = state;
  if (Array.isArray(state.strokes)) {
    strokes = mergeStrokes(strokes, decodeBatch(state.strokes));
  }
  if (state.phase === "choosing" && prevPhase !== "choosing") {
    myWord = null;
    myChoices = null;
  }
  if (state.phase === "drawing" && prevPhase !== "drawing") {
    myChoices = null;
  }
  redrawAll();
  renderFromView();
}

function handleMsg({ event, data = {}, from = "", fromName = "" } = {}) {
  const me = myId();
  switch (event) {
    case "stroke": {
      const packets = (data && data.packets) || [];
      for (const pkt of packets) applyPacket(strokes, pkt);
      redrawAll();
      break;
    }
    case "undo":
      if (data && data.strokeId) {
        removeStrokeById(strokes, data.strokeId);
        redrawAll();
      }
      break;
    case "clear":
      strokes = [];
      redrawAll();
      break;
    case "yourWord":
      // Private-intent event: only the drawer honours it; guesser clients
      // deliberately ignore it (and the word never travels in snapshots).
      if (data && data.drawerId === me) {
        myWord = data.word;
        renderFromView();
      }
      break;
    case "wordChoices":
      if (data && data.drawerId === me && Array.isArray(data.choices)) {
        myChoices = [...data.choices];
        renderFromView();
      }
      break;
    case "chooseWord":
      if (mp && mp.isHost && G && data) hostApplyChoice(data.word, from);
      break;
    case "guess":
      if (mp && mp.isHost && G && data) hostReceiveGuess(from, fromName || "Someone", String(data.text || ""));
      break;
    case "chat":
      addChat({
        name: (data && data.name) || fromName,
        text: (data && data.text) || "",
        mine: Boolean(data && data.fromId && data.fromId === me),
      });
      break;
    case "chatSystem":
      if (data && data.text) addChatSys(data.text, data.kind === "good" ? "good" : "system");
      break;
    case "guessResult": {
      if (!data || data.playerId !== me) break;
      if (data.result === "correct") addChatSys(`🎉 You guessed it! +${data.points} pts`, "good");
      else if (data.result === "close") addChatSys("So close! One letter off.");
      else if (data.result === "blocked") addChatSys("You can't type the word you're drawing!");
      break;
    }
    case "gameEnd":
      addChatSys("🏁 Game over — see the final scores!", "good");
      break;
    default:
      break;
  }
}

function renderLobby() {
  const meId = myId();
  els.playerList.innerHTML = "";
  for (const p of roomPlayers) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = p.name || "Player";
    li.appendChild(name);
    if (p.id === meId) {
      const b = document.createElement("span");
      b.className = "badge you";
      b.textContent = "you";
      li.appendChild(b);
    }
    if (roomPlayers[0] && p.id === (mp && mp.room && mp.room.hostId)) {
      const b = document.createElement("span");
      b.className = "badge host";
      b.textContent = "host";
      li.appendChild(b);
    }
    const r = document.createElement("span");
    r.className = "badge";
    r.textContent = p.ready ? "ready ✓" : "not ready";
    li.appendChild(r);
    if (p.connected === false) {
      const b = document.createElement("span");
      b.className = "badge";
      b.textContent = "away";
      li.appendChild(b);
    }
    els.playerList.appendChild(li);
  }
  const me = roomPlayers.find((p) => p.id === meId);
  if (me) els.readyToggle.checked = Boolean(me.ready);
  els.hostControls.hidden = !isHost();
  const connected = roomPlayers.filter((p) => p.connected !== false);
  els.btnStartGame.disabled = !(isHost() && connected.length >= 2);
  els.btnStartGame.textContent = currentPhase() === "gameEnd" ? "Play again" : "Start game";
  if (mp && mp.online) {
    if (connected.length < 2) setLobbyStatus("Waiting for at least one more player… share the invite link!");
    else if (isHost()) setLobbyStatus("You're the host — start when everyone's in.");
    else setLobbyStatus("Waiting for the host to start…");
  }
}

function renderScores() {
  const entries = isHost() && G ? G.players : (view && view.players) || (G && G.players) || [];
  const guessed = (view && view.guessedIds) || (G && G.guessedIds) || [];
  const drawerId = currentDrawerId();
  els.scoreList.innerHTML = "";
  for (const p of sortedScores(entries)) {
    const li = document.createElement("li");
    let text = `${p.name} — `;
    const pts = document.createElement("span");
    pts.className = "pts";
    pts.textContent = String(p.score);
    li.textContent = text;
    li.appendChild(pts);
    if (guessed.includes(p.id)) li.appendChild(document.createTextNode(" ✓"));
    if (p.id === drawerId) li.appendChild(document.createTextNode(" ✏️"));
    els.scoreList.appendChild(li);
  }
}

function renderChoices() {
  els.wordChoices.innerHTML = "";
  for (const w of myChoices || []) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn";
    b.textContent = w;
    b.addEventListener("click", () => chooseCurrent(w));
    els.wordChoices.appendChild(b);
  }
}

function chooseCurrent(word) {
  myWord = word;
  myChoices = null;
  els.wordChoiceBar.hidden = true;
  if (isHost() && G) {
    hostApplyChoice(word, mp.playerId);
    return;
  }
  if (mp && mp.online) mp.send("chooseWord", { word });
  if (view) view = { ...view, phase: "drawing" };
  renderFromView();
}

function updateOnlineTimerText() {
  if (mode !== "online") return;
  const ph = currentPhase();
  let text = "…";
  if (ph === "drawing") {
    let sec = 0;
    if (isHost() && G) sec = Math.ceil(G.timeLeftSec);
    else if (view && view.deadlineAt) sec = Math.max(0, Math.ceil((view.deadlineAt - Date.now()) / 1000));
    else if (view) sec = view.timeLeftSec || 0;
    text = String(sec);
    els.timerPill.classList.toggle("low", sec <= 10);
  } else if (ph === "roundEnd" || ph === "gameEnd") {
    text = "0";
    els.timerPill.classList.remove("low");
  }
  els.timerText.textContent = text;
}

function renderFromView() {
  if (mode !== "online") { syncTools(); return; }
  const ph = currentPhase();
  const amDrawer = isMeDrawer();
  const online = Boolean(mp && mp.online);
  if (online) {
    els.promptBar.hidden = ph === "lobby";
    if (ph === "choosing") {
      els.promptText.textContent = amDrawer ? "✏️ Pick a word to draw:" : `${drawerNameNow()} is picking a word…`;
      els.hintText.textContent = "";
    } else if (ph === "drawing") {
      if (amDrawer) {
        els.promptText.textContent = `Draw: ${currentWord() || "…"}`;
        els.hintText.textContent = "";
      } else {
        els.promptText.textContent = "Guess the word!";
        els.hintText.textContent = view && view.hintPattern ? formatHint(view.hintPattern) : "";
      }
    } else if (ph === "roundEnd") {
      const w = (view && view.word) || currentWord() || "?";
      els.promptText.textContent = `The word was: ${w}`;
      els.hintText.textContent = view && view.roundEndReason === "all-guessed" ? "Everyone got it!" : "Time's up!";
    } else if (ph === "gameEnd") {
      els.promptText.textContent = "🏁 Game over!";
      els.hintText.textContent = "Final scores — the host can play again from the lobby.";
    }
    const showChoices = ph === "choosing" && amDrawer && Boolean(myChoices);
    els.wordChoiceBar.hidden = !showChoices;
    if (showChoices) renderChoices();
    let overlay = "";
    if (ph === "lobby") overlay = "Waiting in the lobby — the host starts the game.";
    else if (ph === "choosing" && !amDrawer) overlay = `${drawerNameNow()} is choosing a word…`;
    setOverlay(overlay);
    els.timerPill.hidden = !(ph === "drawing" || ph === "choosing" || ph === "roundEnd");
    els.lobbyPanel.hidden = !(ph === "lobby" || ph === "gameEnd");
    els.scorePanel.hidden = ph === "lobby";
    if (view) {
      if (ph === "drawing") els.scoreNote.textContent = `Round ${view.roundIndex + 1} of ${view.totalRounds} · drawing: ${drawerNameNow()}`;
      else if (ph === "choosing") els.scoreNote.textContent = `Round ${view.roundIndex + 1} of ${view.totalRounds} · ${drawerNameNow()} is choosing`;
      else if (ph === "roundEnd") els.scoreNote.textContent = "Round over — next drawer coming up…";
      else if (ph === "gameEnd") els.scoreNote.textContent = "Final standings.";
      else els.scoreNote.textContent = "";
    }
    renderScores();
    if (ph === "lobby" || ph === "gameEnd") renderLobby();
    els.chatTitle.textContent = ph === "drawing" ? "Guesses" : "Chat";
  } else {
    els.promptBar.hidden = true;
    els.timerPill.hidden = true;
    els.wordChoiceBar.hidden = true;
  }
  syncTools();
  updateOnlineTimerText();
}

// ---------- online connect / disconnect ----------
function showOfflineSandbox() {
  els.offlineBanner.hidden = false;
  els.lobbyOnline.hidden = true;
  els.lobbyPanel.hidden = false;
  els.chatPanel.hidden = true;
  els.scorePanel.hidden = true;
  els.roomCodeText.textContent = "—";
  setLobbyStatus("Multiplayer unreachable — solo sandbox mode.");
  setOverlay("Solo sandbox — try Free Draw or Timed Sketch from the menu.");
}

async function connectOnline(opts = {}) {
  if (typeof window.WonderMP === "undefined") {
    showOfflineSandbox();
    return;
  }
  setLobbyStatus("Connecting…");
  if (pillEl) { pillEl.remove(); pillEl = null; }
  try { if (mp) mp.leave(); } catch (e) { /* already gone */ }
  const joinFn = opts.create ? window.WonderMP.create : window.WonderMP.join;
  mp = await joinFn.call(window.WonderMP, {
    game: "quickdraw",
    name: getPlayerName(),
    maxPlayers: 4,
    code: opts.code || undefined,
    onRoom: handleRoom,
    onMsg: handleMsg,
    onState: handleState,
    onStatus: handleStatus,
  });
  if (window.WonderMP && typeof window.WonderMP.mountPill === "function") {
    try { pillEl = window.WonderMP.mountPill(mp, { label: "QuickDraw" }); } catch (e) { /* pill is sugar */ }
  }
  if (!mp.online) {
    showOfflineSandbox();
    return;
  }
  els.offlineBanner.hidden = true;
  els.lobbyOnline.hidden = false;
  els.roomCodeText.textContent = mp.code || "····";
  renderLobby();
  renderFromView();
  addChatSys(`Joined room ${mp.code || ""} — say hi!`);
}

function leaveOnline() {
  stopHostLoop();
  if (pillEl) { pillEl.remove(); pillEl = null; }
  try { if (mp) mp.leave(); } catch (e) { /* ignore */ }
  mp = null;
  G = null;
  view = null;
  myWord = null;
  myChoices = null;
  roomPlayers = [];
}

// ---------- solo gallery ----------
function loadGallery() {
  try {
    const arr = JSON.parse(storageGet(GALLERY_KEY) || "[]");
    return Array.isArray(arr) ? arr.filter((g) => g && g.img) : [];
  } catch (e) {
    return [];
  }
}
function saveGallery() {
  gallery = gallery.slice(0, 12);
  try {
    localStorage.setItem(GALLERY_KEY, JSON.stringify(gallery));
  } catch (e) {
    gallery = gallery.slice(0, 6);
    try { localStorage.setItem(GALLERY_KEY, JSON.stringify(gallery)); } catch (e2) { /* give up quietly */ }
  }
}
function captureThumbnail() {
  if (!els.canvas.width) return null;
  const W = 720;
  const H = Math.max(120, Math.round((W * els.canvas.height) / els.canvas.width));
  const off = document.createElement("canvas");
  off.width = W;
  off.height = H;
  const c2 = off.getContext("2d");
  if (!c2) return null;
  c2.fillStyle = PAPER_COLOR;
  c2.fillRect(0, 0, W, H);
  c2.drawImage(els.canvas, 0, 0, W, H);
  try { return off.toDataURL("image/jpeg", 0.85); } catch (e) { return null; }
}
function renderGallery() {
  els.galleryGrid.innerHTML = "";
  els.galleryEmpty.hidden = gallery.length > 0;
  for (const g of gallery) {
    const card = document.createElement("div");
    card.className = "sketch";
    const img = document.createElement("img");
    img.src = g.img;
    img.alt = `Sketch of ${g.prompt}`;
    const cap = document.createElement("div");
    cap.className = "cap";
    cap.textContent = g.prompt;
    const meta = document.createElement("div");
    meta.className = "meta";
    const date = g.ts ? new Date(g.ts).toLocaleDateString() : "";
    meta.textContent = `${g.dur}s · ${date}`;
    const row = document.createElement("div");
    row.className = "row";
    const dl = document.createElement("button");
    dl.type = "button";
    dl.className = "btn";
    dl.textContent = "Download";
    dl.dataset.act = "download";
    dl.dataset.id = g.id;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn";
    del.textContent = "Delete";
    del.dataset.act = "delete";
    del.dataset.id = g.id;
    row.append(dl, del);
    card.append(img, cap, meta, row);
    els.galleryGrid.appendChild(card);
  }
}

// ---------- timed sketch ----------
function startTimed() {
  const entry = randomWord();
  timedPrompt = entry;
  const dur = Number(els.timedDuration.value) || 60;
  timedEndsAt = Date.now() + dur * 1000;
  timedRunning = true;
  timedSaved = false;
  strokes = [];
  redrawAll();
  els.promptText.textContent = `Sketch: “${entry.word}”`;
  els.hintText.textContent = describeWord(entry);
  els.timedStatus.textContent = "Go! Draw it before the clock runs out.";
  els.timerText.textContent = String(dur);
  els.timerPill.classList.remove("low");
}
function finishTimed(auto) {
  if (mode !== "timed") return;
  if (!timedPrompt) {
    els.timedStatus.textContent = "Press “New sketch” to get a prompt first.";
    return;
  }
  if (timedSaved) return;
  timedSaved = true;
  timedRunning = false;
  const img = captureThumbnail();
  if (img) {
    gallery.unshift({
      id: `g-${Date.now()}`,
      prompt: timedPrompt.word,
      dur: Number(els.timedDuration.value) || 60,
      ts: Date.now(),
      img,
    });
    saveGallery();
    renderGallery();
  }
  els.timedStatus.textContent = auto
    ? "⏰ Time's up — saved to your gallery below!"
    : "Saved to your gallery below. Hit “New sketch” for another.";
}

// ---------- leaderboard ----------
// On load we render LOCAL scores only and never touch the network: when the
// page is served from a non-API origin (e.g. localhost), a fetch would log
// CORS errors to the console. The live board loads on Refresh, or right
// after a party game posts its winner score.
function renderLeaderboard(scores, source) {
  els.leaderboardList.innerHTML = "";
  if (!scores.length) {
    const li = document.createElement("li");
    li.textContent = "No scores yet — win a party game to claim the crown.";
    els.leaderboardList.appendChild(li);
  } else {
    scores.slice(0, 10).forEach((s) => {
      const li = document.createElement("li");
      li.textContent = `${s.player} — `;
      const pts = document.createElement("span");
      pts.className = "pts";
      pts.textContent = String(s.score);
      li.appendChild(pts);
      if (s.meta) li.appendChild(document.createTextNode(` · ${s.meta}`));
      els.leaderboardList.appendChild(li);
    });
  }
  els.leaderboardNote.textContent = source === "api"
    ? "Live scores from the hub leaderboard (QuickDraw)."
    : "Scores saved on this device — press Refresh for the live leaderboard.";
}

function showLocalLeaderboard() {
  renderLeaderboard(loadLocalScores(), "local");
}

async function refreshLeaderboard() {
  els.leaderboardList.innerHTML = "";
  const loading = document.createElement("li");
  loading.textContent = "Loading…";
  els.leaderboardList.appendChild(loading);
  let result;
  try {
    result = await fetchLeaderboard({});
  } catch (e) {
    result = { scores: [], source: "local" };
  }
  renderLeaderboard(result.scores || [], result.source);
}

// ---------- mode entry / exit ----------
function resetPlayChrome() {
  els.chatLog.innerHTML = "";
  els.promptText.textContent = "";
  els.hintText.textContent = "";
  els.wordChoiceBar.hidden = true;
  els.wordChoices.innerHTML = "";
  els.timerPill.classList.remove("low");
  setOverlay("");
}
function showPlay(title, sub) {
  els.homeView.hidden = true;
  els.playView.hidden = false;
  els.modeTitle.textContent = title;
  els.modeSub.textContent = sub;
  requestAnimationFrame(() => fitCanvas());
}
function setPanelVisibility({ lobby = false, score = false, chat = false, timed = false, gallery: gal = false }) {
  els.lobbyPanel.hidden = !lobby;
  els.scorePanel.hidden = !score;
  els.chatPanel.hidden = !chat;
  els.timedPanel.hidden = !timed;
  els.galleryPanel.hidden = !gal;
}
function enterFree() {
  mode = "free";
  resetPlayChrome();
  strokes = [];
  timedRunning = false;
  showPlay("Free draw", "Just you and the canvas — download it when you like it.");
  els.promptBar.hidden = true;
  els.timerPill.hidden = true;
  els.btnDownload.hidden = false;
  setPanelVisibility({});
  redrawAll();
  syncTools();
}
function enterTimed() {
  mode = "timed";
  resetPlayChrome();
  strokes = [];
  timedPrompt = null;
  timedRunning = false;
  timedSaved = false;
  showPlay("Timed sketch", "A prompt, a clock, and your imagination.");
  els.promptBar.hidden = false;
  els.promptText.textContent = "Press “New sketch” to get a prompt.";
  els.btnDownload.hidden = true;
  els.timerPill.hidden = false;
  els.timerText.textContent = "—";
  els.timedStatus.textContent = "";
  setPanelVisibility({ timed: true, gallery: true });
  gallery = loadGallery();
  renderGallery();
  redrawAll();
  syncTools();
}
function enterOnlineShell() {
  mode = "online";
  resetPlayChrome();
  strokes = [];
  showPlay("Online party", "Create a room, share the link, take turns drawing.");
  els.btnDownload.hidden = false;
  els.promptBar.hidden = true;
  els.timerPill.hidden = true;
  els.lobbyPanel.hidden = false;
  els.offlineBanner.hidden = true;
  els.lobbyOnline.hidden = false;
  els.roomCodeText.textContent = "····";
  els.scorePanel.hidden = true;
  els.timedPanel.hidden = true;
  els.galleryPanel.hidden = true;
  els.chatPanel.hidden = false;
  setOverlay("Connecting to your party…");
  redrawAll();
  syncTools();
}
function showHome() {
  leaveOnline();
  timedRunning = false;
  mode = "home";
  els.playView.hidden = true;
  els.homeView.hidden = false;
  showLocalLeaderboard();
}

// ---------- invite copy ----------
async function copyInvite() {
  const btn = els.btnCopyInvite;
  const original = btn.textContent;
  const url = mp ? mp.inviteUrl() : location.href;
  let ok = false;
  try {
    await navigator.clipboard.writeText(url);
    ok = true;
  } catch (e) {
    try {
      const ta = document.createElement("textarea");
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand("copy");
      ta.remove();
    } catch (e2) { ok = false; }
  }
  btn.textContent = ok ? "Copied ✓" : "Copy failed — grab the URL manually";
  setTimeout(() => { btn.textContent = original; }, 1800);
}

// ---------- wiring ----------
buildToolbar();
renderGallery();

if (typeof ResizeObserver !== "undefined") {
  new ResizeObserver(() => fitCanvas()).observe(els.canvasWrap);
}
window.addEventListener("resize", fitCanvas);

const savedName = storageGet(NAME_KEY);
if (savedName) els.nameInput.value = savedName.slice(0, 20);
els.nameInput.addEventListener("input", () => {
  storageSet(NAME_KEY, els.nameInput.value.slice(0, 20));
});

$("btnCreateRoom").addEventListener("click", () => { enterOnlineShell(); connectOnline({ create: true }); });
$("btnQuickJoin").addEventListener("click", () => { enterOnlineShell(); connectOnline({}); });
$("btnJoinRoom").addEventListener("click", () => {
  const code = (els.roomCodeInput.value || "").trim().toUpperCase();
  enterOnlineShell();
  connectOnline(code ? { code } : {});
});
$("btnFreeDraw").addEventListener("click", enterFree);
$("btnTimedSketch").addEventListener("click", enterTimed);
$("btnRefreshBoard").addEventListener("click", () => { refreshLeaderboard(); });
$("btnBackHome").addEventListener("click", showHome);
$("btnLeaveRoom").addEventListener("click", showHome);
els.btnCopyInvite.addEventListener("click", copyInvite);
els.readyToggle.addEventListener("change", () => {
  if (mp) mp.setReady(Boolean(els.readyToggle.checked));
});
els.btnStartGame.addEventListener("click", hostStartGame);
els.chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = els.chatInput.value.trim();
  if (!text) return;
  els.chatInput.value = "";
  sendChat(text);
});
els.btnTimedNew.addEventListener("click", startTimed);
els.btnTimedFinish.addEventListener("click", () => finishTimed(false));
els.timedDuration.addEventListener("change", () => {
  if (!timedRunning) els.timerText.textContent = els.timedDuration.value;
});
els.galleryGrid.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const item = gallery.find((g) => g.id === btn.dataset.id);
  if (!item) return;
  if (btn.dataset.act === "delete") {
    gallery = gallery.filter((g) => g.id !== item.id);
    saveGallery();
    renderGallery();
  } else if (btn.dataset.act === "download") {
    const a = document.createElement("a");
    a.href = item.img;
    a.download = `quickdraw-${item.prompt.replace(/\s+/g, "-")}.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
});

// Solo/online countdown ticker (host round ticking lives in ensureHostLoop).
setInterval(() => {
  if (mode === "timed" && timedRunning) {
    const left = Math.max(0, Math.round((timedEndsAt - Date.now()) / 1000));
    els.timerText.textContent = String(left);
    els.timerPill.classList.toggle("low", left <= 10);
    if (left <= 0) finishTimed(true);
  } else if (mode === "online" && mp && mp.online) {
    updateOnlineTimerText();
  }
}, 250);

// Auto-join when the URL carries ?room=CODE (never auto-join otherwise:
// on localhost WonderMP would request a missing socket.io script).
const roomParam = new URLSearchParams(location.search).get("room");
if (roomParam) {
  enterOnlineShell();
  connectOnline({ code: roomParam.toUpperCase() });
} else {
  showLocalLeaderboard();
}
