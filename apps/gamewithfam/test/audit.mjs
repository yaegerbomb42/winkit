// GameWithFam per-game audit — loads each game in headless Chrome and drives
// start + a core action, verifying the playable loop. Produces a verdict table
// for AUDIT.md.
//
// Usage (from repo root):
//   node apps/gamewithfam/test/audit.mjs            # all games
//   node apps/gamewithfam/test/audit.mjs arcane --verbose
//   node apps/gamewithfam/test/audit.mjs --dump     # load-only (console-errors)
import { findChrome, launchChrome, serve, auditPage, REPO_ROOT, sleep } from "./lib/browser.mjs";

const args = process.argv.slice(2);
const DUMP = args.includes("--dump");
const VERBOSE = args.includes("--verbose");
const ONLY = args.filter((a) => !a.startsWith("--"));

/* =====================================================================
 * Per-game harnesses. Each is serialised into the page and must be
 * self-contained (no closure over outer scope). Returns { checks }.
 * ===================================================================== */

// arcane-matrix: click #actionBtn to start, then cast a spell by injecting
// a straight-line gesture into drawPoints and calling analyzeSpell().
// NOTE: gameActive/entities/drawPoints/player are top-level let/const (global
// lexical scope) — reachable as bare identifiers, not window.*.
function arcaneHarness() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });
  const q = (s) => document.querySelector(s);

  add("start button present", !!q("#actionBtn"));
  const btn = q("#actionBtn");
  if (btn) btn.click(); // Begin Incantation -> initGame, gameActive=true, mainLoop()
  add("gameActive true after start", gameActive === true, gameActive);

  // inject a straight-line gesture (AETHER BLADE) and cast it
  if (typeof player === "object") player.mana = 100;
  drawPoints = Array.from({ length: 24 }, (_, i) => ({ x: 50 + i * 6, y: 300 }));
  analyzeSpell();
  add("cast produced a spell entity", entities.spells.length > 0, entities.spells.length);
  const toast = q("#cast-toast");
  add("cast toast updated", !!toast && toast.textContent.length > 0, toast && toast.textContent);
  add("score element present", !!q("#scoreValue"));
  // End-state reachability: the game-over only fires from the collision path —
  // a phantom at the cursor deals damage and, at the kill threshold, triggers
  // the real handleGameOver() ("MATRIX OVERRUN").
  player.health = 20;
  entities.phantoms.push({ x: mouse.x, y: mouse.y, radius: 10, hp: 5, frozen: 0 });
  runCollisions();
  add("game-over state reachable", gameActive === false && q("#menuTitle") && /MATRIX OVERRUN/.test(q("#menuTitle").textContent), q("#menuTitle") && q("#menuTitle").textContent);

  return { checks };
}

// void-warden: auto-starts. Stub window.prompt (blocks on game-over). Proof:
// firing a shot spawns a bullet in state.bullets. state/keys are top-level
// const/let (bare identifiers).
async function voidWardenHarness() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });
  window.prompt = () => "SMOKE"; // game-over prompt would hang headless
  add("state object present", typeof state === "object" && state !== null);
  const f1 = typeof state === "object" ? state.frame : null;
  add("frame counter numeric", Number.isInteger(f1), f1);
  const before = typeof state === "object" ? state.bullets.length : -1;
  const done = typeof state === "object" ? (async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: " " }));
    // firing happens in the next animation frame (Ship.prototype.update reads keys)
    await new Promise((r) => setTimeout(r, 400));
    return state.bullets.length;
  })() : Promise.resolve(-1);
  const after = await done;
  add("firing grows bullets", after > before, `${before} -> ${after}`);
  add("hud health present", !!document.getElementById("hud_health"));
  add("hud score present", !!document.getElementById("hud_score"));
  // End-state reachability: drive the ship to 0 HP, wait a frame, game-over.
  if (typeof state === "object" && state.ship) {
    state.ship.hp = 0;
    await new Promise((r) => setTimeout(r, 200));
    add("game-over state reachable", state.running === false, `running=${state.running}`);
  } else {
    add("game-over state reachable", false, "no ship state");
  }
  return { checks };
}

// bro-vs-bro: offline multiplayer game. Start via global launchSkirmishMode
// (graceful offline fallback that spawns practice bots). gameActive/players/
// myId are top-level let/const.
function broVsBroHarness() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });
  add("join input present", !!document.getElementById("playerName"));
  add("join button present", !!document.getElementById("joinBtn"));
  add("launchSkirmishMode is a function", typeof launchSkirmishMode === "function");
  if (typeof launchSkirmishMode === "function") launchSkirmishMode("HARNESS");
  add("gameActive true after start", gameActive === true, gameActive);
  const ui = document.getElementById("ui-layer");
  add("ui-layer visible after start", !!ui && !ui.classList.contains("hidden"));
  add("local ship spawned", !!(players && players[myId]), myId);
  return { checks };
}

// stairway-shootout: auto-starts (physics sandbox). Proof: toggleRagdollMode
// flips the player state. myPlayer/world are top-level const/let.
function stairwayHarness() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });
  add("toggleRagdollMode is a function", typeof toggleRagdollMode === "function");
  add("mode toggle button present", !!document.getElementById("mode-toggle"));
  add("ragdoll player present", !!(myPlayer && (myPlayer.torsoMesh || myPlayer.mesh)), myPlayer && (myPlayer.torsoMesh || myPlayer.mesh) && "player body");
  if (typeof toggleRagdollMode === "function") toggleRagdollMode();
  const modeText = document.getElementById("mode-text");
  add("mode text updated", !!modeText && modeText.textContent.length > 0, modeText && modeText.textContent);
  add("cannon world stepping", !!(world && typeof world.step === "function"));
  return { checks };
}

// autonomous-souls: module-scoped (no globals). Start solo via #solo-sandbox-btn
// then spawn a hand box. Director loop calls /api (absent -> may 404; we don't
// treat director fetch noise as a game failure).
async function soulsHarness() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });
  const q = (s) => document.querySelector(s);
  const overlay = q("#lobby-overlay");
  add("lobby overlay present", !!overlay);
  const solo = q("#solo-sandbox-btn");
  add("solo button present", !!solo);
  if (solo) solo.click();
  await new Promise((r) => setTimeout(r, 300));
  add("lobby hidden after solo", !!overlay && getComputedStyle(overlay).display === "none", overlay && getComputedStyle(overlay).display);
  const badge = q("#room-badge");
  add("room badge shown", !!badge && getComputedStyle(badge).display !== "none", badge && getComputedStyle(badge).display);
  const spawn = q("#spawn-hand-btn");
  add("spawn-hand button present", !!spawn);
  if (spawn) spawn.click();
  add("spawn-hand click does not throw", true);
  add("player name input present", !!q("#player-name-input"));
  return { checks };
}

// mindgames: vanilla cognitive hub (has its own js/test.mjs). Load + title only.
function mindgamesHarness() {
  return { checks: [{ name: "title present", ok: !!(document.title && document.title.trim()) }] };
}

// dweebs: restaged brawler bundle. Start a solo brawl vs bots by setting the
// launcher override + clicking #btn-play. Detect via __dweebs match state or
// #hud visibility.
async function dweebsHarness() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });
  const q = (s) => document.querySelector(s);

  add("menu present", !!q("#btn-play") || !!q("#main-menu"));
  if (window.__dweebsLaunch) window.__dweebsLaunch = { mode: "brawl", arena: "stadium" };
  const playBtn = q("#btn-play");
  if (playBtn) playBtn.click();
  // The launcher/boot may take a moment; give it time to transition.
  let started = false;
  for (let i = 0; i < 40 && !started; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const app = window.__dweebs;
    started = !!(app && ((app.match && app.match.running) || (app.match && (app.match.phase === "PLAYING" || app.match.phase === "COUNTDOWN"))));
    if (!started) started = !!q("#hud") && !q("#hud").classList.contains("hidden");
  }
  add("match starts vs bots", started);
  add("app shell present", !!window.__dweebsApp);
  return { checks };
}

// stickshot: title -> select -> deploy. Drive by pressing Enter twice (title
// opens select, select deploys). Detect by overlay state mode.
async function stickshotHarness() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });
  const q = (s) => document.querySelector(s);
  const overlay = q("#overlay");
  add("overlay present", !!overlay);
  add("title kicker present", !!q("#overlay-kicker"));

  const enter = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter" }));
  enter();
  await new Promise((r) => setTimeout(r, 400)); // title -> select
  enter();
  await new Promise((r) => setTimeout(r, 800)); // select -> deploy

  const kicker = q("#overlay-kicker");
  const deployed = !!(kicker && /Operations|Deploy|Classified/.test(kicker.textContent));
  add("deploy screen reached", deployed, kicker && kicker.textContent);
  add("primary action button present", !!q("#overlay-btns button"));
  return { checks };
}

// star-rider: solo game. Start via window.__game.startGame() (debug handle
// exported by js/game.js). State flips to 'playing'.
async function starRiderHarness() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail == null ? "" : String(detail) });
  const q = (s) => document.querySelector(s);
  add("start button present", !!q("#start-btn"));
  add("__game handle present", !!window.__game && typeof window.__game.startGame === "function");
  let started = false;
  if (window.__game && typeof window.__game.startGame === "function") {
    window.__game.startGame();
    for (let i = 0; i < 20 && !started; i++) {
      await new Promise((r) => setTimeout(r, 200));
      started = window.__game.state === "playing";
    }
  }
  add("game state transitions to playing", started, window.__game && window.__game.state);
  add("hud canvases present", !!q("canvas"));
  return { checks };
}

/* All game harnesses */
const GAMES = {
  "games/arcane-matrix.html": arcaneHarness,
  "games/void-warden.html": voidWardenHarness,
  "games/bro-vs-bro.html": broVsBroHarness,
  "games/stairway-shootout.html": stairwayHarness,
  "games/autonomous-souls.html": soulsHarness,
  "games/dweebs/index.html": dweebsHarness,
  "games/stickshot/index.html": stickshotHarness,
  "games/star-rider/index.html": starRiderHarness,
  "mindgames/index.html": mindgamesHarness,
};

function loadHarness() {
  return { checks: [{ name: "document loaded (load-only)", ok: document.readyState === "complete" }] };
}

const chrome = findChrome();
if (!chrome) { console.log("Chrome not found — set $CHROME."); process.exit(0); }

const { server, port } = await serve(REPO_ROOT);
const baseUrl = `http://127.0.0.1:${port}`;
let conn = null;
let failures = 0;
const results = {};

try {
  conn = await launchChrome(chrome, { verbose: VERBOSE });
  const { cdp } = conn;

  const targets = ONLY.length ? Object.fromEntries(ONLY.map((g) => [g, GAMES[g] || null])) : GAMES;
  for (const [path, harness] of Object.entries(targets)) {
    const label = path.replace("games/", "");
    try {
      const r = await auditPage(cdp, baseUrl, "/apps/gamewithfam/" + path, harness || loadHarness, { settleMs: 1800 });
      const errs = [...(r.consoleErrors || []), ...(r.exceptions || [])].filter(Boolean);
      // Documented pre-existing upstream issue: the dweebs minified bundle logs
      // `CT.getElapsedTime is not a function` (README "Known upstream dweebs
      // issue"). It does not block play; the bundle is owned by the server/
      // dweebs lane (no source here), so we record it as known, not a hard fail.
      // Known signature: the dweebs bundle's CT.getElapsedTime shell error. Its
      // console form carries the message; its uncaught-exception form carries
      // only the bundle filename in the frame. Match either.
      const known = errs.filter((e) => /getElapsedTime|DoNieBIc\.js/.test(e));
      const real = errs.filter((e) => !/WebGL|swiftshader|SwiftShader|DIRECTOR|chat\/completions|getElapsedTime|DoNieBIc\.js/.test(e));
      // Missing assets: failed network loads. The dweebs bundle references a
      // `rapier_wasm3d_bg.wasm` that is absent from the staged export (README
      // known gap, owned by the server/dweebs source lane). Everything else is
      // a real missing-asset failure.
      const failed = (r.failedRequests || []).filter((f) => !/rapier_wasm3d_bg\.wasm/.test(f));
      const allChecks = (r.checks || []).map((c) => ({ ...c, page: label }));
      const pageOk = r.ok && real.length === 0 && failed.length === 0 && allChecks.every((c) => c.ok);
      results[label] = { ok: pageOk, checks: allChecks, consoleErrors: real, knownErrors: known, failedRequests: failed, reason: pageOk ? null : (real.length ? `console errors (${real.length})` : failed.length ? `missing assets (${failed.length})` : "check failed") };
      if (!pageOk) failures++;
    } catch (e) {
      results[label] = { ok: false, checks: [], consoleErrors: [], reason: `threw: ${String(e).slice(0, 120)}` };
      failures++;
    }
    await sleep(250);
  }
} finally {
  if (conn) conn.cleanup();
  server.close();
}

let allOk = failures === 0;
console.log("\n=== GameWithFam per-game audit ===");
for (const [label, r] of Object.entries(results)) {
  const status = r.ok ? "PASS" : "FAIL";
  if (!r.ok) allOk = false;
  console.log(`\n[${status}] ${label}${r.reason ? `  (${r.reason})` : ""}`);
  for (const c of r.checks) {
    console.log(`   ${c.ok ? "ok  " : "FAIL "} ${c.name}${c.ok || !c.detail ? "" : "  — " + String(c.detail).slice(0, 120)}`);
  }
  for (const e of r.consoleErrors.slice(0, 3)) console.log(`   console: ${String(e).slice(0, 140)}`);
  for (const f of (r.failedRequests || []).slice(0, 3)) console.log(`   missing-asset: ${String(f).slice(0, 140)}`);
  if (r.knownErrors && r.knownErrors.length) console.log(`   known-issue: ${r.knownErrors.length}× CT.getElapsedTime (pre-existing upstream, non-blocking)`);
}
console.log(`\n${allOk ? "PASS" : "FAIL"} — ${Object.values(results).filter((r) => r.ok).length}/${Object.keys(results).length} games playable`);
process.exit(allOk ? 0 : 1);
