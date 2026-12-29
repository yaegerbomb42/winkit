import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { Prop } from "@winkit/shared";
import { choose, inTheWay } from "../../client/src/leaves";

const at = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);
const prop = (kind: Prop["kind"], size = 1): Prop => ({ kind, x: 0, y: 0, z: 0, size, yaw: 0 });

describe("leaves in front of a camera", () => {
  it("is nothing in the open, and nothing past the edge of a crown", () => {
    expect(inTheWay([], at(-4, 2, 0), at(4, 2, 0))).toBe(0);
    expect(inTheWay([prop("tree")], at(-4, 2, 5), at(4, 2, 5))).toBe(0);
  });
  it("counts the metres of a crown looked through, of every kind of tree and of a bush", () => {
    for (const [kind, y] of [["tree", 2.5], ["oak", 5], ["birch", 5.5], ["bush", 0.5]] as const) expect(inTheWay([prop(kind)], at(-6, y, 0), at(6, y, 0)), kind).toBeGreaterThan(0.5);
    expect(inTheWay([prop("tree")], at(-6, 2.5, 0), at(6, 2.5, 0))).toBeGreaterThan(inTheWay([prop("tree")], at(-6, 8, 0), at(6, 8, 0)));
  });
  it("lets a camera look below the boughs, and leaves rocks to the walls", () => {
    expect(inTheWay([prop("oak")], at(-6, 1.5, 0), at(6, 1.5, 0))).toBe(0);
    expect(inTheWay([prop("tree")], at(-6, 0.5, 0), at(6, 0.5, 0))).toBe(0);
    expect(inTheWay([prop("rock")], at(-6, 0.5, 0), at(6, 0.5, 0))).toBe(0);
  });
});

describe("choosing a view", () => {
  const all = ["a", "b", "c"] as const;
  it("keeps the one it was given when nothing is in its way, or everything is alike", () => {
    expect(choose(all, "b", () => 0)).toBe("b"); expect(choose(all, "c", () => 4)).toBe("c");
  });
  it("takes the clearest one otherwise", () => { expect(choose(all, "a", (v) => ({ a: 3, b: 1, c: 0 })[v])).toBe("c"); });
});
