import test from "node:test";
import assert from "node:assert/strict";

const lens = await import("../src/lib/lens.ts");
const {
  LENS_IDS,
  deriveLens,
  formatLensNote,
  lensActivity,
  lensBadges,
  lensForEntry,
  lensNoteTime,
  parseLensPin,
  recentBuildEntries,
  serializeLensPin,
  shouldAutoSwitch,
} = lens;

const E = (kind, extra = {}) => ({ kind, tag: "", text: "", ...extra });

test("lens catalog is exactly Computer|Browser|Files|Builds|Output", () => {
  assert.deepEqual([...LENS_IDS], ["computer", "browser", "files", "builds", "output"]);
});

test("entry kinds map to their surface; chat kinds never switch", () => {
  assert.equal(lensForEntry(E("computer"))?.lens, "computer");
  assert.equal(lensForEntry(E("browser"))?.lens, "browser");
  assert.equal(lensForEntry(E("file"))?.lens, "files");
  assert.equal(lensForEntry(E("bash"))?.lens, "builds");
  assert.equal(lensForEntry(E("checkpoint"))?.lens, "output");
  for (const kind of ["user", "assistant", "thought", "thinking", "status", "error", "rollback"]) {
    assert.equal(lensForEntry(E(kind)), null, `${kind} must not switch the lens`);
  }
});

test("generic tool entries fall back to verb patterns", () => {
  assert.equal(lensForEntry(E("tool", { text: "npm run build" }))?.lens, "builds");
  assert.equal(lensForEntry(E("tool", { text: "wrote src/app/page.tsx" }))?.lens, "files");
  assert.equal(lensForEntry(E("tool", { text: "deliverable ready for download" }))?.lens, "output");
  assert.equal(lensForEntry(E("tool", { text: "clicked checkout button" }))?.lens, "browser");
  assert.equal(lensForEntry(E("tool", { text: "searched memory" })), null);
});

test("deriveLens: latest surface-bearing entry wins, backwards scan", () => {
  const entries = [E("file"), E("assistant"), E("browser"), E("thinking")];
  const d = deriveLens(entries);
  assert.equal(d?.lens, "browser");
  assert.equal(d?.entryIndex, 2);
  assert.equal(deriveLens([E("user"), E("assistant")]), null);
  assert.equal(deriveLens([]), null);
});

test("pin holds the lens; unpinned follows the agent", () => {
  const derived = { lens: "browser", reason: "browser step", entryIndex: 3 };
  assert.equal(shouldAutoSwitch("computer", false, derived), true);
  assert.equal(shouldAutoSwitch("computer", true, derived), false);
  assert.equal(shouldAutoSwitch("browser", false, derived), false);
  assert.equal(shouldAutoSwitch("computer", false, null), false);
});

test("pin persistence round-trips and corrupt data falls back to default", () => {
  assert.deepEqual(parseLensPin(serializeLensPin({ lens: "files", pinned: true })), { lens: "files", pinned: true });
  assert.deepEqual(parseLensPin(null), { lens: "computer", pinned: false });
  assert.deepEqual(parseLensPin("not-json{{"), { lens: "computer", pinned: false });
  assert.deepEqual(parseLensPin(JSON.stringify({ lens: "nope", pinned: "yes" })), { lens: "computer", pinned: false });
  assert.deepEqual(parseLensPin(JSON.stringify({ lens: "builds" })), { lens: "builds", pinned: false });
});

test("journal note format is one short line with the lens label", () => {
  assert.equal(formatLensNote({ at: 0, lens: "browser", text: "browser step" }), "Lens → Browser · browser step");
  assert.match(lensNoteTime(new Date(2026, 11, 23, 19, 4).getTime()), /^19:04$/);
});

test("badges only appear for positive live counts", () => {
  assert.deepEqual(lensBadges({ files: 0, ports: 0, deliverables: 0 }), {});
  assert.deepEqual(lensBadges({ files: 3, ports: 1, deliverables: 2 }), { builds: 1, files: 3, output: 2 });
  assert.deepEqual(lensBadges({}), {});
});

test("recentBuildEntries collects bash + build tools newest-first, capped", () => {
  const entries = [
    E("bash", { text: "npm run build" }),
    E("file", { text: "wrote a.ts" }),
    E("tool", { text: "pytest -q" }),
    E("bash", { text: "ls" }),
  ];
  const got = recentBuildEntries(entries, 2);
  assert.equal(got.length, 2);
  assert.equal(got[0].text, "ls");
  assert.equal(got[1].text, "pytest -q");
});

test("lensActivity counts mapped entries per lens", () => {
  const counts = lensActivity([E("browser"), E("browser"), E("user"), E("file")]);
  assert.deepEqual(counts, { computer: 0, browser: 2, files: 1, builds: 0, output: 0 });
});
