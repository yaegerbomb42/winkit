// Procedural course generation from a seeded RNG (pure logic).
import { createRng, dailySeed, dailyString, normalizeSeed } from './rng.js';

export const WORLD_WIDTH = 2600;
export const WORLD_HEIGHT = 1700;
export const GATE_RADIUS = 54;
export const FINISH_RADIUS = 66;

export const PLANET_COLORS = ['#7dd3fc', '#f9a8d4', '#fbbf24', '#a5b4fc', '#6ee7b7', '#fca5a5', '#c4b5fd', '#67e8f9'];
const NAME_A = ['Velvet', 'Amber', 'Silent', 'Crimson', 'Pale', 'Burning', 'Frozen', 'Electric', 'Hollow', 'Golden', 'Shadow', 'Lunar'];
const NAME_B = ['Reach', 'Drift', 'Gardens', 'Shoal', 'Crown', 'Verge', 'Hollow', 'Passage', 'Anvil', 'Lotus', 'Signal', 'Expanse'];

export function muForRadius(radius) {
  // Surface gravity ~900 px/s^2 before the accel clamp in physics.js.
  return 900 * radius * radius;
}

export function courseName(seed) {
  const rng = createRng(normalizeSeed(seed));
  return `${rng.pick(NAME_A)} ${rng.pick(NAME_B)}`;
}

/** Survival moving-body position at time t (pure). */
export function survivalBodyPosition(body, t) {
  const bx = body.baseX ?? body.x;
  const by = body.baseY ?? body.y;
  const phase = body.phase ?? 0;
  return {
    x: bx + Math.sin(t * (body.speedX ?? 0.11) + phase) * (body.ampX ?? 0),
    y: by + Math.cos(t * (body.speedY ?? 0.09) + phase * 1.7) * (body.ampY ?? 0),
  };
}

function farEnough(x, y, placed, minDist) {
  for (const p of placed) {
    if (Math.hypot(p.x - x, p.y - y) < minDist) return false;
  }
  return true;
}

function generatePlanets(rng, count, opts = {}) {
  const planets = [];
  let guard = 0;
  while (planets.length < count && guard++ < 600) {
    const radius = opts.blackHole && planets.length === 0 ? 58 : rng.range(34, 64);
    const x = rng.range(190, WORLD_WIDTH - 190);
    const y = rng.range(170, WORLD_HEIGHT - 170);
    if (!farEnough(x, y, planets, 360)) continue;
    const isBH = opts.blackHole && planets.length === 0;
    planets.push({
      x,
      y,
      radius: isBH ? 27 : radius,
      mu: isBH ? muForRadius(60) : muForRadius(radius),
      kind: isBH ? 'blackhole' : rng.chance(0.14) ? 'star' : 'planet',
      color: isBH ? '#e9d5ff' : rng.pick(PLANET_COLORS),
      seed: rng.int(0, 1e9),
    });
  }
  return planets;
}

/**
 * Time-trial course: ordered gates around planets.
 * @param {number|string} seedInput
 * @param {{label?:string, gateCount?:number, planetCount?:number}} [opts]
 */
export function generateCourse(seedInput, opts = {}) {
  const seed = normalizeSeed(seedInput);
  const rng = createRng(seed);
  const gateCount = Math.min(10, Math.max(4, opts.gateCount ?? rng.int(6, 8)));
  const planetCount = opts.planetCount ?? rng.int(5, 7);
  const planets = generatePlanets(rng, planetCount);

  const pointsClear = (x, y, extra = 0) =>
    planets.every((p) => Math.hypot(p.x - x, p.y - y) > p.radius + GATE_RADIUS + 64 + extra);

  const gates = [];
  let guard = 0;
  while (gates.length < gateCount && guard++ < 3000) {
    const x = rng.range(150, WORLD_WIDTH - 150);
    const y = rng.range(140, WORLD_HEIGHT - 140);
    if (!pointsClear(x, y)) continue;
    if (!farEnough(x, y, gates, 250)) continue;
    const isFinish = gates.length === gateCount - 1;
    gates.push({
      x: Math.round(x),
      y: Math.round(y),
      radius: isFinish ? FINISH_RADIUS : GATE_RADIUS,
      index: gates.length,
      isFinish,
    });
  }
  // Extremely defensive fallback (bounded loops above always succeed in practice).
  while (gates.length < gateCount) {
    const x = 200 + gates.length * 240;
    const y = 300 + (gates.length % 3) * 300;
    gates.push({ x, y, radius: gates.length === gateCount - 1 ? FINISH_RADIUS : GATE_RADIUS, index: gates.length, isFinish: gates.length === gateCount - 1 });
  }

  let start = { x: 160, y: WORLD_HEIGHT - 180, angle: -Math.PI / 2 };
  guard = 0;
  while (guard++ < 600) {
    const x = rng.range(130, WORLD_WIDTH - 130);
    const y = rng.range(120, WORLD_HEIGHT - 120);
    if (!pointsClear(x, y, 60)) continue;
    if (gates.length && Math.hypot(gates[0].x - x, gates[0].y - y) < 200) continue;
    start = { x: Math.round(x), y: Math.round(y), angle: 0 };
    break;
  }
  if (gates.length) start.angle = Math.atan2(gates[0].y - start.y, gates[0].x - start.x);

  return {
    seed,
    seedLabel: opts.label ?? String(seed),
    name: courseName(seed),
    world: { width: WORLD_WIDTH, height: WORLD_HEIGHT },
    start: { ...start, vx: 0, vy: 0 },
    planets,
    gates,
  };
}

export function dailyCourse(date = new Date()) {
  const label = `daily:${dailyString(date)}`;
  return generateCourse(dailySeed(date), { label });
}

/** Survival arena: a black hole, planets, moving wells and debris definitions. */
export function generateSurvival(seedInput, opts = {}) {
  const seed = normalizeSeed(seedInput);
  const rng = createRng(seed ^ 0x5eed);
  const planets = generatePlanets(rng, 5, {});
  // One black hole with a patrol path.
  const bhx = rng.range(500, WORLD_WIDTH - 500);
  const bhy = rng.range(350, WORLD_HEIGHT - 350);
  planets.push({
    x: bhx,
    y: bhy,
    baseX: bhx,
    baseY: bhy,
    ampX: rng.range(160, 340),
    ampY: rng.range(120, 260),
    speedX: rng.range(0.07, 0.14),
    speedY: rng.range(0.06, 0.12),
    phase: rng.range(0, Math.PI * 2),
    moving: true,
    radius: 27,
    mu: muForRadius(60),
    kind: 'blackhole',
    color: '#e9d5ff',
    seed: rng.int(0, 1e9),
  });
  // Two drifting planet wells.
  for (let i = 0; i < 2; i++) {
    const radius = rng.range(36, 54);
    const x = rng.range(300, WORLD_WIDTH - 300);
    const y = rng.range(260, WORLD_HEIGHT - 260);
    planets.push({
      x,
      y,
      baseX: x,
      baseY: y,
      ampX: rng.range(120, 280),
      ampY: rng.range(100, 220),
      speedX: rng.range(0.05, 0.1),
      speedY: rng.range(0.05, 0.1),
      phase: rng.range(0, Math.PI * 2),
      moving: true,
      radius,
      mu: muForRadius(radius),
      kind: 'planet',
      color: rng.pick(PLANET_COLORS),
      seed: rng.int(0, 1e9),
    });
  }

  const debris = [];
  for (let i = 0; i < 7; i++) {
    const a = rng.range(0, Math.PI * 2);
    const sp = rng.range(35, 95);
    debris.push({
      x: rng.range(140, WORLD_WIDTH - 140),
      y: rng.range(130, WORLD_HEIGHT - 130),
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      radius: rng.range(13, 24),
      rot: rng.range(0, Math.PI * 2),
      vr: rng.range(-0.8, 0.8),
      seed: rng.int(0, 1e9),
    });
  }

  const fuelCells = [];
  for (let i = 0; i < 4; i++) fuelCells.push(randomFuelCell(rng, planets));

  let start = { x: 170, y: WORLD_HEIGHT - 190, angle: -Math.PI / 2 };
  let guard = 0;
  while (guard++ < 600) {
    const x = rng.range(140, WORLD_WIDTH - 140);
    const y = rng.range(130, WORLD_HEIGHT - 130);
    if (planets.every((p) => Math.hypot(p.x - x, p.y - y) > p.radius + 190)) {
      start = { x: Math.round(x), y: Math.round(y), angle: rng.range(0, Math.PI * 2) };
      break;
    }
  }

  return {
    seed,
    seedLabel: opts.label ?? String(seed),
    name: courseName(seed),
    world: { width: WORLD_WIDTH, height: WORLD_HEIGHT },
    start: { ...start, vx: 0, vy: 0 },
    planets,
    debris,
    fuelCells,
    gates: [],
  };
}

export function randomFuelCell(rng, planets, world = { width: WORLD_WIDTH, height: WORLD_HEIGHT }) {
  let x = 200;
  let y = 200;
  for (let i = 0; i < 200; i++) {
    x = rng.range(110, world.width - 110);
    y = rng.range(100, world.height - 100);
    if ((planets || []).every((p) => Math.hypot(p.x - x, p.y - y) > p.radius + 90)) break;
  }
  return { x: Math.round(x), y: Math.round(y), radius: 17 };
}

export function makeFuelRng(seed) {
  return createRng(normalizeSeed(seed) ^ 0xf17e1);
}
