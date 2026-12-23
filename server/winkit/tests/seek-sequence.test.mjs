// Ports the four upstream tests from openai/codex seek_sequence.rs
// (Apache-2.0, @254fb63) plus Winkit-specific honesty/ambiguity/atomicity tests.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { seekSequence, seekSequenceDetailed } from "../daemon/tools/seek-sequence.mjs";
import { applyPatch, applyPatchDetailed, applyPatchesAtomic } from "../daemon/tools/coding.mjs";

test("upstream: exact match finds sequence", () => {
  assert.equal(seekSequence(["foo", "bar", "baz"], ["bar", "baz"], 0, false), 1);
});
test("upstream: rstrip match ignores trailing whitespace", () => {
  assert.equal(seekSequence(["foo   ", "bar\t\t"], ["foo", "bar"], 0, false), 0);
});
test("upstream: trim match ignores leading and trailing whitespace", () => {
  assert.equal(seekSequence(["    foo   ", "   bar\t"], ["foo", "bar"], 0, false), 0);
});
test("upstream: pattern longer than input returns null, no throw", () => {
  assert.equal(seekSequence(["just one line"], ["too", "many", "lines"], 0, false), null);
});
test("upstream semantics: empty pattern is a no-op at start; eof prefers the end", () => {
  assert.equal(seekSequence(["a"], [], 3, false), 3);
  assert.equal(seekSequence(["x", "end", "x", "end"], ["end"], 0, true), 3);
  // Upstream doc says "fall back to start", but the upstream code does not; port matches the code.
  assert.equal(seekSequence(["end", "x"], ["end"], 0, true), null);
});
test("upstream semantics: typographic punctuation normalises to ASCII, level reported", () => {
  const hit = seekSequenceDetailed(["const s = “hi” — ok"], ['const s = "hi" - ok'], 0, false);
  assert.deepEqual(hit, { index: 0, level: "unicode" });
});

test("applyPatch: exact path is unchanged and labelled exact", () => {
  assert.deepEqual(applyPatchDetailed("a\nb\nc\n", { find: "b", replace: "B" }), { text: "a\nB\nc\n", match: "exact" });
  assert.throws(() => applyPatch("x x", { find: "x", replace: "y" }), /not unique/);
  assert.throws(() => applyPatch("abc", { find: "zzz", replace: "y" }, ), /not found/);
});
test("applyPatch: indentation drift applies fuzzily and says so", () => {
  const src = "function f() {\n    return 1;\n}\n";
  const r = applyPatchDetailed(src, { find: "function f() {\n  return 1;\n}\n", replace: "function f() {\n  return 2;\n}\n" });
  assert.equal(r.match, "fuzzy:trim");
  assert.equal(r.text, "function f() {\n  return 2;\n}\n");
});
test("applyPatch: fuzzy path refuses ambiguity instead of guessing", () => {
  const src = "  x = 1\n\tx = 1\n";
  assert.throws(() => applyPatch(src, { find: "x = 1", replace: "x = 2" }), /not unique/);
  assert.throws(() => applyPatch("  a\n  a\n", { find: "a  \n", replace: "b\n" }), /not unique/);
});
test("applyPatch: whitespace-only anchors never fuzzy-match", () => {
  assert.throws(() => applyPatch("a\n\n\nb\n", { find: "\n \n", replace: "X" }), /not found|not unique/);
});
test("applyPatch: fuzzy:false restores strict behavior", () => {
  assert.throws(() => applyPatchDetailed("  a\n  b\n", { find: "a\nb\n", replace: "c\n" }, { fuzzy: false }), /not found/);
});
test("applyPatchesAtomic: reports match kind and writes nothing if any anchor fails", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-seek-"));
  fs.writeFileSync(path.join(root, "a.js"), "if (x) {\n    go();\n}\n");
  fs.writeFileSync(path.join(root, "b.js"), "keep\n");
  const [res] = applyPatchesAtomic(root, [{ file: "a.js", find: "if (x) {\n  go();\n}\n", replace: "if (x) {\n  stop();\n}\n" }]);
  assert.equal(res.match, "fuzzy:trim");
  assert.equal(fs.readFileSync(path.join(root, "a.js"), "utf8"), "if (x) {\n  stop();\n}\n");
  assert.throws(() => applyPatchesAtomic(root, [
    { file: "a.js", find: "stop", replace: "halt" },
    { file: "b.js", find: "missing", replace: "z" }]), /not found/);
  assert.equal(fs.readFileSync(path.join(root, "a.js"), "utf8"), "if (x) {\n  stop();\n}\n");
});

test("applyPatchesAtomic: whitespace-significant files (py/yaml/Makefile) stay exact-only", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-seek-ws-"));
  for (const f of ["m.py", "c.yaml", "Makefile"]) fs.writeFileSync(path.join(root, f), "if x:\n    go()\n");
  for (const f of ["m.py", "c.yaml", "Makefile"])
    assert.throws(() => applyPatchesAtomic(root, [{ file: f, find: "if x:\n  go()\n", replace: "if x:\n  stop()\n" }]), /not found/, f);
  assert.equal(fs.readFileSync(path.join(root, "m.py"), "utf8"), "if x:\n    go()\n");
});
