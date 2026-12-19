import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const c = await import("../src/lib/onboardingChecklist.ts");

const statuses = (signals) => c.deriveChecklist(signals).map((i) => `${i.id}:${i.status}`);

test("none done: pair is the one active step, the rest wait", () => {
  assert.deepEqual(statuses({ paired: false, provider: false, firstTask: false }), [
    "pair:active",
    "provider:todo",
    "first-task:todo",
  ]);
});

test("partial: done steps check off, next incomplete becomes active", () => {
  assert.deepEqual(statuses({ paired: true, provider: false, firstTask: false }), [
    "pair:done",
    "provider:active",
    "first-task:todo",
  ]);
  assert.deepEqual(statuses({ paired: true, provider: true, firstTask: false }), [
    "pair:done",
    "provider:done",
    "first-task:active",
  ]);
  // Out-of-order completion (ran a task before pairing) is represented as-is.
  assert.deepEqual(statuses({ paired: false, provider: true, firstTask: true }), [
    "pair:active",
    "provider:done",
    "first-task:done",
  ]);
});

test("all done: every item done, count is 3", () => {
  const items = c.deriveChecklist({ paired: true, provider: true, firstTask: true });
  assert.deepEqual(items.map((i) => i.status), ["done", "done", "done"]);
  assert.equal(c.checklistAllDone(items), true);
  assert.equal(c.checklistDoneCount(items), 3);
});

test("unknown signals are never marked done and never become the active nag", () => {
  assert.deepEqual(statuses({ paired: true, provider: null, firstTask: false }), [
    "pair:done",
    "provider:unknown",
    "first-task:active",
  ]);
  const items = c.deriveChecklist({ paired: null, provider: null, firstTask: null });
  assert.deepEqual(items.map((i) => i.status), ["unknown", "unknown", "unknown"]);
  assert.equal(c.checklistAllDone(items), false);
  assert.equal(items[0].hint, "Checking…");
});

test("visibility: incomplete shows, dismissed hides forever", () => {
  const items = c.deriveChecklist({ paired: false, provider: false, firstTask: false });
  assert.equal(c.checklistVisibility({ dismissed: false, items, seenIncomplete: false }), "checklist");
  assert.equal(c.checklistVisibility({ dismissed: true, items, seenIncomplete: true }), "hidden");
});

test("visibility: all done on first sight stays hidden (returning user)", () => {
  const items = c.deriveChecklist({ paired: true, provider: true, firstTask: true });
  assert.equal(c.checklistVisibility({ dismissed: false, items, seenIncomplete: false }), "hidden");
});

test("visibility: finishing after seeing it incomplete collapses to complete", () => {
  const items = c.deriveChecklist({ paired: true, provider: true, firstTask: true });
  assert.equal(c.checklistVisibility({ dismissed: false, items, seenIncomplete: true }), "complete");
  assert.equal(c.checklistVisibility({ dismissed: true, items, seenIncomplete: true }), "hidden");
});

test("visibility: all-unknown stays hidden rather than flashing", () => {
  const items = c.deriveChecklist({ paired: true, provider: null, firstTask: true });
  assert.equal(c.checklistVisibility({ dismissed: false, items, seenIncomplete: false }), "hidden");
  // But a known-incomplete step shows even while another is still unknown.
  const mixed = c.deriveChecklist({ paired: false, provider: null, firstTask: false });
  assert.equal(c.checklistVisibility({ dismissed: false, items: mixed, seenIncomplete: false }), "checklist");
});

test("dismissal persistence: only an explicit stored 1 counts", () => {
  assert.equal(c.parseChecklistDismissed(c.serializeChecklistDismissed()), true);
  assert.equal(c.parseChecklistDismissed(null), false);
  assert.equal(c.parseChecklistDismissed(undefined), false);
  assert.equal(c.parseChecklistDismissed(""), false);
  assert.equal(c.parseChecklistDismissed("true"), false);
  assert.equal(c.parseChecklistDismissed("garbage"), false);
  assert.match(c.CHECKLIST_DISMISSED_KEY, /^winkit\./);
});

test("every step carries a label, hint, and a real action label", () => {
  for (const item of c.deriveChecklist({ paired: false, provider: false, firstTask: false })) {
    assert.ok(item.label.length > 0);
    assert.ok(item.hint.length > 0);
    assert.ok(item.actionLabel.length > 0);
  }
});

test("component is prerender-safe: no localStorage/Date.now() in initial state", async () => {
  // Regression: useState(loadFunnel) evaluated Date.now() during the
  // cacheComponents prerender of "/", failing `next build` and therefore
  // the clean one-command install. Persisted state must load in an effect.
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(new URL("../src/components/OnboardingChecklist.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(src, /useState\(loadDismissed\)|useState<FunnelState>\(loadFunnel\)/);
  assert.match(src, /parseFunnel\(null, 0\)/);
});
