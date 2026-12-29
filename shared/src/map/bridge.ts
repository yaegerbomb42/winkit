import type { MapBuilder } from "./builder";
import { BRIDGE, CANYON, FACES } from "./canyon";
import { ammoBoxes, jersey, sandbags } from "./props";
import { floor, railing, rungs, without } from "./shapes";

/*
 * The Winkit Bridge: the only way across at street level. Two towers stand on the ledges of the canyon and
 * reach 25 m above the deck. Both main cables are wide enough to walk, from the street over the towers to
 * the street on the other side; ladders lead to the tops, and from the ledges below up through the deck.
 */
const PAINT = 0xb8452c, DARK = 0x8f3422, STEEL = 0x5b6163, LEG = { x: 1.2, z0: 5.6, z1: 7.4 } as const;
/** Where the ladders stand: up the inside of a leg, and up through a hatch beside the road. */
const UP = { x: 18.55, z: -5.55 } as const, HATCH = { x: 17.9, z: -4.5 } as const;

/** Height of a main cable over a point along the bridge. */
export function cableAt(x: number): number {
  const a = Math.abs(x), { tower, top, cap, sag, foot, footY } = BRIDGE, near = tower - cap, far = tower + cap;
  if (a <= near) return sag + (top - sag) * (a / near) ** 2;
  return a >= foot ? footY : a <= far ? top : top + ((footY - top) * (a - far)) / (foot - far);
}
/** The points a cable is walked along, west to east. */
export function cableLine(): number[] { const main = 14, { tower, cap, foot } = BRIDGE, near = tower - cap; return [-foot, -tower - cap, ...Array.from({ length: main + 1 }, (_, i) => -near + (2 * near * i) / main), tower + cap, foot]; }

function cable(b: MapBuilder, z: number): void {
  const xs = cableLine(), th = 0.5;
  for (let i = 0; i + 1 < xs.length; i++) {
    const a = xs[i]!, c = xs[i + 1]!, ya = cableAt(a), yc = cableAt(c), ang = Math.atan2(yc - ya, c - a);
    b.box((a + c) / 2 + Math.sin(ang) * (th / 2), (ya + yc) / 2 - Math.cos(ang) * (th / 2) - th / 2, z, 0.95, th, Math.hypot(c - a, yc - ya) + 0.12, "metal", { yaw: -Math.PI / 2, pitch: ang, vis: false });
  }
  for (const s of [-1, 1]) b.box(s * (BRIDGE.foot + 1.6), 0, z, 4, BRIDGE.footY, 1.7, "concrete", { tint: 0xbdb8aa });
}
function deck(b: MapBuilder): void {
  const H = CANYON.half, W = BRIDGE.half, y = 0.05, hatch = (s: number) => [s * HATCH.x - 0.75, s * HATCH.x + 0.75, HATCH.z - 0.6, HATCH.z + 0.6] as const;
  for (const s of [-1, 1]) for (const [x0, x1, z0, z1] of without(s < 0 ? [-H, 0, -W, W] : [0, H, -W, W], hatch(s))) b.span(x0, x1, y - 0.45, y, z0, z1, "concrete", { tint: 0xb4b0a4 });
  b.span(-H, H, y, y + 0.02, -3.5, 3.5, "asphalt", { move: false }); for (let x = -H + 3; x < H - 3; x += 8) b.span(x, x + 3, y + 0.02, y + 0.026, -0.08, 0.08, "plaster", { move: false, shot: false, tint: 0xd9d2bd });
  for (const s of [-1, 1]) {
    b.span(-H, H, -1.9, y - 0.1, s * (W - 0.12) - 0.18, s * (W - 0.12) + 0.18, "metal", { tint: PAINT }); b.span(-H, H, -2.1, -1.9, s * (W - 0.12) - 0.36, s * (W - 0.12) + 0.36, "metal", { tint: DARK });
    for (const [x0, x1] of [[-H, -BRIDGE.tower - LEG.x], [-BRIDGE.tower + LEG.x, BRIDGE.tower - LEG.x], [BRIDGE.tower + LEG.x, H]] as const) railing(b, x0, s * W, x1, s * W, y, PAINT);
  }
  for (let x = -H + 3; x < H; x += 6) b.span(x - 0.14, x + 0.14, -1.5, y - 0.45, -W + 0.3, W - 0.3, "metal", { tint: DARK });
}
function tower(b: MapBuilder, s: -1 | 1): void {
  const x = s * BRIDGE.tower, top = BRIDGE.top, base = CANYON.floor, far = s * (BRIDGE.tower + 0.65), T = { tint: PAINT };
  for (const q of [-1, 1]) {
    const z0 = q * LEG.z0, z1 = q * LEG.z1, za = Math.min(z0, z1), zb = Math.max(z0, z1);
    b.span(x - LEG.x, x + LEG.x, base, 0, za, zb, "metal", T); b.span(x - LEG.x, x + LEG.x, 0, top - 0.3, za, zb, "metal", T);
    for (const y of [-14, -7, 4, 9.6, 15.4, 20.6]) b.span(x - LEG.x - 0.1, x + LEG.x + 0.1, y, y + 0.35, za - (q < 0 ? 0.1 : 0), zb + (q > 0 ? 0.1 : 0), "metal", { tint: DARK });
    b.span(x - 2.2, x + 2.2, base, base + 1.4, za - 0.8, zb + 0.8, "concrete", { tint: 0xb4a894 });
  }
  // Portals between the legs: clear of the ladder, which runs up beside them
  for (const [y, h] of [[-18.4, 1.2], [-9.5, 1.2], [8.6, 2.6], [17, 1.6], [22.6, 1.4]] as const) b.span(far - 0.5, far + 0.5, y, y + h, -LEG.z0, LEG.z0, "metal", { tint: y === 8.6 ? DARK : PAINT });
  for (const q of [-1, 1]) b.sign("bridge", far + q * 0.52, 9.9, 0, 9.4, 2.35, q * Math.PI / 2);
  // The top: a floor over both legs with a hole where the ladder comes up
  const x0 = x - BRIDGE.cap, x1 = x + BRIDGE.cap, ux = s * UP.x, hole = [ux - 0.6, ux + 0.6, UP.z, UP.z + 1.1] as const; floor(b, [x0, x1, -7.8, 7.8], top, hole, "metal", STEEL);
  for (const e of [x0, x1]) railing(b, e, -4.2, e, 5.4, top, PAINT); for (const e of [-7.8, 7.8]) railing(b, x0, e, x1, e, top, PAINT);
  rungs(b, ux, UP.z, 0.05, top, 0, 1);
  // Up from the ledge to a hatch in the deck
  const hx = s * (HATCH.x + 0.7), foot = FACES[2].y1; b.span(hx - 0.02 + (s < 0 ? -0.3 : 0.04), hx + 0.02 + (s < 0 ? -0.04 : 0.3), foot, -0.4, HATCH.z - 0.5, HATCH.z + 0.5, "metal", { tint: STEEL }); rungs(b, hx - s * 0.03, HATCH.z, foot, 0.05, -s, 0);
  b.item(s < 0 ? "sniper" : "marksman", x, 1.2, top); b.item(s < 0 ? "armor" : "med", x, -1.4, top); b.lamp(far, 8.5, 0, "z");
}
/** Cover, so that the crossing is a fight and not a shooting gallery. */
function wrecks(b: MapBuilder): void {
  for (const [x, z, a] of [[-24, 2.2, 1.5], [-11.5, -2, 1.7], [-4, 2.4, 0.2], [6, -2.6, 1.4], [13, 1.9, 1.6], [25, -1.9, 1.5]] as const) jersey(b, x, z, a);
  sandbags(b, 0.5, -0.6, 3.2, 1.57); ammoBoxes(b, -8.5, -4.6, 0.05, 0.3); b.item("rifle", 1.8, 0.4, 0.07); b.item("med", -14.6, 4.4, 0.05);
}
export function bridge(b: MapBuilder): void { deck(b); for (const s of [-1, 1] as const) { tower(b, s); cable(b, s * BRIDGE.cableZ); } wrecks(b); }
