import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Trajectory search bar finish (find-bar pattern, clean-room): one clear
// control for query+errors, Esc clears the query, the errors pill carries
// the real error count, and the count label says matches honestly instead
// of a bare fraction. Counts cover trajectory entries only.
const sb = await import("../src/lib/searchBar.ts");

test("trajectoryErrorCount: same predicate as the errors-only filter", () => {
  const entries = [
    { kind: "assistant", err: false },
    { kind: "error", err: false },
    { kind: "bash", err: true },
    { kind: "bash", err: false },
    { kind: "error", err: true },
  ];
  assert.equal(sb.trajectoryErrorCount(entries), 3);
  assert.equal(sb.trajectoryErrorCount([]), 0);
});

test("searchBarState: idle shows total + error count, no clear", () => {
  const s = sb.searchBarState({ query: "", errorsOnly: false, filtered: 12, total: 12, errorCount: 2 });
  assert.equal(s.active, false);
  assert.equal(s.showClear, false);
  assert.equal(s.countLabel, "12 entries");
  assert.equal(s.errorsLabel, "errors 2");
});

test("searchBarState: active filter shows matches + clear; blank query is idle", () => {
  const s = sb.searchBarState({ query: "npm", errorsOnly: false, filtered: 3, total: 12, errorCount: 0 });
  assert.equal(s.active, true);
  assert.equal(s.showClear, true);
  assert.equal(s.countLabel, "3 of 12 match");
  assert.equal(s.errorsLabel, "errors");
  assert.equal(s.clearLabel, "Clear search and filters");
  const e = sb.searchBarState({ query: "  ", errorsOnly: true, filtered: 1, total: 12, errorCount: 1 });
  assert.equal(e.active, true);
  assert.equal(e.countLabel, "1 of 12 match");
  const blank = sb.searchBarState({ query: "   ", errorsOnly: false, filtered: 12, total: 12, errorCount: 0 });
  assert.equal(blank.active, false);
  assert.equal(blank.countLabel, "12 entries");
  const none = sb.searchBarState({ query: "zzz", errorsOnly: false, filtered: 0, total: 12, errorCount: 0 });
  assert.equal(none.countLabel, "0 of 12 match");
});

test("wiring: clear + Esc + error count + no-match clear in ActivityLog", () => {
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("trajectoryErrorCount(entries)"), "error count must derive from entries");
  assert.ok(log.includes("searchBarState("), "labels must derive from searchBarState");
  assert.ok(log.includes('aria-label={bar.clearLabel}'), "clear button must be labelled");
  assert.ok(log.includes('e.key === "Escape"'), "Esc must clear the query");
  assert.ok(log.includes("{bar.errorsLabel}"), "errors pill must show the count label");
  assert.ok(log.includes("No trajectory entries match."), "no-match row stays honest");
  assert.ok(log.includes("clearSearch"), "clear handler must reset query+errors");
});
