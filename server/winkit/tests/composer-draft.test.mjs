import test from "node:test";
import assert from "node:assert/strict";
const d = await import("../src/lib/composerDraft.ts");

const mem = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, v),
    removeItem: (k) => m.delete(k),
    m,
  };
};

test("draft round-trips per workspace, verbatim", () => {
  const s = mem();
  d.saveDraft(s, "ws1", "  ship it  ", 1234);
  assert.deepEqual(d.loadDraft(s, "ws1"), { text: "  ship it  ", savedAt: 1234 });
  assert.equal(d.loadDraft(s, "ws2"), null);
  assert.equal(d.loadDraft(s), null);
});

test("empty/whitespace clears instead of storing", () => {
  const s = mem();
  d.saveDraft(s, "default", "x", 1);
  assert.equal(d.saveDraft(s, "default", "  \n ", 2), null);
  assert.equal(d.loadDraft(s), null);
});

test("corrupt stored draft restores nothing, never throws", () => {
  assert.equal(d.parseDraft("not json"), null);
  assert.equal(d.parseDraft('{"text":42}'), null);
  assert.equal(d.parseDraft('{"text":"   "}'), null);
  assert.equal(d.parseDraft(null), null);
});

test("draft capped at 20k chars on save and parse", () => {
  const s = mem();
  assert.equal(d.saveDraft(s, "default", "x".repeat(30000), 1).text.length, 20000);
  assert.equal(d.parseDraft(JSON.stringify({ text: "y".repeat(30000), savedAt: 1 })).text.length, 20000);
});

test("clearDraft removes; label distinguishes restored vs saved", () => {
  const s = mem();
  d.saveDraft(s, "default", "hi", 1);
  d.clearDraft(s);
  assert.equal(d.loadDraft(s), null);
  assert.equal(d.draftLabel({ text: "hi", savedAt: 1 }, true), "Draft restored");
  assert.match(d.draftLabel({ text: "hi", savedAt: Date.now() }, false), /^Draft saved \d{2}:\d{2}$/);
});
