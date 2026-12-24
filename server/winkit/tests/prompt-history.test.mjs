import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Prompt history recall: competitor parity (Claude Code / shell Up-arrow
// pattern, clean-room). Sent prompts are remembered per workspace; Up in
// the composer recalls older prompts, Down walks back to the stashed
// draft. Nothing is invented — only prompts the user actually sent.
const ph = await import("../src/lib/promptHistory.ts");

test("push: newest first, consecutive and older duplicates collapse, cap holds", () => {
  let h = [];
  h = ph.pushHistory(h, "first");
  h = ph.pushHistory(h, "second");
  h = ph.pushHistory(h, "second");
  assert.deepEqual(h, ["second", "first"]);
  h = ph.pushHistory(h, "first");
  assert.deepEqual(h, ["first", "second"]);
  assert.deepEqual(ph.pushHistory(h, "   "), h);
  const many = Array.from({ length: 60 }, (_, i) => `p${i}`);
  const capped = many.reduce((acc, p) => ph.pushHistory(acc, p), []);
  assert.equal(capped.length, ph.HISTORY_MAX);
  assert.equal(capped[0], "p59");
});

test("parse: corrupt or non-string entries restore nothing usable", () => {
  assert.deepEqual(ph.parseHistory(null), []);
  assert.deepEqual(ph.parseHistory("not json"), []);
  assert.deepEqual(ph.parseHistory('{"a":1}'), []);
  assert.deepEqual(ph.parseHistory('["ok", 3, "", "  ", "also ok"]'), ["ok", "also ok"]);
});

test("storage round-trip is per workspace", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  ph.saveHistory(storage, "ws-a", ["one", "two"]);
  assert.deepEqual(ph.loadHistory(storage, "ws-a"), ["one", "two"]);
  assert.deepEqual(ph.loadHistory(storage, "ws-b"), []);
  assert.notEqual(ph.historyKey("ws-a"), ph.historyKey("ws-b"));
});

test("recall: Up stashes the draft, walks older, Down returns to the draft", () => {
  const h = ["newest", "older", "oldest"];
  let s = { index: null, stash: "" };
  let r = ph.recallStep(s, h, "up", "my draft");
  assert.deepEqual(r, { index: 0, stash: "my draft", text: "newest" });
  r = ph.recallStep(r, h, "up", r.text);
  assert.deepEqual(r, { index: 1, stash: "my draft", text: "older" });
  r = ph.recallStep(r, h, "up", r.text);
  assert.equal(r.text, "oldest");
  // Already at the oldest: stays put.
  assert.equal(ph.recallStep(r, h, "up", r.text).text, "oldest");
  r = ph.recallStep(r, h, "down", r.text);
  assert.equal(r.text, "older");
  r = ph.recallStep(r, h, "down", r.text);
  r = ph.recallStep(r, h, "down", r.text);
  assert.deepEqual(r, { index: null, stash: "", text: "my draft" });
  // Down with nothing recalled, and Up with empty history, are no-ops.
  assert.equal(ph.recallStep({ index: null, stash: "" }, h, "down", "x"), null);
  assert.equal(ph.recallStep({ index: null, stash: "" }, [], "up", "x"), null);
});

test("shouldRecall: only from the first/last line, never mid-multiline", () => {
  assert.equal(ph.shouldRecall("", 0, "up"), true);
  assert.equal(ph.shouldRecall("hello", 5, "up"), true);
  assert.equal(ph.shouldRecall("line1\nline2", 8, "up"), false);
  assert.equal(ph.shouldRecall("line1\nline2", 3, "up"), true);
  assert.equal(ph.shouldRecall("line1\nline2", 3, "down"), false);
  assert.equal(ph.shouldRecall("line1\nline2", 11, "down"), true);
});

test("label names position and the way back", () => {
  assert.equal(ph.historyLabel(0, 3), "History 1 of 3 · ↓ back to draft");
  assert.equal(ph.historyLabel(2, 3), "History 3 of 3 · ↓ back to draft");
});

test("InputBar wires recall: records on send, arrows recall, chip labels it", () => {
  const bar = readFileSync(new URL("../src/components/InputBar.tsx", import.meta.url), "utf8");
  assert.ok(bar.includes("pushHistory"), "sent prompts must be recorded");
  assert.ok(bar.includes("recallStep"), "arrows must recall");
  assert.ok(bar.includes("historyLabel"), "recall position must be labelled");
  assert.ok(bar.includes("↑ history"), "composer must hint the shortcut");
});
