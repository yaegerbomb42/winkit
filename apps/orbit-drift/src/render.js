// Canvas rendering (pure-ish: draws a supplied scene state, no game rules).
import { createRng } from './rng.js';

export function createStarfield(seed, width = 2600, height = 1700, count = 420) {
  const rng = createRng(seed ^ 0x57a2);
  const stars = [];
  for (let i = 0; i < count; i++) {
    const layer = rng.int(1, 3);
    stars.push({
      x: rng.range(0, width),
      y: rng.range(0, height),
      r: layer === 1 ? rng.range(0.6, 1.2) : layer === 2 ? rng.range(1, 1.9) : rng.range(1.4, 2.6),
      layer,
      tw: rng.range(0, Math.PI * 2),
      bright: rng.range(0.35, 1),
    });
  }
  return stars;
}

export function clampCamera(cx, cy, viewW, viewH, world) {
  const maxX = Math.max(0, world.width - viewW);
  const maxY = Math.max(0, world.height - viewH);
  return {
    x: Math.min(Math.max(cx, 0), maxX),
    y: Math.min(Math.max(cy, 0), maxY),
  };
}

export function cameraFor(ship, viewW, viewH, world) {
  return clampCamera(ship.x - viewW / 2, ship.y - viewH / 2, viewW, viewH, world);
}

function drawShipShape(ctx, x, y, angle, color, alpha, thrusting, boosting, time) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = alpha;
  if (thrusting) {
    const flicker = 0.85 + Math.sin(time * 40) * 0.15;
    const len = (boosting ? 26 : 17) * flicker;
    const grad = ctx.createLinearGradient(-10, 0, -10 - len, 0);
    grad.addColorStop(0, boosting ? 'rgba(125,211,252,0.95)' : 'rgba(251,191,36,0.95)');
    grad.addColorStop(1, 'rgba(249,115,22,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(-10, -5);
    ctx.lineTo(-10 - len, 0);
    ctx.lineTo(-10, 5);
    ctx.closePath();
    ctx.fill();
  }
  ctx.beginPath();
  ctx.moveTo(16, 0);
  ctx.lineTo(-10, -10);
  ctx.lineTo(-5, 0);
  ctx.lineTo(-10, 10);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(3, 0, 3.4, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fill();
  ctx.restore();
  ctx.globalAlpha = 1;
}

function drawLabel(ctx, x, y, text, color) {
  ctx.save();
  ctx.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(2,6,16,0.72)';
  const w = ctx.measureText(text).width + 12;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - 26, w, 17, 8);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillText(text, x, y - 13);
  ctx.restore();
}

function drawPlanet(ctx, body, time) {
  const { x, y } = body;
  if (body.kind === 'blackhole') {
    // Accretion glow disc + event horizon.
    ctx.save();
    ctx.globalAlpha = 0.5;
    const glow = ctx.createRadialGradient(x, y, 4, x, y, body.radius * 3.2);
    glow.addColorStop(0, 'rgba(216,180,254,0.55)');
    glow.addColorStop(0.45, 'rgba(147,51,234,0.25)');
    glow.addColorStop(1, 'rgba(147,51,234,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, body.radius * 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(time * 0.7);
    ctx.scale(1, 0.36);
    const ring = ctx.createRadialGradient(0, 0, body.radius * 0.7, 0, 0, body.radius * 2.3);
    ring.addColorStop(0, 'rgba(240,171,252,0)');
    ring.addColorStop(0.55, 'rgba(240,171,252,0.75)');
    ring.addColorStop(0.8, 'rgba(251,191,36,0.5)');
    ring.addColorStop(1, 'rgba(251,191,36,0)');
    ctx.fillStyle = ring;
    ctx.beginPath();
    ctx.arc(0, 0, body.radius * 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(x, y, body.radius, 0, Math.PI * 2);
    ctx.fillStyle = '#05030a';
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#e9d5ff';
    ctx.stroke();
    return;
  }

  const color = body.color || '#7dd3fc';
  ctx.save();
  ctx.globalAlpha = 0.35;
  const glow = ctx.createRadialGradient(x, y, body.radius * 0.6, x, y, body.radius * 2.1);
  glow.addColorStop(0, color);
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(x, y, body.radius * 2.1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  const grad = ctx.createRadialGradient(x - body.radius * 0.35, y - body.radius * 0.35, body.radius * 0.15, x, y, body.radius * 1.05);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.25, color);
  grad.addColorStop(1, shade(color, -55));
  ctx.beginPath();
  ctx.arc(x, y, body.radius, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.stroke();

  // Surface detail arcs, seeded by body.seed so planets look distinct.
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, body.radius, 0, Math.PI * 2);
  ctx.clip();
  ctx.globalAlpha = 0.16;
  ctx.strokeStyle = '#0b1020';
  ctx.lineWidth = Math.max(2, body.radius * 0.09);
  const s = (body.seed || 1) % 1000;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(x + Math.sin(s + i * 2.4) * body.radius * 0.55, y + Math.cos(s * 1.3 + i * 1.9) * body.radius * 0.55, body.radius * (0.28 + i * 0.12), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function shade(hex, amt) {
  try {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.max(0, Math.min(255, (n >> 16) + amt));
    const g = Math.max(0, Math.min(255, ((n >> 8) & 255) + amt));
    const b = Math.max(0, Math.min(255, (n & 255) + amt));
    return `rgb(${r},${g},${b})`;
  } catch {
    return hex;
  }
}

function drawGate(ctx, gate, isNext, done, time) {
  const pulse = isNext ? 1 + Math.sin(time * 4.2) * 0.08 : 1;
  const r = gate.radius * pulse;
  ctx.save();
  ctx.translate(gate.x, gate.y);
  if (done) {
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 7]);
  } else if (isNext) {
    const glow = ctx.createRadialGradient(0, 0, r * 0.3, 0, 0, r * 1.7);
    glow.addColorStop(0, gate.isFinish ? 'rgba(251,191,36,0.4)' : 'rgba(52,211,153,0.4)');
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = gate.isFinish ? '#fbbf24' : '#34d399';
    ctx.lineWidth = 4;
    ctx.setLineDash([]);
  } else {
    ctx.strokeStyle = 'rgba(148,197,255,0.65)';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([7, 6]);
    ctx.lineDashOffset = -time * 14;
  }
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = done ? '#64748b' : isNext ? (gate.isFinish ? '#fbbf24' : '#34d399') : '#93c5fd';
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(gate.isFinish ? '★' : String(gate.index + 1), 0, 1);
  ctx.restore();
}

function drawFuelCell(ctx, cell, time) {
  const bob = Math.sin(time * 2.4 + cell.x * 0.01) * 3;
  ctx.save();
  ctx.translate(cell.x, cell.y + bob);
  ctx.rotate(time * 1.4);
  const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, 34);
  glow.addColorStop(0, 'rgba(250,204,21,0.5)');
  glow.addColorStop(1, 'rgba(250,204,21,0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, 34, 0, Math.PI * 2);
  ctx.fill();
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = '#facc15';
  ctx.fillRect(-8, -8, 16, 16);
  ctx.strokeStyle = '#fef9c3';
  ctx.lineWidth = 2;
  ctx.strokeRect(-8, -8, 16, 16);
  ctx.restore();
}

function drawDebris(ctx, rock, time) {
  ctx.save();
  ctx.translate(rock.x, rock.y);
  ctx.rotate(rock.rot + time * rock.vr);
  ctx.beginPath();
  const n = 7;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = rock.radius * (0.78 + ((rock.seed >> i) & 3) * 0.11);
    const px = Math.cos(a) * rr;
    const py = Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = '#8b93a7';
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = '#e2e8f0';
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw the whole scene.
 * state: {viewW,viewH,world,cam:{x,y},planets,gates,nextGate,ship,ghostPose,
 *         remotes:[{x,y,angle,name,color,finished,crashed}],particles,
 *         trajectory:[{x,y}], fuelCells, debris, time, thrusting, boosting,
 *         starfield, startMark:{x,y}|null, showTrajectory}
 */
export function drawScene(ctx, state) {
  const { viewW, viewH, world, cam } = state;
  const time = state.time || 0;

  const bg = ctx.createLinearGradient(0, 0, 0, viewH);
  bg.addColorStop(0, '#050914');
  bg.addColorStop(0.55, '#0a1024');
  bg.addColorStop(1, '#0d0a1e');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, viewW, viewH);

  // Starfield with parallax (wrapped tiling over the world extent).
  if (state.starfield) {
    for (const star of state.starfield) {
      const factor = star.layer === 1 ? 0.25 : star.layer === 2 ? 0.5 : 0.78;
      let sx = (star.x - cam.x * factor) % (world.width + 40);
      let sy = (star.y - cam.y * factor) % (world.height + 40);
      if (sx < -20) sx += world.width + 40;
      if (sy < -20) sy += world.height + 40;
      const tw = 0.75 + Math.sin(time * 1.6 + star.tw) * 0.25;
      ctx.globalAlpha = star.bright * tw * (star.layer === 1 ? 0.55 : 1);
      ctx.fillStyle = '#dbeafe';
      ctx.beginPath();
      ctx.arc(sx - 20, sy - 20, star.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  ctx.save();
  ctx.translate(-Math.round(cam.x), -Math.round(cam.y));

  for (const gate of state.gates || []) {
    drawGate(ctx, gate, gate.index === state.nextGate && !state.finished, gate.index < (state.nextGate || 0), time);
  }
  for (const cell of state.fuelCells || []) drawFuelCell(ctx, cell, time);
  for (const rock of state.debris || []) drawDebris(ctx, rock, time);

  if (state.startMark) {
    ctx.save();
    ctx.strokeStyle = 'rgba(226,232,240,0.55)';
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 6]);
    ctx.beginPath();
    ctx.arc(state.startMark.x, state.startMark.y, 30, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  for (const body of state.planets || []) drawPlanet(ctx, body, time);

  if (state.showTrajectory && state.trajectory && state.trajectory.length > 1) {
    ctx.save();
    ctx.strokeStyle = 'rgba(125,211,252,0.75)';
    ctx.lineWidth = 2;
    ctx.setLineDash([3, 7]);
    ctx.lineDashOffset = -time * 26;
    ctx.beginPath();
    state.trajectory.forEach((p, i) => {
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();
    ctx.restore();
  }

  // Particles (below ships).
  for (const p of state.particles || []) {
    const lifeRatio = Math.max(0, p.life / p.maxLife);
    ctx.globalAlpha = lifeRatio;
    ctx.fillStyle = p.color || '#fbbf24';
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * (0.4 + lifeRatio * 0.6), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  if (state.ghostPose) {
    drawShipShape(ctx, state.ghostPose.x, state.ghostPose.y, state.ghostPose.angle, '#67e8f9', 0.38, false, false, time);
  }

  for (const remote of state.remotes || []) {
    ctx.save();
    if (remote.crashed) ctx.globalAlpha = 0.35;
    drawShipShape(ctx, remote.x, remote.y, remote.angle, remote.color || '#f9a8d4', remote.crashed ? 0.35 : 0.9, false, false, time);
    ctx.restore();
    drawLabel(ctx, remote.x, remote.y, (remote.finished ? '✓ ' : remote.crashed ? '✕ ' : '') + (remote.name || 'Pilot'), remote.color || '#f9a8d4');
  }

  if (state.ship && !state.hideShip) {
    drawShipShape(ctx, state.ship.x, state.ship.y, state.ship.angle, '#e2e8f0', 1, Boolean(state.thrusting), Boolean(state.boosting), time);
  }

  ctx.restore();

  // World border.
  ctx.save();
  ctx.strokeStyle = 'rgba(148,163,184,0.35)';
  ctx.lineWidth = 3;
  const bx = -cam.x;
  const by = -cam.y;
  ctx.strokeRect(bx, by, world.width, world.height);
  ctx.restore();
}
