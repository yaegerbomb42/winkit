import { describe, expect, it } from "vitest";
import { shownName } from "@winkit/shared";
import { clock, describeLobby, nextStart, readStatus, summarise } from "../../client/src/lobbies";

describe("the live count on the start menu", () => {
  it("adds up people and bots across matches", () => {
    expect(summarise([{ mode: "solo", phase: "live", people: 2, bots: 48, startsIn: 0 }, { mode: "solo", phase: "waiting", people: 1, bots: 0, startsIn: 0 }])).toBe("3 people and 48 bots in 2 public matches");
    expect(summarise([{ mode: "solo", phase: "live", people: 1, bots: 1, startsIn: 0 }])).toBe("1 person and 1 bot in 1 public match");
    expect(summarise([])).toBe("No public match is running. Press Play to start one.");
  });
  it("says how many bots each match holds, and when they are still to come", () => {
    expect(describeLobby({ mode: "solo", phase: "live", people: 1, bots: 49, startsIn: 0 })).toEqual({ state: "Solo, playing", who: "1 person, 49 bots" });
    expect(describeLobby({ mode: "solo", phase: "countdown", people: 2, bots: 48, startsIn: 0 })).toEqual({ state: "Solo, starting", who: "2 people, 48 bots" });
    expect(describeLobby({ mode: "solo", phase: "waiting", people: 2, bots: 0, startsIn: 0 })).toEqual({ state: "Solo, waiting", who: "2 people, bots join at the start" });
    expect(describeLobby({ mode: "solo", phase: "waiting", people: 4, bots: 0, startsIn: 0 }).who).toBe("4 people, bots join at the start"); expect(describeLobby({ mode: "solo", phase: "waiting", people: 50, bots: 0, startsIn: 0 }).who).toBe("50 people, no bots"); expect(describeLobby({ mode: "solo", phase: "live", people: 50, bots: 0, startsIn: 0 }).who).toBe("50 people, no bots");
  });
  it("counts down to the first match that can still be joined", () => {
    expect(nextStart([{ mode: "solo", phase: "live", people: 1, bots: 49, startsIn: 0 }, { mode: "solo", phase: "waiting", people: 1, bots: 0, startsIn: 42 }, { mode: "solo", phase: "countdown", people: 1, bots: 49, startsIn: 7 }])).toBe(7);
    expect(nextStart([{ mode: "solo", phase: "live", people: 1, bots: 49, startsIn: 30 }])).toBeNull(); expect(nextStart([])).toBeNull();
    expect(clock(60)).toBe("1:00"); expect(clock(9)).toBe("0:09");
  });
  it("takes nothing on trust from the server", () => {
    expect(readStatus({ players: 1, matches: [{ mode: "solo", phase: "live", people: 1, bots: 49, startsIn: 0 }] })).toEqual([{ mode: "solo", phase: "live", people: 1, bots: 49, startsIn: 0 }]);
    for (const bad of [null, "x", {}, { players: 3 }, { matches: "x" }]) expect(readStatus(bad)).toBeNull();
    expect(readStatus({ matches: [null, { mode: "solo", phase: "<b>", people: 1, bots: 1 }, { mode: "solo", phase: "live", people: "1", bots: 1 }, { mode: "solo", phase: "live", people: -1, bots: 1 }] })).toEqual([]);
  });
  it("marks a bot wherever its name is written out", () => {
    expect(shownName({ name: "Ash", bot: true })).toBe("Ash (bot)"); expect(shownName({ name: "Ada", bot: false })).toBe("Ada");
  });
});
