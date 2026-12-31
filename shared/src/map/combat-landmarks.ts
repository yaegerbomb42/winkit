import type { MapBuilder } from "./builder";
import { bench, lockers, picture, rug } from "./furniture";
import { crate, shelf } from "./props";
import { rungs } from "./shapes";

const steel = 0x38434a, ivory = 0xede3cb, brass = 0xd99536, teal = 0x32898b;
const trim = { move: false, shot: false }, detail = { ...trim, fine: true };
const door = (at: number) => ({ at, w: 2.1, h: 2.5 });
const pane = (at: number) => ({ at, w: 2.6, y: 1.2, h: 1.15 });

// Final world coordinates, after the canyon split. Append after scatter so the
// seeded scenery, spawn positions and existing pickup indices stay stable.
export function combatLandmarks(b: MapBuilder): void {
  laundry(b, -90, -39);
  signals(b, -70, 113);
  dispatch(b, 208, -38);
  market(b, 154, 135);
}

// Spin cycle. The folding island divides the shop into two running lanes.
function laundry(b: MapBuilder, x: number, z: number): void {
  b.box(x, 0, z, 8, 0.04, 10, "tile", { ...trim, tint: 0xc8dcd7 });
  for (const s of [-1, 1]) {
    b.wallX(x - 4, x + 4, z + s * 4.88, 0, 3.2, 0.24, "plaster", [door(x + s * 2)], { tint: ivory });
    b.wallZ(z - 4.76, z + 4.76, x + s * 3.88, 0, 3.2, 0.24, "brick",
      s < 0 ? [door(z), pane(z - 3), pane(z + 3)] : [pane(z)], { tint: teal });
    b.lamp(x + s * 1.8, 3.2, z, "z");
    bench(b, x - 3.74, z + s * 2.85, Math.PI / 2, 3, 0, teal);
  }
  b.box(x, 3.2, z, 8.5, 0.27, 10.5, "metal", { tint: teal });
  b.box(x - 4.4, 2.65, z, 0.95, 0.16, 9.6, "metal", { tint: ivory });
  // Round portholes on the machines and the oversized bubble marquee.
  for (let i = 0; i < 4; i++) {
    const u = x - 0.25 + i * 0.95;
    b.box(u, 0, z - 4.25, 0.93, 1.22, 0.96, "metal", { tint: ivory });
    b.cyl(u, 0.58, z - 3.75, 0.36, 0.06, "z", "metal", steel);
    b.cyl(u, 0.58, z - 3.71, 0.275, 0.04, "z", "metal", 0x5999ba);
    b.box(u, 1, z - 3.75, 0.76, 0.14, 0.05, "metal", { ...detail, tint: teal });
    b.cyl(x - 4.1, 3.85 + (i % 2) * 0.23, z + i * 0.86 - 1.3, i % 2 ? 0.49 : 0.34, 0.16, "x", "lamp", i % 2 ? teal : ivory);
  }
  b.box(x - 4.1, 3.47, z, 0.12, 0.96, 4, "metal", { tint: steel });
  b.box(x, 0, z, 1.2, 1.15, 3.6, "wood", { tint: teal });
  b.box(x, 1.15, z, 1.32, 0.08, 3.72, "marble", { tint: ivory });
  for (let i = 0; i < 4; i++) b.box(x, 1.23 + i * 0.07, z - 1.3, 0.7, 0.07, 0.46, "sandbag", { ...detail, tint: i % 2 ? ivory : brass });
  lockers(b, x - 1.5, z + 4.75, Math.PI, 5, 0, teal);
  picture(b, x + 3.75, z + 2.8, -Math.PI / 2, 1.1, 0, 2);
  b.item("shotgun", x + 2, z - 2.6); b.item("med", x - 1.8, z + 3);
}

// Signals. Open gables allow a rush past the radio stack.
function signals(b: MapBuilder, x: number, z: number): void {
  const olive = 0x757956, canvas = 0xb69c70;
  rug(b, x, z, 7, 9, 0.04, 2);
  for (const s of [-1, 1]) {
    b.box(x, 3.45, z + s * 2.6, 12, 0.12, Math.hypot(5.2, 1.8), "sandbag",
      { pitch: s * Math.atan2(1.8, 5.2), tint: canvas });
    b.wallX(x - 5.8, x + 5.8, z + s * 5, 0, 2.6, 0.14, "sandbag",
      [door(x + s * 3.6), pane(x - s * 2)], { tint: olive });
    for (const u of [-5.7, 0, 5.7]) b.box(x + u, 0, z + s * 4.86, 0.15, 2.62, 0.15, "wood", { tint: steel });
    b.box(x + s * 5.7, 0, z, 0.16, 4.35, 0.16, "metal", { tint: steel });
    b.lamp(x + s * 2.6, 4.29, z);
    crate(b, x + s * 3.7, z - s * 3.65, 1.2);
  }
  b.box(x, 4.3, z, 12, 0.12, 0.14, "metal", { tint: steel });
  b.box(x, 0, z, 3.8, 1.2, 1.2, "wood", { tint: olive });
  for (const u of [-1.3, 1.3]) {
    b.box(x + u, 1.2, z, 1, 0.65, 0.75, "metal", { tint: steel });
    b.box(x + u, 1.4, z + 0.385, 0.56, 0.29, 0.04, "lamp", { ...detail, tint: 0x89d39d });
    for (const k of [-1, 1]) b.cyl(x + u + k * 0.38, 1.47, z + 0.4, 0.065, 0.08, "z", "metal", ivory);
  }
  b.box(x, 1.2, z, 1.3, 0.015, 0.84, "plaster", { ...detail, tint: ivory, yaw: 0.18 });
  bench(b, x, z + 3, Math.PI, 3, 0, olive);
  lockers(b, x - 0.4, z - 4.9, 0, 4, 0, olive);
  // Portable antenna and battery box outside the west flap.
  b.box(x - 7, 0, z + 2, 1, 1.24, 1, "metal", { tint: olive });
  b.box(x - 7, 1.24, z + 2, 0.13, 7, 0.13, "metal", { tint: steel });
  for (let i = 0; i < 4; i++) b.box(x - 7, 6 + i * 0.65, z + 2, 0.08, 0.08, 3 - i * 0.6, "metal", { ...trim, tint: ivory });
  b.item("pistol", x - 3, z - 2); b.item("med", x + 3, z + 2);
}

// Dispatch. Windows face the tracks. Opposite ladders flank the roof shelter.
function dispatch(b: MapBuilder, x: number, z: number): void {
  const brick = 0xa45539;
  b.box(x, 0, z, 12, 0.04, 9, "wood", { ...trim, tint: 0x997956 });
  for (const s of [-1, 1]) {
    b.wallX(x - 6, x + 6, z + s * 4.37, 0, 3.4, 0.26, "brick",
      [door(x + s * 3.8), pane(x), pane(x - s * 3.6)], { tint: brick });
    b.wallZ(z - 4.24, z + 4.24, x + s * 5.87, 0, 3.4, 0.26, "brick", [door(z)], { tint: brick });
    b.box(x, 3.64, z + s * 4.55, 8, 0.84, 0.22, "metal", { tint: steel });
    b.box(x, 4.48, z + s * 4.55, 8, 0.09, 0.23, "metal", { tint: brass });
    rungs(b, x + s * 6.25, z + s * 2.7, 0, 3.64, s, 0);
    b.lamp(x + s * 3, 3.4, z);
    lockers(b, x + s * 5.73, z - s * 2.6, -s * Math.PI / 2, 5, 0, steel);
    bench(b, x - s * 3, z + s * 4.22, s > 0 ? Math.PI : 0, 3, 0, brick);
  }
  b.box(x, 3.4, z, 12.4, 0.24, 9.4, "concrete", { tint: 0xb6aea0 });
  b.box(x, 3.64, z, 2.8, 1.36, 1.8, "metal", { tint: 0x889393 });
  for (const u of [-0.7, 0.7]) b.cyl(x + u, 5.03, z, 0.6, 0.08, "y", "metal", steel);
  // Switch desk with a raised track diagram, lever bank and red/amber/green signal.
  b.box(x, 0, z, 4.4, 1.2, 1.3, "metal", { tint: steel });
  b.box(x, 1.2, z - 0.44, 2.4, 1.05, 0.24, "metal", { tint: 0x243139 });
  for (const h of [1.45, 1.72, 1.99]) b.box(x, h, z - 0.31, 2, 0.04, 0.03, "lamp", { ...detail, tint: brass });
  for (let i = 0; i < 7; i++) {
    const u = x - 1.5 + i * 0.5;
    b.box(u, 1.2, z + 0.32, 0.06, 0.28, 0.06, "metal", { ...detail, tint: ivory });
    b.cyl(u, 1.48, z + 0.32, 0.075, 0.2, "x", "metal", i % 2 ? brick : brass);
  }
  b.box(x + 5, 3.64, z + 3.6, 0.14, 3.1, 0.14, "metal", { tint: steel });
  b.box(x + 5, 5, z + 3.6, 0.75, 2, 0.34, "metal", { tint: steel });
  for (const [i, tint] of [0x43de91, brass, 0xf44132].entries()) b.cyl(x + 5, 5.4 + i * 0.6, z + 3.81, 0.24, 0.13, "z", "lamp", tint);
  b.item("rifle", x + 3.6, z - 1.7); b.item("med", x - 3.6, z + 1.7);
}

// The catch. Offset ice counters below striped awnings, an open middle and
// tall freezers at opposite ends to break the sightline along the quay.
function market(b: MapBuilder, x: number, z: number): void {
  const blue = 0x315878, coral = 0xcf6447;
  for (const s of [-1, 1]) {
    const u = x + s * 3.7, v = z + s * 1.7, color = s > 0 ? coral : blue;
    for (const dx of [-3, 3]) for (const dz of [-2.6, 2.6])
      b.box(u + dx, 0, v + dz, 0.16, 3.35, 0.16, "metal", { tint: steel });
    b.box(u, 3.35, v, 7, 0.12, 6, "metal", { tint: color });
    for (let i = -3; i <= 3; i++) {
      const tint = i % 2 ? ivory : color;
      b.box(u + i, 3.47, v, 1, 0.05, 6, "sandbag", { ...trim, tint });
      for (const d of [-1, 1]) b.box(u + i, 3, v + d * 3, 1, 0.47, 0.06, "sandbag", { ...trim, tint });
    }
    b.lamp(u, 3.35, v);
    b.box(u, 0, v, 4, 1.16, 1.3, "tile", { tint: color });
    b.box(u, 1.16, v, 4.1, 0.08, 1.4, "marble", { tint: ivory });
    for (const p of [-1.4, 0, 1.4]) {
      b.box(u + p, 1.24, v, 1.24, 0.06, 1.1, "tile", { ...detail, tint: 0xbadce3 });
      for (const d of [-0.24, 0.24]) {
        b.box(u + p, 1.3, v + d, 0.67, 0.1, 0.23, "metal", { ...detail, tint: p ? blue : coral });
        b.box(u + p + 0.43, 1.3, v + d, 0.22, 0.1, 0.22, "metal", { ...detail, tint: steel, yaw: Math.PI / 4 });
      }
    }
    const end = u + s * 2;
    b.box(end, 0, v + s * 2.2, 1.6, 2.1, 0.84, "metal", { tint: ivory });
    for (const d of [-0.12, 0.12]) b.box(end + d, 0.86, v + s * 1.75, 0.05, 0.54, 0.07, "metal", { ...detail, tint: steel });
    shelf(b, u - 1, u + 1, v + s * 2.2 - 0.32, v + s * 2.2 + 0.32, 0, 1.8);
    crate(b, u, v - s * 4.5, 1.2);
    b.item(s > 0 ? "smg" : "med", u - s * 2, v - s * 1.65);
  }
}
