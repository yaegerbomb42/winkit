import { expect, it } from "vitest";
import { updateState } from "../../client/src/release";
import { leased } from "../../server/src/release";
import { execFileSync } from "node:child_process";

it("keeps the VPS rollout scripts executable by bash and Node", () => {
  execFileSync("bash", ["-n", "deploy/vps.sh"]);
  execFileSync(process.execPath, ["--check", "deploy/drain.mjs"]);
});
it("never covers live gameplay and prompts for the new version only after cutover", () => {
  for (const pending of [true, false]) expect(updateState("live", pending, true)).toBe("play");
  for (const phase of ["waiting", "countdown", "ended"] as const) {
    expect(updateState(phase, false, false)).toBe("play");
    expect(updateState(phase, true, false)).toBe("wait");
    expect(updateState(phase, false, true)).toBe("refresh");
  }
});
it("reopens matchmaking if a deployment dies", () => {
  expect(leased(undefined, 90000)).toBe(false);
  expect(leased(80000, 90000)).toBe(true);
  expect(leased(30000, 90000)).toBe(false);
});
