/**
 * StickShot — Arcade entry point (vanilla TS, no React).
 * Runs StickshotGame on a full-page canvas.
 * Online co-op: up to 4 players via the StickShot relay (src/net, server/).
 */

import { StickshotGame } from './game/engine';
import { MISSIONS, firstMission, bonusLabel, kindLabel } from './game/missions';
import type { HudSnapshot, ThemeId, WeaponId } from './game/types';
import { COLORS, PLAYER_W, PLAYER_H, PLAYER_HP } from './game/types';
import type { GameSnapshot } from './coop';
import { MultiplayerClient, UNREACHABLE_MESSAGE, type ConnStatus } from './net/MultiplayerClient';
import { LobbyUI } from './net/LobbyUI';
import { SnapshotBuffer, SnapshotEncoder, snapshotPlayers } from './net/snapshot';
import { SNAPSHOT_HZ, resolveServerEndpoints, roomFromSearch, roomLink, type MpEndpoint, type MpInput, type RoomState } from '../shared/protocol-v1.ts';
import { pickEndpoint } from './net/endpoint';
import { OPERATIVES, type OperativeDef } from './game/operatives/OperativeRegistry';
import { CHALLENGES, type ChallengeDef } from './game/modes/AdditionalModes';
import { ACHIEVEMENTS } from './game/progression/AchievementRegistry';
import { loadSave, writeSave, type SaveDataV3 } from './game/save';
import { COMPANIONS } from './game/companions/CompanionRegistry';
import { ExpeditionEngine } from './game/expedition/ExpeditionEngine';
import { ExpeditionLevelAdapter } from './game/expedition/LevelAdapter';
import { ExpeditionUI, type ExpeditionBankedResult } from './game/expedition/ExpeditionUI';
import type { ExpeditionNode } from './game/expedition/RoomGraph';
import { SandboxController } from './game/sandbox/SandboxController';
import { GameEngineFacade } from './game/GameEngineFacade';
import { EventBus } from './game/core/EventBus';
import {
  CAMPAIGN_CHAPTERS, CAMPAIGN_COPY, CAMPAIGN_LENGTH, campaignRampFor, chapterForOp, rampSummary,
} from './game/modes/Campaign';
import { FreeRunManager, FREE_MODE_COPY } from './game/modes/FreeRun';
import { KillcamRecorder, KillcamVault, type KillcamClip } from './game/killcam/KillcamRecorder';
import { clipDuration, clipStart, frameAtTime } from './game/killcam/KillcamReplay';

// ─── DOM refs ──────────────────────────────────────────────────────────────
// Guarded element lookup: these elements must exist (index.html ships
// them); a missing one throws at boot with a clear message instead of a
// null-deref later. This replaces the old `getElementById(...)!` asserts.
function requireElement(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`[main] required DOM element #${id} is missing`);
  return el;
}
const canvas = requireElement('game-canvas') as HTMLCanvasElement;
const hudHearts = requireElement('hud-hearts');
const hudScore = requireElement('hud-score');
const hudMission = requireElement('hud-mission');
const btnMute = requireElement('btn-mute');
const btnPause = requireElement('btn-pause');
const overlay = requireElement('overlay');
const overlayKicker = requireElement('overlay-kicker');
const overlayTitle = requireElement('overlay-title');
const overlayBody = requireElement('overlay-body');
const overlayBtns = requireElement('overlay-btns');
const overlayStars = requireElement('overlay-stars');
const overlayRows = requireElement('overlay-rows');
const coopPanel = requireElement('coop-panel');
const coopBtn = requireElement('coop-btn');
const coopStatus = requireElement('coop-status');

// ─── Online multiplayer state ──────────────────────────────────────────────
let mpClient: MultiplayerClient | null = null;
let mpState: RoomState | null = null;
let mpStatus: ConnStatus = 'offline';
let mpPing: number | null = null;
let lobby: LobbyUI | null = null;
let snapEncoder = new SnapshotEncoder();
let snapTimer: ReturnType<typeof setInterval> | null = null;
const snapBuffer = new SnapshotBuffer();
/** Guest only: undo input wiring + render loop. */
let guestTeardown: (() => void) | null = null;
/** Guest only: last letterbox transform, to map the mouse into camera space. */
let guestView: { ox: number; oy: number; scale: number; camW: number; camH: number } | null = null;

// ─── Game instance ────────────────────────────────────────────────────────
let game: StickshotGame | null = null;
let currentHud: HudSnapshot | null = null;
// Wave 0.4: the facade owns kill / progression events for the live engine.
let facade: GameEngineFacade | null = null;

// ─── Expedition session (Wave 0.1) ─────────────────────────────────────────
// Owns the run loop the engine can't see: draft / merchant / map screens
// between rooms, and banking run earnings into the save on exit or death.
// Player-facing name is "Free" (see FREE_MODE_COPY); ExpeditionEngine and
// friends keep their internal names.
let expeditionRun: ExpeditionEngine | null = null;
let expeditionUI: ExpeditionUI | null = null;
let expeditionNode: ExpeditionNode | null = null;
let expeditionBanked = false;
/** Free-mode sector manager: extends the run after every boss (infinite). */
let freeRun: FreeRunManager | null = null;

// ─── Killcam vault ─────────────────────────────────────────────────────────
// Records notable kills (ring buffer of live sim state) and persists the
// clips locally. Wired to the EventBus in bootGame; ticked from onHud.
let killcamRecorder: KillcamRecorder | null = null;
let killcamVault: KillcamVault | null = null;
/** Last HUD time, for timestamping kill/explosion events between HUD ticks. */
let lastHudTime = 0;
/** Replay-view rAF guard: bumped whenever the replay screen is left. */
let replayToken = 0;
/** Room theme rotates by floor so consecutive sectors look distinct. */
const EXPEDITION_THEMES: ThemeId[] = ['lab', 'foundry', 'sewer', 'spire', 'archive'];

function fmtClock(t: number) {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const r = Math.floor(s - m * 60);
  return `${m}:${String(r).padStart(2, '0')}`;
}

function renderHearts(hp: number, max: number, armor: number) {
  hudHearts.innerHTML = '';
  for (let i = 0; i < max; i++) {
    const el = document.createElement('div');
    el.className = `heart${i >= hp ? ' empty' : ''}`;
    hudHearts.appendChild(el);
  }
  for (let i = 0; i < armor; i++) {
    const el = document.createElement('div');
    el.className = 'heart armor';
    hudHearts.appendChild(el);
  }
}

function onHud(h: HudSnapshot) {
  currentHud = h;
  const playing = h.mode === 'playing';
  lastHudTime = h.time;

  // Killcam: sample live sim state ~10 Hz while playing (onHud is gated
  // to 0.1 s cadence); flush a pending clip's 1 s tail once play ends.
  if (killcamRecorder && game) {
    if (playing) {
      killcamRecorder.recordFrame(h.time, {
        player: { x: game.player.x, y: game.player.y, hp: game.player.hp, weapon: h.weapon },
        enemies: game.enemies.filter((e) => e.alive).map((e) => ({ kind: e.kind, x: e.x, y: e.y, hp: e.hp })),
        bullets: game.bullets.filter((b) => b.alive).map((b) => ({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, fromPlayer: b.fromPlayer })),
        bounds: { w: game.level.width, h: game.level.height },
      });
      killcamRecorder.tick(h.time);
    } else if (killcamRecorder.pendingClip()) {
      killcamRecorder.tick(Number.POSITIVE_INFINITY);
    }
  }

  // HUD visibility
  requireElement('hud').style.display = playing ? 'flex' : 'none';
  requireElement('touch-bar').style.display = playing && isTouchDevice() ? 'flex' : 'none';
  // Play Online stays reachable on menus and in play (hidden in sub-screens
  // only while a guest, which has no local HUD).
  coopPanel.style.display = 'flex';

  if (playing) {
    renderHearts(h.hp, h.maxHp, h.armor);
    hudScore.textContent = String(h.score);
    hudMission.textContent = `${String(h.missionNo).padStart(2,'0')} · ${h.objective}${h.detail ? ' · ' + h.detail : ''}`;
    btnMute.textContent = h.muted ? '🔇' : '🔊';
    overlay.classList.add('hidden');
    return;
  }

  // An expedition interstitial (draft / merchant / map / victory / defeat)
  // owns the overlay while the sim is paused; don't paint campaign
  // screens over it. The dead branch below still runs for expedition
  // deaths, since no interstitial is up yet at that point.
  if (expeditionUI?.isShowing()) return;

  // Overlay screens
  overlay.classList.remove('hidden');
  overlayStars.style.display = 'none';
  overlayRows.style.display = 'none';
  overlayBtns.innerHTML = '';

  const mkBtn = (label: string, cls: string, cb: () => void) => {
    const b = document.createElement('button');
    b.className = `overlay-btn ${cls}`;
    b.textContent = label;
    b.addEventListener('click', cb);
    overlayBtns.appendChild(b);
  };

  if (h.mode === 'title') {
    overlayKicker.textContent = `${MISSIONS.length} Operations · Fracture Protocol`;
    overlayTitle.textContent = 'STICKSHOT';
    const stars = Object.values(h.records).reduce((n,r)=>n+r.stars,0);
    const save = loadSave();
    const currOp = OPERATIVES[save.selectedOperative] || OPERATIVES.assault;
    // Campaign progress: additive save field, falling back to the engine's
    // unlock index on saves that predate it.
    const cp = save.campaignProgress;
    const cleared = cp ? cp.completedIds.length : save.unlocked;
    const nextNo = Math.min(cleared + 1, MISSIONS.length);
    const nextMission = MISSIONS[nextNo - 1];
    const vaultCount = killcamVault?.count() ?? 0;
    overlayBody.innerHTML = `Tactical stick-figure shooter & Fracture Protocol combat sim.<br><br>
      <div style="margin-bottom:8px;padding:8px 12px;background:rgba(255,255,255,.05);border-radius:8px;border:1px solid rgba(255,255,255,.1);display:flex;justify-content:space-between;align-items:center;">
        <div><b>Operative:</b> <span style="color:${currOp.silhouette.accentColor}">${currOp.name}</span></div>
        <div style="font-size:0.75rem;color:#aaa">Credits: ${save.currencies.credits} ¢</div>
      </div>
      <div style="margin-bottom:8px;padding:8px 12px;background:rgba(255,255,255,.05);border-radius:8px;border:1px solid rgba(255,255,255,.1);font-size:0.8rem;display:flex;flex-direction:column;gap:4px">
        <div><b>${CAMPAIGN_COPY.name}:</b> ${cleared}/${CAMPAIGN_LENGTH} ops cleared${nextMission ? ` · Next: Op ${nextNo} — ${nextMission.name}` : ' · Complete'}</div>
        <div><b>${FREE_MODE_COPY.name}:</b> ${FREE_MODE_COPY.tagline} · Killcam vault: ${vaultCount} clip${vaultCount === 1 ? '' : 's'}</div>
      </div>
      <div id="controls-list" style="margin-top:8px">
        <div class="ctrl-row"><span>Move</span> A / D or arrows</div>
        <div class="ctrl-row"><span>Jump</span> W, Space, or up</div>
        <div class="ctrl-row"><span>Shoot</span> Mouse aim + click, or J</div>
        <div class="ctrl-row"><span>Dash / slide</span> Shift on the ground is a slide</div>
        <div class="ctrl-row"><span>Wall</span> Hold into a wall to slide, jump to kick off</div>
        <div class="ctrl-row"><span>Weapons</span> 1–5, Q / E, or mouse wheel</div>
      </div>
      ${h.best > 0 ? `<div style="margin-top:10px;font-size:.75rem;color:#555">Best: ${h.best} · Stars: ${stars}/${MISSIONS.length*3}</div>` : ''}`;
    mkBtn(`Campaign (${MISSIONS.length} Ops · ${cleared}/${MISSIONS.length} cleared)`, 'primary', () => game?.openSelect());
    mkBtn('Free (Infinite Procedural World)', 'primary', () => startExpeditionMode(mkBtn));
    mkBtn(`Killcam Vault (${vaultCount} clip${vaultCount === 1 ? '' : 's'})`, 'secondary', () => showKillcamVault(mkBtn));
    mkBtn('Operatives & Roster', 'secondary', () => showOperativeSelect(mkBtn));
    mkBtn('Tactical Challenges', 'secondary', () => showChallengeSelect(mkBtn));
    mkBtn('Headquarters & Armory', 'secondary', () => showHeadquarters(mkBtn));
    mkBtn('Training Sandbox', 'secondary', () => showSandbox(mkBtn));
  } else if (h.mode === 'select') {
    const sel = MISSIONS.find(m => m.id === h.selectedId) ?? firstMission();
    const locked = sel.no - 1 > h.unlocked;
    overlayKicker.textContent = 'Operations · Pick a door';
    overlayTitle.textContent = locked ? 'Classified' : sel.name;
    overlayBody.innerHTML = locked
      ? 'Clear the previous operation to unlock this briefing.'
      : `<b>${kindLabel(sel.kind)}</b> · ${sel.brief}<br><br>
         <b>Goal:</b> ${sel.goal}<br>
         <b>Threat:</b> ${sel.threat}<br>
         <b>Par:</b> ${fmtClock(sel.parTime)}<br>
         <b>Ramp:</b> ${rampSummary(campaignRampFor(sel.no - 1))} · Chapter: ${chapterForOp(sel.no).name}`;
    // Mission list, grouped by campaign chapter with the difficulty ramp
    // shown per op so the structured path and its rising complexity are
    // obvious at a glance.
    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-direction:column;gap:6px;max-height:200px;overflow-y:auto;padding-right:4px';
    let lastChapter = '';
    MISSIONS.forEach((m,i) => {
      const ch = chapterForOp(m.no);
      if (ch.id !== lastChapter) {
        lastChapter = ch.id;
        const header = document.createElement('div');
        header.style.cssText = 'font-size:.75rem;color:#888;margin-top:6px;text-transform:uppercase;letter-spacing:.08em';
        header.textContent = `Chapter ${CAMPAIGN_CHAPTERS.indexOf(ch) + 1} · ${ch.name} — Ops ${ch.first}–${ch.last} · ${ch.blurb}`;
        list.appendChild(header);
      }
      const lk = i > h.unlocked;
      const btn = document.createElement('button');
      btn.style.cssText = 'width:100%;text-align:left;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.1);background:rgba(0,0,0,.3);color:#ccc;cursor:pointer;font-size:.8rem;font-family:inherit;transition:background .1s';
      if (m.id === h.selectedId) btn.style.borderColor = 'rgba(243,240,232,.3)';
      const ramp = rampSummary(campaignRampFor(m.no - 1));
      btn.textContent = `${String(m.no).padStart(2,'0')} · ${lk ? 'Classified' : m.name} · ${ramp}`;
      if (!lk) btn.addEventListener('click', () => game?.preview(m.id));
      overlayBtns.prepend(list);
      list.appendChild(btn);
    });
    overlayBtns.prepend(list);
    if (!locked) mkBtn('Deploy', 'primary', () => game?.deploy());
    mkBtn('← Back', 'secondary', () => game?.backToTitle());
  } else if (h.mode === 'paused') {
    overlayKicker.textContent = 'Paused';
    overlayTitle.textContent = 'Hold still.';
    overlayBody.textContent = 'The ink dries if you wait too long.';
    mkBtn('▶ Resume', 'primary', () => game?.togglePause());
    mkBtn('↺ Restart', 'secondary', () => game?.retry());
    mkBtn('Operations', 'secondary', () => game?.openSelect());
  } else if (h.mode === 'dead') {
    if (expeditionRun) {
      // Free run death ends the run — the defeat screen banks earnings
      // and returns to title instead of offering a campaign retry.
      handleExpeditionDefeated();
      return;
    }
    overlayKicker.textContent = 'Down';
    overlayTitle.textContent = 'You got crossed out.';
    overlayBody.textContent = `${h.missionName} · Score ${h.score} · ${h.kills} taken down`;
    mkBtn('▶ Try again', 'primary', () => game?.retry());
    mkBtn('Operations', 'secondary', () => game?.openSelect());
  } else if (h.mode === 'won') {
    // Campaign progress persistence (additive V3 field): record the clear.
    if (game && !game.isExpedition()) {
      const mission = MISSIONS[h.missionNo - 1];
      if (mission) {
        const save = loadSave();
        const cp = save.campaignProgress ?? { highestLevel: 0, completedIds: [], lastPlayedId: null };
        if (!cp.completedIds.includes(mission.id)) cp.completedIds.push(mission.id);
        cp.highestLevel = Math.max(cp.highestLevel, mission.no);
        cp.lastPlayedId = mission.id;
        save.campaignProgress = cp;
        writeSave(save);
      }
    }
    overlayKicker.textContent = 'Clear';
    overlayTitle.textContent = 'You made the exit.';
    overlayBody.textContent = `${h.missionName} · ${fmtClock(h.time)} / par ${fmtClock(h.parTime)} · Score ${h.score} · ${h.kills} down${h.headshots>0?` · ${h.headshots} hs · ${h.accuracy}% acc`:''}`;
    // Stars
    overlayStars.style.display = 'flex';
    overlayStars.innerHTML = [0,1,2].map(i=>`<span class="ostar${i<h.starsEarned?' lit':''}">★</span>`).join('');
    // Rows
    const rowData = [
      { label: `Under par ${fmtClock(h.parTime)}`, ok: h.time <= h.parTime },
      ...(h.bonusLabel ? [{ label: h.bonusLabel, ok: h.bonusDone }] : []),
    ];
    overlayRows.style.display = 'flex';
    overlayRows.innerHTML = rowData.map(r=>`<div class="orow"><span>${r.label}</span><span class="${r.ok?'ok':'miss'}">${r.ok?'DONE':'MISSED'}</span></div>`).join('');
    const hasNext = h.missionNo < h.missionTotal && h.unlocked >= h.missionNo;
    mkBtn(hasNext ? '▶ Next Op' : '▶ Operations', 'primary', () => hasNext ? game?.nextMission() : game?.openSelect());
    mkBtn('↺ Run it back', 'secondary', () => game?.retry());
    if (hasNext) mkBtn('Operations', 'secondary', () => game?.openSelect());
  }
}

/** Show Operative Roster Selection Screen */
function showOperativeSelect(mkBtn: (label: string, cls: string, cb: () => void) => void) {
  const save = loadSave();
  overlayKicker.textContent = 'Fracture Protocol · Operative Roster';
  overlayTitle.textContent = 'Select Operative';
  overlayBtns.innerHTML = '';

  const opKeys = Object.keys(OPERATIVES);
  const selectedKey = save.selectedOperative || 'assault';
  const currDef = OPERATIVES[selectedKey] || OPERATIVES.assault;

  overlayBody.innerHTML = `
    <b>${currDef.name}</b> (${currDef.codename})<br>
    <i>${currDef.tagline}</i><br><br>
    ${currDef.description}<br><br>
    <div style="background:rgba(0,0,0,0.3);padding:8px 12px;border-radius:8px;font-size:0.8rem;display:grid;grid-template-columns:1fr 1fr;gap:4px">
      <div>HP: <b>${currDef.baseStats.hp}</b></div>
      <div>Armor: <b>${currDef.baseStats.armor}</b></div>
      <div>Speed: <b>${Math.round(currDef.baseStats.speed * 100)}%</b></div>
      <div>Crit Chance: <b>${Math.round(currDef.baseStats.critChance * 100)}%</b></div>
      <div>Headshot Mult: <b>${currDef.baseStats.headshotMultiplier}x</b></div>
      <div>Starting Wpn: <b>${currDef.startingWeapon.toUpperCase()}</b></div>
    </div>
  `;

  const list = document.createElement('div');
  list.style.cssText = 'display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;margin-bottom:8px';
  opKeys.forEach((key) => {
    const op = OPERATIVES[key];
    const b = document.createElement('button');
    b.style.cssText = `flex:1;min-width:70px;padding:8px 6px;text-align:center;border-radius:8px;border:1px solid ${key === selectedKey ? op.silhouette.accentColor : 'rgba(255,255,255,0.1)'};background:rgba(0,0,0,0.4);color:#eee;cursor:pointer;font-size:0.75rem;`;
    b.textContent = op.codename;
    b.addEventListener('click', () => {
      save.selectedOperative = key;
      writeSave(save);
      showOperativeSelect(mkBtn);
    });
    list.appendChild(b);
  });
  overlayBtns.appendChild(list);

  mkBtn('Confirm Operative', 'primary', () => game?.backToTitle());
  mkBtn('← Back', 'secondary', () => game?.backToTitle());
}

/** Show Tactical Challenge Screen */
function showChallengeSelect(mkBtn: (label: string, cls: string, cb: () => void) => void) {
  overlayKicker.textContent = 'Tactical Challenges · 30 Trials';
  overlayTitle.textContent = 'Challenge Arena';
  overlayBtns.innerHTML = '';

  const challengeList = Object.values(CHALLENGES);
  overlayBody.innerHTML = `Curated tactical scenarios with unique constraints, custom modifiers, and medal tiers.<br><br>`;

  const list = document.createElement('div');
  list.style.cssText = 'display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;padding-right:4px';

  challengeList.slice(0, 15).forEach((ch) => {
    const btn = document.createElement('button');
    btn.style.cssText = 'width:100%;text-align:left;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.1);background:rgba(0,0,0,.3);color:#ccc;cursor:pointer;font-size:.8rem;';
    btn.innerHTML = `<b>${ch.name}</b> · <span style="color:#aaa">${ch.description}</span>`;
    btn.addEventListener('click', () => {
      game?.deploy();
    });
    list.appendChild(btn);
  });
  overlayBtns.appendChild(list);

  mkBtn('← Back', 'secondary', () => game?.backToTitle());
}

/** Show Free Mode Launch Screen (renamed from Expedition — internal names kept). */
function startExpeditionMode(mkBtn: (label: string, cls: string, cb: () => void) => void) {
  overlayKicker.textContent = 'Fracture Protocol · Free Mode';
  overlayTitle.textContent = 'Launch Free Run';
  overlayBtns.innerHTML = '';

  const save = loadSave();
  const operative = OPERATIVES[save.selectedOperative] || OPERATIVES.assault;

  overlayBody.innerHTML = `
    ${FREE_MODE_COPY.detail}<br><br>
    <div style="background:rgba(0,0,0,0.3);padding:10px 14px;border-radius:8px;font-size:0.85rem;">
      <div>Operative: <b>${operative.name}</b></div>
      <div>Starting Weapon: <b>${operative.startingWeapon.toUpperCase()}</b></div>
      <div>World: <b>Infinite — new sectors generate after every boss</b></div>
      <div>Killcam vault: <b>${killcamVault?.count() ?? 0} clips recorded</b></div>
    </div>
  `;

  mkBtn('▶ Embark on Free Run', 'primary', () => {
    // Generate the run, then load the start staging room through the
    // engine's expedition seam — run state carries room to room from here.
    const engine = new ExpeditionEngine();
    engine.startRun(Date.now(), operative.startingWeapon);
    expeditionRun = engine;
    freeRun = new FreeRunManager();
    expeditionBanked = false;
    expeditionUI = new ExpeditionUI({
      overlay, kicker: overlayKicker, title: overlayTitle,
      body: overlayBody, btns: overlayBtns, stars: overlayStars, rows: overlayRows,
    });
    game?.unlock();
    const startNode = engine.getCurrentRoom();
    if (startNode) loadExpeditionRoom(startNode);
  });

  mkBtn('← Back', 'secondary', () => game?.backToTitle());
}

/** Load one expedition node as a playable room, carrying run HP/armor/weapon. */
function loadExpeditionRoom(node: ExpeditionNode) {
  const run = expeditionRun;
  if (!run || !run.run || !game) return;
  expeditionNode = node;
  const level = ExpeditionLevelAdapter.nodeToLevel(node, EXPEDITION_THEMES[node.floor % EXPEDITION_THEMES.length]);
  const kind = node.category === 'boss' ? 'boss' : node.template.spawns.length > 0 ? 'exterminate' : 'extract';
  const carry = run.playerStateForEngine();
  game.loadExpeditionLevel(level, {
    roomName: node.template.name,
    floor: node.floor,
    kind,
    hp: carry.hp,
    maxHp: carry.maxHp,
    armor: carry.armor,
    weapon: run.run.activeWeapon as WeaponId,
    // Wave 0.4/0.5: the run's augmentations are applied to the live sim
    // (damage/speed/HP) and the run seed re-roots the engine's sim RNG.
    augmentations: run.run.activeAugmentations,
    runSeed: run.run.seed,
    onExit: handleExpeditionExit,
    onDefeated: handleExpeditionDefeated,
  });
  if (node.category === 'boss') {
    // Wave 0.4: roster boss for the boss room (spawnBoss is idempotent —
    // it reuses a mech the template already spawned instead of doubling).
    game.spawnBoss('siege_mech');
  }
  if (node.category === 'merchant') {
    // Merchant rooms don't fight first — open the shop on entry.
    showExpeditionMerchant();
    game.pauseForInterstitial();
  }
}

/** Engine callback: player reached the room exit with the door open. */
function handleExpeditionExit() {
  const run = expeditionRun;
  const node = expeditionNode;
  if (!run || !run.run || !node || !game) return;
  // Carry HP/armor out of the room before the run layer advances.
  const st = game.getExpeditionPlayerState();
  run.syncFromEnginePlayer(st.hp, st.maxHp, st.armor);
  const cleared = run.onRoomCleared();
  // Wave 0.4: room-clear progression event for the facade.
  facade?.handleRoomClear(node.id, node.category);
  if (node.category === 'boss') {
    // Free mode: the run never ends. Clearing the boss generates the next
    // sector cycle (floors keep rising) instead of ending the run; the
    // boss core is banked into the save when the session finally ends.
    // onBossCleared always returns a node while a run exists (the guard
    // above excludes a null run, and extendRun returns a node for a live
    // run) — there is no victory path here by design. If it ever returns
    // null, fall through to the map like any other cleared room.
    const fr = freeRun;
    const next = fr?.onBossCleared(run);
    if (next && fr) {
      showExpeditionMap();
      overlayBody.insertAdjacentHTML('afterbegin',
        `<div style="background:rgba(120,200,120,.12);border:1px solid rgba(120,200,120,.35);padding:8px 12px;border-radius:8px;font-size:0.85rem;margin-bottom:10px">` +
        `Boss down — sector ${fr.cycle} cleared, boss core secured for the run. ` +
        `The Zone extends: new sectors generated from floor ${run.run.floor}.</div>`);
      return;
    }
  }
  if (cleared.draftAvailable && run.run.draftOptions) {
    expeditionUI?.showDraft(run.run.draftOptions, (augmentId) => {
      run.selectDraftAugmentation(augmentId);
      showExpeditionMap();
    });
    return;
  }
  showExpeditionMap();
}

/** Sector map interstitial: pick the next node, then load its room. */
function showExpeditionMap() {
  const run = expeditionRun;
  if (!run || !expeditionUI) return;
  expeditionUI.showMap(run, (nodeId) => {
    const next = run.moveToNextRoom(nodeId);
    loadExpeditionRoom(next);
  });
}

/** Merchant interstitial: buy from run credits, leave to resume play. */
function showExpeditionMerchant() {
  const run = expeditionRun;
  if (!run || !expeditionUI || !game) return;
  expeditionUI.showMerchant(
    run,
    (itemId) => run.buyMerchantItem(itemId),
    () => {
      expeditionUI?.hide();
      game?.resumeExpedition();
    },
  );
}

/**
 * Bank the run's earnings into the save. Guarded to run once per session —
 * the defeat path can fire from both the death screen and the confirm key.
 */
function bankExpeditionRewards(bossKill: boolean): ExpeditionBankedResult | null {
  const run = expeditionRun;
  if (!run || !run.run || expeditionBanked) return null;
  expeditionBanked = true;
  const result = run.extractRun();
  const save = loadSave();
  save.currencies.credits += result.credits;
  save.currencies.researchData += result.research;
  // Free mode banks one core per boss sector cleared during the run.
  const cores = (bossKill ? 1 : 0) + (freeRun?.bossCores ?? 0);
  if (cores > 0) save.currencies.bossCores += cores;
  writeSave(save);
  return { credits: result.credits, research: result.research, bossCores: cores };
}

/** Engine callback / death-screen handler: the run is over. */
function handleExpeditionDefeated() {
  const run = expeditionRun;
  if (!run || !run.run) return;
  const banked = bankExpeditionRewards(false);
  expeditionUI?.showDefeat(
    banked ?? { credits: run.run.creditsEarned, research: run.run.researchDataEarned },
    endExpeditionSession,
  );
}

/** Tear down the session and return to the title screen. */
function endExpeditionSession() {
  expeditionRun = null;
  expeditionNode = null;
  expeditionBanked = false;
  freeRun = null;
  game?.endExpedition();
  expeditionUI?.hide();
  expeditionUI = null;
  game?.backToTitle();
}

/** Show Headquarters & Armory Screen */
function showHeadquarters(mkBtn: (label: string, cls: string, cb: () => void) => void) {
  const save = loadSave();
  overlayKicker.textContent = 'HELIX Resistance · Central Hub';
  overlayTitle.textContent = 'Headquarters';
  overlayBtns.innerHTML = '';

  overlayBody.innerHTML = `
    Allocate recovered research data, upgrade facilities, and configure tactical companions.<br><br>
    <div style="background:rgba(0,0,0,0.3);padding:10px 14px;border-radius:8px;font-size:0.85rem;display:flex;flex-direction:column;gap:6px">
      <div style="display:flex;justify-content:space-between"><span>Credits:</span> <b>${save.currencies.credits} ¢</b></div>
      <div style="display:flex;justify-content:space-between"><span>Research Data:</span> <b>${save.currencies.researchData} RD</b></div>
      <div style="display:flex;justify-content:space-between"><span>Prototypes:</span> <b>${save.currencies.prototypeComponents} PC</b></div>
      <div style="display:flex;justify-content:space-between"><span>Boss Cores:</span> <b>${save.currencies.bossCores} ⚛</b></div>
    </div>
    <div style="margin-top:10px;font-size:0.8rem;color:#888">
      <b>Armory Level:</b> ${save.headquartersUpgrades.armory || 1} · <b>Operative Center:</b> ${save.headquartersUpgrades.operative_center || 1} · <b>Engineering:</b> ${save.headquartersUpgrades.engineering || 1}
    </div>
  `;

  mkBtn('← Back', 'secondary', () => game?.backToTitle());
}

/** Show Training & Developer Sandbox Screen */
function showSandbox(mkBtn: (label: string, cls: string, cb: () => void) => void) {
  overlayKicker.textContent = 'Fracture Protocol · Physics & Ballistics Lab';
  overlayTitle.textContent = 'Training Sandbox';
  overlayBtns.innerHTML = '';

  const sandbox = new SandboxController();
  const spawns = sandbox.getAvailableSpawns();

  overlayBody.innerHTML = `
    Spawn and test hostile archetypes, major bosses, and experimental weapon traits in an unrestricted training grid.<br><br>
    <div style="background:rgba(0,0,0,0.3);padding:10px 14px;border-radius:8px;font-size:0.85rem;display:flex;flex-direction:column;gap:6px">
      <div>Available Hostile Types: <b>${spawns.enemies.length} Archetypes</b></div>
      <div>Major Bosses: <b>${spawns.bosses.length} Bosses</b></div>
      <div>Arsenal: <b>${spawns.weapons.length} Weapons</b></div>
    </div>
  `;

  mkBtn('▶ Enter Arena', 'primary', () => game?.deploy());
  mkBtn('← Back', 'secondary', () => game?.backToTitle());
}

/** Killcam vault: browse recorded kills, replay them, delete entries. */
function showKillcamVault(mkBtn: (label: string, cls: string, cb: () => void) => void) {
  replayToken++; // stop any running replay loop
  overlayKicker.textContent = 'Killcam Vault';
  overlayTitle.textContent = 'Recorded Kills';
  overlayBtns.innerHTML = '';

  const clips = killcamVault?.list() ?? [];
  overlayBody.innerHTML = clips.length === 0
    ? 'No kills recorded yet. Cool kills are recorded automatically while you play, in Campaign and Free mode:<br><br>' +
      '· <b>Multi-kill</b> — 3+ kills in 2 seconds<br>' +
      '· <b>Boss kill</b> — a roster boss goes down<br>' +
      '· <b>Long-range kill</b> — 600+ px from the player<br>' +
      '· <b>Explosion chain</b> — kill within 1.5 s of a detonation<br>' +
      '· <b>Clutch kill</b> — a kill at 1 HP<br><br>' +
      'Each clip keeps 3 s before the kill and 1 s after, as recorded game state.'
    : `${clips.length} clip${clips.length === 1 ? '' : 's'} recorded — newest first. Replay re-renders the recorded positions; it is not a staged re-enactment.`;

  const list = document.createElement('div');
  list.style.cssText = 'display:flex;flex-direction:column;gap:6px;max-height:220px;overflow-y:auto;padding-right:4px;margin-top:10px';
  [...clips].reverse().forEach((clip) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border:1px solid rgba(255,255,255,.1);border-radius:8px;background:rgba(0,0,0,.3);font-size:.8rem';
    const info = document.createElement('div');
    info.style.textAlign = 'left';
    info.innerHTML = `<b>${clip.triggerLabel}</b> · ${clip.mode === 'free' ? 'Free' : 'Campaign'} · ${clip.location}<br><span style="color:#aaa">${new Date(clip.createdAt).toLocaleString()} · ${clipDuration(clip).toFixed(1)}s · ${clip.kills.length} kill${clip.kills.length === 1 ? '' : 's'}</span>`;
    row.appendChild(info);
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;flex-shrink:0';
    const replay = document.createElement('button');
    replay.className = 'overlay-btn primary';
    replay.style.cssText = 'padding:6px 12px';
    replay.textContent = '▶ Replay';
    replay.addEventListener('click', () => showKillcamReplay(clip, mkBtn));
    const del = document.createElement('button');
    del.className = 'overlay-btn secondary';
    del.style.cssText = 'padding:6px 12px';
    del.textContent = 'Delete';
    del.addEventListener('click', () => {
      killcamVault?.remove(clip.id);
      showKillcamVault(mkBtn);
    });
    actions.appendChild(replay);
    actions.appendChild(del);
    row.appendChild(actions);
    list.appendChild(row);
  });
  overlayBtns.appendChild(list);

  if (clips.length > 0) {
    mkBtn('Clear vault', 'secondary', () => {
      killcamVault?.clear();
      showKillcamVault(mkBtn);
    });
  }
  mkBtn('← Back', 'secondary', () => game?.backToTitle());
}

/** Replay one recorded clip on a canvas: renders the recorded frames. */
function showKillcamReplay(clip: KillcamClip, mkBtn: (label: string, cls: string, cb: () => void) => void) {
  const token = ++replayToken;
  overlayKicker.textContent = 'Killcam Vault · Replay';
  overlayTitle.textContent = clip.triggerLabel;
  overlayBtns.innerHTML = '';
  const duration = clipDuration(clip);
  const start = clipStart(clip);
  overlayBody.innerHTML =
    `<b>${clip.triggerLabel}</b> · ${clip.mode === 'free' ? 'Free' : 'Campaign'} · ${clip.location}<br>` +
    `<span style="font-size:.8rem;color:#aaa">${new Date(clip.createdAt).toLocaleString()} · ${duration.toFixed(1)}s · ${clip.kills.length} kill${clip.kills.length === 1 ? '' : 's'} recorded</span><br>`;
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  canvas.style.cssText = 'width:100%;background:#0a0a0c;border:1px solid rgba(255,255,255,.15);border-radius:8px;margin-top:8px';
  overlayBody.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const scrub = document.createElement('input');
  scrub.type = 'range';
  scrub.min = '0';
  scrub.max = String(duration);
  scrub.step = '0.05';
  scrub.value = '0';
  scrub.style.cssText = 'width:100%;margin-top:8px';
  overlayBody.appendChild(scrub);
  const timeLabel = document.createElement('div');
  timeLabel.style.cssText = 'font-size:.8rem;color:#aaa;margin-top:4px';
  overlayBody.appendChild(timeLabel);

  let playing = true;
  let t = 0;
  let last = performance.now();
  const draw = (now: number) => {
    if (token !== replayToken) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (playing) {
      t += dt;
      if (t >= duration) {
        t = duration;
        playing = false;
        playBtn.textContent = '▶ Play';
      }
      scrub.value = String(t);
    }
    if (ctx) renderKillcamFrame(ctx, clip, start + t);
    timeLabel.textContent = `${t.toFixed(1)}s / ${duration.toFixed(1)}s`;
    requestAnimationFrame(draw);
  };
  scrub.addEventListener('input', () => {
    t = parseFloat(scrub.value);
  });
  const playBtn = document.createElement('button');
  playBtn.className = 'overlay-btn primary';
  playBtn.textContent = '⏸ Pause';
  playBtn.addEventListener('click', () => {
    if (t >= duration) t = 0;
    playing = !playing;
    playBtn.textContent = playing ? '⏸ Pause' : '▶ Play';
  });
  overlayBtns.appendChild(playBtn);
  mkBtn('← Back to Vault', 'secondary', () => {
    replayToken++;
    showKillcamVault(mkBtn);
  });
  requestAnimationFrame(draw);
}

/** Draw one replayed frame: player, enemies, bullets from recorded state. */
function renderKillcamFrame(ctx: CanvasRenderingContext2D, clip: KillcamClip, t: number): void {
  const frame = frameAtTime(clip, t);
  ctx.clearRect(0, 0, 640, 360);
  ctx.fillStyle = '#0a0a0c';
  ctx.fillRect(0, 0, 640, 360);
  if (!frame) return;
  const s = Math.min(640 / frame.bounds.w, 360 / frame.bounds.h);
  const ox = (640 - frame.bounds.w * s) / 2;
  const oy = (360 - frame.bounds.h * s) / 2;
  const X = (x: number) => ox + x * s;
  const Y = (y: number) => oy + y * s;
  ctx.strokeStyle = 'rgba(255,255,255,.25)';
  ctx.beginPath();
  ctx.moveTo(ox, Y(frame.bounds.h - 64));
  ctx.lineTo(ox + frame.bounds.w * s, Y(frame.bounds.h - 64));
  ctx.stroke();
  ctx.fillStyle = '#ffd166';
  for (const b of frame.bullets) {
    ctx.beginPath();
    ctx.arc(X(b.x), Y(b.y), Math.max(2, 3 * s), 0, Math.PI * 2);
    ctx.fill();
  }
  for (const e of frame.enemies) {
    ctx.fillStyle = '#e63946';
    ctx.beginPath();
    ctx.arc(X(e.x), Y(e.y), Math.max(4, 10 * s), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `${Math.max(8, 10 * s)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(e.kind[0].toUpperCase(), X(e.x), Y(e.y) - 12 * s);
  }
  ctx.fillStyle = '#f3f0e8';
  ctx.beginPath();
  ctx.arc(X(frame.player.x), Y(frame.player.y), Math.max(5, 11 * s), 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffd166';
  ctx.font = 'bold 14px sans-serif';
  ctx.textAlign = 'center';
  for (const k of clip.kills) {
    if (k.t <= t) ctx.fillText('✕', X(k.x), Y(k.y) - 16);
  }
}

function isTouchDevice() {
  return window.matchMedia('(pointer: coarse), (max-width: 720px)').matches;
}

// ─── Boot game ────────────────────────────────────────────────────────────
function bootGame() {
  game = new StickshotGame(canvas, onHud);
  // Wave 0.4: the facade is the engine's kill / progression sink.
  facade = new GameEngineFacade();
  game.attachFacade(facade);
  game.start();

  // Killcam vault: record notable kills from the live sim into the vault.
  killcamRecorder = new KillcamRecorder();
  killcamVault = new KillcamVault();
  killcamRecorder.onClip((clip) => killcamVault?.add(clip));
  const killcamMode = () => (game?.isExpedition() ? 'free' : 'campaign');
  const killcamLocation = () => currentHud?.missionName ?? 'Unknown';
  EventBus.on('player:kill', (data) => {
    if (!game || !killcamRecorder) return;
    const dx = data.x - game.player.x;
    const dy = data.y - game.player.y;
    killcamRecorder.recordKill(
      {
        t: lastHudTime,
        enemyKind: data.enemyKind,
        isHeadshot: data.isHeadshot,
        weaponId: data.weaponId,
        x: data.x,
        y: data.y,
        distance: Math.hypot(dx, dy),
        boss: false,
        playerHp: game.player.hp,
      },
      killcamMode(),
      killcamLocation(),
    );
  });
  EventBus.on('boss:defeat', (data) => {
    if (!game || !killcamRecorder) return;
    killcamRecorder.recordKill(
      {
        t: lastHudTime,
        enemyKind: data.bossId,
        isHeadshot: false,
        weaponId: '',
        x: game.player.x,
        y: game.player.y,
        distance: 0,
        boss: true,
        playerHp: game.player.hp,
      },
      killcamMode(),
      killcamLocation(),
    );
  });
  EventBus.on('scenery:destroyed', (data) => {
    if (data.detonated) killcamRecorder?.recordExplosion(lastHudTime);
  });

  // Mute / Pause buttons
  btnMute.addEventListener('click', () => game?.toggleMute());
  btnPause.addEventListener('click', () => game?.togglePause());

  // ResizeObserver
  const ro = new ResizeObserver(() => game?.resize());
  ro.observe(canvas);

  // DPR changes
  let dprMq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  const onDpr = () => {
    dprMq.removeEventListener('change', onDpr);
    game?.resize();
    dprMq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    dprMq.addEventListener('change', onDpr);
  };
  dprMq.addEventListener('change', onDpr);

  // Audio resume on visibility
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') game?.audio.resume();
  });
}

// ─── Touch controls ───────────────────────────────────────────────────────
function wireTouch() {
  const held = { l: false, r: false };
  const syncMove = () => game?.setTouchMove((held.r?1:0)+(held.l?-1:0));
  const hold = (el: HTMLElement, onDown: () => void, onUp?: () => void) => {
    el.addEventListener('pointerdown', e => { e.preventDefault(); (e.target as HTMLElement).setPointerCapture(e.pointerId); onDown(); }, {passive:false});
    el.addEventListener('pointerup', () => onUp?.());
    el.addEventListener('pointercancel', () => onUp?.());
  };
  hold(requireElement('tb-left'), () => { held.l=true; syncMove(); }, () => { held.l=false; syncMove(); });
  hold(requireElement('tb-right'), () => { held.r=true; syncMove(); }, () => { held.r=false; syncMove(); });
  hold(requireElement('tb-jump'), () => game?.setTouchJump(true), () => game?.setTouchJump(false));
  hold(requireElement('tb-dash'), () => game?.setTouchDash());
  hold(requireElement('tb-fire'), () => game?.setTouchFire(true), () => game?.setTouchFire(false));
  hold(requireElement('tb-weapon'), () => game?.cycleWeapon());
}

// ─── Online multiplayer (up to 4) ─────────────────────────────────────────
// Host-authoritative relay: the room creator's engine simulates everyone;
// guests render the host's snapshots and send their controls. See
// shared/protocol-v1.ts and DEPLOY-MP.md.

function mpServerEndpoints(): MpEndpoint[] {
  return resolveServerEndpoints({
    search: window.location.search,
    envUrl: import.meta.env.VITE_MP_SERVER_URL as string | undefined,
    hostname: window.location.hostname,
  });
}

function setCoopStatus(text: string, cls: string) {
  coopStatus.style.display = text ? 'block' : 'none';
  coopStatus.textContent = text;
  coopStatus.className = cls;
}

function flashStatus(text: string, cls = 'connected', ms = 3000) {
  setCoopStatus(text, cls);
  const mine = text;
  setTimeout(() => { if (coopStatus.textContent === mine) refreshPanel(); }, ms);
}

function refreshPanel() {
  const st = mpState;
  if (!mpClient?.current || !st) {
    coopBtn.textContent = '🌐 Play Online';
    setCoopStatus('', '');
    return;
  }
  coopBtn.textContent = `Room ${st.code} · ${st.players.length}/${st.max}`;
  const me = mpClient.current;
  const ping = mpPing != null ? ` · ${mpPing} ms` : '';
  setCoopStatus(me.host ? `Hosting${ping}` : `P${me.slot + 1} online${ping}`, me.host ? 'connected' : 'p2');
}

function ensureLobby(): LobbyUI {
  if (lobby) return lobby;
  lobby = new LobbyUI({
    onJoin: (name, code) => void mpStart(name, code),
    onLeave: () => { mpLeave('You left the room.'); lobby?.showHome(); },
    onCopyLink: () => {
      const code = mpClient?.current?.code;
      if (!code) return;
      const link = roomLink(window.location.href.split('?')[0] + window.location.search.replace(/([?&])room=[^&]*&?/, '$1').replace(/[?&]$/, ''), code);
      const done = () => lobby?.message('Invite link copied. Send it to up to 3 friends.', 'ok');
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(link).then(done, () => lobby?.message(link, 'info'));
      else lobby?.message(link, 'info');
    },
  });
  return lobby;
}

function newMpClient(endpoint: MpEndpoint): MultiplayerClient {
  return new MultiplayerClient(endpoint, {
    onState: (st) => {
      const prev = mpState;
      mpState = st;
      const me = mpClient?.current;
      if (me?.host) {
        syncHostPartners();
        if (prev) {
          for (const p of st.players) if (!prev.players.some((q) => q.id === p.id)) flashStatus(`${p.name} joined`);
          for (const p of prev.players) if (!st.players.some((q) => q.id === p.id)) flashStatus(`${p.name} left`, 'searching');
        }
      }
      if (me) lobby?.showRoom(st, me.slot, me.host);
      refreshPanel();
    },
    onInput: (slot, inp) => game?.setRemoteInput(inp, slot),
    onSnapshot: (snap) => snapBuffer.push(snap, performance.now()),
    onClosed: (reason) => {
      const msg = reason === 'host_left' ? 'The host ended the session.' : 'Lost your spot in the room.';
      mpLeave(msg);
      lobby?.showHome();
      lobby?.message(msg, 'error');
    },
    onStatus: (s) => {
      mpStatus = s;
      if (s === 'reconnecting') setCoopStatus('Reconnecting…', 'searching');
      else if (s === 'online') refreshPanel();
    },
    onPing: (ms) => { mpPing = ms; lobby?.setPing(ms); refreshPanel(); },
  });
}

async function mpStart(name: string, inviteCode?: string) {
  const ui = ensureLobby();
  if (mpClient?.current) mpLeave();
  ui.setBusy(true, 'Connecting to the online server…');
  mpClient = newMpClient(await pickEndpoint(mpServerEndpoints()));
  try {
    await mpClient.connect();
  } catch (e) {
    mpClient = null;
    ui.setBusy(false);
    ui.message(e instanceof Error ? e.message : UNREACHABLE_MESSAGE, 'error');
    refreshPanel();
    return;
  }
  const res = await mpClient.autoJoin(name, inviteCode);
  ui.setBusy(false);
  if (!res.ok) {
    mpClient.leave();
    mpClient = null;
    ui.message(res.message, 'error');
    refreshPanel();
    return;
  }
  ui.message(`You're in room ${res.code} — playing now. Copy the invite link for friends.`, 'ok');
  if (mpClient.current?.host) startHosting();
  else startGuestView();
  refreshPanel();
}

function startHosting() {
  if (!game) bootGame();
  syncHostPartners();
  snapEncoder = new SnapshotEncoder();
  if (snapTimer) clearInterval(snapTimer);
  snapTimer = setInterval(() => {
    if (!game || !mpClient?.current?.host || !mpState || mpState.players.length < 2) return;
    mpClient.sendSnapshot(snapEncoder.encode(game.snapshotForKillcam()));
  }, 1000 / SNAPSHOT_HZ);
}

/** Host: engine partners mirror the room (disconnected players keep their stick during grace). */
function syncHostPartners() {
  if (!game || !mpState) return;
  const want = mpState.players.filter((p) => p.slot !== 0);
  for (const p of want) game.addPartner(p.slot, { name: p.name, color: p.color });
  for (const slot of game.partnerSlots()) if (!want.some((p) => p.slot === slot)) game.removePartner(slot);
}

/** Leave any room and go back to solo play. */
function mpLeave(message?: string) {
  const wasGuest = !!guestTeardown;
  if (snapTimer) { clearInterval(snapTimer); snapTimer = null; }
  mpClient?.leave();
  mpClient = null;
  mpState = null;
  mpPing = null;
  game?.clearPartners();
  if (wasGuest) {
    guestTeardown?.();
    guestTeardown = null;
    snapBuffer.clear();
    bootGame();
  }
  refreshPanel();
  if (message) flashStatus(message, 'searching', 4000);
}

// ─── Guest view: render host snapshots, send our controls ─────────────────
function startGuestView() {
  if (game) { game.destroy(); game = null; }
  overlay.classList.add('hidden');
  requireElement('hud').style.display = 'none';
  snapBuffer.clear();

  const inp: MpInput = { left: false, right: false, jump: false, dash: false, fire: false, aimX: 0, aimY: 0 };
  const send = () => mpClient?.sendInput(inp);
  const keyMap = (e: KeyboardEvent, down: boolean) => {
    if (lobby?.isOpen) return;
    const c = e.code;
    let hit = true;
    if (c === 'KeyA' || c === 'ArrowLeft') inp.left = down;
    else if (c === 'KeyD' || c === 'ArrowRight') inp.right = down;
    else if (c === 'KeyW' || c === 'ArrowUp' || c === 'Space') inp.jump = down;
    else if (c === 'ShiftLeft' || c === 'ShiftRight') inp.dash = down;
    else if (c === 'KeyJ') inp.fire = down;
    else hit = false;
    if (hit) { e.preventDefault(); send(); }
  };
  const kdown = (e: KeyboardEvent) => keyMap(e, true);
  const kup = (e: KeyboardEvent) => keyMap(e, false);
  const aimFrom = (clientX: number, clientY: number) => {
    const v = guestView;
    if (!v) return;
    const r = canvas.getBoundingClientRect();
    const sx = clientX - r.left, sy = clientY - r.top;
    inp.aimX = Math.min(1, Math.max(0.001, (sx - v.ox) / (v.camW * v.scale)));
    inp.aimY = Math.min(1, Math.max(0.001, (sy - v.oy) / (v.camH * v.scale)));
  };
  const pmove = (e: PointerEvent) => { if (e.pointerType === 'mouse') { aimFrom(e.clientX, e.clientY); send(); } };
  const pdown = (e: PointerEvent) => { if (e.pointerType === 'mouse' && e.button === 0) { aimFrom(e.clientX, e.clientY); inp.fire = true; send(); } };
  const pup = (e: PointerEvent) => { if (e.pointerType === 'mouse' && e.button === 0) { inp.fire = false; send(); } };
  const blur = () => { inp.left = inp.right = inp.jump = inp.dash = inp.fire = false; send(); };
  window.addEventListener('keydown', kdown);
  window.addEventListener('keyup', kup);
  window.addEventListener('blur', blur);
  canvas.addEventListener('pointermove', pmove);
  canvas.addEventListener('pointerdown', pdown);
  window.addEventListener('pointerup', pup);

  // Touch bar drives the same input on phones.
  const touchOn = isTouchDevice();
  requireElement('touch-bar').style.display = touchOn ? 'flex' : 'none';
  const touchUnbind: (() => void)[] = [];
  const hold = (id: string, set: (v: boolean) => void) => {
    const b = requireElement(id);
    const d = (e: PointerEvent) => { e.preventDefault(); e.stopImmediatePropagation(); set(true); send(); };
    const u = (e: PointerEvent) => { e.stopImmediatePropagation(); set(false); send(); };
    b.addEventListener('pointerdown', d, { capture: true });
    b.addEventListener('pointerup', u, { capture: true });
    b.addEventListener('pointercancel', u, { capture: true });
    touchUnbind.push(() => {
      b.removeEventListener('pointerdown', d, { capture: true });
      b.removeEventListener('pointerup', u, { capture: true });
      b.removeEventListener('pointercancel', u, { capture: true });
    });
  };
  hold('tb-left', (v) => { inp.left = v; });
  hold('tb-right', (v) => { inp.right = v; });
  hold('tb-jump', (v) => { inp.jump = v; });
  hold('tb-dash', (v) => { inp.dash = v; });
  hold('tb-fire', (v) => { inp.fire = v; if (v && !inp.aimX) { inp.aimX = 0.75; inp.aimY = 0.5; } });

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[main] Canvas 2D is not available');
  let lastW = 0, lastH = 0;
  let raf = 0;
  const loop = () => {
    raf = requestAnimationFrame(loop);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (cw !== lastW || ch !== lastH) {
      canvas.width = Math.floor(cw * dpr); canvas.height = Math.floor(ch * dpr);
      lastW = cw; lastH = ch;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const snap = snapBuffer.sample(performance.now());
    if (!snap || snap.mode !== 'playing') {
      ctx.fillStyle = '#0d0f18';
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = 'rgba(255,255,255,.35)';
      ctx.font = 'bold 16px Outfit,sans-serif';
      ctx.textAlign = 'center';
      const waiting = mpStatus === 'reconnecting' ? 'Reconnecting…'
        : !snap ? 'Connected. Waiting for the host…'
        : snap.mode === 'paused' ? 'Host paused the game'
        : snap.mode === 'dead' || snap.mode === 'won' ? 'Host finished that run — waiting for the next mission…'
        : 'Waiting for the host to start a mission…';
      ctx.fillText(waiting, cw / 2, ch / 2);
      ctx.font = '12px Outfit,sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,.2)';
      ctx.fillText('A/D move · W/Space jump · Shift dash · mouse aim + click (or J) to shoot', cw / 2, ch / 2 + 28);
      return;
    }
    renderSnapshot(ctx, snap, cw, ch);
  };
  raf = requestAnimationFrame(loop);

  guestTeardown = () => {
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', kdown);
    window.removeEventListener('keyup', kup);
    window.removeEventListener('blur', blur);
    canvas.removeEventListener('pointermove', pmove);
    canvas.removeEventListener('pointerdown', pdown);
    window.removeEventListener('pointerup', pup);
    for (const u of touchUnbind) u();
    guestView = null;
  };
}

/** Render a host snapshot for a guest (simplified art, all 4 sticks). */
function renderSnapshot(ctx: CanvasRenderingContext2D, snap: GameSnapshot, cw: number, ch: number) {
  const scale = Math.min(cw / snap.camW, ch / snap.camH);
  const ox = (cw - snap.camW * scale) / 2;
  const oy = (ch - snap.camH * scale) / 2;
  guestView = { ox, oy, scale, camW: snap.camW, camH: snap.camH };
  const wx = (x: number) => (x - snap.camX) * scale + ox;
  const wy = (y: number) => (y - snap.camY) * scale + oy;
  const ws = (v: number) => v * scale;

  ctx.fillStyle = '#0d0f18';
  ctx.fillRect(0, 0, cw, ch);
  const grad = ctx.createLinearGradient(0, oy, 0, oy + snap.camH * scale);
  grad.addColorStop(0, COLORS.skyTop); grad.addColorStop(1, COLORS.skyBot);
  ctx.fillStyle = grad;
  ctx.fillRect(ox, oy, snap.camW * scale, snap.camH * scale);

  for (const p of snap.platforms) {
    ctx.fillStyle = COLORS.platform;
    ctx.fillRect(wx(p.x), wy(p.y), ws(p.w), ws(p.h));
    ctx.fillStyle = COLORS.platformTop;
    ctx.fillRect(wx(p.x), wy(p.y), ws(p.w), ws(3));
  }

  for (const b of snap.bullets) {
    ctx.fillStyle = b.fromPlayer ? COLORS.bullet : COLORS.enemyBullet;
    ctx.beginPath();
    ctx.arc(wx(b.x), wy(b.y), Math.max(1.5, ws(3)), 0, Math.PI * 2);
    ctx.fill();
  }

  for (const e of snap.enemies) {
    if (!e.alive) continue;
    const ex = wx(e.x), ey = wy(e.y), ew = ws(e.w), eh = ws(e.h);
    ctx.fillStyle = '#c45c52';
    ctx.fillRect(ex, ey, ew, eh);
    if (e.hp < e.maxHp) {
      ctx.fillStyle = '#222';
      ctx.fillRect(ex, ey - ws(5), ew, ws(3));
      ctx.fillStyle = '#e05050';
      ctx.fillRect(ex, ey - ws(5), ew * Math.max(0, e.hp / e.maxHp), ws(3));
    }
  }

  const names = new Map((mpState?.players ?? []).map((p) => [p.slot, p.name]));
  const mySlot = mpClient?.current?.slot ?? -1;
  const drawStick = (px: number, py: number, facing: number, aim: number, color: string, label: string, me: boolean) => {
    const cx = wx(px + PLAYER_W / 2), cy = wy(py);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.5, scale * (me ? 2.2 : 1.6));
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx, cy + ws(12)); ctx.lineTo(cx, cy + ws(28)); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy + ws(7), ws(7), 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx, cy + ws(28)); ctx.lineTo(cx - ws(8) * facing, cy + ws(PLAYER_H)); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx, cy + ws(28)); ctx.lineTo(cx + ws(8) * facing, cy + ws(PLAYER_H)); ctx.stroke();
    // Gun arm follows aim.
    ctx.beginPath(); ctx.moveTo(cx, cy + ws(18)); ctx.lineTo(cx + Math.cos(aim) * ws(16), cy + ws(18) + Math.sin(aim) * ws(16)); ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = `bold ${Math.max(10, ws(10))}px Outfit,sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(me ? `▼ ${label}` : label, cx, cy - ws(4));
  };
  for (const p of snapshotPlayers(snap)) {
    if (!p.alive) continue;
    drawStick(p.x, p.y, p.facing, p.aim, p.color, names.get(p.slot) ?? `P${p.slot + 1}`, p.slot === mySlot);
  }

  ctx.fillStyle = 'rgba(0,0,0,.6)';
  ctx.fillRect(0, 0, 230, 66);
  ctx.fillStyle = '#eee';
  ctx.font = 'bold 13px Outfit,sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`Score: ${snap.score}`, 10, 20);
  ctx.fillText(`${snap.missionNo > 0 ? `Op ${snap.missionNo}: ` : ''}${snap.missionName}`, 10, 38);
  const mine = snapshotPlayers(snap).find((p) => p.slot === mySlot);
  if (mine) {
    ctx.fillStyle = mine.alive ? mine.color : '#888';
    ctx.fillText(mine.alive ? `HP ${Math.max(0, Math.ceil(mine.hp))}` : 'Down, reviving…', 10, 56);
  }
}

// ─── Play Online button + invite links ────────────────────────────────────
coopBtn.textContent = '🌐 Play Online';
coopBtn.addEventListener('click', () => {
  const ui = ensureLobby();
  if (mpClient?.current && mpState) ui.showRoom(mpState, mpClient.current.slot, mpClient.current.host);
  else ui.showHome();
  ui.open();
});

{
  const invited = roomFromSearch(window.location.search);
  if (invited) {
    // Opened from a share link: "Join Online" targets that room (no code typed).
    setTimeout(() => ensureLobby().open(invited), 0);
  }
}

// ─── Start ────────────────────────────────────────────────────────────────
bootGame();
// Touch buttons live for the page's lifetime: a guest returning to solo
// boots a fresh game, and re-wiring these would double every button press.
wireTouch();
