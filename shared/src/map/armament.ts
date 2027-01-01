import type { ItemKind } from "../constants";
import type { ItemSpot } from "./builder";

/*
 * Which gun lies where. The places were laid out for the first dozen weapons; the later ones take turns with
 * whichever of those does the most similar job, so a room for close fighting still arms you for one.
 */
const TURNS: Readonly<Partial<Record<ItemKind, readonly ItemKind[]>>> = {
  rifle: ["rifle", "burst", "lmg", "quarrel"], smg: ["smg", "machine", "carbine", "whisper", "needle"], shotgun: ["shotgun", "double", "slug"], marksman: ["marksman", "lever", "saddle"],
  tomahawk: ["tomahawk", "crossbow", "stars"], pistol: ["pistol", "smoker"], bow: ["bow", "blowdart", "stars"], minigun: ["minigun", "rivet"], sniper: ["sniper", "rail", "skyglass", "sixfoot", "coil"], revolver: ["revolver", "desert"], launcher: ["launcher", "stitch"],
};
/** The same places, with the guns dealt out. The same map always deals the same way. */
export function dealt(items: readonly ItemSpot[]): ItemSpot[] {
  const groups = new Map<ItemKind, ItemSpot[]>();
  const guns: ItemSpot[] = [];
  const result = items.map((it) => {
    const turns = TURNS[it.kind];
    if (!turns) return it;
    let group = groups.get(it.kind);
    if (!group) groups.set(it.kind, group = []);
    const gun = { ...it, kind: turns[group.length % turns.length]! };
    group.push(gun);
    guns.push(gun);
    return gun;
  });

  // Map construction only. Count neighbours across families too (e.g. both bows
  // and tomahawks can deal stars). Floors of the same building share a neighbourhood.
  const radius = 60;
  const nearby = new Map<ItemSpot, ItemSpot[]>();
  for (const a of guns) {
    nearby.set(a, guns.filter(b => a !== b && (a.x - b.x) ** 2 + (a.z - b.z) ** 2 < radius ** 2));
  }
  function penalty(at: ItemSpot, kind: ItemKind, except?: ItemSpot): number {
    let count = 0;
    for (const b of nearby.get(at)!) {
      if (b === except || b.kind !== kind) continue;
      const d2 = (at.x - b.x) ** 2 + (at.z - b.z) ** 2;
      count += d2 < 25 ** 2 ? 4 : d2 < 40 ** 2 ? 2 : 1;
    }
    return count;
  }

  // Exchange within the original family only. Each swap reduces the total
  // penalty, with close repeats weighted most heavily. Stable iteration breaks ties identically on server and client.
  for (const group of groups.values()) {
    for (const a of group) {
      const before = penalty(a, a.kind);
      if (!before) continue;
      let best: ItemSpot | undefined, gain = 0;
      for (const b of group) {
        if (a.kind === b.kind) continue;
        const saved = before + penalty(b, b.kind) - penalty(a, b.kind, b) - penalty(b, a.kind, a);
        if (saved > gain) { best = b; gain = saved; }
      }
      if (best) [a.kind, best.kind] = [best.kind, a.kind];
    }
  }
  return result;
}
