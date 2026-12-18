// Economy: gold, lives, bounties, bonuses, interest. Pure, no DOM.
import { sellValue } from "./towers.js";

export const START_GOLD = 240;
export const START_LIVES = 20;
export const INTEREST_RATE = 0.05;
export const INTEREST_CAP = 60;

export function createEconomy() {
  return { gold: START_GOLD, lives: START_LIVES, score: 0, kills: 0, leaks: 0 };
}

export function canAfford(eco, cost) { return eco.gold >= cost; }

export function spend(eco, cost) {
  if (cost < 0 || eco.gold < cost) return false;
  eco.gold -= cost;
  return true;
}

export function earn(eco, amount) {
  eco.gold += Math.max(0, Math.floor(amount));
  return eco.gold;
}

// Score for a kill: bounty-based, boss bonus, wave-scaled lightly.
export function killScore(enemy, wave) {
  let s = enemy.bounty * 10;
  if (enemy.type === "boss") s += 1000;
  return s + wave;
}

export function awardKill(eco, enemy, wave) {
  earn(eco, enemy.bounty);
  eco.kills += 1;
  const pts = killScore(enemy, wave);
  eco.score += pts;
  return pts;
}

export function applyLeak(eco, enemy) {
  eco.lives = Math.max(0, eco.lives - enemy.damage);
  eco.leaks += 1;
  return eco.lives;
}

// Wave-clear bonus grows with wave.
export function waveClearBonus(wave) {
  return 20 + wave * 4;
}

// Interest on banked gold at wave clear, capped.
export function interestOn(gold) {
  return Math.min(INTEREST_CAP, Math.floor(Math.max(0, gold) * INTEREST_RATE));
}

// Calling the next wave early converts remaining countdown into gold.
export function earlyCallBonus(secondsRemaining) {
  if (!(secondsRemaining > 0)) return 0;
  return Math.min(40, Math.floor(secondsRemaining) * 3);
}

// Award wave-clear economics once. Returns { bonus, interest }.
export function awardWaveClear(eco, wave, livesBonus = 0) {
  const bonus = waveClearBonus(wave);
  const interest = interestOn(eco.gold);
  earn(eco, bonus + interest + livesBonus);
  eco.score += 100 + wave * 25;
  return { bonus, interest };
}

export function sellRefund(tower) { return sellValue(tower); }

export function awardSell(eco, tower) {
  const refund = sellValue(tower);
  earn(eco, refund);
  return refund;
}
