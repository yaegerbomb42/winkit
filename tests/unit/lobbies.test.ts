import { describe, expect, it } from "vitest";
import { shownName } from "@winkit/shared";
import { describeLobby, readStatus, summarise } from "../../client/src/lobbies";

describe("the live count on the start menu", () => {
  it("adds up people and bots across matches", () => {
    expect(summarise([{ phase: "live", people: 2, bots: 48 }, { phase: "waiting", people: 1, bots: 0 }])).toBe("3 people and 48 bots in 2 public matches");
    expect(summarise([{ phase: "live", people: 1, bots: 1 }])).toBe("1 person and 1 bot in 1 public match");
    expect(summarise([])).toBe("No public match is running. Press Play to start one.");
  });
  it("says how many bots each match holds, and when they are still to come", () => {
    expect(describeLobby({ phase: "live", people: 1, bots: 49 })).toEqual({ state: "Playing", who: "1 person, 49 bots" });
    expect(describeLobby({ phase: "countdown", people: 2, bots: 48 })).toEqual({ state: "Starting", who: "2 people, 48 bots" });
    expect(describeLobby({ phase: "waiting", people: 2, bots: 0 })).toEqual({ state: "Waiting", who: "2 people, bots join at the start" });
  });
  it("takes nothing on trust from the server", () => {
    expect(readStatus({ players: 1, matches: [{ phase: "live", people: 1, bots: 49 }] })).toEqual([{ phase: "live", people: 1, bots: 49 }]);
    for (const bad of [null, "x", {}, { players: 3 }, { matches: "x" }]) expect(readStatus(bad)).toBeNull();
    expect(readStatus({ matches: [null, { phase: "<b>", people: 1, bots: 1 }, { phase: "live", people: "1", bots: 1 }, { phase: "live", people: -1, bots: 1 }] })).toEqual([]);
  });
  it("marks a bot wherever its name is written out", () => {
    expect(shownName({ name: "Ash", bot: true })).toBe("Ash (bot)"); expect(shownName({ name: "Ada", bot: false })).toBe("Ada");
  });
});
