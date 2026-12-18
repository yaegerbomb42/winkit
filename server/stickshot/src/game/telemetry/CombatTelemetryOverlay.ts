// CombatTelemetryOverlay.ts — Real-Time In-Game Combat Performance HUD
// Renders dynamic DPS meters, streak kill counters, combo gauges, and telemetry notifications onto the screen.

import type { Cam } from "../draw.ts";

export interface CombatStatsSnapshot {
  dps: number;
  comboCount: number;
  comboTimer: number;
  streakCount: number;
  headshotStreak: number;
}

export class CombatTelemetryOverlay {
  static drawOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, stats: CombatStatsSnapshot): void {
    if (stats.comboCount <= 1 && stats.streakCount <= 1 && stats.dps <= 0) return;

    ctx.save();
    ctx.font = "bold 13px Outfit, sans-serif";
    ctx.textAlign = "right";

    let y = 80;

    // Combo indicator
    if (stats.comboCount > 1) {
      ctx.fillStyle = "#f3c760";
      ctx.fillText(`${stats.comboCount}x COMBO`, w - 24, y);
      y += 18;
    }

    // Streak indicator
    if (stats.streakCount > 2) {
      ctx.fillStyle = "#ff4d6d";
      ctx.fillText(`STREAK: ${stats.streakCount} KILLS`, w - 24, y);
      y += 18;
    }

    // Headshot streak
    if (stats.headshotStreak > 1) {
      ctx.fillStyle = "#00f5d4";
      ctx.fillText(`🎯 ${stats.headshotStreak} HEADSHOTS`, w - 24, y);
      y += 18;
    }

    // DPS meter
    if (stats.dps > 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
      ctx.font = "11px Outfit, sans-serif";
      ctx.fillText(`${Math.round(stats.dps)} DPS`, w - 24, y);
    }

    ctx.restore();
  }
}
