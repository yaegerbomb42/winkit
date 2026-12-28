import test from "node:test";
import assert from "node:assert/strict";

// Left rail: slim collapsible session rail (desktop). Recents come only from
// real persisted sessions — archived excluded, pinned first, newest first,
// bounded count, honest title fallback. Collapse state persists; widths are
// bounded so the center stage is never displaced beyond the rail itself.
const r = await import("../src/lib/leftRail.ts");

const NOW = Date.parse("2026-12-24T08:00:00Z");
const sess = (id, title, updatedAt, extra = {}) => ({
  id,
  title,
  updatedAt,
  createdAt: updatedAt,
  archivedAt: null,
  pinned: false,
  ...extra,
});

test("recents: pinned first, then newest, archived excluded, bounded", () => {
  const rows = [
    sess("a", "Older task", "2026-12-20T08:00:00Z"),
    sess("b", "Newest task", "2026-12-24T07:00:00Z"),
    sess("c", "Pinned old", "2026-12-18T08:00:00Z", { pinned: true }),
    sess("d", "Archived", "2026-12-24T07:30:00Z", { archivedAt: "2026-12-24T07:31:00Z" }),
    sess("e", "Mid task", "2026-12-22T08:00:00Z"),
  ];
  const out = r.buildRailRecents(rows, { currentSessionId: "b", limit: 3, now: NOW });
  assert.deepEqual(out.map((x) => x.id), ["c", "b", "e"]);
  assert.equal(out[1].current, true);
  assert.equal(out[0].current, false);
  assert.equal(out[0].pinned, true);
});

test("recents: empty input stays empty (honest empty state, never invented)", () => {
  assert.deepEqual(r.buildRailRecents([], { now: NOW }), []);
  assert.deepEqual(r.buildRailRecents(null, { now: NOW }), []);
  assert.deepEqual(r.buildRailRecents(undefined, { now: NOW }), []);
});

test("recents: blank title falls back, long title truncates, age is relative", () => {
  const out = r.buildRailRecents(
    [
      sess("x", "   ", "2026-12-24T07:00:00Z"),
      sess("y", "z".repeat(120), "2026-12-24T06:00:00Z"),
    ],
    { now: NOW },
  );
  assert.equal(out[0].title, "New session");
  assert.ok(out[1].title.length <= 61 && out[1].title.endsWith("…"));
  assert.match(out[0].age, /1h|60m|hour/);
});

test("recents: running dot only for sessions with a real active run", () => {
  const out = r.buildRailRecents(
    [sess("a", "A", "2026-12-24T07:00:00Z"), sess("b", "B", "2026-12-24T06:00:00Z")],
    { now: NOW, activeSessionIds: ["b", null, undefined] },
  );
  assert.equal(out[0].running, false);
  assert.equal(out[1].running, true);
  const none = r.buildRailRecents([sess("a", "A", "2026-12-24T07:00:00Z")], { now: NOW });
  assert.equal(none[0].running, false);
});

test("recents: untouched drafts are not listed, real or kept ones are", () => {
  const at = "2026-12-24T07:00:00Z";
  const rows = [
    { ...sess("draft", "New session", at), runCount: 0 },
    { ...sess("ran", "New session", at), runCount: 1 },
    { ...sess("named", "Plan", at), runCount: 0 },
    { ...sess("pin", "New session", at), runCount: 0, pinned: true },
    { ...sess("busy", "New session", at), runCount: 0 },
    sess("unknown", "New session", at),
  ];
  const ids = r.buildRailRecents(rows, { now: NOW, activeSessionIds: ["busy"] }).map((x) => x.id).sort();
  assert.deepEqual(ids, ["busy", "named", "pin", "ran", "unknown"]);
});

test("collapse: persisted parse/serialize round-trip, garbage defaults open", () => {
  assert.equal(r.parseRailCollapsed("1"), true);
  assert.equal(r.parseRailCollapsed("0"), false);
  assert.equal(r.parseRailCollapsed(null), false);
  assert.equal(r.parseRailCollapsed("yes"), false);
  assert.equal(r.serializeRailCollapsed(true), "1");
  assert.equal(r.serializeRailCollapsed(false), "0");
  assert.equal(r.parseRailCollapsed(r.serializeRailCollapsed(true)), true);
});

test("widths: bounded icon strip vs open rail", () => {
  assert.equal(r.railWidth(true), r.RAIL_COLLAPSED_WIDTH);
  assert.equal(r.railWidth(false), r.RAIL_OPEN_WIDTH);
  assert.ok(r.RAIL_COLLAPSED_WIDTH >= 48 && r.RAIL_COLLAPSED_WIDTH <= 64);
  assert.ok(r.RAIL_OPEN_WIDTH >= 200 && r.RAIL_OPEN_WIDTH <= 264);
  assert.ok(r.RAIL_KEY.includes("leftRail") || r.RAIL_KEY.includes("left-rail"));
});
