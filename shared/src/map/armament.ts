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
  const seen = new Map<ItemKind, number>();
  return items.map((it) => { const turns = TURNS[it.kind]; if (!turns) return it; const n = seen.get(it.kind) ?? 0; seen.set(it.kind, n + 1); return { ...it, kind: turns[n % turns.length]! }; });
}
