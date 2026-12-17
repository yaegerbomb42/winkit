// EndlessManager.ts — Manages Wave Escalation, Dynamic Supply Drops & Arena Boss Spawns
// Drives the Endless Survival Mode with scaling multipliers for enemy health and speed.

import { SurvivalEngine } from "./AdditionalModes.ts";
import { EventBus } from "../core/EventBus.ts";

export interface EndlessState {
  currentWave: number;
  totalKills: number;
  score: number;
  supplyDropsSpawned: number;
  isBossWave: boolean;
  spawnQueue: { kind: string; x: number; y: number }[];
}

export class EndlessManager {
  private state: EndlessState;

  constructor() {
    this.state = {
      currentWave: 1,
      totalKills: 0,
      score: 0,
      supplyDropsSpawned: 0,
      isBossWave: false,
      spawnQueue: [],
    };
  }

  startNextWave(): { wave: number; isBossWave: boolean; enemyCount: number; dropSupply: boolean } {
    const wave = this.state.currentWave;
    const isBoss = wave > 0 && wave % 5 === 0;
    this.state.isBossWave = isBoss;

    const dropSupply = wave > 0 && wave % 3 === 0 || isBoss;
    if (dropSupply) {
      this.state.supplyDropsSpawned += 1;
    }

    const enemyCount = 5 + wave * 2;
    this.state.currentWave += 1;

    EventBus.emit("endless:wave_start", {
      wave,
      isBoss,
      enemyCount,
    });

    return {
      wave,
      isBossWave: isBoss,
      enemyCount,
      dropSupply,
    };
  }

  onEnemyKilled(isBoss = false): void {
    this.state.totalKills += 1;
    const waveMultiplier = 1 + (this.state.currentWave - 1) * 0.15;
    const pts = Math.round((isBoss ? 2500 : 100) * waveMultiplier);
    this.state.score += pts;

    EventBus.emit("endless:score_update", {
      score: this.state.score,
      totalKills: this.state.totalKills,
    });
  }

  getState(): EndlessState {
    return { ...this.state };
  }
}
