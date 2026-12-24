import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Jump-to-latest pill: competitor parity (ChatGPT/Claude scroll-back
// pattern, clean-room). While the user reads history during a long run,
// auto-stick pauses; today there is no way back except manual scrolling
// and no signal that new entries arrived. The pill names the real count
// of entries that arrived since the user scrolled up — never invented.
const sp = await import("../src/lib/scrollPill.ts");

test("distanceFromBottom / isNearBottom use the existing 40px stick threshold", () => {
  assert.equal(sp.NEAR_BOTTOM_PX, 40);
  assert.equal(sp.distanceFromBottom({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 }), 0);
  assert.equal(sp.distanceFromBottom({ scrollHeight: 1000, scrollTop: 0, clientHeight: 400 }), 600);
  assert.equal(sp.isNearBottom({ scrollHeight: 1000, scrollTop: 565, clientHeight: 400 }), true);
  assert.equal(sp.isNearBottom({ scrollHeight: 1000, scrollTop: 559, clientHeight: 400 }), false);
  // Content shorter than the viewport is always at the bottom.
  assert.equal(sp.isNearBottom({ scrollHeight: 300, scrollTop: 0, clientHeight: 400 }), true);
});

test("pill hidden at bottom or with no entries; visible when scrolled up", () => {
  assert.deepEqual(sp.pillState({ nearBottom: true, seenCount: 5, totalCount: 9 }),
    { visible: false, newCount: 0, label: "" });
  assert.deepEqual(sp.pillState({ nearBottom: false, seenCount: 0, totalCount: 0 }),
    { visible: false, newCount: 0, label: "" });
  assert.equal(sp.pillState({ nearBottom: false, seenCount: 9, totalCount: 9 }).visible, true);
});

test("label counts only entries that arrived since scroll-up, honestly", () => {
  assert.equal(sp.pillState({ nearBottom: false, seenCount: 9, totalCount: 9 }).label, "Jump to latest");
  assert.equal(sp.pillState({ nearBottom: false, seenCount: 9, totalCount: 10 }).label, "1 new · Jump to latest");
  assert.equal(sp.pillState({ nearBottom: false, seenCount: 9, totalCount: 21 }).label, "12 new · Jump to latest");
  assert.equal(sp.pillState({ nearBottom: false, seenCount: 9, totalCount: 21 }).newCount, 12);
  // Session reset / shrink never yields a negative count.
  assert.equal(sp.pillState({ nearBottom: false, seenCount: 21, totalCount: 3 }).newCount, 0);
});

test("ActivityLog wires the pill: scroll tracking, jump restores stick", () => {
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("pillState"), "pill decision must come from lib/scrollPill");
  assert.ok(log.includes("isNearBottom"), "scroll handler must use the shared threshold");
  assert.ok(log.includes("Jump to latest") || log.includes("pill.label"), "pill must render its label");
  assert.ok(log.includes("aria-label=\"Jump to latest\""), "pill needs an accessible name");
});
