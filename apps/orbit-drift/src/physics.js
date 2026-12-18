// Fixed-timestep ship physics (pure logic, no DOM).
// Units: pixels and seconds. Inverse-square gravity with softening + clamp.

export const STEP = 1 / 60;
export const SHIP_RADIUS = 11;
export const SOFTENING = 30;
export const MAX_ACCEL = 750;
export const THRUST_ACCEL = 300;
export const BOOST_ACCEL = 560;
export const ROT_SPEED = 3.4; // rad/s
export const THRUST_DRAIN = 4; // fuel/s
export const BOOST_DRAIN = 11; // fuel/s (total while boosting)
export const DEFAULT_WORLD = { width: 2600, height: 1700 };

export function createShip(x, y, angle = 0) {
  return { x, y, vx: 0, vy: 0, angle, fuel: 100 };
}

export function speedOf(ship) {
  return Math.hypot(ship.vx, ship.vy);
}

export function gravityAt(x, y, bodies, opts = {}) {
  const softening = opts.softening ?? SOFTENING;
  const maxAccel = opts.maxAccel ?? MAX_ACCEL;
  const soft2 = softening * softening;
  let ax = 0;
  let ay = 0;
  let nearest = null;
  let nearestDist = Infinity;
  for (const b of bodies || []) {
    const dx = b.x - x;
    const dy = b.y - y;
    const d2 = dx * dx + dy * dy + soft2;
    const dist = Math.sqrt(d2);
    const mu = b.mu ?? 0;
    if (mu > 0 && dist > 0) {
      const scale = mu / (d2 * dist);
      ax += dx * scale;
      ay += dy * scale;
    }
    const rawDist = Math.hypot(dx, dy);
    if (rawDist < nearestDist) {
      nearestDist = rawDist;
      nearest = b;
    }
  }
  let mag = Math.hypot(ax, ay);
  if (mag > maxAccel && mag > 0) {
    const s = maxAccel / mag;
    ax *= s;
    ay *= s;
    mag = maxAccel;
  }
  return { ax, ay, mag, nearest, nearestDist };
}

export function crashDistance(body) {
  if (body.kind === 'blackhole') return body.radius * 0.62 + SHIP_RADIUS * 0.4;
  return body.radius + SHIP_RADIUS - 2;
}

export function checkCollision(x, y, bodies) {
  for (const b of bodies || []) {
    const d = Math.hypot(b.x - x, b.y - y);
    if (d <= crashDistance(b)) return b;
  }
  return null;
}

/**
 * Advance the ship one fixed step. Mutates `ship`.
 * input: {left,right,thrust,boost}
 * opts: {world:{width,height}|null, softening, maxAccel}
 * Returns events describing what happened this step.
 */
export function stepShip(ship, bodies, input, dt = STEP, opts = {}) {
  const events = {
    crashed: null,
    thrusting: false,
    boosting: false,
    hitBounds: false,
    speed: 0,
    accelMag: 0,
    nearestDist: Infinity,
    nearestBody: null,
  };
  const left = Boolean(input && input.left);
  const right = Boolean(input && input.right);
  const wantThrust = Boolean(input && (input.thrust || input.boost));
  const wantBoost = Boolean(input && input.boost);

  if (left) ship.angle -= ROT_SPEED * dt;
  if (right) ship.angle += ROT_SPEED * dt;
  ship.angle = Math.atan2(Math.sin(ship.angle), Math.cos(ship.angle));

  const boosting = wantBoost && ship.fuel > 0 && wantThrust;
  const thrusting = wantThrust && ship.fuel > 0;

  let tx = 0;
  let ty = 0;
  if (thrusting) {
    const accel = boosting ? BOOST_ACCEL : THRUST_ACCEL;
    tx = Math.cos(ship.angle) * accel;
    ty = Math.sin(ship.angle) * accel;
    ship.fuel = Math.max(0, ship.fuel - (boosting ? BOOST_DRAIN : THRUST_DRAIN) * dt);
    events.thrusting = true;
    events.boosting = boosting;
  }

  const g = gravityAt(ship.x, ship.y, bodies, opts);
  events.accelMag = g.mag;
  events.nearestDist = g.nearestDist;
  events.nearestBody = g.nearest;

  ship.vx += (g.ax + tx) * dt;
  ship.vy += (g.ay + ty) * dt;
  ship.x += ship.vx * dt;
  ship.y += ship.vy * dt;

  const world = opts.world || null;
  if (world) {
    const m = SHIP_RADIUS;
    if (ship.x < m) { ship.x = m; if (ship.vx < 0) ship.vx = -ship.vx * 0.55; events.hitBounds = true; }
    if (ship.x > world.width - m) { ship.x = world.width - m; if (ship.vx > 0) ship.vx = -ship.vx * 0.55; events.hitBounds = true; }
    if (ship.y < m) { ship.y = m; if (ship.vy < 0) ship.vy = -ship.vy * 0.55; events.hitBounds = true; }
    if (ship.y > world.height - m) { ship.y = world.height - m; if (ship.vy > 0) ship.vy = -ship.vy * 0.55; events.hitBounds = true; }
  }

  events.speed = speedOf(ship);
  const hit = checkCollision(ship.x, ship.y, bodies);
  if (hit) events.crashed = hit;
  return events;
}

/** Predicted coasting path (no thrust) for the trajectory preview line. */
export function predictPath(ship, bodies, opts = {}) {
  const steps = opts.steps ?? 70;
  const dt = opts.dt ?? STEP * 2;
  const world = opts.world || null;
  const sim = { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, angle: ship.angle, fuel: ship.fuel };
  const points = [{ x: sim.x, y: sim.y }];
  for (let i = 0; i < steps; i++) {
    const ev = stepShip(sim, bodies, {}, dt, { world, softening: opts.softening, maxAccel: opts.maxAccel });
    if (ev.crashed) break;
    points.push({ x: sim.x, y: sim.y });
    if (world && (sim.x <= SHIP_RADIUS + 0.5 || sim.y <= SHIP_RADIUS + 0.5 || sim.x >= world.width - SHIP_RADIUS - 0.5 || sim.y >= world.height - SHIP_RADIUS - 0.5)) break;
  }
  return points;
}

export function orbitalSpeed(mu, dist) {
  return dist > 0 ? Math.sqrt(mu / dist) : 0;
}

export function specificEnergy(ship, body) {
  const d = Math.max(1, Math.hypot(body.x - ship.x, body.y - ship.y));
  const mu = body.mu ?? 0;
  return 0.5 * (ship.vx * ship.vx + ship.vy * ship.vy) - mu / d;
}
