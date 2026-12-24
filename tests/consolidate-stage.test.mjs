// Consolidation: one stage, many lenses. Computer only in right lens,
// center = trajectory + composer, context/memory cards live in Mind,
// mobile bottom surface bar with swipe between surfaces.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const ws = read("apps/winkit/src/components/Workspace.tsx");
const cursor = read("apps/winkit/src/lib/workspaceCursor.ts");

// No center computer duplicate.
assert.ok(!ws.includes("VmScreen") && !ws.includes("PreviewPane"), "center computer duplicate remains");
// Center stage: trajectory + composer inside main.
const main = ws.slice(ws.indexOf("<main"), ws.indexOf("</main>"));
assert.ok(main.includes("ActivityLog") && main.includes("InputBar"), "center must be trajectory+composer");
assert.ok(main.includes("CheckpointTimeline"), "checkpoint rail in center");
// Right lens only computer surface.
assert.ok(ws.includes("LensPane"), "right lens missing");
// Context/memory cards moved to Mind: inspector no longer carries them.
assert.ok(!ws.includes('{ id: "context"') && !ws.includes('{ id: "memory"'), "context/memory inspector tabs remain");
assert.ok(ws.includes("MindDrawer"), "Mind drawer missing");
// Mobile: bottom bar, Task|Computer|Mind surfaces, swipe handler.
assert.ok(cursor.includes('"task"') && cursor.includes('"computer"') && cursor.includes('"mind"'), "mobile surfaces not renamed");
assert.ok(ws.includes("onTouchStart") && ws.includes("onTouchEnd"), "mobile swipe missing");
assert.ok(ws.includes("max-lg:order-last") || ws.includes("bottom-0"), "mobile bottom bar missing");
// Mirrors.
for (const rel of ["src/components/Workspace.tsx", "src/lib/workspaceCursor.ts"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("consolidate-stage: all assertions passed");
