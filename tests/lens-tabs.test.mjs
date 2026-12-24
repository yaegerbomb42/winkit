// Right-pane lens tabs (lane/lens-tabs-1939): Computer|Browser|Files|Builds|
// Output in apps/winkit/src, auto-switch per trajectory phase with a journal
// note, pinnable, honest empty/off states wired to workspace contracts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const pane = read("apps/winkit/src/components/LensPane.tsx");
const lib = read("apps/winkit/src/lib/lens.ts");
const daemon = read("apps/winkit/src/lib/daemon.ts");
const workspace = read("apps/winkit/src/components/Workspace.tsx");

// The five lenses, in order, with the design labels.
for (const id of ["computer", "browser", "files", "builds", "output"])
  assert.ok(lib.includes(`"${id}"`), `lens.ts missing lens id ${id}`);
for (const label of ["Computer", "Browser", "Files", "Builds", "Output"])
  assert.ok(lib.includes(`: "${label}"`), `lens.ts missing label ${label}`);

// Auto-switch is driven by the trajectory derivation and journaled; pinning
// (persisted) is the only thing that holds a lens still.
for (const want of ["deriveLens(entries)", "shouldAutoSwitch", "formatLensNote", "winkit:lens", "LENS_PIN_KEY"])
  assert.ok(pane.includes(want) || lib.includes(want), `lens auto-switch missing: ${want}`);
for (const want of ["togglePin", "PinOff", "pinned — auto-switch off", "serializeLensPin", "parseLensPin"])
  assert.ok(pane.includes(want) || lib.includes(want), `lens pinning missing: ${want}`);

// Real contracts only — one fetcher per lens surface, never fabricated state.
for (const want of ["fetchComputerState", "fetchBrowserStatus", "fetchDeliverables", "fetchWorkspaceFiles", "/computer/state", "/browser/status", "/deliverables"])
  assert.ok(daemon.includes(want), `daemon lens client missing: ${want}`);
// Honest off states for each unreachable shape (contracts §1/§5).
for (const want of ["Daemon unreachable", "Sign in to view", "Not available for this account", "Not on this daemon yet", 'access === "denied"', "available === false"])
  assert.ok(pane.includes(want), `lens honest off-state missing: ${want}`);
// Builds lens reads the same dev-port poll as Live Preview.
assert.ok(pane.includes("/api/preview/ports"), "builds lens must reuse the preview port poll");

// Workspace mounts the lens pane in the right column above the Inspector.
assert.ok(workspace.includes("<LensPane entries={agent.entries}"), "Workspace must mount LensPane with trajectory entries");
assert.ok(workspace.includes("Right pane lenses") === false, "tab list aria lives in LensPane, not Workspace");
assert.ok(pane.includes('aria-label="Right pane lenses"'), "LensPane tablist aria-label missing");

// apps <-> server mirrors stay byte-identical for every touched file.
for (const rel of [
  "src/lib/lens.ts",
  "src/lib/daemon.ts",
  "src/components/LensPane.tsx",
  "src/components/Workspace.tsx",
]) {
  const a = read(`apps/winkit/${rel}`);
  const b = read(`server/winkit/${rel}`);
  assert.equal(a, b, `mirror drift: ${rel} differs between apps/winkit and server/winkit`);
}

// No key material, pooling, or fake-live copy in the lens surfaces.
for (const banned of ["apiKey", "fake", "demo data", "lorem"])
  assert.ok(!pane.toLowerCase().includes(banned), `lens pane carries banned content: ${banned}`);

console.log("lens-tabs: all assertions passed");
