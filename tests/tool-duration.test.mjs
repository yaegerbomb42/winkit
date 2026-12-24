// Per-tool elapsed: honest chips from real timestamps only; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/toolDuration.ts");
const agent = read("apps/winkit/src/lib/agent.ts");
const log = read("apps/winkit/src/components/ActivityLog.tsx");
assert.ok(lib.includes("export function formatToolDuration"), "formatter missing");
assert.ok(lib.includes("export function resolveToolLatencyMs"), "resolver missing");
assert.ok(agent.includes("resolveToolLatencyMs(p.startedAt"), "live path must stamp latency");
assert.ok(agent.includes("e.toolLatencyMs"), "hydrate must carry projector latency");
assert.ok(log.includes("toolDurationChip(e)"), "row chip must derive from entry");
assert.ok(log.includes("stepToolTime(entries)"), "step total must derive from entries");
for (const mirror of [
  "server/winkit/src/lib/toolDuration.ts",
  "server/winkit/src/lib/agent.ts",
  "server/winkit/src/components/ActivityLog.tsx",
  "server/winkit/tests/tool-duration.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("tool-duration root checks ok");
