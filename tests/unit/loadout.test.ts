import { expect, it } from "vitest";
import { createSim, packFit, packPerks, swapHands, unpackFit, unpackPerks } from "@winkit/shared";

it("packs attachments and perks into numbers a float carries exactly", () => {
  for (const f of [[0, 0, 0, 0], [15, 15, 15, 15], [1, 2, 3, 4]] as const) { expect(unpackFit(packFit(f))).toEqual(f); expect(Math.fround(packFit(f))).toBe(packFit(f)); }
  expect(unpackPerks(packPerks([3, 0, 7]))).toEqual([3, 0, 7]);
});
it("keeps the attachments with the gun when hands swap", () => {
  const s = createSim(0); s.fit = 5; s.holster = 6; s.holsterFit = 9; swapHands(s); expect([s.fit, s.holsterFit]).toEqual([9, 5]);
});
