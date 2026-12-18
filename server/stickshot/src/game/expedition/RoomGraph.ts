// RoomGraph.ts — Graph-Based Procedural Expedition Generator
// Assembles connected rooms from templates with validated paths, secret branches, merchants, and boss arenas.

import {
  ROOM_TEMPLATES,
  pickWeightedTemplate,
  type RoomTemplate,
  type RoomCategory,
} from './RoomTemplates.ts';
import { SeededRandom } from '../core/SeededRandom.ts';
import { SECTOR_HAZARD_IDS } from '../environment/SectorHazards.ts';

/**
 * Single-roll category table: cumulative upper bounds in [0, 1).
 * The original 8 rolled categories keep their historical shares (combat
 * trimmed to make room); the 6 Wave 1 categories (ambush, gauntlet, vault,
 * vertical, low_grav, arena), extraction, and the 4 legacy categories that
 * never rolled (weapon_lab, medical_station, secret_room, rescue_room —
 * wired in by the Worker 2 systems verification) take the freed mass.
 * Shares were validated by simulation: seeds 100–399 still reach every
 * Wave 1 template in the original 8 categories, and seeds 100–999 reach
 * every Wave 1 template in all 19 picked categories.
 */
const CATEGORY_ROLL: Array<{ upTo: number; category: RoomCategory }> = [
  { upTo: 0.09, category: 'combat' },
  { upTo: 0.17, category: 'sniper_gauntlet' },
  { upTo: 0.25, category: 'treasure_vault' },
  { upTo: 0.33, category: 'survival_arena' },
  { upTo: 0.39, category: 'platform_challenge' },
  { upTo: 0.44, category: 'explosive_challenge' },
  { upTo: 0.5, category: 'elite' },
  { upTo: 0.56, category: 'puzzle_room' },
  { upTo: 0.61, category: 'ambush' },
  { upTo: 0.65, category: 'gauntlet' },
  { upTo: 0.69, category: 'vault' },
  { upTo: 0.73, category: 'vertical' },
  { upTo: 0.76, category: 'low_grav' },
  { upTo: 0.79, category: 'arena' },
  { upTo: 0.83, category: 'weapon_lab' },
  { upTo: 0.87, category: 'medical_station' },
  { upTo: 0.91, category: 'secret_room' },
  { upTo: 0.95, category: 'rescue_room' },
  { upTo: 1.0, category: 'extraction' },
];

export interface ExpeditionNode {
  id: string;
  floor: number;
  category: RoomCategory;
  template: RoomTemplate;
  connections: string[]; // Node IDs this room connects to
  cleared: boolean;
  isSecret?: boolean;
  /** Sector hazard id (see SECTOR_HAZARDS) active in this room, if any. */
  hazardId?: string;
}

export interface ExpeditionGraph {
  seed: number;
  startNodeId: string;
  bossNodeId: string;
  nodes: Record<string, ExpeditionNode>;
}

export class ExpeditionGenerator {
  /**
   * Maps a single seeded roll in [0, 1) to a room category via CATEGORY_ROLL.
   * Pure function of the roll, so boundary behavior is unit-testable.
   */
  static rollCategory(roll: number): RoomCategory {
    for (const entry of CATEGORY_ROLL) {
      if (roll < entry.upTo) return entry.category;
    }
    return 'extraction';
  }

  /**
   * Seeded template pick for one node: weighted pick within the rolled
   * category, honoring per-template `weight` / `minFloor` gating via
   * `pickWeightedTemplate`. Some categories have no floor-1-eligible
   * templates at all (ambush/gauntlet/vault/vertical gate at floor 2,
   * low_grav at floor 3), so an empty pool falls back to a weighted combat
   * pick — generation never stalls and never throws on an empty pool.
   * Last resort (unreachable in practice: combat always has floor-1
   * templates) is any template eligible on this floor. Callers must use
   * the returned template's own category for the node, since a fallback
   * pick may differ from the rolled category.
   */
  static pickNodeTemplate(
    category: RoomCategory,
    floor: number,
    rng: SeededRandom,
  ): RoomTemplate {
    const direct = pickWeightedTemplate(category, floor, rng.next());
    if (direct) return direct;
    const combat = pickWeightedTemplate('combat', floor, rng.next());
    if (combat) return combat;
    const anyEligible = Object.values(ROOM_TEMPLATES).filter(
      (t) => (t.minFloor ?? 1) <= floor,
    );
    return rng.choice(anyEligible);
  }

  static generate(seed: number = Date.now(), totalDepth: number = 5): ExpeditionGraph {
    const rng = new SeededRandom(seed);
    const nodes: Record<string, ExpeditionNode> = {};

    // 1. Create Start Node — seeded pick across every start template, so
    // the staging areas (start_1..6 + start_staging_area) all generate
    // instead of one hardcoded room.
    const startPool = Object.values(ROOM_TEMPLATES).filter((t) => t.category === 'start');
    const startTemplate = rng.choice(startPool);
    const startNode: ExpeditionNode = {
      id: 'node_0_start',
      floor: 0,
      category: 'start',
      template: startTemplate,
      connections: [],
      cleared: true,
    };
    nodes[startNode.id] = startNode;

    let previousLayer = [startNode.id];

    // 2. Generate Intermediate Layers
    for (let floor = 1; floor < totalDepth; floor++) {
      const currentLayer: string[] = [];
      const layerSize = floor === totalDepth - 1 ? 1 : rng.rangeInt(2, 3); // funnel towards single boss room

      for (let i = 0; i < layerSize; i++) {
        let category: RoomCategory = 'combat';

        // Single seeded roll per node: the old code called rng.next() twice
        // (sniper then treasure), so treasure actually rolled at ~13%, not 20%.
        const r = rng.next();
        if (floor === totalDepth - 2 && i === 0) {
          category = 'merchant';
        } else {
          category = ExpeditionGenerator.rollCategory(r);
        }

        // Weighted seeded pick within the category, honoring per-template
        // weight / minFloor gating. The pick may fall back (e.g. ambush
        // rolled on floor 1 has no eligible templates), so the node's
        // category follows the template that was actually picked.
        const template = ExpeditionGenerator.pickNodeTemplate(category, floor, rng);
        category = template.category;

        const nodeId = `node_${floor}_${i}`;
        const node: ExpeditionNode = {
          id: nodeId,
          floor,
          category,
          template,
          connections: [],
          cleared: false,
        };
        // Sector hazard: ~25% of non-start/non-boss nodes carry one, rolled
        // on the run's seeded rng so assignment is deterministic per seed.
        // Start and boss nodes are always hazard-free.
        if (rng.next() < 0.25) {
          node.hazardId = rng.choice(SECTOR_HAZARD_IDS);
        }
        nodes[nodeId] = node;
        currentLayer.push(nodeId);
      }

      // Connect previous layer to current layer (guaranteed path connectivity)
      for (const prevId of previousLayer) {
        // connect each previous node to at least one current node
        const targetId = rng.choice(currentLayer);
        nodes[prevId].connections.push(targetId);
      }

      // Ensure every current layer node has at least one incoming connection
      for (const currId of currentLayer) {
        const hasIncoming = previousLayer.some(p => nodes[p].connections.includes(currId));
        if (!hasIncoming) {
          const parentId = rng.choice(previousLayer);
          nodes[parentId].connections.push(currId);
        }
      }

      previousLayer = currentLayer;
    }

    // 3. Boss Node — seeded pick across every boss arena, so the 17
    // boss_N arenas generate instead of only the colosseum.
    const bossPool = Object.values(ROOM_TEMPLATES).filter((t) => t.category === 'boss');
    const bossTemplate = rng.choice(bossPool);
    const bossNodeId = `node_${totalDepth}_boss`;
    const bossNode: ExpeditionNode = {
      id: bossNodeId,
      floor: totalDepth,
      category: 'boss',
      template: bossTemplate,
      connections: [],
      cleared: false,
    };
    nodes[bossNodeId] = bossNode;

    for (const prevId of previousLayer) {
      nodes[prevId].connections.push(bossNodeId);
    }

    return {
      seed,
      startNodeId: startNode.id,
      bossNodeId,
      nodes,
    };
  }

  /** Validates that there exists a valid, unbroken path from start to boss */
  static validateConnectivity(graph: ExpeditionGraph): boolean {
    const visited = new Set<string>();
    const queue = [graph.startNodeId];

    while (queue.length > 0) {
      // shift() on a non-empty queue always yields a value; the explicit
      // guard keeps the type honest instead of asserting it.
      const curr = queue.shift();
      if (curr === undefined) break;
      if (curr === graph.bossNodeId) return true;
      visited.add(curr);

      const node = graph.nodes[curr];
      if (node) {
        for (const nextId of node.connections) {
          if (!visited.has(nextId)) {
            queue.push(nextId);
          }
        }
      }
    }

    return false;
  }
}
