import { afterEach, expect, it, vi } from "vitest";
import type { Handlers } from "../../client/src/net";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function connected() {
  vi.stubEnv("VITE_SERVER_URL", "http://127.0.0.1:2668");
  const storage = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  const { Net } = await import("../../client/src/net");
  const restored = vi.fn();
  const net = new Net({ restored, arrive: () => Promise.resolve(), state() {} } as unknown as Handlers);
  let reconnect!: () => void;
  const room = {
    connection: { isOpen: true }, reconnection: {}, reconnectionToken: "first", state: { code: "ABCDE", map: "meridian" },
    onReconnect: (fn: () => void) => { reconnect = fn; },
    onMessage() {}, onStateChange() {}, onDrop() {}, onLeave() {}, leave() {}, send: vi.fn(),
  };
  vi.spyOn(net["client"], "joinOrCreate").mockResolvedValue(room as never);
  await net.quick({});
  expect(storage.get("winkit.session")).toBe("first");
  room.send.mockClear();
  return { net, restored, room, reconnect, storage };
}

it("saves the rotated session for a reload after automatic reconnection", async () => {
  const { reconnect, room, storage, restored } = await connected();
  reconnect();
  expect(room.send).not.toHaveBeenCalled();
  room.reconnectionToken = "second";
  await Promise.resolve();
  expect(storage.get("winkit.session")).toBe("second");
  expect(room.send).toHaveBeenCalledWith("hello", {});
  expect(restored).toHaveBeenCalledOnce();
});

it("does not put a token back when leaving during reconnection", async () => {
  const { reconnect, net, storage, restored } = await connected();
  reconnect();
  net.leave();
  await Promise.resolve();
  expect(storage.has("winkit.session")).toBe(false);
  expect(restored).not.toHaveBeenCalled();
});
