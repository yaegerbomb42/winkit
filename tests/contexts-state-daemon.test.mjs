import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");
const { contextStateChange, contextStateResponse, contextsPromptSummary, readContextState, writeContextsIndex } = daemon;

function workspace() {
  const work = tmp("winkit-contexts-state-");
  fs.mkdirSync(path.join(work, ".winkit", "contexts"), { recursive: true });
  return { id: "default", work };
}

const writeContext = (w, name, body) => fs.writeFileSync(path.join(w.work, ".winkit", "contexts", name), body);
const writeState = (w, states) => fs.writeFileSync(path.join(w.work, ".winkit", "contexts", "state.json"), JSON.stringify({ version: 1, states }));

test("writeContextsIndex stamps every entry with its pin/prune state", () => {
  const w = workspace();
  writeContext(w, "alpha.md", "alpha body\n");
  writeContext(w, "beta.md", "beta body\n");
  writeContext(w, "gamma.md", "gamma body\n");
  writeState(w, { "context:alpha.md": "pinned", "context:beta.md": "pruned" });
  const index = writeContextsIndex(w, { maxContextTokens: 100_000 });
  const byId = Object.fromEntries(index.contexts.map((c) => [c.id, c]));
  assert.equal(byId["context:alpha.md"].state, "pinned");
  assert.equal(byId["context:beta.md"].state, "pruned");
  assert.equal(byId["context:gamma.md"].state, "auto");
  assert.equal(index.states["context:alpha.md"], "pinned");
  assert.equal(byId["context:state.json"], undefined, "the state sidecar is never collected as a context");
});

test("summary inlines pinned bodies, omits pruned entries and keeps auto one-liners", () => {
  const w = workspace();
  writeContext(w, "alpha.md", "alpha body text\n");
  writeContext(w, "beta.md", "beta body text\n");
  writeContext(w, "gamma.md", "gamma body text\n");
  writeState(w, { "context:alpha.md": "pinned", "context:beta.md": "pruned" });
  const summary = contextsPromptSummary(writeContextsIndex(w, { maxContextTokens: 100_000 }));
  assert.match(summary, /- \[pinned\] context:alpha\.md/);
  assert.match(summary, /alpha body text/);
  assert.doesNotMatch(summary, /context:beta\.md/, "pruned context is omitted entirely");
  assert.doesNotMatch(summary, /beta body text/);
  assert.match(summary, /- context:gamma\.md · gamma\.md \(context\)/, "auto context stays a one-liner");
  assert.doesNotMatch(summary, /gamma body text/, "auto bodies are never inlined");
});

test("pinned bodies are read bounded, so a huge context cannot blow the prompt", () => {
  const w = workspace();
  writeContext(w, "huge.md", "Z".repeat(5_000_000));
  writeState(w, { "context:huge.md": "pinned" });
  const summary = contextsPromptSummary(writeContextsIndex(w, { maxContextTokens: 1000 }));
  assert.match(summary, /…truncated at \d+( of \d+)? chars; read_context/, "truncation names read_context");
  // per item 2000 tokens * 4 chars + total cap min(8000, 10% of 1000)*4 + headers/markers
  assert.ok(summary.length < 2000 * 4 + 100 * 4 + 1000, `summary stays bounded (${summary.length} chars)`);
});

test("a pinned source escaping the workspace is never read", () => {
  const w = workspace();
  writeContext(w, "safe.md", "safe body\n");
  fs.writeFileSync(path.join(w.work, "..", "outside-" + path.basename(w.work) + ".txt"), "SECRET\n");
  const index = writeContextsIndex(w, { maxContextTokens: 100_000 });
  const evil = {
    ...index,
    states: { "context:evil": "pinned" },
    contexts: [...index.contexts, { id: "context:evil", name: "evil", kind: "file", source: "../outside-" + path.basename(w.work) + ".txt" }],
  };
  const summary = contextsPromptSummary(evil);
  assert.doesNotMatch(summary, /SECRET/);
  assert.match(summary, /body unavailable/);
});

test("state payload and change round-trip through the sidecar", () => {
  const w = workspace();
  writeContext(w, "alpha.md", "alpha\n");
  writeContext(w, "beta.md", "beta\n");
  writeContextsIndex(w, { maxContextTokens: 50_000 });
  assert.deepEqual(contextStateResponse(w).states, {}, "absent state = auto");
  const changed = contextStateChange(w, { id: "context:alpha.md", state: "pinned" });
  assert.equal(changed.states["context:alpha.md"], "pinned");
  assert.equal(changed.contexts.find((c) => c.id === "context:alpha.md").state, "pinned");
  assert.equal(readContextState(w).states["context:alpha.md"], "pinned");
  const reset = contextStateChange(w, { id: "context:alpha.md", state: "auto" });
  assert.equal(reset.states["context:alpha.md"], undefined, "auto deletes the entry");
  assert.throws(() => contextStateChange(w, { id: "context:missing.md", state: "pinned" }), /unknown context id/);
  assert.throws(() => contextStateChange(w, { id: "../evil", state: "pinned" }), /invalid context id/);
  assert.throws(() => contextStateChange(w, { id: "context:alpha.md", state: "sideways" }), /pinned, auto or pruned/);
});
