// AnalyticsTelemetry.ts — Anonymous In-Game Performance & Run Telemetry
// Tracks combat accuracy, headshot ratios, floor clear times, deaths, and weapon popularity without external network calls.

export interface RunTelemetrySnapshot {
  timestamp: number;
  operativeId: string;
  weaponId: string;
  floorsCleared: number;
  shotsFired: number;
  shotsLanded: number;
  headshots: number;
  damageDealt: number;
  damageTaken: number;
  enemiesEliminated: number;
  bossesDefeated: number;
  outcome: "extracted" | "kia" | "abandoned";
}

export class AnalyticsTelemetry {
  private static localLogs: RunTelemetrySnapshot[] = [];

  static recordRun(snapshot: RunTelemetrySnapshot): void {
    this.localLogs.push(snapshot);
    if (this.localLogs.length > 50) {
      this.localLogs.shift(); // keep last 50 runs in rolling memory
    }
  }

  static getMetricsSummary(): {
    totalRuns: number;
    avgAccuracy: number;
    headshotRatio: number;
    killCount: number;
  } {
    if (this.localLogs.length === 0) {
      return { totalRuns: 0, avgAccuracy: 0, headshotRatio: 0, killCount: 0 };
    }

    let totalShots = 0;
    let totalHits = 0;
    let totalHeadshots = 0;
    let totalKills = 0;

    for (const r of this.localLogs) {
      totalShots += r.shotsFired;
      totalHits += r.shotsLanded;
      totalHeadshots += r.headshots;
      totalKills += r.enemiesEliminated;
    }

    const avgAccuracy = totalShots > 0 ? Math.round((totalHits / totalShots) * 100) : 0;
    const headshotRatio = totalHits > 0 ? Math.round((totalHeadshots / totalHits) * 100) : 0;

    return {
      totalRuns: this.localLogs.length,
      avgAccuracy,
      headshotRatio,
      killCount: totalKills,
    };
  }

  static clear(): void {
    this.localLogs = [];
  }
}
