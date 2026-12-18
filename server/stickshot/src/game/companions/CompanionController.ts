// CompanionController.ts — Autonomous Tactical Drone AI & Support Ability Controller
// Manages drone hovering physics, target acquisition, automated pulse fire, and defensive barrier projection.

import { companionDefFor, type CompanionDef } from "./CompanionRegistry.ts";
import { EventBus } from "../core/EventBus.ts";
import type { Enemy } from "../types.ts";

export interface CompanionState {
  def: CompanionDef;
  x: number;
  y: number;
  currentHp: number;
  cooldownTimer: number;
  targetId: string | null;
  activeBarrier: boolean;
}

export class CompanionController {
  public state: CompanionState | null = null;

  constructor(companionId: string = "combat_drone") {
    const def = companionDefFor(companionId);
    this.state = {
      def,
      x: 0,
      y: 0,
      currentHp: def.hp,
      cooldownTimer: 0,
      targetId: null,
      activeBarrier: false,
    };
  }

  update(dt: number, playerPos: { x: number; y: number; facing: number }, enemies: Enemy[]): { fireTarget?: { x: number; y: number } } {
    if (!this.state) return {};

    // 1. Hover smoothly near operative's shoulder
    const targetX = playerPos.x - playerPos.facing * 24;
    const targetY = playerPos.y - 48;
    this.state.x += (targetX - this.state.x) * (1 - Math.exp(-8 * dt));
    this.state.y += (targetY - this.state.y) * (1 - Math.exp(-8 * dt));

    if (this.state.cooldownTimer > 0) {
      this.state.cooldownTimer -= dt;
    }

    // 2. Combat / Targeting Routine
    if (this.state.def.role === "combat" || this.state.def.role === "hunter") {
      if (this.state.cooldownTimer <= 0) {
        // Find nearest alive enemy within 400px
        let nearest: Enemy | null = null;
        let nearestDist = 400;

        for (const e of enemies) {
          if (!e.alive) continue;
          const dx = e.x + e.w / 2 - this.state.x;
          const dy = e.y + e.h / 2 - this.state.y;
          const dist = Math.hypot(dx, dy);
          if (dist < nearestDist) {
            nearest = e;
            nearestDist = dist;
          }
        }

        if (nearest) {
          this.state.cooldownTimer = this.state.def.cooldown;
          return {
            fireTarget: {
              x: nearest.x + nearest.w / 2,
              y: nearest.y + nearest.h / 2,
            },
          };
        }
      }
    }

    return {};
  }
}
