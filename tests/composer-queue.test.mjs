// Queued follow-ups: composer queues the next prompt while a run is live
// and auto-sends on the running->idle edge; mirrors byte-identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/composerQueue.ts");
const bar = read("apps/winkit/src/components/InputBar.tsx");
assert.ok(lib.includes("export function enqueuePrompt"), "enqueue helper missing");
assert.ok(lib.includes("export function shouldAutoSend"), "auto-send edge helper missing");
assert.ok(bar.includes("composerQueue"), "InputBar must wire the queue");
assert.ok(bar.includes("Queue follow-up"), "queue action must be visible while running");
assert.ok(bar.includes("shouldAutoSend"), "InputBar must auto-send on run finish");
assert.ok(!bar.includes("Queue a follow-up — sends when this run finishes") === false, "queue placeholder missing");
assert.ok(!/queued[^"]*\bVM\b/i.test(bar), "no VM copy in queue UI");
for (const mirror of [
  "server/winkit/src/lib/composerQueue.ts",
  "server/winkit/src/components/InputBar.tsx",
  "server/winkit/tests/composer-queue.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("composer-queue root checks ok");
