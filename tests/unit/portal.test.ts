import { beforeEach, describe, expect, it, vi } from "vitest";
import { crazyGames, type CrazySdk } from "../../client/src/portal-crazygames";
import { NO_PORTAL } from "../../client/src/portal";
import { keepPassIn, myPass } from "../../client/src/season";

function sdk(over: Partial<CrazySdk["game"]> = {}) {
  const calls: string[] = [], kept = new Map<string, string>(); let settings: ((s: { disableChat: boolean; muteAudio: boolean }) => void) | null = null, joins: ((p: Record<string, string>) => void) | null = null;
  const s: CrazySdk = {
    init: async () => { calls.push("init"); },
    game: {
      settings: { disableChat: false, muteAudio: false }, isInstantMultiplayer: false, inviteParams: null,
      gameplayStart: () => { calls.push("start"); }, gameplayStop: () => { calls.push("stop"); }, loadingStart: () => { calls.push("loading"); }, loadingStop: () => { calls.push("loaded"); }, happytime: () => { calls.push("happy"); },
      updateRoom: (r) => { calls.push(`room ${r.roomId} ${r.isJoinable}`); }, leftRoom: () => { calls.push("left"); }, inviteLink: (p) => `https://portal.test/?code=${p.code}`,
      addSettingsChangeListener: (f) => { settings = f; }, addJoinRoomListener: (f) => { joins = f; }, ...over,
    },
    user: { getUser: async () => ({ username: "Cheese.TLNU" }) }, data: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } },
  };
  return { s, calls, kept, mute: (m: boolean) => settings?.({ disableChat: false, muteAudio: m }), join: (p: Record<string, string>) => joins?.(p) };
}
beforeEach(() => { keepPassIn(null); });

describe("the game inside CrazyGames", () => {
  it("starts the kit, then says when loading begins and ends", async () => { const f = sdk(), p = await crazyGames(async () => f.s); p.loaded(); expect(f.calls).toEqual(["init", "loading", "loaded"]); });
  it("tells the portal about playing only when it changes", async () => { const f = sdk(), p = await crazyGames(async () => f.s); f.calls.length = 0; for (const on of [false, true, true, true, false, false]) p.playing(on); expect(f.calls).toEqual(["start", "stop"]); });
  it("shares the room so friends can join, and says when it is left", async () => { const f = sdk(), p = await crazyGames(async () => f.s); f.calls.length = 0; p.room("ABCDEF", true); p.room("ABCDEF", true); p.room("ABCDEF", false); p.room(null, false); p.room(null, false); expect(f.calls).toEqual(["room ABCDEF true", "room ABCDEF false", "left"]); });
  it("makes invite links that open the portal, not our files", async () => { const p = await crazyGames(async () => sdk().s); expect(p.invite("ABCDEF")).toBe("https://portal.test/?code=ABCDEF"); });
  it("reads the match somebody was invited to, and ignores nonsense", async () => { expect((await crazyGames(async () => sdk({ inviteParams: { code: "abcdef" } }).s)).invited).toBe("ABCDEF"); expect((await crazyGames(async () => sdk({ inviteParams: { code: "<b>" } }).s)).invited).toBe(""); });
  it("passes on friends who are joined later", async () => { const f = sdk(), p = await crazyGames(async () => f.s), got: string[] = []; p.onJoin((c) => got.push(c)); f.join({ code: "QWERTY" }); f.join({}); expect(got).toEqual(["QWERTY"]); });
  it("keeps quiet when the portal says so, now and later", async () => { const f = sdk({ settings: { disableChat: false, muteAudio: true } }), p = await crazyGames(async () => f.s), heard: boolean[] = []; p.onMute((m) => heard.push(m)); f.mute(false); expect(heard).toEqual([true, false]); });
  it("knows the player's name there, and keeps their secret with their account", async () => { const f = sdk(), p = await crazyGames(async () => f.s); expect(p.name).toBe("Cheese.TLNU"); keepPassIn(p.keeper); const mine = myPass(); expect(f.kept.get("winkit.pass")).toBe(mine); });
  it("uses the browser's own storage when saving is switched off there", async () => { const f = sdk(); f.s.data.getItem = () => { throw new Error("dataModuleDisabled"); }; expect((await crazyGames(async () => f.s)).keeper).toBeNull(); });
  it("has no voice chat", async () => { expect((await crazyGames(async () => sdk().s)).voice).toBe(false); });
  it("lets people play when the kit does not load or breaks", async () => { expect(await crazyGames(async () => { throw new Error("blocked"); })).toMatchObject({ voice: false, invited: "" }); const p = await crazyGames(async () => sdk({ gameplayStart: () => { throw new Error("broken"); } }).s); expect(() => p.playing(true)).not.toThrow(); });
  it("gives up on a kit that never answers", async () => { vi.useFakeTimers(); const p = crazyGames(() => new Promise<CrazySdk>(() => {})); await vi.advanceTimersByTimeAsync(9000); expect((await p).name).toBe(""); vi.useRealTimers(); });
});
describe("the game on its own site", () => { it("does nothing with a portal", () => { NO_PORTAL.playing(true); NO_PORTAL.room("ABCDEF", true); expect(NO_PORTAL.invite("ABCDEF")).toBeNull(); expect(NO_PORTAL.voice).toBe(true); }); });
