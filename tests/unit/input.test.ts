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
  vi.stubGlobal("matchMedia", () => ({ matches: false })); vi.stubGlobal("document", doc); vi.stubGlobal("addEventListener", listen); vi.stubGlobal("HTMLInputElement", class {});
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

describe("contextual E", () => {
  const E = BTN.use | BTN.leanR;
  it.each([[false, true], [true, false]])("near loot %s then %s: one action at a time, none after letting go", (before, after) => {
    input.nearUse = before; key("KeyE", true); input.nearUse = after;
    for (let i = 0; i < 3; i++) expect(buttons() & E).toBe(after ? BTN.use : BTN.leanR);
    key("KeyE", false); expect(buttons()).toBe(0);
  });
  it.each([[true, BTN.use], [false, BTN.leanR]])("a tap between two ticks still registers (near loot: %s)", (near, bit) => {
    input.nearUse = near; key("KeyE", true); key("KeyE", false); input.nearUse = !near; expect(input.urgent).toBeGreaterThan(0); expect(buttons()).toBe(bit); expect(buttons()).toBe(0);
  });
  it("two taps within one tick across the edge of a pickup are still one action", () => {
    key("KeyE", true); key("KeyE", false); input.nearUse = true; key("KeyE", true); key("KeyE", false); expect(buttons()).toBe(BTN.use);
  });
  it("leaves the other keys and the mouse alone", () => {
    key("KeyQ", true); web.fire("mousedown", { button: 0 }); key("KeyE", true); buttons(); key("KeyE", false); expect(buttons()).toBe(BTN.leanL | BTN.fire);
  });
});

describe("losing the game", () => {
  it.each(["blur", "pointer lock"])("%s forgets everything pending", (how) => {
    input.nearUse = true; key("KeyE", true); key("KeyR", true); web.fire("wheel"); web.fire("mousedown", { button: 0 });
    if (how === "blur") web.fire("blur"); else { web.lock(null); web.lock(canvas); }
    expect(input.urgent).toBe(0); expect(buttons()).toBe(0);
  });
});
