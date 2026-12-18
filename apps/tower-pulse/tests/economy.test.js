import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createEconomy, spend, earn, awardKill, applyLeak,
  waveClearBonus, interestOn, earlyCallBonus, START_GOLD,
} from "../src/economy.js";
import { createEnemy } from "../src/enemies.js";
import { createTower } from "../src/towers.js";
import { generateMap } from "../src/grid.js";
import {
  createGame, placeTower, upgradeTower, sellTower, towerAt,
} from "../src/sim.js";
import { checkPlacement } from "../src/path.js";

test("starting economy is sane and spend cannot overspend", () => {
  const eco = createEconomy();
  assert.equal(eco.gold, START_GOLD);
  assert.equal(spend(eco, START_GOLD + 1), false);
  assert.equal(eco.gold, START_GOLD, "gold unchanged after failed spend");
  assert.equal(spend(eco, 50), true);
  assert.equal(eco.gold, START_GOLD - 50);
});

test("kill bounty pays the enemy bounty and score", () => {
  const eco = createEconomy();
  const g = eco.gold;
  const grunt = createEnemy("grunt", 1, { id: 1 });
  const pts = awardKill(eco, grunt, 1);
  assert.equal(eco.gold, g + grunt.bounty);
  assert.equal(eco.kills, 1);
  assert.ok(pts > 0 && eco.score >= pts);
});

test("leaks cost lives (clamped at zero) and are counted", () => {
  const eco = createEconomy();
  const boss = createEnemy("boss", 1, { id: 1 }); // damage 10
  applyLeak(eco, boss);
  assert.equal(eco.lives, 10);
  applyLeak(eco, boss);
  applyLeak(eco, boss);
  assert.equal(eco.lives, 0);
  assert.equal(eco.leaks, 3);
});

test("wave-clear bonus, interest (with cap) and early-call bonus", () => {
  assert.ok(waveClearBonus(10) > waveClearBonus(1));
  assert.equal(interestOn(1000), 50);
  assert.equal(interestOn(100000), 60, "interest capped");
  assert.equal(interestOn(0), 0);
  assert.equal(earlyCallBonus(0), 0);
  assert.equal(earlyCallBonus(-5), 0);
  assert.equal(earlyCallBonus(10), 30);
  assert.equal(earlyCallBonus(1000), 40, "early-call bonus capped");
});

test("earn never goes negative", () => {
  const eco = createEconomy();
  earn(eco, -500);
  assert.ok(eco.gold >= 0);
});

function firstBuildableSpot(state) {
  for (const p of state.path) {
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const x = p.x + dx, y = p.y + dy;
      if (checkPlacement(state.grid, x, y, new Set()).ok) return { x, y };
    }
  }
  throw new Error("no buildable spot in test map");
}

test("sim: selling refunds 70% of total invested", () => {
  const { grid } = generateMap("economy-sim-seed");
  const state = createGame({ grid, seed: "economy-sim-seed", autoStart: false });
  const spot = firstBuildableSpot(state);
  const goldBefore = state.eco.gold;
  const placed = placeTower(state, "pulse", spot.x, spot.y);
  assert.ok(placed.ok);
  assert.equal(state.eco.gold, goldBefore - 50);
  const sold = sellTower(state, placed.tower.id);
  assert.ok(sold.ok);
  assert.equal(sold.refund, 35);
  assert.equal(state.eco.gold, goldBefore - 15);
  assert.equal(towerAt(state, spot.x, spot.y), null);
});

test("sim: upgrade spends the level cost exactly once, cannot overspend", () => {
  const { grid } = generateMap("economy-sim-seed-2");
  const state = createGame({ grid, seed: "s", autoStart: false });
  const spot = firstBuildableSpot(state);
  const placed = placeTower(state, "pulse", spot.x, spot.y);
  assert.ok(placed.ok);
  const g = state.eco.gold;
  const up = upgradeTower(state, placed.tower.id);
  assert.ok(up.ok);
  assert.equal(state.eco.gold, g - 65);
  assert.equal(placed.tower.level, 2);
  assert.equal(placed.tower.invested, 50 + 65);
  // drain gold and confirm upgrade refuses without charging
  state.eco.gold = 10;
  const blocked = upgradeTower(state, placed.tower.id);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "insufficient-gold");
  assert.equal(state.eco.gold, 10);
  assert.equal(placed.tower.level, 2);
});

test("sim: placement refuses when gold is insufficient and charges nothing", () => {
  const { grid } = generateMap("economy-sim-seed-3");
  const state = createGame({ grid, seed: "s", autoStart: false });
  state.eco.gold = 10;
  const spot = firstBuildableSpot(state);
  const r = placeTower(state, "nova", spot.x, spot.y); // costs 155
  assert.equal(r.ok, false);
  assert.equal(r.reason, "insufficient-gold");
  assert.equal(state.eco.gold, 10);
  assert.equal(state.towers.length, 0);
});
