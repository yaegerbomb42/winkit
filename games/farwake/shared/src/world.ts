import { Finds } from "./finds.ts";
import { alderReach, putSite, type Site } from "./alder.ts";
import { Space } from "./collide.ts";
import { Ground, Terrain } from "./terrain.ts";

export const WORLD_SEED = 4242;
export interface World { terrain: Terrain; ground: Ground; space: Space; site: Site; finds: Finds }
export function makeWorld(seed = WORLD_SEED): World {
  const terrain = new Terrain(seed), ground = new Ground(terrain), space = new Space(ground), site = alderReach(terrain); putSite(space, site); return { terrain, ground, space, site, finds: new Finds(space, terrain) };
}
