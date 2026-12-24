import test from "node:test";
import assert from "node:assert/strict";

// Changed-files card: competitor parity (Claude Code / Cursor / Devin
// changed-files summary, clean-room pattern only). Built ONLY from the
// agent's real file-edit tool events already in the trajectory. Line
// counts come from the actual payloads: Edit/MultiEdit old_string ->
// new_string line diffs, Write/NotebookEdit lines written (prior content
// unknown, so removed stays null — never invented). No edits = no card.
const cf = await import("../src/lib/changedFiles.ts");
const { classify } = await import("../src/lib/catalog.ts");
const { TrajectoryProjector } = await import("../src/lib/trajectory.ts");

test("Edit payload yields real added/removed line counts", () => {
  const e = cf.parseFileEdit("Edit", {
    file_path: "/workspace/src/a.ts",
    old_string: "const x = 1;\nconst y = 2;\nkeep();",
    new_string: "const x = 10;\nkeep();\nadded();",
  });
  assert.deepEqual(e, { path: "/workspace/src/a.ts", tool: "Edit", added: 2, removed: 2 });
});

test("Write counts lines written, removed stays unknown (null)", () => {
  const e = cf.parseFileEdit("Write", { file_path: "notes.md", content: "one\ntwo\nthree\n" });
  assert.deepEqual(e, { path: "notes.md", tool: "Write", added: 3, removed: null });
  assert.equal(cf.parseFileEdit("Write", { file_path: "empty.txt", content: "" }).added, 0);
});

test("MultiEdit sums per-edit diffs; NotebookEdit uses notebook_path", () => {
  const m = cf.parseFileEdit("MultiEdit", {
    file_path: "b.py",
    edits: [
      { old_string: "a\nb", new_string: "a\nc\nd" },
      { old_string: "x", new_string: "x" },
    ],
  });
  assert.deepEqual(m, { path: "b.py", tool: "MultiEdit", added: 2, removed: 1 });
  const n = cf.parseFileEdit("NotebookEdit", { notebook_path: "nb.ipynb", new_source: "import os\nprint(1)" });
  assert.deepEqual(n, { path: "nb.ipynb", tool: "NotebookEdit", added: 2, removed: null });
});

test("non-edit tools and malformed input never invent a change", () => {
  for (const [name, input] of [
    ["Read", { file_path: "a.ts" }],
    ["Bash", { command: "sed -i s/a/b/ a.ts" }],
    ["Edit", { old_string: "a", new_string: "b" }],
    ["Edit", { file_path: "  ", old_string: "a", new_string: "b" }],
    ["Edit", { file_path: "a.ts" }],
    ["Write", { file_path: "a.ts" }],
    ["MultiEdit", { file_path: "a.ts", edits: "nope" }],
    ["Write", null],
  ]) assert.equal(cf.parseFileEdit(name, input), null, `${name} ${JSON.stringify(input)}`);
});

test("classify attaches fileEdit only for real edit tools", () => {
  const c = classify("Edit", { file_path: "src/a.ts", old_string: "a", new_string: "b\nc" });
  assert.equal(c.tag, "edit");
  assert.deepEqual(c.fileEdit, { path: "src/a.ts", tool: "Edit", added: 2, removed: 1 });
  assert.equal(classify("Read", { file_path: "src/a.ts" }).fileEdit, undefined);
  assert.equal(classify("Bash", { command: "ls" }).fileEdit, undefined);
});

test("summary aggregates per file, most-recent first, honest totals", () => {
  const entries = [
    { fileEdit: { path: "src/a.ts", tool: "Write", added: 10, removed: null } },
    { tag: "bash" },
    { fileEdit: { path: "src/b.ts", tool: "Edit", added: 2, removed: 1 } },
    { fileEdit: { path: "src/a.ts", tool: "Edit", added: 3, removed: 1 } },
  ];
  const s = cf.changedFilesSummary(entries);
  assert.equal(s.totalFiles, 2);
  assert.equal(s.totalEdits, 3);
  assert.equal(s.files[0].path, "src/a.ts", "most recently edited first");
  assert.equal(s.files[0].edits, 2);
  assert.deepEqual(s.files[0].tools, ["Write", "Edit"]);
  assert.equal(s.files[0].added, 13);
  assert.equal(s.files[0].removed, null, "a Write in the mix keeps removed unknown");
  assert.equal(s.files[1].removed, 1);
  assert.match(s.headline, /2 files · 3 edits/);
});

test("no file edits reported yields null (no card, zero first-paint cost)", () => {
  assert.equal(cf.changedFilesSummary([]), null);
  assert.equal(cf.changedFilesSummary([{ tag: "bash" }, { tag: "read" }]), null);
});

test("projector carries fileEdit through hydrate (same as live classify)", () => {
  const p = new TrajectoryProjector({ classifyTool: (n, i) => classify(n, i) });
  p.push("r1", {
    type: "assistant", seq: 1,
    message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "x.md", content: "hi\nthere" } }] },
  });
  const e = p.entries.find((x) => x.tag === "write");
  assert.ok(e, "write entry projected");
  assert.deepEqual(e.fileEdit, { path: "x.md", tool: "Write", added: 2, removed: null });
});
