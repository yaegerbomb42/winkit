import { expect, it, vi } from "vitest";
import { WP } from "@winkit/shared";
import { updateState } from "../../client/src/release";
import { Online, until } from "./online";

const flag = vi.hoisted(() => ({ paused: false }));
vi.mock("../../server/src/release", async original => ({
  ...await original<typeof import("../../server/src/release")>(),
  draining: () => flag.paused,
}));

it("holds a reconnecting player’s seat and kit through a mixed-version public drain", async () => {
  const net = new Online(2657);
  await net.start();
  try {
    const guest = await net.quick({ name: "Pilot" });
    const m = net.roomOf(guest.room.roomId)!.match;
    await until(() => m.phaseEnd > 0);
    m.phaseEnd = m.tickNo + 2;
    await until(() => m.phase === "countdown");
    m.phaseEnd = m.tickNo + 2;
    await until(() => m.phase === "live");
    // Both page releases can finish the round, but a new public player cannot join.
    const pages = ["old", "new"];
    const prompts = (release: string) => pages.map(page => updateState(m.phase, flag.paused, page !== release));
    flag.paused = true;
    expect(prompts("old")).toEqual(["play", "play"]);
    await expect(net.quick({ name: "Late" })).rejects.toThrow(/updating between matches/i);

    const p = m.players.get(guest.id)!;
    const kit = { weapon: WP.rifle, ammo: 13, holster: WP.pistol, holsterAmmo: 5 };
    Object.assign(p.sim, kit);
    p.weapon = kit.weapon;
    const token = guest.room.reconnectionToken;
    guest.room.reconnection.enabled = false;
    guest.room.connection.close(4010);
    await until(() => !p.connected);
    const back = await net.guest(client => client.reconnect(token));
    expect(back.id).toBe(guest.id);
    expect(back.room.sessionId).toBe(guest.room.sessionId);
    expect(m.people).toHaveLength(1);
    expect(m.players.get(back.id)).toBe(p);
    expect(p.connected).toBe(true);
    expect(p.sim).toMatchObject(kit);
    await until(() => back.snaps.at(-1)?.self);
    expect(back.snaps.at(-1)!.self).toMatchObject(kit);

    const start = m.tickNo;
    await until(() => m.tickNo > start + 8);
    expect(m.phase).toBe("live");
    m.phaseEnd = m.tickNo + 3;
    await until(() => m.phase === "ended" && back.got.includes("end"));
    const end = m.tickNo;
    m.phaseEnd = end + 1;
    await new Promise(resolve => setTimeout(resolve, 180));
    expect(m.tickNo).toBe(end);
    expect(m.people.some(p => p.connected)).toBe(true);
    expect(prompts("old")).toEqual(["wait", "wait"]);
    flag.paused = false;
    expect(prompts("new")).toEqual(["refresh", "play"]);
    expect(prompts("old")).toEqual(["play", "refresh"]);
    await until(() => m.phase === "countdown");
  } finally { flag.paused = false; await net.stop(); }
});
