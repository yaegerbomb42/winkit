// Enemy types, HP scaling, damage (armor/shield) and slow. Pure, no DOM.

export const ENEMY_TYPES = {
  grunt:    { id: "grunt",    name: "Grunt",    hp: 30,   speed: 1.15, bounty: 6,  damage: 1, radius: 0.30, color: "#ff5c7a", armor: 0, shield: 0 },
  runner:   { id: "runner",   name: "Runner",   hp: 20,   speed: 2.35, bounty: 7,  damage: 1, radius: 0.24, color: "#ffd23d", armor: 0, shield: 0 },
  swarm:    { id: "swarm",    name: "Swarmling", hp: 11,  speed: 1.9,  bounty: 3,  damage: 1, radius: 0.18, color: "#7dffcb", armor: 0, shield: 0 },
  shielded: { id: "shielded", name: "Aegis",    hp: 55,   speed: 1.05, bounty: 12, damage: 2, radius: 0.32, color: "#5cc8ff", armor: 0, shield: 45 },
  tank:     { id: "tank",     name: "Bulwark",  hp: 170,  speed: 0.62, bounty: 18, damage: 3, radius: 0.42, color: "#ff8a3d", armor: 4, shield: 0 },
  boss:     { id: "boss",     name: "Pulse Tyrant", hp: 1400, speed: 0.5, bounty: 250, damage: 10, radius: 0.62, color: "#ff3df0", armor: 6, shield: 200 },
};

// HP growth curve: monotonic in wave. ~ +22%/wave early, compounding gently.
export function hpScale(wave) {
  const w = Math.max(1, wave);
  return Math.pow(1.22, w - 1) * (1 + Math.max(0, w - 20) * 0.06);
}

export function bountyFor(typeId, wave) {
  const base = ENEMY_TYPES[typeId].bounty;
  // Small bounty growth so late kills still fund upgrades.
  return Math.round(base * (1 + Math.max(0, wave - 1) * 0.03));
}

let nextEnemyId = 1;

export function createEnemy(typeId, wave, opts = {}) {
  const def = ENEMY_TYPES[typeId];
  if (!def) throw new Error("unknown enemy type: " + typeId);
  const scale = hpScale(wave);
  const hp = Math.round(def.hp * scale);
  const shieldMax = def.shield ? Math.round(def.shield * Math.pow(1.15, Math.max(0, wave - 1))) : 0;
  return {
    id: opts.id !== undefined ? opts.id : nextEnemyId++,
    type: typeId,
    name: def.name,
    hp, maxHp: hp,
    shield: shieldMax, maxShield: shieldMax,
    speed: def.speed, baseSpeed: def.speed,
    bounty: bountyFor(typeId, wave),
    damage: def.damage,
    armor: def.armor,
    radius: def.radius,
    color: def.color,
    x: 0, y: 0,
    progress: 0,
    slowFactor: 1,
    slowExpiresAt: -Infinity,
    dead: false, leaked: false,
    flash: 0,
  };
}

// Effective speed at sim time `now` (seconds). Expired slows are cleared.
export function effectiveSpeed(enemy, now) {
  if (now >= enemy.slowExpiresAt) {
    if (enemy.slowFactor !== 1) enemy.slowFactor = 1;
    return enemy.baseSpeed;
  }
  return enemy.baseSpeed * enemy.slowFactor;
}

// Apply a slow. Strongest (lowest factor) wins; duration refresh takes the max expiry.
export function applySlow(enemy, factor, duration, now) {
  if (enemy.dead || enemy.leaked) return;
  const f = Math.max(0.05, Math.min(1, factor));
  if (f < enemy.slowFactor || now >= enemy.slowExpiresAt) enemy.slowFactor = f;
  enemy.slowExpiresAt = Math.max(enemy.slowExpiresAt, now + duration);
}

// Apply raw damage with shield-then-HP and flat armor (min 1 through armor).
// Returns { total, shieldDamage, hpDamage, killed }.
export function applyDamage(enemy, rawDamage, _now) {
  if (enemy.dead || enemy.leaked) return { total: 0, shieldDamage: 0, hpDamage: 0, killed: false };
  let dmg = Math.max(0, rawDamage);
  let shieldDamage = 0;
  if (enemy.shield > 0 && dmg > 0) {
    shieldDamage = Math.min(enemy.shield, dmg);
    enemy.shield -= shieldDamage;
    dmg -= shieldDamage;
  }
  let hpDamage = 0;
  if (dmg > 0) {
    hpDamage = Math.max(1, dmg - (enemy.armor || 0));
    // A hit fully absorbed by shield should not also nibble HP via armor floor:
    // the floor only applies when damage actually reaches HP.
    if (shieldDamage > 0 && rawDamage <= shieldDamage) hpDamage = 0;
    enemy.hp -= hpDamage;
  }
  enemy.flash = 1;
  const killed = enemy.hp <= 0;
  if (killed) { enemy.hp = 0; enemy.dead = true; }
  return { total: shieldDamage + hpDamage, shieldDamage, hpDamage, killed };
}

export function isAlive(enemy) { return !enemy.dead && !enemy.leaked; }
