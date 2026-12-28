import type { MapBuilder } from "./builder";
import { bathroom, bed, bookcase, bunk, counter, dining, dresser, fridge, gondola, lockers, lowTable, mapTable, picture, plant, radios, rug, sofa, television, till, wardrobe, workplace } from "./furniture";
import { ammoBoxes, crate, shelf } from "./props";

export type RoomKind = "kitchen" | "living" | "bedroom" | "bath" | "study" | "office" | "meeting" | "lobby" | "shop" | "store" | "ops" | "bunks";
/** The part of a room that may be filled: from the back wall at `z0` south to `z1`, where people walk past. */
export interface Room {
  x0: number; x1: number; z0: number; z1: number; y: number;
  /** Which end is an outside wall. Corners there have no window, so tall pieces go in them. */
  outer: -1 | 1;
  /** Whether the other end is a wall too, and not the way in. */
  inner: boolean;
}
type Layout = (b: MapBuilder, r: Room, at: (t: number) => number, side: number, v: number) => void;
const width = (r: Room) => r.x1 - r.x0, depth = (r: Room) => r.z1 - r.z0;

/* `at(t)` is t metres in from the outside wall, and a piece on that wall faces `side`; -side is the wall opposite. */
const LAYOUTS: Record<RoomKind, Layout> = {
  kitchen(b, r, at, side, v) {
    const w = width(r), len = Math.min(3.6, w - 1.2); fridge(b, at(0.4), r.z0, 0, r.y); counter(b, at(0.85 + len / 2), r.z0, 0, len, r.y, v);
    if (depth(r) > 3 && w > 3.6) dining(b, at(Math.min(2.3, w / 2)), r.z0 + 2.3, 0, r.y, v); if (r.inner && w > 5.4) bookcase(b, at(w), r.z0 + 1.1, -side, 1.1, r.y, v);
  },
  living(b, r, at, side, v) {
    const w = width(r), z = r.z0 + Math.min(1.7, depth(r) / 2), back = Math.min(w, 3.7); television(b, at(0), z, side, r.y); sofa(b, at(back), z, -side, r.y, v, 1.9); rug(b, at(back / 2 + 0.1), z, Math.min(2.2, back - 0.9), 1.7, r.y, v);
    if (back > 3) lowTable(b, at(back / 2 + 0.2), z, Math.PI / 2, r.y, v); bookcase(b, at(0.5), r.z0, 0, 0.9, r.y, v); if (w > 5) { sofa(b, at(4.9), r.z0 + 0.05, 0, r.y, v + 1, 0.95); plant(b, at(w - 0.3), r.z0 + 0.3, 0, r.y); }
  },
  bedroom(b, r, at, side, v) {
    const w = width(r), x = at(Math.max(2.2, Math.min(w / 2, 3))); bed(b, x, r.z0 + 0.02, 0, r.y, v); wardrobe(b, at(0.5), r.z0, 0, r.y, v); rug(b, x, r.z0 + 2, 2.3, 1.3, r.y, v + 1);
    if (depth(r) > 3) dresser(b, at(0), r.z0 + 2.5, side, r.y, v); if (r.inner && w > 4.6) { workplace(b, at(w), r.z0 + 1.2, -side, r.y, v); picture(b, at(w), r.z0 + 1.2, -side, 0.8, r.y, v, 1.75); }
  },
  bath(b, r, at, side, v) { const w = width(r); bathroom(b, at(1.55), r.z0, 0, r.y); if (w > 4) { dresser(b, at(3.9), r.z0, 0, r.y, v); plant(b, at(w - 0.4), r.z0 + 0.35, 0, r.y); } if (r.inner && w > 4.6) wardrobe(b, at(w), r.z0 + 1.6, -side, r.y, v); },
  study(b, r, at, side, v) {
    const w = width(r); bookcase(b, at(0.5), r.z0, 0, 0.9, r.y, v); workplace(b, at(Math.min(2.4, w - 0.9)), r.z0, 0, r.y, v); if (w > 4) { sofa(b, at(3.9), r.z0 + 0.05, 0, r.y, v, 0.95); rug(b, at(3), r.z0 + 1.9, 2.4, 1.5, r.y, v); }
    if (r.inner) for (let i = 0; i < (depth(r) > 3 ? 2 : 1); i++) bookcase(b, at(w), r.z0 + 0.65 + i * 1.12, -side, 1.1, r.y, v + i + 1); if (w > 6) plant(b, at(5.2), r.z0 + 0.3, 0, r.y);
  },
  office(b, r, at, side, v) {
    const w = width(r), n = Math.floor((w - 1.2) / 1.7); lockers(b, at(0.5), r.z0, 0, 2, r.y, 0x7b8284); for (let i = 0; i < n; i++) workplace(b, at(1.85 + i * 1.7), r.z0, 0, r.y, v + i);
    if (depth(r) > 3.3) for (let i = 0; i < Math.min(2, n); i++) workplace(b, at(1.2 + i * 1.7), r.z0 + 2.55, 0, r.y, v + i + 2); if (r.inner && w > 4) bookcase(b, at(w), r.z0 + 1.5, -side, 1.1, r.y, v);
  },
  meeting(b, r, at, side, v) {
    const w = width(r), x = at(w / 2), z = r.z0 + Math.min(2, depth(r) / 2 + 0.1); if (w > 4.2) for (const s of [-0.76, 0.76]) dining(b, x + s, z, 0, r.y, 0); else dining(b, x, z, 0, r.y, 0); rug(b, x, z, Math.min(w - 0.4, 3.8), 2.1, r.y, v);
    plant(b, at(0.3), r.z0 + 0.3, 0, r.y); if (r.inner) television(b, at(w), z, -side, r.y);
  },
  lobby(b, r, at, side, v) {
    const w = width(r), z = r.z0 + Math.min(1.8, depth(r) / 2); sofa(b, at(0), z, side, r.y, v, 1.9); lowTable(b, at(1.35), z, Math.PI / 2, r.y, v); rug(b, at(1.3), z, 2.2, 2.2, r.y, v); plant(b, at(0.3), r.z0 + 0.3, 0, r.y); if (w > 3.2) { till(b, at(w - 1.1), r.z0 + 0.7, 0, r.y); picture(b, at(w - 1), r.z0, 0, 0.7, r.y, v, 2.55); }
  },
  shop(b, r, at, side, v) {
    const w = width(r), n = Math.max(1, Math.floor((w - 1) / 1.9)), len = Math.min(2.4, depth(r) - 1.1); for (let i = 0; i < n; i++) gondola(b, at(1.5 + i * 1.9), r.z0 + 1, 0, len, r.y, v + i); fridge(b, at(0.38), r.z0 + 0.02, 0, r.y);
    if (r.inner && w > 5) till(b, at(w), r.z0 + 1.2, -side, r.y);
  },
  store(b, r, at, side, v) {
    const w = width(r), z = r.z0 + 0.32; shelf(b, Math.min(at(0.9), at(3)), Math.max(at(0.9), at(3)), r.z0 + 0.06, z + 0.26, r.y, 2); for (let i = 0; i < 4; i++) b.box(at(1.2 + i * 0.5), r.y + [0.28, 1.04, 1.8, 0.28][i]!, z, 0.38, 0.26, 0.36, "wood", { tint: [0xb48a58, 0x66704f, 0x8a7350, 0x5c6648][i]!, fine: true, move: false, shot: false });
    crate(b, at(0.7), r.z0 + 1.9, 1, 0.1, r.y); if (w > 4) { crate(b, at(4), r.z0 + 0.7, 1.1, 0.2, r.y); ammoBoxes(b, at(2.6), r.z0 + 2.1, r.y, 0.1 * v); } if (r.inner && w > 4.5) lockers(b, at(w), r.z0 + 1.2, -side, 4, r.y, 0x66705c);
  },
  ops(b, r, at, side, v) {
    const w = width(r); radios(b, at(0.75), r.z0, 0, r.y); workplace(b, at(2.2), r.z0, 0, r.y, v); if (depth(r) > 3 && w > 3.4) mapTable(b, at(Math.min(w / 2, 2.6)), r.z0 + 2.55, 0, r.y); if (w > 4.6) workplace(b, at(3.8), r.z0, 0, r.y, v + 1); if (r.inner) lockers(b, at(w), r.z0 + 1.1, -side, 4, r.y, 0x66705c);
  },
  bunks(b, r, at, side, v) { const w = width(r), n = Math.floor((w - 0.9) / 1.5); for (let i = 0; i < n; i++) { bunk(b, at(0.62 + i * 1.5), r.z0 + 0.05, 0, r.y, v + i); } if (r.inner) lockers(b, at(w), r.z0 + 1.1, -side, 4, r.y, 0x66705c); if (depth(r) > 3.5) bookcase(b, at(0), r.z0 + 3, side, 0.8, r.y, v); },
};

/** Fills a room. `v` varies colours and stock so neighbours differ. */
export function furnish(b: MapBuilder, kind: RoomKind, r: Room, v: number): void {
  const at = (t: number) => (r.outer < 0 ? r.x0 + t : r.x1 - t); LAYOUTS[kind](b, r, at, r.outer < 0 ? Math.PI / 2 : -Math.PI / 2, v);
}

export type Use = "home" | "office" | "army";
/** Each floor's west and east room, from the ground up; the last pair repeats. */
export const PLANS: Record<Use | "shop", readonly (readonly [RoomKind, RoomKind])[]> = {
  home: [["kitchen", "living"], ["bedroom", "bath"], ["study", "bedroom"], ["living", "study"]],
  shop: [["shop", "shop"], ["store", "office"], ["bedroom", "living"], ["bedroom", "bath"]],
  office: [["office", "lobby"], ["office", "meeting"], ["meeting", "office"], ["study", "office"]],
  army: [["ops", "lobby"], ["bunks", "store"], ["ops", "bunks"], ["ops", "ops"]],
};
