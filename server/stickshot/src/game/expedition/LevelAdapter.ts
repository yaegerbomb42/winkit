// LevelAdapter.ts — Converts Procedural Expedition Rooms into Full Level Layouts
// Maps RoomTemplate geometry, door portals, and enemy spawns into StickShot's core engine format.

import type { Level, Platform, Rect, EnemyKind, ThemeId } from "../types.ts";
import type { RoomTemplate, EnemySpawnPoint, RoomDoor } from "./RoomTemplates.ts";
import type { ExpeditionNode } from "./RoomGraph.ts";
import { getSectorHazard } from "../environment/SectorHazards.ts";
import { warnOnce } from "../core/logOnce.ts";

/** A door rect is only usable when every coordinate is finite and w/h > 0. */
function isUsableDoor(d: RoomDoor): boolean {
  return (
    Number.isFinite(d.x) &&
    Number.isFinite(d.y) &&
    Number.isFinite(d.w) &&
    Number.isFinite(d.h) &&
    d.w > 0 &&
    d.h > 0
  );
}

export class ExpeditionLevelAdapter {
  /**
   * Converts an expedition node (template + assigned hazard) to a Level.
   * Prefer this over templateToLevel when the node is available: it carries
   * the node's seeded hazardId through to the Level.
   */
  static nodeToLevel(node: ExpeditionNode, theme: ThemeId = "lab"): Level {
    return ExpeditionLevelAdapter.templateToLevel(node.template, theme, node.hazardId);
  }

  static templateToLevel(template: RoomTemplate, theme: ThemeId = "lab", hazardId?: string): Level {
    const width = Math.max(template.width || 1280, 1280);
    const height = Math.max(template.height || 720, 720);

    // Boundary walls and base floor
    const platforms: Platform[] = [
      // Left boundary wall
      { x: -32, y: 0, w: 32, h: height, oneWay: false },
      // Right boundary wall
      { x: width, y: 0, w: 32, h: height, oneWay: false },
      // Top ceiling
      { x: 0, y: -32, w: width, h: 32, oneWay: false },
      // Platforms from template
      ...template.platforms,
    ];

    // Ensure ground floor exists if none defined
    const hasGround = platforms.some((p) => p.y >= height - 80 && !p.oneWay);
    if (!hasGround) {
      platforms.push({ x: 0, y: height - 64, w: width, h: 64, oneWay: false });
    }

    // Door portals as exit and spawn. Start rooms legitimately have no
    // left door (the player enters from the left edge), so a missing door
    // falls back to the default entry/exit position — but it is logged
    // loudly once per template instead of silently fabricated. A present
    // door with non-finite coordinates is malformed data: throw.
    const leftDoor = template.doors.find((d) => d.side === "left");
    const rightDoor = template.doors.find((d) => d.side === "right");
    if (leftDoor && !isUsableDoor(leftDoor)) {
      throw new Error(
        `[LevelAdapter] template ${template.id}: left door has non-finite coordinates ${JSON.stringify(leftDoor)}`,
      );
    }
    if (rightDoor && !isUsableDoor(rightDoor)) {
      throw new Error(
        `[LevelAdapter] template ${template.id}: right door has non-finite coordinates ${JSON.stringify(rightDoor)}`,
      );
    }
    if (!leftDoor) {
      warnOnce(
        `level-adapter:missing-left-door:${template.id}`,
        `[LevelAdapter] template ${template.id} has no left door; spawn uses the default entry`,
      );
    }
    if (!rightDoor) {
      warnOnce(
        `level-adapter:missing-right-door:${template.id}`,
        `[LevelAdapter] template ${template.id} has no right door; exit uses the default position`,
      );
    }
    const left = leftDoor ?? { x: 48, y: height - 120, w: 32, h: 64 };
    const right = rightDoor ?? { x: width - 80, y: height - 120, w: 32, h: 64 };

    const spawn = { x: left.x + 16, y: left.y + 16 };
    const exit: Rect = { x: right.x, y: right.y, w: right.w, h: right.h };

    // Map spawns to engine format
    const enemySpawns = (template.spawns || []).map((s: EnemySpawnPoint) => ({
      kind: (s.kind || "walker") as EnemyKind,
      x: s.x,
      y: s.y,
      target: false,
    }));

    // Sector hazard: the template's authored hazardZones become live spikes
    // (the engine's existing spike-contact path damages the player), and a
    // hazard id resolves to a Level.hazard entry so the engine/UI can apply
    // the hazard's own tick/slow semantics from SECTOR_HAZARDS. A hazard
    // with no authored zones gets a default floor band in the middle of
    // the room; unknown hazard ids are ignored (no hazard, no spikes).
    const hazardZones: Rect[] = [...(template.hazardZones || [])];
    const hazardDef = hazardId ? getSectorHazard(hazardId) : undefined;
    const hazardZone: Rect | undefined = hazardDef
      ? hazardZones[0] || {
          x: Math.round(width * 0.3),
          y: height - 104,
          w: Math.round(width * 0.4),
          h: 40,
        }
      : undefined;
    const spikes: Rect[] = hazardDef
      ? hazardZones.length > 0
        ? hazardZones
        : hazardZone
          ? [hazardZone]
          : []
      : hazardZones;

    return {
      theme,
      width,
      height,
      spawn,
      exit,
      platforms,
      spikes,
      hazard: hazardDef && hazardZone ? { id: hazardDef.id, zone: hazardZone } : undefined,
      enemySpawns,
      // Template chests become live pickups (alternating health / armor):
      // before this, the adapter dropped every chest on the floor and a
      // room's authored loot never reached the sim.
      pickups: [
        { kind: "health", x: width / 2 - 40, y: height - 100 },
        { kind: "armor", x: width / 2 + 40, y: height - 100 },
        ...(template.chests ?? []).map((c, i) => ({
          kind: (i % 2 === 0 ? "health" : "armor") as "health" | "armor",
          x: c.x + c.w / 2,
          y: c.y + c.h / 2,
        })),
      ],
      // Template destructibles become visible crate props, render-only by
      // design: there is no destructible sim (the DestructibleManager was
      // removed in hardening — it was never populated from a Level, so its
      // bullet-blocking and render iterations always ran over an empty set).
      // Crates render where the template authored them instead of vanishing.
      props: [
        { kind: "lamp", x: 120, y: height - 120, w: 24, h: 48 },
        { kind: "crate", x: width - 160, y: height - 96, w: 32, h: 32 },
        ...(template.destructibles ?? []).map((d) => ({
          kind: "crate" as const,
          x: d.x,
          y: d.y,
          w: d.w,
          h: d.h,
        })),
      ],
      plates: [],
      gates: [],
      waves: [],
      events: [],
    };
  }
}
