// Pixel Duel — canvas renderer + particle system.
// Pure data helpers (particles, camera) are exported for tests; all
// drawing takes an explicit CanvasRenderingContext. No image assets:
// the pixel-art look is drawn rect-by-rect with smoothing disabled.

import {
  WORLD_W,
  WORLD_H,
  CENTER_X,
  CENTER_Y,
  PLAYER_R,
  GEM_R,
  HAZARD_R,
  ROUND_TICKS,
  COUNTDOWN_TICKS,
  countdownSeconds,
} from "./engine.js";

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---------- colour helpers ----------

export function shade(hex, f) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  const ch = (v) => clamp(Math.round(v * f), 0, 255);
  const r = ch((n >> 16) & 255);
  const g = ch((n >> 8) & 255);
  const b = ch(n & 255);
  return `rgb(${r},${g},${b})`;
}
const lighten = (hex) => shade(hex, 1.45);
const darken = (hex) => shade(hex, 0.55);

// ---------- particles (pure data) ----------

export function createParticles() {
  return [];
}

export function burst(particles, x, y, color, count = 14, speed = 220, life = 26) {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + (i % 5) * 0.37;
    const s = speed * (0.35 + ((i * 37) % 10) / 14);
    particles.push({
      x,
      y,
      vx: Math.cos(a) * s,
      vy: Math.sin(a) * s,
      life,
      maxLife: life,
      color,
      size: 2 + ((i * 13) % 3),
    });
  }
  return particles;
}

// Ring burst (pickup pop) — outward square sparks.
export function ringBurst(particles, x, y, color, count = 16) {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    particles.push({
      x: x + Math.cos(a) * 8,
      y: y + Math.sin(a) * 8,
      vx: Math.cos(a) * 150,
      vy: Math.sin(a) * 150,
      life: 20,
      maxLife: 20,
      color,
      size: 3,
    });
  }
  return particles;
}

export function updateParticles(particles) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= 1;
    if (p.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    p.x += p.vx * (1 / 60);
    p.y += p.vy * (1 / 60);
    p.vx *= 0.92;
    p.vy *= 0.92;
  }
  return particles;
}

export function drawParticles(ctx, particles) {
  for (const p of particles) {
    const a = clamp(p.life / Math.max(1, p.maxLife), 0, 1);
    ctx.globalAlpha = a;
    ctx.fillStyle = p.color;
    const s = p.size;
    ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
  }
  ctx.globalAlpha = 1;
}

// ---------- camera (pure) ----------

export function fitScale(viewW, viewH) {
  return Math.min(viewW / WORLD_W, viewH / WORLD_H) || 1;
}

/** Desired camera centre: arena centre biased toward the local player. */
export function cameraTarget(state, localId) {
  const me = state && state.players ? state.players.find((p) => p.id === localId) : null;
  if (!me) return { x: CENTER_X, y: CENTER_Y };
  return {
    x: CENTER_X + (me.x - CENTER_X) * 0.16,
    y: CENTER_Y + (me.y - CENTER_Y) * 0.16,
  };
}

/** Ease a camera centre toward its target. factor ~ smoothing per frame. */
export function stepCamera(cam, target, factor = 0.08) {
  cam.x += (target.x - cam.x) * factor;
  cam.y += (target.y - cam.y) * factor;
  return cam;
}

// ---------- pixel sprite ----------

const SPRITE = [
  "....KKKK....",
  "...KMMMMK...",
  "..KMLLLLMK..",
  "..KMMMMMMK..",
  "..KMK..KMK..",
  "..KMMMMMMK..",
  ".KMMMMMMMMK.",
  ".KMKMMMMKMK.",
  ".KKMMMMMMKK.",
  "..KMMMMMMK..",
  "..KMK..KMK..",
  ".KMK....KMK.",
];

export function drawPlayerSprite(ctx, x, y, color, opts = {}) {
  const cell = opts.cell || 3;
  const flip = opts.flip ? -1 : 1;
  const bob = opts.bob || 0;
  const w = SPRITE[0].length * cell;
  const h = SPRITE.length * cell;
  const ox = x - w / 2;
  const oy = y - h / 2 + bob;
  const pal = {
    M: color,
    D: darken(color),
    L: lighten(color),
    K: "#101018",
  };
  ctx.save();
  if (flip < 0) {
    ctx.translate(x, 0);
    ctx.scale(-1, 1);
    ctx.translate(-x, 0);
  }
  for (let r = 0; r < SPRITE.length; r++) {
    const row = SPRITE[r];
    for (let c = 0; c < row.length; c++) {
      const ch = row[c];
      if (ch === ".") continue;
      ctx.fillStyle = pal[ch] || color;
      ctx.fillRect(ox + c * cell, oy + r * cell, cell + 0.5, cell + 0.5);
    }
  }
  ctx.restore();
}

// ---------- scene ----------

function hash01(str) {
  let h = 0;
  for (let i = 0; i < String(str).length; i++) h = (Math.imul(h, 31) + String(str).charCodeAt(i)) | 0;
  return ((h >>> 0) % 1000) / 1000;
}

export function drawScene(ctx, state, opts = {}) {
  const w = opts.width || ctx.canvas.width;
  const h = opts.height || ctx.canvas.height;
  const tick = state.tickGlobal || 0;
  const cam = opts.camera || { x: CENTER_X, y: CENTER_Y, scale: fitScale(w, h), shakeX: 0, shakeY: 0 };
  const scale = cam.scale || fitScale(w, h);

  ctx.save();
  // Whole-canvas backdrop.
  ctx.fillStyle = "#04060d";
  ctx.fillRect(0, 0, w, h);

  // World transform (camera + shake).
  ctx.translate(w / 2, h / 2);
  ctx.scale(scale, scale);
  ctx.translate(-cam.x + (cam.shakeX || 0) / scale, -cam.y + (cam.shakeY || 0) / scale);

  // Arena floor: pixel checker tiles.
  const tile = 40;
  for (let ty = 0; ty < WORLD_H / tile; ty++) {
    for (let tx = 0; tx < WORLD_W / tile; tx++) {
      ctx.fillStyle = (tx + ty) % 2 === 0 ? "#0b1020" : "#0d1326";
      ctx.fillRect(tx * tile, ty * tile, tile, tile);
    }
  }
  // Subtle grid dots at tile intersections.
  ctx.fillStyle = "rgba(56,225,255,0.10)";
  for (let ty = 0; ty <= WORLD_H / tile; ty++) {
    for (let tx = 0; tx <= WORLD_W / tile; tx++) {
      ctx.fillRect(tx * tile - 1.5, ty * tile - 1.5, 3, 3);
    }
  }

  // Arena border (neon double-rule with corner blocks).
  ctx.strokeStyle = "#38e1ff";
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, WORLD_W - 4, WORLD_H - 4);
  ctx.strokeStyle = "rgba(56,225,255,0.28)";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(9, 9, WORLD_W - 18, WORLD_H - 18);
  ctx.fillStyle = "#ff5da2";
  for (const [cx, cy] of [[0, 0], [WORLD_W, 0], [0, WORLD_H], [WORLD_W, WORLD_H]]) {
    ctx.fillRect(cx - 7, cy - 7, 14, 14);
  }

  // Centre emblem.
  ctx.strokeStyle = "rgba(56,225,255,0.16)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(CENTER_X, CENTER_Y, 46, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(CENTER_X - 46, CENTER_Y);
  ctx.lineTo(CENTER_X + 46, CENTER_Y);
  ctx.moveTo(CENTER_X, CENTER_Y - 46);
  ctx.lineTo(CENTER_X, CENTER_Y + 46);
  ctx.stroke();

  // Shrinking ring: magenta danger circle, pixel-dashed.
  const ringR = state.ringR || 640;
  const late = state.tick > ROUND_TICKS - 600;
  ctx.strokeStyle = late && Math.floor(tick / 18) % 2 === 0 ? "#ff3355" : "rgba(255,61,162,0.85)";
  ctx.lineWidth = 3;
  const dashSeg = 26;
  const dashLen = 0.085;
  for (let i = 0; i < dashSeg; i++) {
    const a0 = (i / dashSeg) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(CENTER_X, CENTER_Y, ringR, a0, a0 + dashLen);
    ctx.stroke();
  }
  // Faint red wash over the whole arena, then a soft centre glow so the
  // playable interior reads brighter than the danger zone.
  const glow = ctx.createRadialGradient(CENTER_X, CENTER_Y, 0, CENTER_X, CENTER_Y, Math.max(80, ringR));
  glow.addColorStop(0, "rgba(56,225,255,0.05)");
  glow.addColorStop(1, "rgba(56,225,255,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);

  // Gems.
  for (const g of state.gems || []) {
    const bob = Math.sin((tick + hash01(g.id) * 40) * 0.08) * 3;
    const r = (g.golden ? GEM_R + 3 : GEM_R) * (1 + Math.sin(tick * 0.09 + hash01(g.id) * 9) * 0.08);
    const col = g.golden ? "#ffd166" : "#38e1ff";
    ctx.save();
    ctx.translate(g.x, g.y + bob * 0.4);
    // glow
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    // pixel diamond: stacked rects
    ctx.fillStyle = col;
    ctx.fillRect(-r * 0.5, -r, r, r * 0.5);
    ctx.fillRect(-r, -r * 0.5, r * 2, r);
    ctx.fillRect(-r * 0.5, r * 0.5, r, r * 0.5);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(-r * 0.45, -r * 0.45, r * 0.4, r * 0.4);
    if (g.golden) {
      ctx.fillStyle = "#fff3c4";
      const sq = Math.floor(tick / 14 + hash01(g.id) * 10) % 4;
      if (sq < 2) ctx.fillRect(r * 0.7, -r * 1.2, 4, 4);
    }
    ctx.restore();
  }

  // Hazard spike orbs.
  for (const hz of state.hazards || []) {
    ctx.save();
    ctx.translate(hz.x, hz.y);
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = "#ff3355";
    ctx.beginPath();
    ctx.arc(0, 0, HAZARD_R * 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.rotate(hz.angle || 0);
    ctx.fillStyle = "#2a0f1c";
    for (let i = 0; i < 8; i++) {
      ctx.save();
      ctx.rotate((i / 8) * Math.PI * 2);
      ctx.beginPath();
      ctx.moveTo(-4, -HAZARD_R);
      ctx.lineTo(4, -HAZARD_R);
      ctx.lineTo(0, -HAZARD_R - 9);
      ctx.closePath();
      ctx.fillStyle = "#ff5da2";
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.arc(0, 0, HAZARD_R, 0, Math.PI * 2);
    ctx.fillStyle = "#3d1226";
    ctx.fill();
    ctx.strokeStyle = "#ff3355";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#ff8098";
    ctx.beginPath();
    ctx.arc(0, 0, 5 + Math.sin(tick * 0.14) * 1.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Dash trails (maintained by the UI layer).
  if (opts.trails) {
    for (const p of state.players || []) {
      const pts = opts.trails[p.id] || [];
      for (const t of pts) {
        ctx.globalAlpha = clamp(t.life / 14, 0, 0.55);
        ctx.fillStyle = p.color;
        ctx.fillRect(t.x - PLAYER_R * 0.8, t.y - PLAYER_R * 0.8, PLAYER_R * 1.6, PLAYER_R * 1.6);
      }
    }
    ctx.globalAlpha = 1;
  }

  // Players.
  for (const p of state.players || []) {
    const speed = Math.hypot(p.vx || 0, p.vy || 0);
    const moving = speed > 40;
    const bob = moving ? Math.floor(tick / 6) % 2 === 0 ? -1.5 : 1.5 : 0;
    const blink = p.invulnTicks > 0 && p.dashTicks <= 0 && Math.floor(tick / 4) % 2 === 0;

    // Shadow.
    ctx.fillStyle = "rgba(0,0,0,0.4)";
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + PLAYER_R * 0.95, PLAYER_R * 0.95, 6, 0, 0, Math.PI * 2);
    ctx.fill();

    // Dash-ready glow ring under local player.
    if (opts.localId && p.id === opts.localId && p.dashCd === 0) {
      ctx.strokeStyle = "rgba(125,255,106,0.8)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, PLAYER_R + 6 + Math.sin(tick * 0.15) * 1.5, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.globalAlpha = blink ? 0.45 : 1;
    drawPlayerSprite(ctx, p.x, p.y, p.color, {
      flip: (p.faceX ?? 1) < 0,
      bob,
    });
    ctx.globalAlpha = 1;

    // Invulnerability shield.
    if (p.invulnTicks > 0) {
      ctx.strokeStyle = "rgba(56,225,255,0.75)";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, PLAYER_R + 5, tick * 0.08, tick * 0.08 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Stun stars.
    if (p.stunTicks > 0) {
      ctx.fillStyle = "#ffd166";
      for (let i = 0; i < 3; i++) {
        const a = tick * 0.18 + (i / 3) * Math.PI * 2;
        ctx.fillRect(p.x + Math.cos(a) * 16 - 2, p.y - 26 + Math.sin(a) * 4 - 2, 4, 4);
      }
    }

    // Name + score plate.
    const label = `${p.name}`;
    ctx.font = "bold 12px ui-monospace, Menlo, Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillStyle = p.id === opts.localId ? "#ffffff" : "rgba(232,236,241,0.85)";
    ctx.fillText(label, p.x, p.y - PLAYER_R - 22);
    ctx.font = "bold 11px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillStyle = p.color;
    ctx.fillText(String(p.score), p.x, p.y - PLAYER_R - 9);

    // Round-win pips.
    if (p.wins > 0) {
      for (let i = 0; i < Math.min(2, p.wins); i++) {
        ctx.fillStyle = "#ffd166";
        ctx.fillRect(p.x - 8 + i * 10, p.y - PLAYER_R - 34, 7, 7);
      }
    }

    // Dash cooldown arc (local player only, readable at a glance).
    if (opts.localId && p.id === opts.localId && p.dashCd > 0) {
      const total = 108;
      const frac = 1 - p.dashCd / total;
      ctx.strokeStyle = "rgba(255,255,255,0.25)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(p.x, p.y, PLAYER_R + 8, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "#7dff6a";
      ctx.beginPath();
      ctx.arc(p.x, p.y, PLAYER_R + 8, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
      ctx.stroke();
    }
  }

  if (opts.particles) drawParticles(ctx, opts.particles);
  ctx.restore();

  // Countdown big number (screen space).
  if (state.phase === "countdown") {
    const sec = countdownSeconds(state);
    const prog = (state.phaseTick % 60) / 60;
    ctx.save();
    ctx.textAlign = "center";
    ctx.font = "900 92px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.fillText(String(sec), w / 2 + 4, h / 2 + 34);
    ctx.fillStyle = sec <= 1 ? "#ff5da2" : "#38e1ff";
    const pop = 1 + (1 - prog) * 0.12;
    ctx.translate(w / 2, h / 2);
    ctx.scale(pop, pop);
    ctx.fillText(String(sec), 0, 34);
    ctx.restore();
  }

  // Hit flash vignette.
  if (opts.hitFlash && opts.hitFlash > 0.01) {
    ctx.fillStyle = `rgba(255,40,80,${clamp(opts.hitFlash, 0, 0.5)})`;
    ctx.fillRect(0, 0, w, h);
  }

  // Low-time pulse.
  if (state.phase === "playing" && state.tick > ROUND_TICKS - 600 && Math.floor(tick / 30) % 2 === 0) {
    ctx.fillStyle = "rgba(255,51,85,0.06)";
    ctx.fillRect(0, 0, w, h);
  }
}

export { COUNTDOWN_TICKS, WORLD_W, WORLD_H };
