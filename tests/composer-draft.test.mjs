// v2 composer draft autosave: workspace InputBar restores an unsent draft
// after reload, shows saved/restored state, clears on send/clear.
// Text only — attachments are File objects and are honestly not persisted.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (r) => readFileSync(new URL(`../${r}`, import.meta.url), "utf8");
const lib = read("apps/winkit/src/lib/composerDraft.ts");
const bar = read("apps/winkit/src/components/InputBar.tsx");
for (const fn of ["draftKey", "parseDraft", "loadDraft", "saveDraft", "clearDraft", "draftLabel"])
  assert.ok(lib.includes(`export function ${fn}`), `helper ${fn} missing`);
assert.ok(lib.includes("20000"), "draft capped at 20k chars");
assert.ok(bar.includes("loadDraft"), "InputBar restores draft on mount");
assert.ok(bar.includes("saveDraft"), "InputBar autosaves draft");
assert.ok(bar.includes("clearDraft"), "InputBar clears draft on send/clear");
assert.ok(bar.includes("Draft restored") || bar.includes("draftLabel"), "visible draft state chip");
assert.ok(bar.includes("attachments aren") || bar.includes("attachments are not saved"), "honest attachment limit label");
for (const rel of ["src/lib/composerDraft.ts", "src/components/InputBar.tsx"])
  assert.equal(read(`apps/winkit/${rel}`), read(`server/winkit/${rel}`), `mirror drift ${rel}`);
console.log("composer-draft: all assertions passed");
