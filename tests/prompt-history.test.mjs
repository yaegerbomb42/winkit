// Prompt history recall: Up/Down in composer over real sent prompts; mirrors identical.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/promptHistory.ts");
const bar = read("apps/winkit/src/components/InputBar.tsx");
assert.ok(lib.includes("export function recallStep"), "recall stepper missing");
assert.ok(lib.includes("export function pushHistory"), "history recorder missing");
assert.ok(bar.includes("recallStep"), "composer must recall on arrows");
assert.ok(bar.includes("↑ history"), "composer must hint the shortcut");
for (const mirror of [
  "server/winkit/src/lib/promptHistory.ts",
  "server/winkit/src/components/InputBar.tsx",
  "server/winkit/tests/prompt-history.test.mjs",
]) {
  const apps = mirror.replace("server/winkit/", "apps/winkit/");
  assert.equal(read(mirror), read(apps), `${mirror} diverged from ${apps}`);
}
console.log("prompt-history root checks ok");
