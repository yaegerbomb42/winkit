import { MapBuilder, WorldPhysics, createSim, createStepOut, initPhysics, stepPlayer, type Command, type SimState, type StepOut } from "@winkit/shared";

export const cmd = (p: Partial<Command> = {}): Command => ({ seq: 0, buttons: 0, mx: 0, my: 0, yaw: 0, pitch: 0, view: 0, ...p });
export async function flatWorld(build?: (b: MapBuilder) => void) {
  await initPhysics();
  const b = new MapBuilder("Test", "test", 40, 40);
  b.box(0, -1, 0, 90, 1, 90, "dirt");
  build?.(b);
  return new WorldPhysics(b.map);
}
export function run(s: SimState, w: WorldPhysics, ticks: number, c: Partial<Command>, each?: (o: StepOut, i: number) => void) {
  const out = createStepOut();
  let ev = 0;
  for (let i = 0; i < ticks; i++) { stepPlayer(s, cmd(c), w, { frozen: false }, out); ev |= out.ev; each?.(out, i); }
  return ev;
}
export function at(x: number, z: number, y = 0, weapon = 0) { const s = createSim(weapon); s.x = x; s.y = y; s.z = z; s.grounded = 1; return s; }
export const speed = (s: SimState) => Math.hypot(s.vx, s.vz);
