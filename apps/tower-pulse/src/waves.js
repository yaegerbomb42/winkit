// Wave director: seeded procedural waves with a growth curve. Pure, no DOM.
import { createRng, dailySeed } from "./rng.js";

export const CAMPAIGN_WAVES = 30;
export const BETWEEN_WAVE_SECONDS = 10;

export function isBossWave(wave) { return wave > 0 && wave % 10 === 0; }

export function waveCount(wave) {
  // Monotonic count growth, soft-capped.
  return Math.min(90, 7 + wave * 2 + Math.floor(wave / 5));
}

// Enemy mix weights by wave (unlock timeline).
function mixFor(wave) {
  const mix = [{ type: "grunt", w: 10 }];
  if (wave >= 2) mix.push({ type: "runner", w: 3 + wave * 0.4 });
  if (wave >= 4) mix.push({ type: "swarm", w: 2 + wave * 0.5 });
  if (wave >= 6) mix.push({ type: "shielded", w: 1 + wave * 0.35 });
  if (wave >= 8) mix.push({ type: "tank", w: 0.6 + wave * 0.3 });
  return mix;
}

function pickWeighted(rng, mix) {
  let total = 0;
  for (const m of mix) total += m.w;
  let r = rng() * total;
  for (const m of mix) { r -= m.w; if (r <= 0) return m.type; }
  return mix[mix.length - 1].type;
}

// Deterministic composition for (seed, wave): array of { type, spawnAt } where
// spawnAt is seconds after wave start. Boss waves end with 1 boss (+ escorts).
export function generateWave(wave, seed) {
  const rng = createRng("wave:" + String(seed) + ":" + wave);
  const mix = mixFor(wave);
  const count = waveCount(wave);
  const spawns = [];
  let t = 0;
  const interval = Math.max(0.35, 1.15 - wave * 0.022);
  for (let i = 0; i < count; i++) {
    let type = pickWeighted(rng, mix);
    // Swarm bursts: occasionally emit a tight pack of swarmlings.
    if (wave >= 4 && type === "swarm") {
      const burst = rng.int(3, 6);
      for (let b = 0; b < burst; b++) {
        spawns.push({ type: "swarm", spawnAt: t + b * 0.16 });
      }
      t += burst * 0.35 + interval;
      continue;
    }
    spawns.push({ type, spawnAt: t });
    t += interval * rng.range(0.8, 1.25);
    // Tanks/shielded trickle less often than the weighting suggests early on:
    void type;
  }
  if (isBossWave(wave)) {
    const tier = wave / 10;
    // Escort platoon then the boss.
    for (let i = 0; i < 4 + tier * 2; i++) {
      spawns.push({ type: pickWeighted(rng, mix), spawnAt: t + i * 0.5 });
    }
    spawns.push({ type: "boss", spawnAt: t + 4 + tier * 2 + 1 });
  }
  spawns.sort((a, b) => a.spawnAt - b.spawnAt);
  return spawns;
}

export function wavePreview(wave, seed) {
  const spawns = generateWave(wave, seed);
  const counts = {};
  for (const s of spawns) counts[s.type] = (counts[s.type] || 0) + 1;
  return { wave, total: spawns.length, counts, boss: isBossWave(wave) };
}

export { dailySeed };
