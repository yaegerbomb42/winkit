import { type Kit } from "./kit";
import { BLACK, BRIGHT, H, POLYMER, RED, STEEL, along, bore, grip, rail, sights } from "./gunparts";
import { cut } from "./sidearms";

/* Tools that became guns. Metres, -Z is forward, the origin is where the right hand is. */
const SAFETY = 0xe3a21a, NOSE = 0.04, END = -0.42;

/** Rivet gun: a yellow body, a thick nose with a collar, and the air it runs on in a red bottle where a stock would be. */
export function addRivet(k: Kit, detail: boolean, bare = true): void {
  const seg = detail ? 22 : 8;
  k.paint(SAFETY, 0.48, 0.12); cut(k, [[-0.23, 0.006], [-0.23, 0.062], [-0.212, 0.076], [0.04, 0.076], [0.062, 0.058], [0.062, 0.006]], 0.05, 0.008, 0, undefined, detail);
  k.paint(BLACK, 0.6, 0.3); for (const x of [-0.0255, 0.0255]) k.round(0.003, 0.03, 0.15, 0.001, [x, 0.036, -0.09]);
  k.paint(STEEL, 0.36, 0.82); along(k, 0.022, -0.3, -0.225, NOSE, seg); along(k, 0.0125, END, -0.29, NOSE, seg); k.paint(BRIGHT, 0.3, 0.85); along(k, 0.0255, -0.262, -0.244, NOSE, seg); bore(k, 0.007, END - 0.001, NOSE, seg);
  k.paint(RED, 0.4, 0.35); along(k, 0.031, 0.085, 0.235, 0.026, seg); k.ball(0.031, [0, 0.026, 0.235], [1, 1, 0.6], undefined, seg).ball(0.031, [0, 0.026, 0.085], [1, 1, 0.6], undefined, seg);
  k.paint(BRIGHT, 0.34, 0.8); along(k, 0.011, 0.055, 0.075, 0.026, seg); k.paint(BLACK, 0.7).rod([-0.022, 0.05, 0.05], [-0.036, 0.03, 0.1], 0.005, 0.005, 8).rod([-0.036, 0.03, 0.1], [-0.026, 0.012, 0.15], 0.005, 0.005, 8);
  k.paint(0x1a1716, 0.9); along(k, 0.0335, 0.205, 0.222, 0.026, seg);
  if (detail) { k.paint(0xf3efe2, 0.5).cyl(0.012, 0.012, 0.006, [0.027, 0.05, 0.02], [0, 0, H], 18).paint(RED, 0.4).box(0.001, 0.009, 0.0016, [0.0305, 0.052, 0.02], [0.5, 0, 0]).paint(STEEL, 0.4, 0.8); for (const x of [-0.0255, 0.0255]) for (const z of [-0.2, 0.045]) k.cyl(0.004, 0.004, 0.004, [x, 0.062, z], [0, 0, H], 8); }
  grip(k, detail, POLYMER); rail(k, -0.18, 0.03, 0.078, detail); if (bare) sights(k, detail, 0.083, -0.2, 0.04);
}
/** A slanted box with the rivets showing through a slot. */
export function addRivetStrip(k: Kit, detail: boolean): void {
  k.paint(STEEL, 0.45, 0.6).round(0.028, 0.11, 0.052, 0.004, [0, -0.045, -0.14], [0.14, 0, 0], detail ? 2 : 1).paint(BLACK, 0.7).round(0.032, 0.01, 0.057, 0.003, [0, -0.1, -0.148], [0.14, 0, 0]);
  if (detail) { k.paint(BRIGHT, 0.25, 0.9); for (const x of [-0.0145, 0.0145]) for (let i = 0; i < 6; i++) k.ball(0.0042, [x, -0.016 - i * 0.0135, -0.136 - i * 0.0019], [0.5, 1, 1], undefined, 10); }
}
