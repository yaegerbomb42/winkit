import { expect, it, vi } from "vitest";
import { Online, until } from "./online";

const flag = vi.hoisted(() => ({ paused: false }));
vi.mock("../../server/src/release", async original => ({
  ...await original<typeof import("../../server/src/release")>(),
  draining: () => flag.paused,
}));

it("lets a connected public player finish, holds the rematch and resumes on cancellation", async () => {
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
    flag.paused = true;
    const start = m.tickNo;
    await until(() => m.tickNo > start + 8);
    expect(m.phase).toBe("live");
    m.phaseEnd = m.tickNo + 3;
    await until(() => m.phase === "ended" && guest.got.includes("end"));
    const end = m.tickNo;
    m.phaseEnd = end + 1;
    await new Promise(resolve => setTimeout(resolve, 180));
    expect(m.tickNo).toBe(end);
    expect(m.people.some(p => p.connected)).toBe(true);
    flag.paused = false;
    await until(() => m.phase === "countdown");
  } finally { flag.paused = false; await net.stop(); }
});
