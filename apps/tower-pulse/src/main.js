// Tower Pulse UI wiring: canvas loop (fixed-timestep sim), input, HUD,
// leaderboard (API + localStorage fallback), WonderID, achievements.
import { generateMap, handMap } from "./grid.js";
import { checkPlacement } from "./path.js";
import {
  TOWER_TYPES, TOWER_ORDER, getStats, upgradeCost, sellValue,
} from "./towers.js";
import { hpScale } from "./enemies.js";
import { isBossWave } from "./waves.js";
import { earlyCallBonus } from "./economy.js";
import {
  createGame, placeTower, upgradeTower, sellTower, cycleTargeting,
  startNextWave, step, towerAt, occupiedKeys, enemiesRemaining, FIXED_DT,
} from "./sim.js";
import { createRng, dailySeed, randomSeedString } from "./rng.js";
import { createSfx } from "./audio.js";
import { computeView, pixelToTile, drawGame } from "./render.js";

const $ = (s) => document.querySelector(s);
const canvas = $("#board");
const ctx = canvas.getContext("2d");
const sfx = createSfx();

const LS = {
  muted: "tower-pulse:muted",
  name: "tower-pulse:name",
  scores: "tower-pulse:scores",
  best: "tower-pulse:best",
};

function lsGet(k, fallback) {
  try { const v = localStorage.getItem(k); return v == null ? fallback : JSON.parse(v); }
  catch { return fallback; }
}
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } }
function lsGetStr(k, fallback) { try { return localStorage.getItem(k) || fallback; } catch { return fallback; } }
function lsSetStr(k, v) { try { localStorage.setItem(k, v); } catch { /* noop */ } }

// ---------- state ----------
let state = null;
let paused = false;
let speed = 1;
let placing = null;          // tower type being placed, or null
let selectedId = null;       // selected tower id
let hover = null;            // {x,y} tile or null
let lastSubmittedScore = -1;
let bannerMode = null;       // 'gameover' | 'victory' | null
let view = computeView(canvas.clientWidth || 960, canvas.clientHeight || 600, 16, 10);

// ---------- DOM refs ----------
const el = {
  gold: $("#hud-gold"), lives: $("#hud-lives"), wave: $("#hud-wave"), score: $("#hud-score"), enemies: $("#hud-enemies"),
  msg: $("#msg"), announce: $("#announce"),
  btnWave: $("#btn-wave"), btnPause: $("#btn-pause"), btnSpeed: $("#btn-speed"), btnMute: $("#btn-mute"),
  shop: $("#shop"), placingChip: $("#placing-chip"), placingName: $("#placing-name"),
  selPanel: $("#sel-panel"), selTitle: $("#sel-title"), selStats: $("#sel-stats"),
  btnUpgrade: $("#btn-upgrade"), btnSell: $("#btn-sell"), btnCycle: $("#btn-cycle-target"),
  mode: $("#mode-select"), map: $("#map-select"), seed: $("#seed-input"), name: $("#name-input"),
  seedLine: $("#seed-line"), bestLine: $("#best-line"),
  lbList: $("#leaderboard-list"), lbEmpty: $("#lb-empty"), lbStatus: $("#lb-status"),
  banner: $("#end-banner"), endTitle: $("#end-title"), endText: $("#end-text"), btnAgain: $("#btn-again"),
};

let msgTimer = null;
function showMsg(text, ok = false) {
  el.msg.textContent = text;
  el.msg.classList.toggle("ok", ok);
  el.announce.textContent = text;
  clearTimeout(msgTimer);
  if (text) msgTimer = setTimeout(() => { el.msg.textContent = ""; }, 4500);
}

// ---------- WonderID ----------
let widSettings = {};
async function initWonder() {
  try {
    if (!window.WonderID) return;
    const user = await window.WonderID.init({ appId: "tower-pulse", appName: "Tower Pulse" });
    try { window.WonderID.mountProfilePill(); } catch { /* optional UI */ }
    if (user && !el.name.value) {
      el.name.value = String(user.name || user.handle || "").slice(0, 24);
    }
    try {
      const s = await window.WonderID.settings();
      if (s && typeof s === "object") {
        widSettings = s;
        if (typeof s.muted === "boolean") applyMute(s.muted, false);
        if (s.speed === 2 || s.speed === 1) { speed = s.speed; refreshSpeedBtn(); }
      }
    } catch { /* offline-safe */ }
  } catch { /* app works without WonderID */ }
}

function awardAchievement(id, title) {
  try {
    if (window.WonderID) {
      const p = window.WonderID.achievement(id, title);
      if (p && p.catch) p.catch(() => {});
    }
  } catch { /* never throw */ }
  showMsg(`Achievement unlocked: ${title}`, true);
}

function saveWidSettings() {
  try {
    if (window.WonderID) {
      const p = window.WonderID.saveSettings({ ...widSettings, muted: sfx.isMuted(), speed });
      if (p && p.catch) p.catch(() => {});
    }
  } catch { /* noop */ }
}

// ---------- mute / speed ----------
function refreshMuteBtn() {
  el.btnMute.textContent = sfx.isMuted() ? "Sound: Off" : "Sound: On";
  el.btnMute.setAttribute("aria-pressed", String(sfx.isMuted()));
}
function applyMute(muted, persist = true) {
  sfx.setMuted(muted);
  refreshMuteBtn();
  if (persist) { lsSetStr(LS.muted, muted ? "1" : "0"); saveWidSettings(); }
}
function refreshSpeedBtn() {
  el.btnSpeed.textContent = speed + "×";
  el.btnSpeed.setAttribute("aria-pressed", String(speed === 2));
}
function toggleSpeed() {
  speed = speed === 1 ? 2 : 1;
  refreshSpeedBtn();
  saveWidSettings();
}

// ---------- shop ----------
const shopButtons = new Map();
function buildShop() {
  el.shop.innerHTML = "";
  for (const type of TOWER_ORDER) {
    const def = TOWER_TYPES[type];
    const s = def.levels[0];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tower-btn";
    btn.dataset.tower = type;
    btn.setAttribute("aria-pressed", "false");
    const special = type === "arc" ? `chain ×${s.chain}` : type === "frost" ? `slow ${Math.round(s.slowFactor * 100)}% ×${s.slowDuration}s` : type === "nova" ? `splash ${s.splashRadius}` : "single target";
    btn.innerHTML =
      `<span class="tname" style="color:${def.color}"><span class="dot" style="background:${def.color}"></span>${def.name}<span class="hot">${def.hotkey}</span></span>` +
      `<span class="tcost">${s.cost} gold</span>` +
      `<span class="tstats">DMG ${s.damage} · RNG ${s.range} · ${s.rate}/s · ${special}</span>` +
      `<span class="tdesc">${def.desc}</span>`;
    btn.addEventListener("click", () => { sfx.unlock(); togglePlacing(type); });
    el.shop.appendChild(btn);
    shopButtons.set(type, btn);
  }
}

function togglePlacing(type) {
  if (placing === type) setPlacing(null);
  else setPlacing(type);
}
function setPlacing(type) {
  placing = type;
  if (type) {
    selectedId = null;
    el.placingName.textContent = TOWER_TYPES[type].name;
    el.placingChip.classList.add("show");
  } else {
    el.placingChip.classList.remove("show");
  }
  for (const [t, btn] of shopButtons) btn.setAttribute("aria-pressed", String(placing === t));
  refreshSelectionPanel();
  canvas.focus({ preventScroll: true });
}

function refreshShopAffordability() {
  if (!state) return;
  for (const [type, btn] of shopButtons) {
    const cost = TOWER_TYPES[type].levels[0].cost;
    btn.classList.toggle("cant-afford", state.eco.gold < cost);
  }
}

// ---------- selection panel ----------
function selectedTower() {
  return state ? state.towers.find((t) => t.id === selectedId) || null : null;
}
function refreshSelectionPanel() {
  const tw = selectedTower();
  if (!tw) { el.selPanel.hidden = true; return; }
  const s = getStats(tw);
  const def = TOWER_TYPES[tw.type];
  el.selPanel.hidden = false;
  el.selTitle.textContent = `${def.name} · Lv ${tw.level}`;
  el.selTitle.style.color = def.color;
  const special = tw.type === "arc" ? ` · chain ×${s.chain}` : tw.type === "frost" ? ` · slow ${Math.round(s.slowFactor * 100)}% for ${s.slowDuration}s (r ${s.slowRadius})` : tw.type === "nova" ? ` · splash r ${s.splashRadius}` : "";
  el.selStats.textContent = `DMG ${s.damage} · Range ${s.range} · ${s.rate}/s${special} · Kills ${tw.kills} · Invested ${tw.invested}g`;
  const up = upgradeCost(tw);
  if (up === null) {
    el.btnUpgrade.innerHTML = `Max level`;
    el.btnUpgrade.disabled = true;
  } else {
    el.btnUpgrade.innerHTML = `Upgrade to Lv ${tw.level + 1} — ${up}g (<span class="kbd">U</span>)`;
    el.btnUpgrade.disabled = state.eco.gold < up;
  }
  el.btnSell.innerHTML = `Sell +${sellValue(tw)}g (<span class="kbd">S</span>)`;
  el.btnCycle.innerHTML = `Targeting: ${tw.targetMode[0].toUpperCase() + tw.targetMode.slice(1)} (<span class="kbd">T</span>)`;
}

function selectTowerAt(x, y) {
  const tw = towerAt(state, x, y);
  if (tw) {
    selectedId = tw.id;
    setPlacing(null);
    showMsg(`${TOWER_TYPES[tw.type].name} selected — U upgrade · S sell · T targeting`);
    refreshSelectionPanel();
    return true;
  }
  return false;
}

function doUpgrade() {
  const tw = selectedTower();
  if (!tw) return;
  const r = upgradeTower(state, tw.id);
  if (r.ok) {
    sfx.upgrade();
    showMsg(`Upgraded to level ${tw.level}!`);
    if (tw.level >= 3) awardAchievement("max-upgrade", "Max Upgrade");
  } else {
    sfx.error();
    showMsg(r.reason === "insufficient-gold" ? "Not enough gold to upgrade." : "Cannot upgrade that tower.");
  }
  refreshSelectionPanel();
  refreshShopAffordability();
}
function doSell() {
  const tw = selectedTower();
  if (!tw) return;
  const r = sellTower(state, tw.id);
  if (r.ok) {
    sfx.sell();
    showMsg(`Sold for ${r.refund} gold.`);
  } else sfx.error();
  selectedId = null;
  refreshSelectionPanel();
  refreshShopAffordability();
}
function doCycle() {
  const tw = selectedTower();
  if (!tw) return;
  const r = cycleTargeting(state, tw.id);
  if (r.ok) { showMsg(`Targeting: ${r.mode}`); refreshSelectionPanel(); }
}

// ---------- game setup ----------
function modeSeed() {
  const mode = el.mode.value;
  if (mode === "daily") {
    const d = dailySeed(new Date());
    return { seedStr: d.seed, label: `Daily seed ${d.dateStr} (UTC) — same map & waves for everyone today` };
  }
  const v = (el.seed.value || "").trim() || randomSeedString();
  return { seedStr: v, label: `Seed: ${v}` };
}

function buildGrid(seedStr) {
  const mv = el.map.value;
  if (mv.startsWith("hand")) {
    const idx = Number(mv.slice(4)) || 0;
    return handMap(idx);
  }
  return generateMap(seedStr);
}

function newGame() {
  const { seedStr, label } = modeSeed();
  if (el.mode.value === "daily") el.seed.value = seedStr;
  else if (!el.seed.value.trim()) el.seed.value = seedStr;
  el.seed.disabled = el.mode.value === "daily";
  el.seedLine.textContent = label;
  const { grid, name } = buildGrid(seedStr);
  state = createGame({ grid, seed: seedStr, mode: el.mode.value, mapName: name });
  placing = null;
  selectedId = null;
  hover = null;
  lastSubmittedScore = -1;
  bannerMode = null;
  el.banner.hidden = true;
  el.placingChip.classList.remove("show");
  for (const btn of shopButtons.values()) btn.setAttribute("aria-pressed", "false");
  if (paused) { paused = false; refreshPauseBtn(); }
  showMsg(`New run on ${name}. Build towers, then start Wave 1.`);
  refreshSelectionPanel();
  refreshShopAffordability();
  updateBestLine();
  updateHud(true);
}

function refreshPauseBtn() {
  el.btnPause.textContent = paused ? "Resume" : "Pause";
  el.btnPause.setAttribute("aria-pressed", String(paused));
}

// ---------- best-per-mode (local) ----------
function loadBest() { return lsGet(LS.best, {}) || {}; }
function recordBest() {
  if (!state) return;
  const best = loadBest();
  const cur = best[state.mode] || { wave: 0, score: 0 };
  const reached = Math.max(state.wavesCleared, state.wave);
  if (reached > cur.wave || state.eco.score > cur.score) {
    best[state.mode] = { wave: Math.max(cur.wave, reached), score: Math.max(cur.score, state.eco.score) };
    lsSet(LS.best, best);
    updateBestLine();
  }
}
function updateBestLine() {
  const best = loadBest();
  const cur = best[el.mode.value];
  el.bestLine.textContent = cur && (cur.wave || cur.score)
    ? `Best (${el.mode.value}): wave ${cur.wave} · ${cur.score.toLocaleString()} pts`
    : "";
}

// ---------- leaderboard ----------
function localScores() {
  const list = lsGet(LS.scores, []);
  return Array.isArray(list) ? list : [];
}
function saveLocalScore(entry) {
  const list = localScores();
  list.push(entry);
  list.sort((a, b) => b.score - a.score);
  lsSet(LS.scores, list.slice(0, 30));
  return list.slice(0, 10);
}
function renderScores(list, source) {
  el.lbList.innerHTML = "";
  const shown = (list || []).slice(0, 10);
  el.lbEmpty.hidden = shown.length > 0;
  for (const e of shown) {
    const li = document.createElement("li");
    const meta = document.createElement("span");
    meta.className = "m";
    meta.textContent = e.meta || "";
    li.innerHTML = `<span class="p"></span><span class="s"></span>`;
    li.querySelector(".p").textContent = String(e.player || "Commander").slice(0, 24);
    li.querySelector(".s").textContent = Number(e.score || 0).toLocaleString();
    li.appendChild(meta);
    el.lbList.appendChild(li);
  }
  if (source) el.lbStatus.textContent = source;
}

async function fetchWithTimeout(url, init = {}, ms = 4000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally { clearTimeout(timer); }
}

function apiBase() {
  return (typeof window !== "undefined" && window.YAEGER_API) || "";
}

async function refreshOnlineScores() {
  const base = apiBase();
  if (!base) { renderScores(localScores(), "Offline — showing saved scores."); return; }
  try {
    const res = await fetchWithTimeout(`${base}/games/scores?game=tower-pulse`);
    if (!res.ok) throw new Error("bad status " + res.status);
    const data = await res.json();
    const scores = Array.isArray(data.scores) ? data.scores : [];
    renderScores(scores, scores.length ? "Online leaderboard (top 10)." : "Online leaderboard is empty.");
  } catch {
    renderScores(localScores(), "Couldn't reach the leaderboard — showing saved scores.");
  }
}

function playerName() {
  const n = (el.name.value || "").trim().slice(0, 24);
  return n || "Commander";
}

async function submitScore(reason) {
  if (!state) return;
  const score = state.eco.score;
  if (score <= 0 || score <= lastSubmittedScore) return;
  lastSubmittedScore = score;
  const meta = `${state.mode} · wave ${Math.max(state.wavesCleared, state.wave)} · ${String(state.seed).slice(0, 14)}`.slice(0, 40);
  const entry = {
    game: "tower-pulse",
    player: playerName(),
    score,
    meta,
    createdAt: new Date().toISOString(),
  };
  // Local fallback first: always persisted, works fully offline.
  const localTop = saveLocalScore(entry);
  renderScores(localTop, `Saved locally (${reason}).`);
  const base = apiBase();
  if (!base) return;
  try {
    const res = await fetchWithTimeout(`${base}/games/scores`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game: "tower-pulse", player: entry.player, score: entry.score, meta: entry.meta }),
    });
    if (res.ok) {
      el.lbStatus.textContent = `Score posted online (${reason}): ${score.toLocaleString()} pts.`;
      refreshOnlineScores();
    }
  } catch { /* offline: local entry already saved */ }
}

// ---------- events from sim ----------
function handleEvents(events) {
  for (const ev of events) {
    switch (ev.type) {
      case "shot": sfx.shot(ev.towerType); break;
      case "explosion": sfx.explosion(); break;
      case "leak":
        sfx.leak();
        showMsg(`Enemy leaked! −${ev.damage} lives (${ev.lives} left)`);
        break;
      case "waveStart":
        sfx.waveStart(ev.boss);
        showMsg(ev.boss ? `Wave ${ev.wave} — BOSS incoming!` : `Wave ${ev.wave} incoming!${ev.earlyBonus ? ` Early-call bonus +${ev.earlyBonus}g` : ""}`);
        break;
      case "waveClear": {
        sfx.waveClear();
        recordBest();
        checkAchievements();
        showMsg(`Wave ${ev.wave} cleared! Bonus ${ev.bonus}g + interest ${ev.interest}g`, true);
        break;
      }
      case "bossKill": showMsg("Boss destroyed!", true); awardAchievement("boss-slayer", "Boss Slayer"); break;
      case "victory":
        sfx.victory();
        recordBest();
        checkAchievements();
        showVictoryBanner();
        submitScore("wave 30 cleared");
        break;
      case "gameOver":
        sfx.gameOver();
        recordBest();
        showGameOverBanner();
        submitScore("run ended");
        break;
      case "upgrade": break; // handled at action time
      default: break;
    }
  }
}

function checkAchievements() {
  if (!state) return;
  if (state.wavesCleared >= 10) awardAchievement("wave-10", "Wave 10 Cleared");
  if (state.wavesCleared >= 30) awardAchievement("wave-30", "Wave 30 Cleared");
  if (state.wavesCleared >= 10 && state.eco.leaks === 0) awardAchievement("no-leaks-10", "Untouchable — 10 Waves, No Leaks");
  if (state.mode === "daily" && state.wavesCleared >= 10) awardAchievement("daily-defender", "Daily Defender");
  if (state.bossKills >= 1) { /* awarded on bossKill event */ }
}

// ---------- banners ----------
function showVictoryBanner() {
  bannerMode = "victory";
  el.endTitle.textContent = "30 Waves Cleared!";
  el.endText.textContent = `The core holds. Score ${state.eco.score.toLocaleString()} — endless scaling unlocked, keep going!`;
  el.btnAgain.textContent = "Keep going (endless)";
  el.banner.hidden = false;
}
function showGameOverBanner() {
  bannerMode = "gameover";
  el.endTitle.textContent = "Core Breached";
  el.endText.textContent = `You survived ${state.wavesCleared} wave${state.wavesCleared === 1 ? "" : "s"} with ${state.eco.score.toLocaleString()} points and ${state.eco.kills} kills.`;
  el.btnAgain.textContent = "Play again";
  el.banner.hidden = false;
}

// ---------- HUD ----------
const hudCache = {};
function setHud(key, node, value) {
  if (hudCache[key] !== value) { hudCache[key] = value; node.textContent = value; }
}
function updateHud(force = false) {
  if (!state) return;
  setHud("gold", el.gold, String(state.eco.gold));
  setHud("lives", el.lives, String(state.eco.lives));
  setHud("wave", el.wave, String(state.wave));
  setHud("score", el.score, state.eco.score.toLocaleString());
  setHud("enemies", el.enemies, String(enemiesRemaining(state)));
  // Wave button
  let label, disabled = false;
  if (state.gameOver) { label = "Run over"; disabled = true; }
  else if (state.waveActive) {
    label = `Wave ${state.wave} — ${enemiesRemaining(state)} left`;
    disabled = true;
  } else if (state.betweenTimer !== null) {
    const bonus = earlyCallBonus(state.betweenTimer);
    label = `Call Wave ${state.wave + 1} early (+${bonus}g) · ${Math.ceil(state.betweenTimer)}s`;
  } else {
    label = `Start Wave ${state.wave + 1}${isBossWave(state.wave + 1) ? " (BOSS)" : ""}`;
  }
  setHud("waveBtn", el.btnWave, label);
  if (el.btnWave.disabled !== disabled) el.btnWave.disabled = disabled;
  if (force) refreshShopAffordability();
  refreshSelectionPanelAffordability();
}
function refreshSelectionPanelAffordability() {
  const tw = selectedTower();
  if (!tw) return;
  const up = upgradeCost(tw);
  el.btnUpgrade.disabled = up === null || state.eco.gold < up;
}

// ---------- canvas sizing (DPR aware) ----------
function resize() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  view = computeView(w, h, state ? state.grid.cols : 16, state ? state.grid.rows : 10);
}
window.addEventListener("resize", resize);

// ---------- pointer input ----------
function tileFromEvent(ev) {
  const r = canvas.getBoundingClientRect();
  return pixelToTile(view, ev.clientX - r.left, ev.clientY - r.top);
}

canvas.addEventListener("pointermove", (ev) => {
  hover = tileFromEvent(ev);
});
canvas.addEventListener("pointerleave", () => { hover = null; });
canvas.addEventListener("contextmenu", (ev) => {
  ev.preventDefault();
  if (placing) setPlacing(null);
  else { selectedId = null; refreshSelectionPanel(); }
});

function activateTile(tile) {
  if (!state || state.gameOver || !tile) return;
  sfx.unlock();
  if (placing) {
    if (selectTowerAt(tile.x, tile.y)) return;
    const chk = checkPlacement(state.grid, tile.x, tile.y, occupiedKeys(state));
    if (!chk.ok) {
      sfx.error();
      const why = {
        "would-block-path": "That would completely block the enemy route — pick another tile.",
        "occupied": "A tower already stands there.",
        "blocked": "Rocks can't be built on.",
        "entry": "You can't build on the entry portal.",
        "exit": "You can't build on the core.",
      }[chk.reason] || "Can't build there.";
      showMsg(why);
      return;
    }
    const r = placeTower(state, placing, tile.x, tile.y);
    if (r.ok) {
      sfx.place();
      selectedId = r.tower.id;
      showMsg(`${TOWER_TYPES[placing].name} built.`);
      // Stay in placement mode while affordable so building rows is fast;
      // tapping the tower (or Cancel / Esc) exits placement.
      const cost = TOWER_TYPES[placing].levels[0].cost;
      if (state.eco.gold < cost) setPlacing(null);
      refreshSelectionPanel();
      refreshShopAffordability();
      // clicking to build should not immediately open the panel over placement:
      if (placing) { selectedId = null; refreshSelectionPanel(); }
    } else {
      sfx.error();
      showMsg(r.reason === "insufficient-gold" ? `Not enough gold for ${TOWER_TYPES[placing].name} (${TOWER_TYPES[placing].levels[0].cost}g).` : "Can't build there.");
      if (r.reason === "insufficient-gold") setPlacing(null);
    }
    return;
  }
  if (selectTowerAt(tile.x, tile.y)) return;
  selectedId = null;
  refreshSelectionPanel();
}
canvas.addEventListener("pointerdown", (ev) => {
  if (ev.button !== undefined && ev.button !== 0) return;
  activateTile(tileFromEvent(ev));
});

// ---------- keyboard ----------
document.addEventListener("keydown", (ev) => {
  const tag = (ev.target && ev.target.tagName) || "";
  const inField = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";
  if (inField) return;
  const k = ev.key;
  if (k === " ") {
    ev.preventDefault();
    paused = !paused; refreshPauseBtn();
    return;
  }
  if (k >= "1" && k <= "4") {
    const type = TOWER_ORDER[Number(k) - 1];
    if (type) { sfx.unlock(); togglePlacing(type); }
    return;
  }
  switch (k.toLowerCase()) {
    case "u": doUpgrade(); break;
    case "s": doSell(); break;
    case "t": doCycle(); break;
    case "f": toggleSpeed(); break;
    case "m": applyMute(!sfx.isMuted()); break;
    case "escape":
      if (placing) setPlacing(null);
      else { selectedId = null; refreshSelectionPanel(); }
      break;
    case "enter":
      if (document.activeElement === canvas && hover) activateTile(hover);
      else if (!state.waveActive && !state.gameOver) startNextWave(state);
      break;
    case "arrowup": case "arrowdown": case "arrowleft": case "arrowright": {
      if (document.activeElement !== canvas) return;
      ev.preventDefault();
      const cur = hover || { x: 7, y: 4 };
      const dx = k === "ArrowRight" ? 1 : k === "ArrowLeft" ? -1 : 0;
      const dy = k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : 0;
      const nx = Math.max(0, Math.min(state.grid.cols - 1, cur.x + dx));
      const ny = Math.max(0, Math.min(state.grid.rows - 1, cur.y + dy));
      hover = { x: nx, y: ny };
      break;
    }
    default: break;
  }
});

// ---------- buttons ----------
el.btnWave.addEventListener("click", () => {
  sfx.unlock();
  if (state && !state.waveActive && !state.gameOver) {
    const r = startNextWave(state, { early: true });
    if (r.ok && r.bonus > 0) showMsg(`Early call bonus +${r.bonus}g!`, true);
  }
});
el.btnPause.addEventListener("click", () => { paused = !paused; refreshPauseBtn(); });
el.btnSpeed.addEventListener("click", toggleSpeed);
el.btnMute.addEventListener("click", () => applyMute(!sfx.isMuted()));
$("#btn-cancel-place").addEventListener("click", () => setPlacing(null));
el.btnUpgrade.addEventListener("click", doUpgrade);
el.btnSell.addEventListener("click", doSell);
el.btnCycle.addEventListener("click", doCycle);
$("#btn-close-sel").addEventListener("click", () => { selectedId = null; refreshSelectionPanel(); });
$("#btn-restart").addEventListener("click", () => { sfx.unlock(); newGame(); });
$("#btn-random-seed").addEventListener("click", () => {
  el.seed.value = randomSeedString(createRng(Date.now() % 2147483647));
  newGame();
});
el.btnAgain.addEventListener("click", () => {
  if (bannerMode === "victory") { el.banner.hidden = true; bannerMode = null; }
  else newGame();
});
$("#btn-save-score").addEventListener("click", () => { submitScore("manual save"); });
$("#btn-refresh-scores").addEventListener("click", () => { refreshOnlineScores(); });

el.name.addEventListener("change", () => {
  el.name.value = playerName();
  lsSetStr(LS.name, el.name.value);
});
el.mode.addEventListener("change", () => newGame());
el.map.addEventListener("change", () => newGame());
el.seed.addEventListener("change", () => { if (el.mode.value !== "daily") newGame(); });

// ---------- main loop ----------
let lastTs = 0;
let accumulator = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  if (!lastTs) lastTs = ts;
  let frameDt = (ts - lastTs) / 1000;
  lastTs = ts;
  if (frameDt > 0.25) frameDt = 0.25;
  if (state && !paused && !state.gameOver) {
    accumulator += frameDt * speed;
    let steps = 0;
    while (accumulator >= FIXED_DT && steps < 12) {
      step(state, FIXED_DT);
      accumulator -= FIXED_DT;
      steps += 1;
    }
    if (steps === 12) accumulator = 0; // drop backlog rather than spiral
    if (state.events.length) {
      handleEvents(state.events.splice(0, state.events.length));
    }
  }
  if (state && canvas.width) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    const placementValid = placing && hover
      ? checkPlacement(state.grid, hover.x, hover.y, occupiedKeys(state)).ok &&
        state.eco.gold >= TOWER_TYPES[placing].levels[0].cost
      : false;
    drawGame(ctx, state, view, { hover, placing, selectedTowerId: selectedId, placementValid });
    updateHud();
    // cheap affordability refresh once per frame is fine (class toggles)
    refreshShopAffordability();
  }
}

// ---------- init ----------
function init() {
  buildShop();
  const savedName = lsGetStr(LS.name, "");
  if (savedName) el.name.value = savedName.slice(0, 24);
  applyMute(lsGetStr(LS.muted, "0") === "1", false);
  el.seed.value = randomSeedString();
  // Next-wave preview line is refreshed in HUD comments; seed line set by newGame.
  newGame();
  resize();
  renderScores(localScores(), localScores().length ? "Saved scores (offline)." : "");
  initWonder();
  requestAnimationFrame(frame);
  // expose a tiny bit for debugging / future tooling (harmless)
  window.__towerPulse = { get state() { return state; }, newGame, hpScale };
}

init();
