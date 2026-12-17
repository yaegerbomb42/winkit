// FreeRun.ts — Free mode: the ExpeditionEngine run loop, made infinite.
//
// The expedition generator builds a finite 5-floor graph that ends at a
// boss node. Free mode keeps the world going: when the boss node is
// cleared, a fresh seeded graph is generated for the next sector cycle and
// spliced into the live run (same HP / armor / augments / credits), with
// floors continuing upward (5, 10, 15, ...). Nothing inside
// ExpeditionEngine or RoomGraph changes — this manager only drives their
// public API (run state is a public field) from the run layer in main.ts.
//
// Seeds are derived from the run seed + cycle (SeededRandom throughout;
// no Math.random, no Date.now), so a Free run is deterministic per seed.

import { ExpeditionEngine } from "../expedition/ExpeditionEngine.ts";
import { ExpeditionGenerator, type ExpeditionNode } from "../expedition/RoomGraph.ts";

/** Floors per sector cycle (matches ExpeditionGenerator.generate's depth). */
export const FREE_CYCLE_FLOORS = 5;

/** Deterministic per-cycle seed stride. */
const CYCLE_SEED_STRIDE = 7919;

export class FreeRunManager {
  /** Sectors completed (boss nodes cleared). */
  cycle = 0;
  /** Boss cores earned this run — banked into the save at session end. */
  bossCores = 0;
  /** Total rooms cleared across all cycles (for the run summary). */
  roomsCleared = 0;

  /**
   * Boss node cleared: award the core, generate the next sector cycle,
   * and return its start node. The run never ends — there is no final room.
   * Returns null when there is no live run.
   */
  onBossCleared(engine: ExpeditionEngine): ExpeditionNode | null {
    if (!engine.run) return null;
    this.bossCores += 1;
    this.cycle += 1;
    return this.extendRun(engine);
  }

  /**
   * Splice a fresh generated graph into the live run, continuing floors
   * upward. Player state (HP / armor / augments / credits) is untouched.
   */
  extendRun(engine: ExpeditionEngine): ExpeditionNode | null {
    const run = engine.run;
    if (!run) return null;
    const offset = FREE_CYCLE_FLOORS * this.cycle;
    const graph = ExpeditionGenerator.generate(run.seed + this.cycle * CYCLE_SEED_STRIDE, FREE_CYCLE_FLOORS);
    for (const node of Object.values(graph.nodes)) node.floor += offset;
    run.graph = graph;
    run.currentNodeId = graph.startNodeId;
    run.floor = offset;
    run.status = "active";
    return graph.nodes[graph.startNodeId] ?? null;
  }
}

/** User-facing copy for the mode-select screen (no "Expedition" anywhere). */
export const FREE_MODE_COPY = {
  name: "Free",
  tagline: "Infinite procedural world",
  detail:
    "A procedurally generated world that never ends — clear a sector boss and the Zone generates the next one. Cool kills are recorded to your killcam vault.",
};
