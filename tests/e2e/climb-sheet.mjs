/*
 * Pictures of climbing: a ladder, a window, a pull-up and stairs, from the side and through the climber's own eyes.
 * The simulation runs here and the page only draws its ticks, so every run gives the same pictures.
 *   npm run build -w client && npx tsx tests/e2e/climb-sheet.mjs <dir>
 */
import { BTN, FL, MODE, WorldPhysics, createSim, createStepOut, eyePosition, initPhysics, meridian, stepPlayer } from "@winkit/shared";
import { player, privateMatch, server, sleep } from "./lib.mjs";

const dir = process.argv[2]; if (!dir) throw new Error("Where should the pictures go?");
await initPhysics(); const map = meridian(), w = new WorldPhysics(map), out = createStepOut();
/** Plays keys from a place and returns every tick. */
function play(at, yaw, keys, n) {
  const s = Object.assign(createSim(0), at, { yaw, grounded: 1 }), all = [];
  for (let i = 0; i < n; i++) { stepPlayer(s, { seq: 0, mx: 0, my: 1, yaw, pitch: 0, view: 0, buttons: 0, ...keys(i, s) }, w, { frozen: false }, out); all.push({ ...s }); } return all;
}
const flags = (s) => (s.grounded ? FL.grounded : 0) | (s.mode === MODE.climb ? FL.climb : 0) | (s.mode === MODE.mantle ? FL.mantle : 0) | (s.crouched ? FL.crouch : 0) | (s.sprint ? FL.sprint : 0);
const l = map.ladders[1], lx = (l.x0 + l.x1) / 2 + l.nx * 0.9, lz = (l.z0 + l.z1) / 2 + l.nz * 0.9, ly = Math.atan2(l.nx, l.nz);
const ladder = play({ x: lx, y: l.y0, z: lz }, ly, () => ({}), 130), top = ladder.findIndex((s) => s.mode === MODE.mantle), slide = play({ ...ladder[top - 12] }, ly, () => ({ my: 0, buttons: BTN.crouch }), 40);
/** The first place around the map where a run and a jump end in a climb of about this height. */
function find(lo, hi, sprint) {
  for (const p of map.spawns) for (let i = 0; i < 16; i++) { const yaw = (i * Math.PI) / 8, t = play({ x: p.x, y: p.y, z: p.z }, yaw, (k) => ({ buttons: (sprint ? BTN.sprint : 0) | (k > 5 ? BTN.jump : 0) }), 150), at = t.findIndex((s) => s.mode === MODE.mantle && s.ty - s.fy >= lo && s.ty - s.fy <= hi && s.fy < p.y + 0.6); if (at > 20) return { t, at }; } return null;
}
const low = find(0.5, 1.2, true), high = find(1.5, 2.2, false);
function flight() { for (const p of map.spawns) for (let i = 0; i < 16; i++) { const yaw = (i * Math.PI) / 8, t = play({ x: p.x, y: p.y, z: p.z }, yaw, () => ({}), 400); for (let k = 30; k < t.length; k++) if (t[k].y - t[k - 30].y > 0.9 && t.slice(k - 30, k).every((s) => s.grounded)) return { t, at: k - 12 }; } return null; }
const stairs = flight();
const shots = [["ladder-a", ladder, top - 30], ["ladder-b", ladder, top - 25], ["ladder-c", ladder, top - 19], ["ladder-slide", slide, 25], ["ladder-top", ladder, top + 9]];
for (const [n, f] of [["low", low], ["high", high]]) if (f) for (const [k, d] of [["a", 4], ["b", 10], ["c", 16]]) shots.push([`${n}-${k}`, f.t, f.at + d]);
if (stairs) for (const [k, d] of [["a", 0], ["b", 5]]) shots.push([`stairs-${k}`, stairs.t, stairs.at + d]);
console.log(shots.map(([n, t, i]) => `${n}@${i}/${t.length}:m${t[i]?.mode}`).join(" "));

const stop = await server(), a = await player("Cam", { w: 640, h: 480, preset: "high" }); await privateMatch(a, []); await a.enter(); await sleep(1500);
await a.g((g) => { g.frame = () => {}; const o = g.view.render.bind(g.view); g.draw = o; }); await a.page.addStyleTag({ content: "#hud, #ui, .menu, body > :not(canvas):not(:has(canvas)) { visibility: hidden !important }" });
for (const [name, t, i] of shots) for (const from of ["side", "eyes"]) {
  const ticks = t.slice(Math.max(0, i - 40), i + 1).map((s) => ({ ...s, flags: flags(s), eyes: eyePosition(s) }));
  await a.g((g, { ticks, from, id }) => {
    const v = g.view, c = v.camera, s = ticks.at(-1), right = { x: Math.cos(s.yaw), z: -Math.sin(s.yaw) }, back = { x: Math.sin(s.yaw), z: Math.cos(s.yaw) }; v.clearPeople();
    if (from === "side") { const b = v.actor(id, 0).soldier; b.root.visible = true; for (const e of ticks) b.update({ id, flags: e.flags, x: e.x, y: e.y, z: e.z, yaw: e.yaw, pitch: 0, eye: e.eye, size: 1, weapon: 0 }, 1 / 60, null, g.phys);
      c.position.set(s.x + right.x * 1.9 + back.x * 1.3, s.y + 1.5, s.z + right.z * 1.9 + back.z * 1.3); c.lookAt(s.x, s.y + 1, s.z); v.setFov(65); v.render(1 / 60, g.phys, null, 0, 0);
    } else { v.setFov(80); for (const e of ticks) { c.position.set(e.eyes.x, e.eyes.y, e.eyes.z); c.rotation.set(0, e.yaw, 0); c.updateMatrixWorld(); v.vm.holds.update(e, e, g.phys, 1 / 60); v.vm.update(e, 0, 1 / 60, 1, 1, { x: 0.3, y: 1, z: 0.4 }, 0); } c.rotation.z = v.vm.holds.roll; v.render(1 / 60, g.phys, s, 0, 0); }
  }, { ticks, from, id: 200 });
  await a.page.screenshot({ path: `${dir}/${name}-${from}.png` });
}
await a.close(); await stop?.close?.(); process.exit(0);
