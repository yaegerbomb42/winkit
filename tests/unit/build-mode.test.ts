import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { CELL_SIDE, KIND, KINDS, LEVEL, boxesOf, middleOf, placeOf, type Place, type PieceRow, type Refusal } from "@winkit/shared";
import { aimAt } from "../../client/src/aim";
import { BuildMode } from "../../client/src/build-mode";
import { Built } from "../../client/src/built";
import { pieceMatrix, pieceShape } from "../../client/src/render/built-view";
import { duel, loadWorlds } from "./harness";

beforeAll(loadWorlds);
const NORTH = 0, WEST = Math.PI / 2, SOUTH = Math.PI, EAST = -Math.PI / 2;
const eye = { x: 1.5, y: 1.6, z: 4.5 };
const aim = (kind: number, yaw = NORTH, pitch = 0, extra = 0, from = eye): Place => placeOf(aimAt(kind, from, from.y - 1.6, yaw, pitch, extra)[0])!;

describe("aiming a piece", () => {
  it.each([[NORTH, { i: 0, j: 1, turn: 0 }], [SOUTH, { i: 0, j: 2, turn: 0 }], [WEST, { i: 0, j: 1, turn: 1 }], [EAST, { i: 1, j: 1, turn: 1 }]])("a wall goes on the edge ahead (yaw %f)", (yaw, want) => expect(aim(KIND.wall, yaw)).toMatchObject({ ...want, h: 0 }));
  it("keeps clear of the builder: right at an edge it takes the next one", () => expect(aim(KIND.wall, NORTH, 0, 0, { ...eye, z: 3.2 })).toMatchObject({ j: 0, turn: 0 }));
  it("stays on the same edge while the view wanders a little, so holding the button does not pile up walls", () => { for (const yaw of [-0.2, 0, 0.2]) expect(aim(KIND.wall, yaw)).toEqual(aim(KIND.wall)); });
  it("looking over the top asks for the next level", () => { expect(aim(KIND.wall, NORTH, 0.5).h).toBe(0); expect(aim(KIND.wall, NORTH, 1.1).h).toBe(LEVEL); });
  it("a ramp climbs away from you in the cell ahead, and turns when asked", () => { expect(aim(KIND.ramp)).toMatchObject({ i: 0, j: 0, turn: 0 }); expect(aim(KIND.ramp, WEST)).toMatchObject({ i: -1, j: 1, turn: 1 }); expect(aim(KIND.ramp, NORTH, 0, 1).turn).toBe(1); });
  it("a floor goes where you look down, and overhead when you look up", () => { expect(aim(KIND.floor, NORTH, -1.4)).toMatchObject({ i: 0, j: 1, h: 0 }); expect(aim(KIND.floor, NORTH, -0.4)).toMatchObject({ i: 0, j: 0, h: 0 }); expect(aim(KIND.floor, NORTH, 1.4)).toMatchObject({ i: 0, j: 1, h: LEVEL }); });
  it("always makes sense, whichever way somebody looks", () => {
    for (let kind = 0; kind < KINDS; kind++) for (let y = -8; y < 8; y++) for (const pitch of [-1.5, -0.6, 0, 0.6, 1.5]) for (const a of aimAt(kind, { x: -7.3, y: 5, z: 12.9 }, 3.4, y * 0.8, pitch, y & 3)) {
      const p = placeOf(a)!; expect(p).not.toBeNull(); const m = middleOf(p); expect(Math.hypot(m.x + 7.3, m.z - 12.9)).toBeLessThan(9);
    }
  });
});

describe("what is drawn", () => {
  it("is exactly where the solids are, for every kind and turn", () => {
    for (let kind = 0; kind < KINDS; kind++) for (let turn = 0; turn < 4; turn++) {
      const p = placeOf({ kind, i: -3, j: 5, turn, h: 125 })!, m = pieceMatrix(p, new THREE.Matrix4()), found = new THREE.Box3(), solid = new THREE.Box3();
      const pos = pieceShape(kind, 0).applyMatrix4(m).attributes.position!; for (let k = 0; k < pos.count; k++) found.expandByPoint(new THREE.Vector3().fromBufferAttribute(pos, k));
      for (const b of boxesOf(p)) { const g = new THREE.BoxGeometry(b.sx, b.sy, b.sz), at = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(b.pitch, b.yaw, 0, "YXZ")).setPosition(b.x, b.y, b.z); g.applyMatrix4(at); const q = g.attributes.position!; for (let k = 0; k < q.count; k++) solid.expandByPoint(new THREE.Vector3().fromBufferAttribute(q, k)); }
      for (const side of ["min", "max"] as const) expect(found[side].distanceTo(solid[side])).toBeLessThan(0.08);
    }
  });
  it("looks different when it is damaged", () => { for (let kind = 0; kind < KINDS; kind++) expect(new Set([0, 1, 2].map((c) => pieceShape(kind, c).attributes.position!.count)).size).toBeGreaterThan(1); });
});

describe("build mode", () => {
  let asked: Place[], said: Refusal[], mode: BuildMode, built: Built, g: ReturnType<typeof duel>, now: number, tick: number;
  const row = (id: number, p: Place): PieceRow => [id, p.kind, p.i, p.j, p.turn, p.h, 0];
  const frame = (press = false, pitch = 0, yaw = 0): void => { now += 16; tick++; mode.update({ now, tick, sim: g.a.sim, yaw, pitch, press }); };
  beforeEach(() => {
    asked = []; said = []; now = 1000; tick = 100; g = duel(); g.place(g.a, 1.5, 4.5); const phys = g.m.phys; built = new Built(phys); built.clear();
    mode = new BuildMode(phys, built, { ask: (p) => asked.push(p), refused: (why) => said.push(why) }); mode.welcome({ charges: 12, recharge: 4, health: 150, perPlayer: 120, perMatch: 1500, reach: 7 }, 0);
  });
  it("shows where a piece would go before it is asked for", () => { frame(); expect(mode.ghost).toMatchObject({ why: null, place: { kind: KIND.wall, i: 0, j: 1, h: 0 } }); expect(asked).toEqual([]); });
  it("asks once for as long as the button is held on one place, and counts the charge at once", () => { for (let k = 0; k < 20; k++) frame(true); expect(asked).toHaveLength(1); expect(mode.left(tick)).toBe(11); });
  it("the answer settles it: the charge is not counted twice", () => {
    frame(true); const p = asked[0]!; built.put(row(1, p)); mode.arrived(row(1, p)); mode.charges(tick + 240); expect(mode.left(tick)).toBe(11);
    frame(); expect(mode.ghost?.why).toBe("taken");
  });
  it("holding the button builds on as you turn", () => { frame(true); for (let k = 0; k < 10; k++) frame(true, 0, WEST); expect(asked).toHaveLength(2); });
  it("a refusal frees the place again and is told once", () => { frame(true); mode.refused("item"); expect(said).toEqual(["item"]); expect(mode.left(tick)).toBe(12); });
  it("says why nothing happens at a press, not at every frame it is held", () => { built.put(row(1, { kind: 0, i: 0, j: 1, turn: 0, h: 0 })); for (let k = 0; k < 9; k++) frame(true); expect(said).toEqual(["taken"]); expect(asked).toEqual([]); });
  it("without charges it asks for nothing", () => { mode.charges(tick + 12 * 240); frame(true); expect(asked).toEqual([]); expect(said).toEqual(["charges"]); });
  it("an answer that never comes does not block the place for good", () => { frame(true); frame(); now += 3000; frame(true); expect(asked).toHaveLength(2); });
  it("choosing goes round, and a new kind starts unturned", () => { mode.turn(); mode.step(-1); expect(mode.kind).toBe(KINDS - 1); mode.step(1); expect(mode.kind).toBe(0); mode.pick(KIND.ramp); frame(); expect(mode.ghost?.place).toMatchObject({ kind: KIND.ramp, turn: 0 }); mode.turn(); frame(); expect(mode.ghost?.place.turn).toBe(1); mode.pick(99); expect(mode.kind).toBe(KIND.ramp); });
  it("what the page shows the server grants", () => {
    for (const kind of [KIND.wall, KIND.ramp, KIND.floor]) { mode.pick(kind); frame(); const { place, why } = mode.ghost!; expect(why).toBeNull(); g.m.building.ask(g.a.id, place); }
    expect(g.of("refused")).toEqual([]); expect(g.of("piece")).toHaveLength(3);
  });
});
describe("the page's copy of what stands", () => {
  it("loses exactly what the server says, and nothing by itself", () => {
    const phys = duel().m.phys, b = new Built(phys); b.set([[1, KIND.wall, 0, 0, 0, 0, 0], [2, KIND.wall, 0, 0, 0, LEVEL, 0]]); b.gone([1]); expect(phys.pieces).toBe(1); expect(b.rows().map((r) => r[0])).toEqual([2]);
    b.crack([2, 1]); expect(b.rows()[0]![6]).toBe(1); b.crack([7, 1]); expect(b.rows()).toHaveLength(1); expect(CELL_SIDE).toBe(3);
  });
});
