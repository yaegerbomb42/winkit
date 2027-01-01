import { expect, it } from "vitest";
import { Breather, drawn, settled } from "../../client/src/breather";

const yes = () => true, no = () => false;
it("a fast machine draws every frame", () => { const b = new Breather(); for (let i = 0; i < 60; i++) { expect(b.next(16)).toBeCloseTo(0.016); b.drew(yes); } });
it("a slow picture is followed by a rest as long, and no time is lost", () => {
  const b = new Breather(); expect(b.next(16)).not.toBeNull(); b.drew(yes); const after = [200, ...Array.from({ length: 13 }, () => 16)].map((ms) => b.next(ms));
  expect(after.slice(0, 13).every((s) => s === null)).toBe(true); expect(after[13]).toBe(0.25);
});
it("never rests for longer than a moment, however long the picture took", () => { const b = new Breather(); b.next(16); b.drew(yes); b.next(9000); expect(b.next(400)).not.toBeNull(); });
it("hands over no new picture while the graphics are still at the last one", () => {
  const b = new Breather(); let done = false; b.next(16); b.drew(() => done); for (let i = 0; i < 100; i++) expect(b.next(16)).toBeNull();
  done = true; expect(b.next(16)).toBeNull(); expect(b.next(400)).not.toBeNull();
});
it("goes on when the graphics never answer", () => { const b = new Breather(); b.next(16); b.drew(no); b.next(10_000); expect(b.next(400)).not.toBeNull(); });
it("asks the graphics, and cleans up once", () => {
  let status = 0, deleted = 0; const gl = { SIGNALED: 1, fenceSync: () => ({}), flush: () => {}, isContextLost: () => false, getSyncParameter: () => status, deleteSync: () => deleted++ } as unknown as WebGL2RenderingContext;
  const ask = drawn(gl); expect(ask()).toBe(false); status = 1; expect(ask()).toBe(true); expect(ask()).toBe(true); expect(deleted).toBe(1);
});
it("waits for the first picture, but not for ever", async () => {
  let asked = 0; await settled(() => ++asked > 3, 1000, 1); expect(asked).toBe(4);
  asked = 0; await settled(() => { asked++; return false; }, 5, 1); expect(asked).toBe(6);
});
