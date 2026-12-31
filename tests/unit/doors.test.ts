import { beforeAll, describe, expect, it } from "vitest";
import * as THREE from "three";
import { BTN, DOOR, KIND, WP, WorldPhysics, boxesOf, leafOf, leafPose, placeOf, readCommand, readSnapshot, solidsOf, type PieceRow, type Place } from "@winkit/shared";
import { Built } from "../../client/src/built";
import { Predictor } from "../../client/src/predict";
import { DoorView } from "../../client/src/render/door-view";
import { Match } from "../../server/src/game/match";
import { ARENA, duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);
type Game = ReturnType<typeof duel>;
/** `a` south of a doorway at z = 0, looking north through it; `b` far off. */
const front = (z = 1.4, turn = 0, weapon: number = WP.rifle): Game => { const g = duel(weapon); g.place(g.b, 20, 20); g.place(g.a, 1.5, 4.5); g.m.building.ask(g.a.id, { kind: KIND.doorway, i: 0, j: 0, turn, h: 0 }); g.place(g.a, 1.5, z); return g; };
const press = (g: Game, yaw = 0, who = g.a): void => { g.input(who, { yaw, buttons: 0 }); g.ticks(1); g.input(who, { yaw, buttons: BTN.use }); g.ticks(1); g.input(who, { yaw, buttons: 0 }); g.ticks(1); };
const state = (g: Game): number | undefined => g.m.building.rows()[0]?.[7];
const walk = (g: Game, n: number, c = {}): void => g.ticks(n, () => g.input(g.a, { yaw: 0, my: 1, ...c }));
const rest = (g: Game, n = 20): void => g.ticks(n, () => g.input(g.a, { yaw: 0 }));

describe("the door of a doorway", () => {
  it("is shut when it goes up, and stops people, bullets and sight", () => { const g = front(); expect(state(g)).toBe(DOOR.shut); expect(g.m.phys.clear(1.5, 1, 1.4, 1.5, 1, -2)).toBe(false); walk(g, 60); expect(g.a.sim.z).toBeGreaterThan(0.35); });
  it("opens away from whoever presses the button, tells everybody, and lets them through", () => {
    const g = front(); press(g); expect(g.of("door")).toEqual([{ id: 1, door: DOOR.back, kicked: false }]); expect(g.sent.find((s) => s.type === "door")!.to).toBeNull(); expect(g.m.phys.clear(1.5, 1, 1.4, 1.5, 1, -2)).toBe(true); walk(g, 40); expect(g.a.sim.z).toBeLessThan(-1);
  });
  it("shuts at the next press; one press never moves it twice", () => { const g = front(); press(g); rest(g); g.ticks(40, () => g.input(g.a, { buttons: BTN.use })); expect(state(g)).toBe(DOOR.shut); expect(g.of("door")).toHaveLength(2); });
  it("does not shut on anybody", () => { const g = front(); press(g); rest(g); g.place(g.b, 1.5, 0.1); press(g); expect(state(g)).toBe(DOOR.back); expect(g.of("notice")).toHaveLength(1); g.place(g.b, 1.5, -3); rest(g); press(g); expect(state(g)).toBe(DOOR.shut); });
  it("opens to the other side when somebody stands where it would go, and not at all with both taken", () => {
    const g = front(); g.place(g.b, 1, -0.8); press(g); expect(state(g)).toBe(DOOR.front);
    const h = front(); h.place(h.b, 1, -0.8); h.place(h.c, 1, 0.8); press(h); expect(state(h)).toBe(DOOR.shut);
  });
  it("cannot be reached from afar, with one's back to it, through a wall or by the dead", () => {
    const far = front(4); press(far); expect(state(far)).toBe(DOOR.shut); const back = front(); press(back, Math.PI); expect(state(back)).toBe(DOOR.shut);
    const wall = front(2.2); wall.m.phys.putPiece(99, boxesOf(placeOf({ kind: KIND.wall, i: 0, j: 0, turn: 0, h: 0 })!).map((b) => ({ ...b, z: 1.2 }))); press(wall); expect(state(wall)).toBe(DOOR.shut);
    const dead = front(); dead.a.alive = false; expect(dead.m.building.use(dead.a)).toBe(false);
  });
  it("flies open for whoever sprints into it, without slowing them down", () => {
    const g = front(4.5); let slowest = 9; walk(g, 20, { buttons: BTN.sprint }); g.ticks(40, () => { g.input(g.a, { yaw: 0, my: 1, buttons: BTN.sprint }); slowest = Math.min(slowest, Math.hypot(g.a.sim.vx, g.a.sim.vz)); });
    expect(g.of("door")).toEqual([{ id: 1, door: DOOR.back, kicked: true }]); expect(g.a.sim.z).toBeLessThan(-1); expect(slowest).toBeGreaterThan(7);
  });
  it("stays shut when somebody only runs along it", () => { const g = front(0.6); g.place(g.a, -3, 0.6, -Math.PI / 2); g.ticks(60, () => g.input(g.a, { yaw: -Math.PI / 2, my: 1, buttons: BTN.sprint })); expect(state(g)).toBe(DOOR.shut); });
  it("gives way to a blade, unharmed", () => { const g = front(1.4, 0, WP.knife); g.input(g.a, { yaw: 0, buttons: 0 }); g.ticks(1); g.input(g.a, { yaw: 0, buttons: BTN.fire }); g.ticks(2); expect(g.of("door")).toMatchObject([{ kicked: true }]); expect(g.of("crack")).toEqual([]); });
  it("takes damage with its piece and goes with it", () => {
    const g = front(); g.a.sim.ads = 1; for (let k = 0; k < 8; k++) { Object.assign(g.a.sim, { ammo: 5, fireCd: 0, yaw: 0, pitch: -0.2 }); g.input(g.a, { yaw: 0, pitch: -0.2, buttons: 0 }); g.ticks(1); g.input(g.a, { yaw: 0, pitch: -0.2, buttons: BTN.fire }); g.ticks(1); }
    expect(g.of("crack").length).toBeGreaterThan(0); expect(g.of("gone")).toEqual([[1]]); expect(g.m.phys.pieces).toBe(0); expect(g.m.building["shut"]).toBe(0);
  });
  it("keeps count of shut doors through a new match", () => { const g = front(); press(g); expect(g.m.building["shut"]).toBe(0); rest(g); press(g); expect(g.m.building["shut"]).toBe(1); g.m.building.clear(); expect(g.m.building["shut"]).toBe(0); });
});

describe("a door on the page", () => {
  it("somebody who arrives late has the same solids, open or shut", () => {
    for (const turn of [0, 1]) for (const presses of [0, 1]) {
      const g = front(1.4, turn); if (turn) g.place(g.a, 1.4, 1.5); for (let k = 0; k < presses; k++) press(g, turn ? Math.PI / 2 : 0); expect(state(g) !== DOOR.shut).toBe(presses > 0);
      const page = new WorldPhysics(ARENA).fork(), built = new Built(page); built.set(g.m.building.rows()); for (let k = 0; k < 200; k++) { const a = k * 0.0314, d = [Math.sin(a), 0, Math.cos(a)] as const; expect(page.rayDistance(1.5, 1, 1.4, ...d, 30)).toBe(g.m.phys.rayDistance(1.5, 1, 1.4, ...d, 30)); }
    }
  });
  it("follows the messages, and stays as it is when a crack shows", () => { const phys = new WorldPhysics(ARENA).fork(), b = new Built(phys); b.put([1, KIND.doorway, 0, 0, 0, 0, 0, 0]); expect(b.door(9, 1)).toBeNull(); expect(b.door(1, DOOR.back)).toMatchObject({ kind: KIND.doorway }); b.crack([1, 2]); expect(b.rows()[0]).toEqual([1, KIND.doorway, 0, 0, 0, 0, 2, DOOR.back]); expect(phys.clear(1.5, 1, 1, 1.5, 1, -1)).toBe(true); expect([...b.doors()]).toHaveLength(1); b.gone([1]); expect([...b.doors()]).toHaveLength(0); });
  it("is drawn where its solid is at both ends of the swing, and moves in between", () => {
    for (const turn of [0, 1]) for (const door of [DOOR.front, DOOR.back]) {
      const p: Place = { kind: KIND.doorway, i: -2, j: 3, turn, h: 40 }, scene = new THREE.Scene(), view = new DoorView(scene, new THREE.MeshBasicMaterial()), row = (d: number): PieceRow => [1, p.kind, p.i, p.j, p.turn, p.h, 0, d];
      const box = (): THREE.Vector3[] => { const mesh = scene.children[0] as THREE.InstancedMesh, m = new THREE.Matrix4(); mesh.getMatrixAt(0, m); const c = new THREE.Vector3().setFromMatrixPosition(m), along = new THREE.Vector3(1, 0, 0).transformDirection(m); return [c, along]; };
      view.sync([row(0)], 0); view.update(0); const shut = leafOf(p, DOOR.shut); expect(box()[0]!.distanceTo(new THREE.Vector3(shut.x, shut.y, shut.z))).toBeLessThan(1e-6);
      view.sync([row(door)], 1000); expect(view.update(1100)).toBe(true); const half = box()[0]!; view.update(3000); expect(view.update(3010)).toBe(false); const open = leafOf(p, door), [c, along] = box();
      expect(c!.distanceTo(new THREE.Vector3(open.x, open.y, open.z))).toBeLessThan(1e-6); expect(Math.abs(open.sx > open.sz ? along!.x : along!.z)).toBeCloseTo(1, 6); expect(half.distanceTo(c!)).toBeGreaterThan(0.05);
    }
  });
  it("hangs in its opening and leaves all of it free when open", () => {
    const p = placeOf({ kind: KIND.doorway, i: 0, j: 0, turn: 0, h: 0 })!; expect(leafPose(p, DOOR.front, 0)).toMatchObject({ x: 1.5, z: 0 }); expect(solidsOf({ ...p, kind: KIND.wall })).toHaveLength(1);
    for (const d of [DOOR.front, DOOR.back]) { const b = leafOf(p, d); expect(b.x + b.sx / 2).toBeCloseTo(0.8, 6); expect(Math.sign(b.z)).toBe(d === DOOR.front ? 1 : -1); }
  });
});

describe("prediction with doors", () => {
  /** Somebody sprints through a shut door over a link with this delay each way, in ticks. */
  function run(delay: number): { corrections: number; z: number } {
    const world = new WorldPhysics(ARENA), page = world.fork(), built = new Built(page), p = new Predictor(page), up: [number, Uint8Array][] = [], down: [number, () => void][] = []; let tick = 0;
    const m = new Match({ isPrivate: true, seed: 3 }, world, { send: (_, type, msg) => { if (type === "door") { const { id, door } = msg as { id: number; door: number }; down.push([tick + delay, () => built.door(id, door)]); } if (type === "piece") down.push([tick + delay, () => built.put(msg as PieceRow)]); } });
    const a = m.join(1, "A"); m.join(2, "B"); Object.assign(a.sim, { x: 1.5, y: 0, z: 6 }); m.building.ask(1, { kind: KIND.doorway, i: 0, j: 0, turn: 0, h: 0 }); let settled = 0;
    for (; tick < 160; tick++) {
      while (up[0] && up[0][0] <= tick) m.command(1, readCommand(up.shift()![1])!); m.tick(); if (m.snapshotDue()) { const b = m.snapshot(1), t = tick; down.push([t + delay, () => p.reconcile(readSnapshot(b), (t + delay) * 16.7)]); m.flushed(); }
      while (down[0] && down[0][0] <= tick) down.shift()![1](); if (tick === 50) settled = p.corrections;
      up.push([tick + delay, p.step({ buttons: tick > 60 ? BTN.sprint : 0, mx: 0, my: tick > 60 ? 1 : 0 }, 0, 0, m.tickNo - 8, tick * 16.7)]);
    }
    return { corrections: p.corrections - settled, z: a.sim.z };
  }
  it.each([0, 2, 4])("a door kicked open at a run needs no correction, %i ticks away", (delay) => { const r = run(delay); expect(r.z).toBeLessThan(-1); expect(r.corrections).toBe(0); });
});
