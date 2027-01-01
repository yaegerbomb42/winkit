import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BTN, DT } from "@winkit/shared";
import type { Input } from "../../client/src/input";

type Listener = (e: any) => void;
/** Just enough of a browser: listeners that can be fired by hand, and pointer lock. */
function browser() {
  const on = new Map<string, Listener[]>(), listen = (type: string, f: Listener) => { on.set(type, [...(on.get(type) ?? []), f]); };
  const doc = { addEventListener: listen, pointerLockElement: null as unknown, exitPointerLock: () => lock(null) };
  const fire = (type: string, e: object = {}) => { for (const f of on.get(type) ?? []) f({ timeStamp: performance.now(), target: null, preventDefault() {}, ...e }); };
  const lock = (to: unknown) => { doc.pointerLockElement = to; fire("pointerlockchange"); };
  vi.stubGlobal("matchMedia", () => ({ matches: false })); vi.stubGlobal("document", doc); vi.stubGlobal("addEventListener", listen); vi.stubGlobal("HTMLInputElement", class {}); vi.stubGlobal("HTMLTextAreaElement", class {});
  vi.stubGlobal("navigator", { getGamepads: () => [] });
  return { fire, lock };
}
let web: ReturnType<typeof browser>, input: Input;
const canvas = {} as HTMLCanvasElement;
const key = (code: string, down: boolean) => web.fire(down ? "keydown" : "keyup", { code });
const buttons = () => input.sample(DT).buttons;
beforeEach(async () => {
  web = browser(); const { Input } = await import("../../client/src/input");
  input = new Input(canvas); input.active = true; web.lock(canvas);
});
afterEach(() => vi.unstubAllGlobals());

describe("mouse wheel", () => {
  it("swaps once per scroll, and again after a neutral tick", () => {
    for (let i = 0; i < 3; i++) { web.fire("wheel"); expect(buttons() & BTN.swap).toBe(BTN.swap); expect(buttons() & BTN.swap).toBe(0); }
  });
  it("counts several wheel events within one tick as one swap", () => {
    for (let i = 0; i < 5; i++) web.fire("wheel"); expect(buttons()).toBe(BTN.swap); expect(buttons()).toBe(0);
  });
  it("asks for an answer in this very frame", () => { web.fire("wheel", { timeStamp: 123 }); expect(input.urgent).toBe(123); buttons(); expect(input.urgent).toBe(0); });
  it("does not let go of a swap key that is held", () => { key("KeyT", true); web.fire("wheel"); buttons(); expect(buttons()).toBe(BTN.swap); key("KeyT", false); expect(buttons()).toBe(0); });
  it("is ignored while the mouse is free", () => { web.lock(null); web.fire("wheel"); web.lock(canvas); expect(buttons()).toBe(0); });
});

describe("E", () => {
  it("uses for as long as it is held, and a tap between two ticks still registers", () => {
    key("KeyE", true); for (let i = 0; i < 3; i++) expect(buttons()).toBe(BTN.use); key("KeyE", false); expect(buttons()).toBe(0);
    key("KeyE", true); key("KeyE", false); expect(input.urgent).toBeGreaterThan(0); expect(buttons()).toBe(BTN.use); expect(buttons()).toBe(0);
  });
});

describe("building", () => {
  let acts: string[];
  beforeEach(() => { acts = []; input.onBuild = (act, i) => { acts.push(i === undefined ? act : `${act}${i}`); if (act === "toggle") input.building = !input.building; }; });
  const tap = (code: string) => { key(code, true); key(code, false); };
  it("Q starts and ends it, without pressing anything in the game", () => { tap("KeyQ"); expect(buttons()).toBe(0); expect(input.building).toBe(true); tap("KeyQ"); expect(input.building).toBe(false); expect(acts).toEqual(["toggle", "toggle"]); });
  it("numbers and the wheel choose pieces, R and the right button turn them; powers keep their letters", () => {
    tap("KeyQ"); tap("Digit1"); tap("Digit7"); web.fire("wheel", { deltaY: 5 }); web.fire("wheel", { deltaY: -5 }); tap("KeyR"); web.fire("mousedown", { button: 2 });
    expect(acts).toEqual(["toggle", "pick0", "pick6", "next", "prev", "turn", "turn"]); expect(buttons()).toBe(0); tap("KeyF"); expect(buttons()).toBe(BTN.pounce);
  });
  it("the trigger builds and never fires, also a click shorter than a tick", () => {
    tap("KeyQ"); web.fire("mousedown", { button: 0 }); web.fire("mouseup", { button: 0 }); expect(buttons()).toBe(0); expect(input.takePlacing()).toBe(true); buttons(); expect(input.takePlacing()).toBe(false);
  });
  it("a click is not lost when one slow frame covers several ticks, and counts once", () => { tap("KeyQ"); web.fire("mousedown", { button: 0 }); web.fire("mouseup", { button: 0 }); buttons(); buttons(); buttons(); expect(input.takePlacing()).toBe(true); expect(input.takePlacing()).toBe(false); });
  it("a held trigger counts in every frame, also in one without a tick", () => { tap("KeyQ"); web.fire("mousedown", { button: 0 }); buttons(); expect(input.takePlacing()).toBe(true); expect(input.takePlacing()).toBe(true); });
  it("a trigger still held when it ends does not go off", () => { tap("KeyQ"); web.fire("mousedown", { button: 0 }); buttons(); tap("KeyQ"); expect(buttons()).toBe(0); expect(input.takePlacing()).toBe(false); });
  it("outside of it everything is as it was", () => { tap("Digit1"); expect(buttons()).toBe(BTN.pounce); web.fire("mousedown", { button: 0 }); expect(buttons()).toBe(BTN.fire); expect(acts).toEqual([]); });
  it("ends with the body", () => { tap("KeyQ"); input.reset(); expect(input.building).toBe(false); });
  it("on a controller: D-pad left, shoulders, X and the trigger", () => {
    const pad = (...down: number[]) => vi.stubGlobal("navigator", { getGamepads: () => [{ connected: true, mapping: "standard", axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i) })) }] });
    pad(); buttons(); for (const b of [14, 5, 4, 2, 7]) { pad(b); expect(buttons()).toBe(0); if (b === 7) expect(input.takePlacing()).toBe(true); pad(); buttons(); } expect(acts).toEqual(["toggle", "next", "prev", "turn"]);
    pad(7); buttons(); pad(7, 14); expect(buttons()).toBe(0); expect(input.building).toBe(false); pad(7); expect(buttons()).toBe(0); pad(); buttons(); pad(7); expect(buttons()).toBe(BTN.fire);
  });
});

describe("losing the game", () => {
  it.each(["blur", "pointer lock"])("%s forgets everything pending", (how) => {
    key("KeyE", true); key("KeyR", true); web.fire("wheel"); web.fire("mousedown", { button: 0 });
    if (how === "blur") web.fire("blur"); else { web.lock(null); web.lock(canvas); }
    expect(input.urgent).toBe(0); expect(buttons()).toBe(0);
  });
});

describe("gamepad", () => {
  const A = 0, B = 1, BACK = 8, UP = 12, DOWN = 13, LEFT = 14, RT = 7, LT = 6, NONE = { buttons: 0, mx: 0, my: 0 };
  let acts: string[];
  /** A standard controller with these buttons down and sticks at these positions; null unplugs it. */
  const pad = (down: number[] | null, axes = [0, 0, 0, 0]) => vi.stubGlobal("navigator", { getGamepads: () => [null, down && { connected: true, mapping: "standard", axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i) })) }] });
  const step = (...p: Parameters<typeof pad>) => { pad(...p); return input.sample(DT); };
  beforeEach(() => { acts = []; input.onMenu = (a) => acts.push(a); });

  it("moves through menus with stick and D-pad while the player stands still", () => {
    web.lock(null); const yaw = input.yaw;
    for (const p of [[[UP]], [[]], [[DOWN]], [[]], [[LEFT]], [[], [0, -1, 1, 1]], [[]], [[], [1, 0, 0, 0]], [[A, RT]], [[B]]] as Parameters<typeof pad>[]) expect(step(...p)).toEqual(NONE);
    expect(acts).toEqual(["up", "down", "left", "up", "right", "ok", "back"]); expect(input.yaw).toBe(yaw); expect(input.urgent).toBe(0);
  });
  it("a held direction moves once, and no button hides a stick direction", () => {
    web.lock(null); step([UP]); step([UP]); step([BACK]); step([BACK], [0, -1, 0, 0]); expect(acts).toEqual(["up", "up"]);
  });
  it("the press that resumes is not a jump until it is released and pressed again", () => {
    web.lock(null); input.onMenu = (a) => { if (a === "ok") web.lock(canvas); };
    expect(step([A])).toEqual(NONE); expect(input.captured).toBe(true); // Captured within the very sample that read the press
    for (let i = 0; i < 5; i++) expect(step([A]).buttons).toBe(0);
    expect(step([A, RT]).buttons).toBe(BTN.fire); expect(step([]).buttons).toBe(0); expect(step([A]).buttons).toBe(BTN.jump);
  });
  it("plays normally once captured, without moving through menus", () => {
    expect(step([RT, LT, DOWN], [0, -1, 1, 0])).toMatchObject({ buttons: BTN.fire | BTN.ads | BTN.use, my: 1 }); expect(input.yaw).toBeLessThan(0); expect(acts).toEqual([]);
  });
  it("a button held from the game into the menu is not a menu press", () => { step([A]); web.lock(null); step([A]); expect(acts).toEqual([]); step([]); step([A]); expect(acts).toEqual(["ok"]); });
  it("unplugging forgets what was held", () => {
    web.lock(null); step([A, BACK]); expect(input.scoreboard).toBe(true); step(null); expect(input.usingPad).toBe(false); expect(input.scoreboard).toBe(false);
    web.lock(canvas); expect(step([A]).buttons).toBe(BTN.jump);
  });
});

describe("watching others", () => {
  const LB = 4, RB = 5, RT = 7, X = 2; let went: number[];
  const NONE = { buttons: 0, mx: 0, my: 0 }, click = (button: number) => { web.fire("mousedown", { button }); web.fire("mouseup", { button }); };
  const step = (...down: number[]) => { vi.stubGlobal("navigator", { getGamepads: () => [{ connected: true, mapping: "standard", axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i) })) }] }); return input.sample(DT); };
  beforeEach(() => { went = []; input.onWatch = (d) => went.push(d); input.watching = true; });

  it("left click is next and right click previous, without firing or aiming", () => { click(0); click(2); click(1); expect(went).toEqual([1, -1]); expect(input.urgent).toBe(0); expect(input.sample(DT)).toEqual(NONE); });
  it("arrow keys go once per press and move nobody", () => { key("ArrowRight", true); web.fire("keydown", { code: "ArrowRight", repeat: true }); key("ArrowLeft", true); expect(went).toEqual([1, -1]); expect(input.sample(DT)).toEqual(NONE); });
  it("shoulder buttons go once per press, and use no power", () => { for (const p of [[RB], [RB], [], [RB], [LB, RB], []]) expect(step(...p)).toEqual(NONE); expect(went).toEqual([1, 1, -1]); });
  it("nothing else reaches the game", () => {
    for (const c of ["KeyF", "Digit1", "KeyR", "KeyT", "KeyE", "Space", "KeyW", "KeyC"]) key(c, true); web.fire("wheel"); expect(input.urgent).toBe(0); expect(step(RT, X)).toEqual(NONE); expect(went).toEqual([]);
    key("KeyM", true); expect(input.map).toBe(true); key("Tab", true); step(); // Still there for watchers
  });
  it("does nothing while a menu is open", () => { step(); web.lock(null); click(0); key("ArrowRight", true); step(RB); expect(went).toEqual([]); web.lock(canvas); step(RB); expect(went).toEqual([]); step(); step(RB); expect(went).toEqual([1]); });
  it("what was held when it began or ended does not carry over", () => {
    input.watching = false; web.fire("mousedown", { button: 0 }); step(RB); input.watching = true; expect(step(RB)).toEqual(NONE); expect(went).toEqual([]);
    step(); step(RB, RT); expect(went).toEqual([1]); input.watching = false; expect(step(RB, RT).buttons).toBe(0); step(); expect(step(RT, RB).buttons).toBe(BTN.fire | BTN.pounce);
  });
  it("normal controls return afterwards", () => { input.watching = false; web.fire("mousedown", { button: 0 }); key("ArrowRight", true); expect(input.sample(DT)).toEqual({ buttons: BTN.fire, mx: 1, my: 0 }); expect(went).toEqual([]); });
});

describe("focus and custom keys", () => {
  it("unlocks on blur and resumes without old movement, map or fire", () => {
    key("KeyM", true); key("KeyW", true); web.fire("mousedown", { button: 0 });
    web.fire("blur");
    expect(input.captured).toBe(false);
    expect(input.map).toBe(false);
    web.lock(canvas);
    expect(input.sample(DT)).toEqual({ buttons: 0, mx: 0, my: 0 });
  });
  it("accepts a physical position even when the typed character changes", async () => {
    const { settings } = await import("../../client/src/settings");
    const previous = settings.bindings;
    try {
      settings.bindings = { KeyW: "KeyJ" };
      web.fire("keydown", { code: "KeyJ", key: "j" });
      expect(input.sample(DT).my).toBe(1);
      web.fire("keyup", { code: "KeyJ", key: "й" });
      expect(input.sample(DT).my).toBe(0);
    } finally { settings.bindings = previous; }
  });
});
