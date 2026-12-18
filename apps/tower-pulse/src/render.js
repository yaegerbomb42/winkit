// Canvas renderer: neon glow TD board. Works in CSS pixels; main.js applies
// the devicePixelRatio transform. Pure helpers exported for tests.
import { TOWER_TYPES, getStats } from "./towers.js";

export function computeView(cssW, cssH, cols, rows) {
  const tile = Math.floor(Math.min(cssW / cols, cssH / rows));
  const w = tile * cols, h = tile * rows;
  return { tile: Math.max(8, tile), w, h, offsetX: Math.floor((cssW - w) / 2), offsetY: Math.floor((cssH - h) / 2), cols, rows, cssW, cssH };
}

export function pixelToTile(view, px, py) {
  const x = Math.floor((px - view.offsetX) / view.tile);
  const y = Math.floor((py - view.offsetY) / view.tile);
  if (x < 0 || y < 0 || x >= view.cols || y >= view.rows) return null;
  return { x, y };
}

function center(view, tx, ty) {
  return { x: view.offsetX + (tx + 0.5) * view.tile, y: view.offsetY + (ty + 0.5) * view.tile };
}

export function drawGame(ctx, state, view, ui = {}) {
  const { grid, path } = state;
  const t = view.tile;
  ctx.clearRect(0, 0, view.cssW, view.cssH);

  // Background
  const bg = ctx.createLinearGradient(0, 0, 0, view.h);
  bg.addColorStop(0, "#0a0f1e");
  bg.addColorStop(1, "#070a14");
  ctx.fillStyle = bg;
  ctx.fillRect(view.offsetX, view.offsetY, view.w, view.h);

  // Tiles
  for (let y = 0; y < grid.rows; y++) {
    for (let x = 0; x < grid.cols; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? "rgba(120,160,255,0.045)" : "rgba(120,160,255,0.015)";
      ctx.fillRect(view.offsetX + x * t, view.offsetY + y * t, t, t);
    }
  }
  ctx.strokeStyle = "rgba(140,180,255,0.10)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= grid.cols; x++) { ctx.moveTo(view.offsetX + x * t + 0.5, view.offsetY); ctx.lineTo(view.offsetX + x * t + 0.5, view.offsetY + view.h); }
  for (let y = 0; y <= grid.rows; y++) { ctx.moveTo(view.offsetX, view.offsetY + y * t + 0.5); ctx.lineTo(view.offsetX + view.w, view.offsetY + y * t + 0.5); }
  ctx.stroke();

  // Blocked rocks
  for (const k of grid.blocked) {
    const [x, y] = k.split(",").map(Number);
    const px = view.offsetX + x * t, py = view.offsetY + y * t;
    ctx.fillStyle = "#1a2236";
    ctx.strokeStyle = "rgba(150,180,255,0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px + t * 0.18, py + t * 0.72);
    ctx.lineTo(px + t * 0.38, py + t * 0.22);
    ctx.lineTo(px + t * 0.66, py + t * 0.16);
    ctx.lineTo(px + t * 0.84, py + t * 0.58);
    ctx.lineTo(px + t * 0.70, py + t * 0.84);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
  }

  // Path glow line
  if (path && path.length > 1) {
    ctx.save();
    ctx.strokeStyle = "rgba(55,224,139,0.16)";
    ctx.lineWidth = t * 0.52;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    tracePath(ctx, view, path); ctx.stroke();
    ctx.strokeStyle = "rgba(55,224,139,0.55)";
    ctx.lineWidth = Math.max(2, t * 0.10);
    tracePath(ctx, view, path); ctx.stroke();
    ctx.restore();
  }

  drawPortals(ctx, state, view);

  // Placement / selection range preview
  const placingStats = ui.placing ? TOWER_TYPES[ui.placing].levels[0] : null;
  if (ui.hover && placingStats) {
    const c = center(view, ui.hover.x, ui.hover.y);
    drawRange(ctx, c.x, c.y, placingStats.range * t, ui.placementValid);
    drawTowerGhost(ctx, view, ui.placing, ui.hover.x, ui.hover.y, ui.placementValid);
  } else if (ui.hover) {
    const px = view.offsetX + ui.hover.x * t, py = view.offsetY + ui.hover.y * t;
    ctx.strokeStyle = "rgba(255,255,255,0.5)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(px + 1.5, py + 1.5, t - 3, t - 3);
  }
  const selected = ui.selectedTowerId != null ? state.towers.find((tw) => tw.id === ui.selectedTowerId) : null;
  if (selected) {
    const c = center(view, selected.x, selected.y);
    drawRange(ctx, c.x, c.y, getStats(selected).range * t, true);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2;
    ctx.strokeRect(view.offsetX + selected.x * t + 1, view.offsetY + selected.y * t + 1, t - 2, t - 2);
  }

  for (const tower of state.towers) drawTower(ctx, state, view, tower, tower.id === ui.selectedTowerId);
  for (const e of state.enemies) drawEnemy(ctx, state, view, e);
  drawProjectiles(ctx, view, state.projectiles);
  drawFx(ctx, state, view);
}

function tracePath(ctx, view, path) {
  ctx.beginPath();
  path.forEach((p, i) => {
    const c = center(view, p.x, p.y);
    if (i === 0) ctx.moveTo(c.x, c.y); else ctx.lineTo(c.x, c.y);
  });
}

function drawRange(ctx, x, y, r, valid) {
  ctx.save();
  ctx.fillStyle = valid ? "rgba(90,220,255,0.08)" : "rgba(255,70,90,0.10)";
  ctx.strokeStyle = valid ? "rgba(90,220,255,0.55)" : "rgba(255,70,90,0.7)";
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.restore();
}

function drawPortals(ctx, state, view) {
  const { grid } = state;
  const pulse = 0.5 + 0.5 * Math.sin(state.time * 3);
  const entry = center(view, grid.entry.x, grid.entry.y);
  const exit = center(view, grid.exit.x, grid.exit.y);
  const r = view.tile * 0.34;
  ctx.save();
  ctx.shadowBlur = 14;
  ctx.shadowColor = "#37e08b";
  ctx.strokeStyle = "#37e08b";
  ctx.lineWidth = 2.5;
  ctx.beginPath(); ctx.arc(entry.x, entry.y, r * (0.9 + pulse * 0.12), 0, Math.PI * 2); ctx.stroke();
  ctx.shadowColor = "#ff3df0";
  ctx.strokeStyle = "#ff3df0";
  ctx.beginPath(); ctx.arc(exit.x, exit.y, r * (0.9 + pulse * 0.12), 0, Math.PI * 2); ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.fillStyle = "rgba(55,224,139,0.25)";
  ctx.beginPath(); ctx.arc(entry.x, entry.y, r * 0.45, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "rgba(255,61,240,0.25)";
  ctx.beginPath(); ctx.arc(exit.x, exit.y, r * 0.45, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawTowerGhost(ctx, view, type, tx, ty, valid) {
  const c = center(view, tx, ty);
  const color = TOWER_TYPES[type].color;
  ctx.save();
  ctx.globalAlpha = 0.75;
  ctx.strokeStyle = valid ? color : "#ff465a";
  ctx.lineWidth = 2;
  ctx.strokeRect(view.offsetX + tx * view.tile + 3, view.offsetY + ty * view.tile + 3, view.tile - 6, view.tile - 6);
  ctx.fillStyle = valid ? color : "#ff465a";
  ctx.beginPath(); ctx.arc(c.x, c.y, view.tile * 0.16, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawTower(ctx, state, view, tower, isSelected) {
  const c = center(view, tower.x, tower.y);
  const t = view.tile;
  const def = TOWER_TYPES[tower.type];
  const s = getStats(tower);
  ctx.save();
  ctx.shadowBlur = isSelected ? 18 : 10;
  ctx.shadowColor = def.color;
  // Base
  ctx.fillStyle = "#101827";
  ctx.strokeStyle = def.color;
  ctx.lineWidth = 2;
  const pad = t * 0.14;
  roundRect(ctx, c.x - t / 2 + pad, c.y - t / 2 + pad, t - pad * 2, t - pad * 2, t * 0.16);
  ctx.fill(); ctx.stroke();
  ctx.shadowBlur = 0;
  // Barrel / emitter rotated toward target
  ctx.translate(c.x, c.y);
  ctx.rotate(tower.angle || 0);
  ctx.fillStyle = def.color;
  if (tower.type === "nova") {
    ctx.fillRect(0, -t * 0.09, t * 0.34, t * 0.18);
  } else if (tower.type === "pulse") {
    ctx.fillRect(0, -t * 0.05, t * 0.36, t * 0.10);
  } else if (tower.type === "arc") {
    ctx.fillRect(0, -t * 0.035, t * 0.22, t * 0.07);
  } else {
    ctx.fillRect(0, -t * 0.04, t * 0.26, t * 0.08);
  }
  ctx.rotate(-(tower.angle || 0));
  // Core shape per type
  ctx.beginPath();
  if (tower.type === "arc") {
    ctx.moveTo(0, -t * 0.18); ctx.lineTo(t * 0.18, 0); ctx.lineTo(0, t * 0.18); ctx.lineTo(-t * 0.18, 0); ctx.closePath();
  } else if (tower.type === "frost") {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const x1 = Math.cos(a) * t * 0.08, y1 = Math.sin(a) * t * 0.08;
      const x2 = Math.cos(a) * t * 0.19, y2 = Math.sin(a) * t * 0.19;
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
    }
    ctx.lineWidth = 2.5; ctx.strokeStyle = def.color; ctx.stroke();
    ctx.beginPath();
  } else if (tower.type === "nova") {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      const x = Math.cos(a) * t * 0.17, y = Math.sin(a) * t * 0.17;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  } else {
    ctx.arc(0, 0, t * 0.16, 0, Math.PI * 2);
  }
  if (tower.type !== "frost") { ctx.fillStyle = def.color; ctx.fill(); }
  ctx.restore();
  // Level pips
  ctx.fillStyle = "#fff";
  for (let i = 0; i < tower.level; i++) {
    ctx.beginPath();
    ctx.arc(c.x - t * 0.14 + i * t * 0.14, c.y + t * 0.34, Math.max(1.6, t * 0.045), 0, Math.PI * 2);
    ctx.fill();
  }
  void s;
}

function drawEnemy(ctx, state, view, e) {
  const px = view.offsetX + (e.x + 0.5) * view.tile;
  const py = view.offsetY + (e.y + 0.5) * view.tile;
  const r = Math.max(3, e.radius * view.tile);
  const slowed = state.time < e.slowExpiresAt;
  ctx.save();
  ctx.shadowBlur = e.flash > 0.3 ? 16 : 8;
  ctx.shadowColor = e.color;
  ctx.fillStyle = e.flash > 0.3 ? "#ffffff" : e.color;
  ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
  ctx.shadowBlur = 0;
  // inner core
  ctx.fillStyle = "rgba(5,8,16,0.55)";
  ctx.beginPath(); ctx.arc(px, py, r * 0.45, 0, Math.PI * 2); ctx.fill();
  if (e.type === "boss") {
    ctx.strokeStyle = "#ff3df0"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(px, py, r * 1.3, 0, Math.PI * 2); ctx.stroke();
  }
  if (e.type === "tank") {
    ctx.strokeStyle = "rgba(255,255,255,0.75)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(px, py, r * 0.8, Math.PI * 0.9, Math.PI * 1.7); ctx.stroke();
  }
  if (e.shield > 0) {
    ctx.strokeStyle = "rgba(92,200,255,0.9)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(px, py, r + 3, 0, Math.PI * 2); ctx.stroke();
  }
  if (slowed) {
    ctx.strokeStyle = "rgba(92,200,255,0.85)"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(px, py, r + 1.5, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
  // HP bar
  if (e.hp < e.maxHp || e.shield > 0) {
    const bw = Math.max(14, r * 2.2), bh = 4;
    const bx = px - bw / 2, by = py - r - 9;
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(bx, by, bw, bh);
    const total = e.maxHp + (e.maxShield || 0);
    const cur = e.hp + Math.max(0, e.shield);
    const frac = total > 0 ? Math.max(0, Math.min(1, cur / total)) : 0;
    ctx.fillStyle = frac > 0.35 ? "#37e08b" : "#ff465a";
    ctx.fillRect(bx, by, bw * frac, bh);
  }
}

function drawProjectiles(ctx, view, projectiles) {
  for (const p of projectiles) {
    const px = view.offsetX + (p.x + 0.5) * view.tile;
    const py = view.offsetY + (p.y + 0.5) * view.tile;
    const color = TOWER_TYPES[p.towerType] ? TOWER_TYPES[p.towerType].color : "#fff";
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2;
    if (p.trail && p.trail.length > 1) {
      ctx.beginPath();
      p.trail.forEach((tp, i) => {
        const x = view.offsetX + (tp.x + 0.5) * view.tile;
        const y = view.offsetY + (tp.y + 0.5) * view.tile;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.lineTo(px, py);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 10; ctx.shadowColor = color;
    ctx.fillStyle = color;
    const r = p.towerType === "nova" ? 5 : 3.5;
    ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
}

function drawFx(ctx, state, view) {
  const fx = state.fx;
  ctx.save();
  for (const b of fx.beams) {
    const a = Math.max(0, b.ttl / b.maxTtl);
    ctx.globalAlpha = a;
    ctx.strokeStyle = "#d9b8ff";
    ctx.shadowBlur = 10; ctx.shadowColor = "#b78cff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(view.offsetX + (b.x1 + 0.5) * view.tile, view.offsetY + (b.y1 + 0.5) * view.tile);
    ctx.lineTo(view.offsetX + (b.x2 + 0.5) * view.tile, view.offsetY + (b.y2 + 0.5) * view.tile);
    ctx.stroke();
  }
  ctx.globalAlpha = 1; ctx.shadowBlur = 0;
  for (const boom of fx.booms) {
    const frac = 1 - boom.ttl / boom.maxTtl;
    const a = Math.max(0, 1 - frac);
    ctx.globalAlpha = a * 0.8;
    ctx.strokeStyle = boom.color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(view.offsetX + (boom.x + 0.5) * view.tile, view.offsetY + (boom.y + 0.5) * view.tile, Math.max(2, boom.r * view.tile * frac), 0, Math.PI * 2);
    ctx.stroke();
  }
  for (const sp of fx.sparks) {
    ctx.globalAlpha = Math.max(0, Math.min(1, sp.ttl * 4));
    ctx.fillStyle = sp.color;
    ctx.fillRect(view.offsetX + (sp.x + 0.5) * view.tile - 1.5, view.offsetY + (sp.y + 0.5) * view.tile - 1.5, 3, 3);
  }
  ctx.globalAlpha = 1;
  ctx.font = `600 ${Math.max(11, view.tile * 0.36)}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  for (const tx of fx.texts) {
    const frac = 1 - tx.ttl / tx.maxTtl;
    ctx.globalAlpha = Math.max(0, 1 - frac);
    ctx.fillStyle = tx.color;
    ctx.fillText(tx.text, view.offsetX + (tx.x + 0.5) * view.tile, view.offsetY + (tx.y + 0.5) * view.tile - frac * view.tile * 0.7);
  }
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
