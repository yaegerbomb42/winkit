import { MapBuilder, WorldPhysics, createSim, createStepOut, initPhysics, stepPlayer, type Command, type SimState, type StepOut } from "@winkit/shared";

export const cmd = (p: Partial<Command> = {}): Command => ({ seq: 0, buttons: 0, mx: 0, my: 0, yaw: 0, pitch: 0, view: 0, ...p });
export async function flatWorld(build?: (b: MapBuilder) => void) {
  await initPhysics();
  const b = new MapBuilder("Test", "test", 40, 40);
  b.box(0, -1, 0, 90, 1, 90, "dirt");
  build?.(b);
  return new WorldPhysics(b.map);
}
/** A small bare yard for duels: a wall along the north and west, one inside, and a med kit and plates. */
export function arena() {
  const b = new MapBuilder("Arena", "arena", 48, 48);
  b.box(0, -1, 0, 100, 1, 100, "dirt");
  b.span(-48, 48, 0, 4, -33.4, -33, "concrete"); b.span(-46.4, -46, 0, 4, -48, 48, "concrete"); b.span(-37.2, -37, 0, 3, -20, -14, "concrete");
  for (const [kind, x] of [["med", 0], ["armor", 6]] as const) b.item(kind, x, 10);
  for (let i = 0; i < 24; i++) b.spawn(-30 + (i % 6) * 12, -24 + Math.floor(i / 6) * 16, 0, 0);
  b.fuel(20, -10); b.fuel(21.4, -10.6); b.map.bell = { x: -10, y: 3, z: 25 }; b.cyl(-10, 3, 25, 0.55, 0.9, "y", "metal"); b.box(-10, 2.6, 25, 0.8, 0.8, 0.8, "metal", { vis: false });
  return b.map;
}
export function run(s: SimState, w: WorldPhysics, ticks: number, c: Partial<Command>, each?: (o: StepOut, i: number) => void) {
  const out = createStepOut();
  let ev = 0;
  for (let i = 0; i < ticks; i++) { stepPlayer(s, cmd(c), w, { frozen: false }, out); ev |= out.ev; each?.(out, i); }
  return ev;
}
export function at(x: number, z: number, y = 0, weapon = 0) { const s = createSim(weapon); s.x = x; s.y = y; s.z = z; s.grounded = 1; return s; }
export const speed = (s: SimState) => Math.hypot(s.vx, s.vz);
