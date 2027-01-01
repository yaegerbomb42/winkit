import { afterEach, expect, it, vi } from "vitest";
import { actions, actionFor, boundKey, rebind, validBindings } from "../../client/src/controls";
import { SoundCues, allowVoice, cueKind, sector } from "../../client/src/sound-cues";

it("swaps occupied keyboard positions, persists them, and frees reassigned keys", () => {
  const first = rebind({}, "KeyW", "KeyE");
  expect(actionFor(first, "KeyE")).toBe("KeyW");
  expect(actionFor(first, "KeyW")).toBe("KeyE");
  const next = validBindings(JSON.parse(JSON.stringify(rebind(first, "KeyE", "KeyJ"))));
  expect(actionFor(next, "KeyW")).toBe("");
  for (const key of Object.keys(actions)) expect(actionFor(next, boundKey(next, key))).toBe(key);
  expect(validBindings({ KeyW: "KeyA" })).toEqual({});
  expect(validBindings({ KeyW: "Tab" })).toEqual({});
});

it("projects front, side, rear and turned camera bearings", () => {
  expect([sector(0, -1, 0), sector(1, 0, 0), sector(0, 1, 0), sector(-1, 0, 0)]).toEqual([0, 2, 4, 6]);
  expect(sector(-1, 0, Math.PI / 2)).toBe(0);
  expect(sector(1, 0, -Math.PI / 2)).toBe(0);
});

it("keeps four spatial voices for steps and rejects silent events", () => {
  expect(allowVoice(27, .15, false)).toBe(true);
  expect(allowVoice(28, .15, false)).toBe(false);
  expect(allowVoice(31, .15, true)).toBe(true);
  expect(allowVoice(32, .15, true)).toBe(false);
  expect(allowVoice(0, 1, true)).toBe(false);
  expect(cueKind("casing")).toBe("");
  expect(cueKind("miniFar")).toBe("SHOT");
});

afterEach(() => vi.unstubAllGlobals());
it("delays, groups, fades and immediately clears optional directional cues", () => {
  const marks: HTMLElement[] = [];
  vi.stubGlobal("document", {
    createElement: () => ({ dataset: {}, style: { setProperty() {} }, setAttribute() {}, hidden: false }),
    getElementById: () => ({ append: (e: HTMLElement) => marks.push(e) }),
  });
  const cues = new SoundCues();
  cues.add("step_wood", 1, 0, 1, .25);
  cues.add("shot", 2, 0, 1, .04);
  cues.add("shot", -2, 0, 1, .001);
  cues.draw(.9, 0, 0, 0, true);
  expect(marks).toHaveLength(0);
  cues.draw(1, 0, 0, 0, true);
  expect(marks).toHaveLength(1);
  expect(marks[0]!.textContent).toBe("STEP");
  const start = Number(marks[0]!.style.opacity);
  cues.draw(1.6, 0, 0, 0, true);
  expect(Number(marks[0]!.style.opacity)).toBeLessThan(start);
  cues.draw(1.61, 0, 0, 0, false);
  expect(marks[0]!.hidden).toBe(true);
});
