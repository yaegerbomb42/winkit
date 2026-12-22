/* Root UI multi-context panel: surfaces daemon view() honestly (plugs,
   resident/ingested/deduped tokens, cap meter, compaction savings, toggle)
   and shows an explicit empty/offline state instead of fake numbers. */
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const studioJs = read("assets/studio.js");
const studioCss = read("assets/studio.css");

new Script(studioJs, { filename: "assets/studio.js" });

assert.ok(studioJs.includes('"/contexts/multi"'), "root UI fetches daemon multi-context view");
assert.ok(studioJs.includes("capUsedPct") && studioJs.includes("turnCap"), "cap meter data wired");
assert.ok(studioJs.includes("residentTokens") && studioJs.includes("ingestedTokens") && studioJs.includes("dedupedTokens"),
  "plug token telemetry wired");
assert.ok(studioJs.includes("compactionSavedTokens") && studioJs.includes("dedupedTokens"), "dedupe + compaction savings wired");
assert.ok(studioJs.includes("data-multi-toggle"), "per-plug enable/disable button");
assert.ok(studioJs.includes('api("/contexts/multi", { id, enabled })'), "toggle posts enabled state to daemon");
assert.ok(studioJs.includes("No context plugs yet"), "honest empty state when daemon has no plugs");
assert.ok(studioJs.includes("Multi-context telemetry unavailable on this daemon"), "honest unavailable state for older daemons");
assert.ok(studioJs.includes('unavailable.has("x")'), "pane uses unavailable state, never guesses numbers");
assert.ok(studioJs.includes("multiContextView") || studioJs.includes("multiContext"), "multi-context state variable");
assert.ok(studioCss.includes("#studio progress") || studioCss.includes(".ctx-meter") || studioCss.includes(".multi-plug"),
  "cap meter / plug styles present");

console.log("multi-context panel checks passed");
