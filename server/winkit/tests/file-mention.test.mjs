import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// @file mention in composer: competitor parity (Claude Code / Codex /
// Cursor @-file pattern, clean-room). Typing @ lists real workspace
// files from the daemon; picking one inserts its path into the prompt.
// No file list is ever invented — offline means an honest empty state.
const fm = await import("../src/lib/fileMention.ts");

const FILES = [
  { path: "src/index.ts", name: "index.ts", size: 120, modifiedAt: "2026-12-24T01:00:00Z", kind: "code" },
  { path: "src/lib/indexer.ts", name: "indexer.ts", size: 900, modifiedAt: "2026-12-24T03:00:00Z", kind: "code" },
  { path: "docs/notes.md", name: "notes.md", size: 40, modifiedAt: "2026-12-24T02:00:00Z", kind: "markdown" },
  { path: "assets/logo.png", name: "logo.png", size: 5000, modifiedAt: "2026-12-24T04:00:00Z", kind: "image" },
];

test("mention query detected at caret after @ at a word boundary", () => {
  assert.deepEqual(fm.mentionAt("fix @ind", 8), { start: 4, query: "ind" });
  assert.deepEqual(fm.mentionAt("@", 1), { start: 0, query: "" });
  assert.deepEqual(fm.mentionAt("look at @docs/no", 16), { start: 8, query: "docs/no" });
});

test("no mention inside email, after space, or mid-word", () => {
  assert.equal(fm.mentionAt("mail james@example.com", 22), null);
  assert.equal(fm.mentionAt("fix @ind now", 13), null);
  assert.equal(fm.mentionAt("fix @ind", 4), null);
  assert.equal(fm.mentionAt("plain text", 5), null);
});

test("ranking: basename prefix beats basename includes beats path includes, recent first", () => {
  const hits = fm.rankFiles(FILES, "ind");
  assert.deepEqual(hits.map((f) => f.path), ["src/lib/indexer.ts", "src/index.ts"]);
  assert.deepEqual(fm.rankFiles(FILES, "docs").map((f) => f.path), ["docs/notes.md"]);
  assert.deepEqual(fm.rankFiles(FILES, "zzz"), []);
});

test("empty query lists most recent first, capped", () => {
  const hits = fm.rankFiles(FILES, "", 2);
  assert.deepEqual(hits.map((f) => f.path), ["assets/logo.png", "src/lib/indexer.ts"]);
});

test("malformed file entries are dropped, never invented", () => {
  const hits = fm.rankFiles([null, 42, { path: "" }, { name: "x.ts" }, FILES[0]], "");
  assert.deepEqual(hits.map((f) => f.path), ["src/index.ts"]);
  assert.deepEqual(fm.rankFiles(null, "ind"), []);
});

test("applying a pick replaces the query with @path and a trailing space", () => {
  const r = fm.applyMention("fix @ind please", { start: 4, query: "ind" }, "src/index.ts");
  assert.equal(r.text, "fix @src/index.ts  please");
  assert.equal(r.caret, 4 + "@src/index.ts ".length);
});

test("extractMentions finds inserted paths, deduped, ignores emails", () => {
  assert.deepEqual(
    fm.extractMentions("fix @src/index.ts and @docs/notes.md, again @src/index.ts, mail a@b.com"),
    ["src/index.ts", "docs/notes.md"],
  );
  assert.deepEqual(fm.extractMentions("no mentions"), []);
});

test("InputBar wires the picker to the real daemon file list", () => {
  const bar = readFileSync(new URL("../src/components/InputBar.tsx", import.meta.url), "utf8");
  assert.ok(bar.includes("fileMention"), "InputBar must use the mention lib");
  assert.ok(bar.includes("fetchWorkspaceFiles"), "picker must read real workspace files");
  assert.ok(bar.includes("Mention a workspace file"), "picker must be labelled");
});
