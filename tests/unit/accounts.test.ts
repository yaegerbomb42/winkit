import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { keyOf, openStore } from "../../server/src/season/store";

const pass = "a".repeat(32), password = "example long passphrase";
it("links a guest, survives a server restart, rejects duplicates and deletes the linked account", async () => {
  const dir = mkdtempSync(join(tmpdir(), "winkit-user-"));
  let s = openStore(dir);
  try {
    expect(s.lasting).toBe(true);
    const key = keyOf(pass);
    s.settle(key, { won: true, place: 1, kills: 3, headshots: 1, dealt: 300, taken: 10, longest: 80, ran: 500, crates: 0, drums: 0, blade: 0, road: 0 });
    expect(await s.accounts.register("pilot", password, pass, { xp: 550 })).toBe(true);
    s.close(); s = openStore(dir);
    expect(await s.accounts.login("pilot", password + "!")).toBeNull();
    expect(await s.accounts.login("missing", password)).toBeNull();
    const restored = await s.accounts.login("pilot", password);
    expect(restored).toBe(pass);
    expect(s.read(keyOf(restored!))).toMatchObject({ wins: 1, finished: 1 });
    expect(await s.accounts.register("pilot", password, "b".repeat(32), {})).toBe(false);
    expect(await s.accounts.register("other", password, pass, {})).toBe(false);
    expect(s.accounts.lookup(pass, { xp: 700, wins: -1, kills: 3 })).toMatchObject({ career: { xp: 700, wins: 0, kills: 3 } });
    expect(s.accounts.lookup(pass, { xp: 300, kills: 0 })).toMatchObject({ career: { xp: 700, kills: 3 } });
    s.forget(key);
    expect(s.accounts.lookup(pass)).toBeNull();
    expect(await s.accounts.login("pilot", password)).toBeNull();
  } finally { s.close(); rmSync(dir, { recursive: true, force: true }); }
});
