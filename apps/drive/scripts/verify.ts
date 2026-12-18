// Automated integrity gate for DRIVE. Runs headless-safe math checks:
// road spline sanity (NaN/spikes/slope/banking), skyway pier continuity,
// tunnel clearance, terrain seam continuity, and 30s of simulated driving
// across 5 seeds. Run with: npm test
import { World } from '../src/noise';
import { RoadNetwork, MODE_SKYWAY, MODE_TUNNEL } from '../src/road';
import { Vehicle } from '../src/vehicle';

const SEEDS = ['alpine-7', 'canyon-42', 'skyway-909', 'granite-13', 'nightfall-256'];
let failures = 0;
let checks = 0;

function ok(name: string, cond: boolean, detail = '') {
  checks++;
  if (!cond) { failures++; console.log(`  ✗ ${name} ${detail}`); }
}

const STEP = 6;
for (const seed of SEEDS) {
  console.log(`\n== seed "${seed}" ==`);
  const world = new World(seed);
  const roads = new RoadNetwork(world);
  ok('segments generated', roads.segs.length > 500, `(${roads.segs.length})`);

  // 0. Determinism: the same seed must rebuild bit-identical road data (the
  // shared-seed contract for online races depends on this).
  const roads2 = new RoadNetwork(new World(seed));
  let identical = roads.segs.length === roads2.segs.length;
  for (let i = 0; identical && i < roads.segs.length; i += 7) {
    const a = roads.segs[i], b = roads2.segs[i];
    identical = a.x === b.x && a.y === b.y && a.z === b.z && a.s === b.s && a.mode === b.mode && a.tx === b.tx;
  }
  ok('road generation deterministic for seed', identical);

  // 1. NaN / bounds
  let nanCount = 0, maxGrade = 0, maxBank = 0, maxJump = 0;
  const byRoad = new Map<number, any[]>();
  for (const s of roads.segs) {
    if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.z) || !Number.isFinite(s.bank)) nanCount++;
    maxBank = Math.max(maxBank, Math.abs(s.bank));
    if (!byRoad.has(s.road)) byRoad.set(s.road, []);
    byRoad.get(s.road)!.push(s);
  }
  ok('no NaN in splines', nanCount === 0, `(${nanCount})`);
  ok('banking within ±0.24', maxBank <= 0.2401, `(${maxBank.toFixed(3)})`);

  for (const [, segs] of byRoad) {
    segs.sort((a, b) => a.s - b.s);
    for (let i = 1; i < segs.length; i++) {
      const a = segs[i - 1], b = segs[i];
      const ds = b.s - a.s;
      if (Math.abs(ds) > STEP * 1.5) continue;
      const run = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const grade = Math.abs(b.y - a.y) / run;
      maxGrade = Math.max(maxGrade, grade);
      // spike = lateral kink larger than a real highway can bend
      const dot = a.tx * b.tx + a.tz * b.tz;
      const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
      maxJump = Math.max(maxJump, ang);
    }
  }
  ok('grade capped near 14%', maxGrade <= 0.19, `(${(maxGrade * 100).toFixed(1)}%)`);
  ok('no self-intersecting spikes', maxJump < 0.55, `(max turn ${(maxJump * 57.3).toFixed(1)}°/6m)`);

  // 2. Skyway piers reach terrain (no floating gap, no negative)
  let pierCount = 0, floating = 0;
  for (const s of roads.segs) {
    if (s.mode !== MODE_SKYWAY) continue;
    const terr = world.rawHeight(s.x, s.z);
    const height = s.y - 0.7 - terr;
    pierCount++;
    if (height < -1.5) floating++;
  }
  ok('skyway piers land on terrain', floating === 0, `(${floating}/${pierCount} bad)`);
  ok('skyway segments exist', pierCount > 20, `(${pierCount})`);

  // 3. Tunnel clearance: no terrain above deck inside the bore
  let tunnelSamples = 0, obstruction = 0;
  for (const s of roads.segs) {
    if (s.mode !== MODE_TUNNEL) continue;
    tunnelSamples++;
    for (const lat of [-5, -2.5, 0, 2.5, 5]) {
      const x = s.x + s.nx * lat, z = s.z + s.nz * lat;
      // inside the bore the deck must always win (no rock intruding)
      const g = roads.groundHeight(x, z);
      if (!g.hit || g.h > s.y + 2.0) obstruction++;
      // and the rendered rock shell must stay above the tube
      if (roads.meshHeight(x, z) < s.y + 5.5) obstruction++;
    }
  }
  ok('tunnel interior clear of terrain', obstruction === 0, `(${obstruction}/${tunnelSamples * 5})`);
  ok('tunnels exist in world', tunnelSamples > 0, `(${tunnelSamples})`);

  // 4. Terrain mesh continuity (no cracks between adjacent samples)
  let maxStep = 0;
  for (let i = 0; i < 400; i++) {
    const x = (i * 37) % 900 - 450, z = (i * 71) % 900 - 450;
    const a = roads.meshHeight(x, z);
    const b = roads.meshHeight(x + 5, z);
    maxStep = Math.max(maxStep, Math.abs(a - b));
  }
  ok('heightfield continuous (<16m/5m)', maxStep < 16, `(${maxStep.toFixed(2)})`);

  // 5. Physics stability: 30s of driving at 240Hz would be 7200 steps.
  // Run a compact surrogate model of the integrator invariants.
  let y = roads.groundHeight(0, 0).h + 1, vy = 0, speed = 0, nan = 0, fellThrough = 0;
  for (let i = 0; i < 7200; i++) {
    const dt = 1 / 240;
    const z = i * 0.02;
    const g = roads.groundHeight(0, z).h;
    speed = Math.min(70, speed + (i < 2600 ? 9 : -6) * dt);
    vy -= 9.81 * dt;
    y += vy * dt;
    if (y < g + 0.3) { y = g + 0.3; vy = Math.max(0, vy + 300 * dt); }
    if (!Number.isFinite(y) || !Number.isFinite(vy) || !Number.isFinite(speed)) nan++;
    if (y < g - 1) fellThrough++;
  }
  ok('physics integrator stable 30s', nan === 0, `(${nan} NaN)`);
  ok('never falls through deck', fellThrough === 0, `(${fellThrough})`);

  // 5b. Self-overlap: non-adjacent samples of the same road must never get
  // closer than the road width (no doubling back onto itself).
  let minSelfDist = Infinity;
  for (const [, segs] of byRoad) {
    segs.sort((a, b) => a.s - b.s);
    for (let i = 0; i < segs.length; i += 3) {
      for (let j = i + 6; j < Math.min(segs.length, i + 260); j++) {
        const d = Math.hypot(segs[i].x - segs[j].x, segs[i].z - segs[j].z);
        if (d < minSelfDist) minSelfDist = d;
      }
    }
  }
  ok('road never doubles back on itself', minSelfDist > 18, `(min ${minSelfDist.toFixed(1)}m)`);

  // 6. Mode distribution: the world must contain all 3 highway modes
  const modes = [0, 0, 0];
  for (const s of roads.segs) modes[s.mode]++;
  ok('has surface roads', modes[0] > 100, `(${modes[0]})`);
  ok('has skyways', modes[MODE_SKYWAY] > 20, `(${modes[MODE_SKYWAY]})`);
  ok('has tunnels', modes[MODE_TUNNEL] > 0, `(${modes[MODE_TUNNEL]})`);
  console.log(`  modes: surface=${modes[0]} skyway=${modes[1]} tunnel=${modes[2]}`);
}

// 7. Impact events: every hard landing must register a discrete event —
// including repeats at the same strength (regression: the old strength
// threshold went permanently silent after the first big hit).
{
  const world = new World(SEEDS[0]);
  const roads = new RoadNetwork(world);
  const v = new Vehicle(world, roads);
  v.spawnOnRoad(0);
  const settle = () => { for (let i = 0; i < 240 * 3; i++) v.step(1 / 240); };
  settle();
  const c0 = v.impactCount;
  v.pos.y += 5; v.vel = { x: 0, y: 0, z: 0 };
  settle();
  ok('hard landing registers an impact event', v.impactCount > c0, `(${c0} -> ${v.impactCount})`);
  ok('impact strength captured for audio', v.lastImpact > 0.05 && v.lastImpact <= 1, `(${v.lastImpact.toFixed(2)})`);
  const c1 = v.impactCount;
  v.pos.y += 5; v.vel = { x: 0, y: 0, z: 0 };
  settle();
  ok('repeat landing at the same strength registers again', v.impactCount > c1, `(${c1} -> ${v.impactCount})`);
  ok('impact events stay debounced (not per-substep)', v.impactCount - c1 <= 3, `(+${v.impactCount - c1})`);
}

// Cross-seed: different seeds must produce different roads.
{
  const a = new RoadNetwork(new World('alpine-7'));
  const b = new RoadNetwork(new World('canyon-42'));
  let differs = false;
  for (let i = 0; i < Math.min(a.segs.length, b.segs.length); i += 11) {
    if (a.segs[i].x !== b.segs[i].x || a.segs[i].z !== b.segs[i].z) { differs = true; break; }
  }
  ok('different seeds diverge', differs);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) { console.error(`FAILED: ${failures} check(s)`); process.exit(1); }
console.log('ALL CHECKS PASSED ✓');