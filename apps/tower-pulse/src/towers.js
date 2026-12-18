// Tower definitions, upgrades, targeting, and shot resolution. Pure, no DOM.

export const TARGETING_MODES = ["first", "last", "strongest", "closest"];

export const TOWER_TYPES = {
  pulse: {
    id: "pulse", name: "Pulse", hotkey: "1", color: "#37e08b", desc: "Fast single-target bolts.",
    levels: [
      { damage: 14, range: 2.7, rate: 2.0, cost: 50, projSpeed: 14 },
      { damage: 26, range: 2.9, rate: 2.3, cost: 65, projSpeed: 15 },
      { damage: 44, range: 3.1, rate: 2.7, cost: 120, projSpeed: 16 },
    ],
  },
  arc: {
    id: "arc", name: "Arc", hotkey: "2", color: "#b78cff", desc: "Chain lightning forks to nearby enemies.",
    levels: [
      { damage: 20, range: 2.5, rate: 0.9, cost: 95, chain: 3, chainRange: 2.3, falloff: 0.7 },
      { damage: 34, range: 2.7, rate: 1.0, cost: 105, chain: 4, chainRange: 2.5, falloff: 0.72 },
      { damage: 54, range: 2.9, rate: 1.15, cost: 190, chain: 5, chainRange: 2.7, falloff: 0.75 },
    ],
  },
  frost: {
    id: "frost", name: "Frost", hotkey: "3", color: "#5cc8ff", desc: "Chills enemies in a radius, slowing them.",
    levels: [
      { damage: 6, range: 2.3, rate: 1.3, cost: 75, projSpeed: 10, slowFactor: 0.55, slowDuration: 1.6, slowRadius: 1.4 },
      { damage: 10, range: 2.5, rate: 1.4, cost: 85, projSpeed: 11, slowFactor: 0.45, slowDuration: 2.1, slowRadius: 1.6 },
      { damage: 16, range: 2.7, rate: 1.6, cost: 150, projSpeed: 12, slowFactor: 0.35, slowDuration: 2.8, slowRadius: 1.9 },
    ],
  },
  nova: {
    id: "nova", name: "Nova", hotkey: "4", color: "#ff9a3d", desc: "Slow shells with heavy splash damage.",
    levels: [
      { damage: 38, range: 2.8, rate: 0.5, cost: 155, projSpeed: 8, splashRadius: 1.6 },
      { damage: 66, range: 3.0, rate: 0.55, cost: 160, projSpeed: 9, splashRadius: 1.85 },
      { damage: 112, range: 3.2, rate: 0.62, cost: 270, projSpeed: 10, splashRadius: 2.1 },
    ],
  },
};

export const TOWER_ORDER = ["pulse", "arc", "frost", "nova"];
export const MAX_LEVEL = 3;
export const SELL_REFUND_RATE = 0.7;

let nextTowerId = 1;

export function createTower(type, x, y, id) {
  const def = TOWER_TYPES[type];
  if (!def) throw new Error("unknown tower type: " + type);
  return {
    id: id !== undefined ? id : nextTowerId++,
    type, x, y,
    level: 1,
    invested: def.levels[0].cost,
    cooldown: 0,
    targetMode: "first",
    angle: -Math.PI / 2,
    targetId: null,
    kills: 0,
  };
}

export function getStats(tower) {
  const def = TOWER_TYPES[tower.type];
  return def.levels[tower.level - 1];
}

export function baseCost(type) { return TOWER_TYPES[type].levels[0].cost; }

export function upgradeCost(tower) {
  if (!tower || tower.level >= MAX_LEVEL) return null;
  return TOWER_TYPES[tower.type].levels[tower.level].cost;
}

export function canUpgrade(tower) { return tower.level < MAX_LEVEL; }

export function sellValue(tower) {
  return Math.floor(tower.invested * SELL_REFUND_RATE);
}

export function cycleTargeting(tower) {
  const i = TARGETING_MODES.indexOf(tower.targetMode);
  tower.targetMode = TARGETING_MODES[(i + 1) % TARGETING_MODES.length];
  return tower.targetMode;
}

export function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }

export function inRange(tower, enemy) {
  const s = getStats(tower);
  // Tower center sits at tile center; enemy x/y are tile-space coords.
  return dist(tower.x, tower.y, enemy.x, enemy.y) <= s.range;
}

// Pick a target among enemies (alive, in range).
// enemy.progress: distance travelled along path. first = furthest along,
// last = least progress, strongest = most hp (+shield), closest = nearest.
export function pickTarget(tower, enemies) {
  const s = getStats(tower);
  let best = null;
  for (const e of enemies) {
    if (e.dead || e.leaked) continue;
    if (dist(tower.x, tower.y, e.x, e.y) > s.range) continue;
    if (!best) { best = e; continue; }
    switch (tower.targetMode) {
      case "first":
        if (e.progress > best.progress) best = e;
        break;
      case "last":
        if (e.progress < best.progress) best = e;
        break;
      case "strongest": {
        const ea = e.hp + (e.shield || 0), ba = best.hp + (best.shield || 0);
        if (ea > ba) best = e;
        break;
      }
      case "closest": {
        const de = dist(tower.x, tower.y, e.x, e.y);
        const db = dist(tower.x, tower.y, best.x, best.y);
        if (de < db) best = e;
        break;
      }
      default:
        if (e.progress > best.progress) best = e;
    }
  }
  return best;
}

// Resolve a shot (pure computation; sim applies results).
// Returns { hits: [{ enemyId, damage, slowFactor?, slowDuration? }], kind, primaryId }
// - pulse: single target
// - arc: chain to `chain` enemies, damage falls off per jump
// - frost: damage to primary; slow to all within slowRadius of primary
// - nova: full damage to all within splashRadius of primary
export function resolveShot(tower, primary, enemies) {
  const s = getStats(tower);
  const hits = [];
  if (!primary || primary.dead || primary.leaked) return { hits, kind: tower.type, primaryId: primary ? primary.id : null };

  if (tower.type === "arc") {
    const hitIds = new Set();
    let current = primary;
    let dmg = s.damage;
    for (let jump = 0; jump < s.chain; jump++) {
      if (!current || current.dead || current.leaked) break;
      hits.push({ enemyId: current.id, damage: dmg, jump });
      hitIds.add(current.id);
      dmg *= s.falloff;
      // next: nearest unhit living enemy within chainRange of current
      let next = null, nd = Infinity;
      for (const e of enemies) {
        if (e.dead || e.leaked || hitIds.has(e.id)) continue;
        const d = dist(current.x, current.y, e.x, e.y);
        if (d <= s.chainRange && d < nd) { nd = d; next = e; }
      }
      current = next;
    }
    // annotate positions for beams (sim/render use enemy positions at fire time)
    return { hits, kind: "arc", primaryId: primary.id };
  }

  if (tower.type === "frost") {
    hits.push({ enemyId: primary.id, damage: s.damage, slowFactor: s.slowFactor, slowDuration: s.slowDuration });
    for (const e of enemies) {
      if (e.id === primary.id || e.dead || e.leaked) continue;
      if (dist(primary.x, primary.y, e.x, e.y) <= s.slowRadius) {
        hits.push({ enemyId: e.id, damage: 0, slowFactor: s.slowFactor, slowDuration: s.slowDuration });
      }
    }
    return { hits, kind: "frost", primaryId: primary.id };
  }

  if (tower.type === "nova") {
    for (const e of enemies) {
      if (e.dead || e.leaked) continue;
      if (dist(primary.x, primary.y, e.x, e.y) <= s.splashRadius) {
        hits.push({ enemyId: e.id, damage: s.damage });
      }
    }
    return { hits, kind: "nova", primaryId: primary.id };
  }

  // pulse
  hits.push({ enemyId: primary.id, damage: s.damage });
  return { hits, kind: "pulse", primaryId: primary.id };
}
