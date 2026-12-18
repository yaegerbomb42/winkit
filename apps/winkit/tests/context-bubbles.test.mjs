import test from "node:test";
import assert from "node:assert/strict";

const memory = await import("../src/lib/memory.ts");
const engine = await import("../src/lib/contextEngine.ts");

const NOW = Date.parse("2026-12-12T00:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();

const record = (over = {}) => {
  const text = over.text ?? "A durable fact";
  return {
    id: "m" + Math.random().toString(36).slice(2, 8),
    bucket: "project_facts",
    text,
    fingerprint: memory.memoryFingerprint(text),
    source: "manual",
    sessionId: null,
    paths: memory.memoryPaths(text),
    keywords: memory.memoryKeywords(text),
    pinned: false,
    hits: 0,
    createdAt: daysAgo(1),
    updatedAt: daysAgo(1),
    ...over,
  };
};

const bucket = (compiled, id) => engine.contextBuckets(compiled).find((b) => b.id === id);

const mkTurns = (n, extra = () => ({})) =>
  Array.from({ length: n }, (_, i) => ({
    id: `t${i}`,
    role: i % 3 === 0 ? "user" : i % 3 === 1 ? "assistant" : "tool",
    text: `turn ${i} ` + "x".repeat(120),
    at: NOW - (n - i) * 1000,
    ...extra(i),
  }));

test("every bubble item maps 1:1 onto a compiled prompt block", () => {
  const compiled = engine.compilePromptContext({
    budget: 3000,
    task: "Fix the deploy script scripts/deploy.mjs",
    pinnedRules: ["Never commit secrets", { text: "Always run tests", id: "mem-rule" }],
    pinnedFiles: [{ path: "src/lib/agent.ts", content: "export const x = 1;" }],
    memories: [record({ id: "m1", text: "Deploy lies in scripts/deploy.mjs" })],
    turns: mkTurns(30, (i) => (i % 6 === 0 ? { filePath: `src/lib/file${i % 4}.ts` } : i % 3 === 2 ? { toolName: "bash" } : {})),
    summaries: ["Earlier: discussed the deploy pipeline."],
    now: NOW,
  });
  const buckets = engine.contextBuckets(compiled);
  assert.deepEqual(buckets.map((b) => b.id), engine.CONTEXT_BUCKET_IDS);
  const items = buckets.flatMap((b) => b.items);
  assert.equal(items.length, compiled.blocks.length);
  for (const block of compiled.blocks) {
    const matches = items.filter((it) => it.text === block.text && it.tokens === block.tokens && it.tier === block.tier);
    assert.equal(matches.length, 1, `block ${block.label} maps to exactly one bubble item`);
  }
  assert.equal(buckets.reduce((n, b) => n + b.tokens, 0), compiled.used);
  assert.equal(buckets.reduce((n, b) => n + b.count, 0), compiled.blocks.length);
  assert.equal(bucket(compiled, "rules").items.find((i) => i.text.includes("Always run tests")).ref, "mem-rule");
});

test("pinned rules and files stay protected under pressure and are not duplicated as memories", () => {
  const pinned = record({ id: "pin-1", bucket: "behavior_rules", text: "Never commit secrets", pinned: true });
  const compiled = engine.compilePromptContext({
    budget: 60,
    pinnedRules: [{ text: pinned.text, id: pinned.id }],
    pinnedFiles: ["src/lib/agent.ts", "./src/lib/agent.ts"],
    memories: [pinned, record({ id: "dup", text: "  never   commit SECRETS. " }), record({ id: "other", text: "Unrelated fact" })],
    turns: mkTurns(10),
    now: NOW,
  });
  const rules = bucket(compiled, "rules");
  const files = bucket(compiled, "pinnedFiles");
  const memories = bucket(compiled, "memories");
  assert.equal(rules.count, 1, "duplicate rule text is deduped");
  assert.equal(rules.items[0].pinned, true);
  assert.equal(rules.items[0].tier, "protected");
  assert.equal(files.count, 1, "the same path in two spellings pins once");
  assert.equal(files.items[0].pinned, true);
  assert.equal(files.items[0].tier, "protected");
  assert.ok(!memories.items.some((i) => /commit secrets/i.test(i.text)), "a pinned rule is not re-sent as a retrieved memory");
  assert.match(compiled.promptText, /Rule: Never commit secrets/);
  assert.match(compiled.promptText, /Pinned file: src\/lib\/agent.ts/);
  assert.ok(compiled.used <= 60);
});

test("stale duplicate file reads are pruned from the workspace diff bubble", () => {
  const reads = [
    { id: "r1", role: "tool", text: "OLD_CONTENT one", filePath: "src/lib/x.ts" },
    { id: "r2", role: "tool", text: "OLD_CONTENT two", filePath: "src/lib/x.ts" },
    { id: "r3", role: "tool", text: "NEWEST_CONTENT", filePath: "src/lib/x.ts" },
    { id: "r4", role: "tool", text: "OTHER_FILE_CONTENT", filePath: "src/lib/y.ts" },
  ];
  const compiled = engine.compilePromptContext({ budget: 2000, turns: reads });
  const diff = bucket(compiled, "workspaceDiff");
  assert.equal(diff.count, 2);
  assert.ok(diff.items.some((i) => i.text.includes("NEWEST_CONTENT")));
  assert.ok(!diff.items.some((i) => i.text.includes("OLD_CONTENT")));
  assert.deepEqual(diff.items.map((i) => i.ref).sort(), ["src/lib/x.ts", "src/lib/y.ts"]);
  assert.deepEqual(compiled.dedupedFiles, ["src/lib/x.ts"]);
});

test("filename-only pin does not suppress file content; pin with content is not re-sent", () => {
  const turns = [
    { id: "r1", role: "tool", text: "SNAPSHOT_CONTENT", filePath: "src/lib/x.ts" },
    { id: "r2", role: "tool", text: "OTHER_CONTENT", filePath: "src/lib/y.ts" },
  ];
  // Astra W07: a filename-only reference must not suppress actual content.
  const nameOnly = engine.compilePromptContext({ budget: 2000, pinnedFiles: ["src/lib/x.ts"], turns });
  assert.match(nameOnly.promptText, /SNAPSHOT_CONTENT/);
  const withContent = engine.compilePromptContext({ budget: 2000, pinnedFiles: [{ path: "src/lib/x.ts", content: "PINNED_BODY" }], turns });
  const diff = bucket(withContent, "workspaceDiff");
  assert.deepEqual(diff.items.map((i) => i.ref), ["src/lib/y.ts"]);
  assert.match(withContent.promptText, /PINNED_BODY/);
  assert.doesNotMatch(withContent.promptText, /File src\/lib\/x\.ts \(latest\)/);
});

test("bubble tokens never exceed the budget for any budget", () => {
  const turns = mkTurns(60, (i) => (i % 4 === 0 ? { filePath: `src/a/f${i % 5}.ts` } : {}));
  const memories = Array.from({ length: 12 }, (_, i) => record({ id: `m${i}`, text: `memory ${i} about src/a/f${i % 5}.ts`, updatedAt: daysAgo(i) }));
  for (const budget of [0, 1, 7, 64, 500, 4096, 200_000]) {
    const compiled = engine.compilePromptContext({
      budget,
      task: "z".repeat(5000),
      pinnedRules: ["r".repeat(4000), "short rule"],
      pinnedFiles: [{ path: "src/huge.ts", content: "q".repeat(20_000) }],
      memories,
      turns,
      summaries: ["s".repeat(2000)],
      now: NOW,
    });
    const buckets = engine.contextBuckets(compiled);
    assert.ok(compiled.used <= budget, `budget ${budget}: used ${compiled.used}`);
    assert.equal(buckets.reduce((n, b) => n + b.tokens, 0), compiled.used);
    assert.equal(buckets.reduce((n, b) => n + b.count, 0), compiled.blocks.length);
    for (const b of buckets) assert.ok(b.tokens <= budget, `budget ${budget}: ${b.id} stays under the cap`);
    if (budget === 0) assert.ok(buckets.every((b) => b.count === 0 && b.tokens === 0));
    if (budget > 0) assert.ok(bucket(compiled, "rules").count > 0 || bucket(compiled, "pinnedFiles").count > 0, `budget ${budget}: pins survive`);
  }
});

test("identical summaries and memories are only compiled once", () => {
  const mem = record({ id: "same", text: "Deploys run on Fridays", updatedAt: daysAgo(0) });
  const compiled = engine.compilePromptContext({
    budget: 4000,
    memories: [mem, { ...mem, id: "same-copy" }],
    summaries: ["Earlier: shipped the parser.", "Earlier: shipped the parser."],
    turns: [{ id: "t1", role: "user", text: "continue planning the Friday deploys" }],
    now: NOW,
  });
  assert.equal(bucket(compiled, "memories").count, 1);
  assert.equal(bucket(compiled, "sessionSummary").count, 1);
});

test("active window carries the task and live turns with turn refs", () => {
  const compiled = engine.compilePromptContext({
    budget: 1000,
    task: "Ship the bubble pane",
    turns: [
      { id: "turn-a", role: "user", text: "look at src/lib/contextEngine.ts" },
      { id: "turn-b", role: "assistant", text: "reading it now" },
    ],
  });
  const active = bucket(compiled, "activeWindow");
  assert.ok(active.items.some((i) => i.text === "Task: Ship the bubble pane" && i.tier === "protected"));
  const live = active.items.filter((i) => i.tier === "live");
  assert.deepEqual(live.map((i) => i.ref), ["turn-a", "turn-b"]);
});

test("bubbles stay stable when the compiled context is empty", () => {
  const compiled = engine.compilePromptContext({ budget: 0 });
  const buckets = engine.contextBuckets(compiled);
  assert.equal(buckets.length, engine.CONTEXT_BUCKET_IDS.length); // incl. Goals bubble
  assert.ok(buckets.every((b) => b.count === 0 && b.tokens === 0 && b.items.length === 0));
});

test("summarizeTurns never exceeds maxChars and keeps the newest turns in order", () => {
  const turns = mkTurns(200);
  for (const max of [0, 10, 60, 600, 5000]) {
    const summary = engine.summarizeTurns(turns, max);
    assert.ok(summary.length <= max, `max ${max}: got ${summary.length}`);
  }
  const ids = engine
    .summarizeTurns(turns, 600)
    .split("\n")
    .map((line) => Number(line.match(/turn (\d+)/)[1]));
  assert.ok(ids.length > 0);
  assert.equal(ids.at(-1), 199, "newest turn is kept last");
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), "kept turns stay chronological");
});

test("file snapshots keep only the newest read per normalized path", () => {
  const { kept, dropped } = engine.dedupeFileSnapshots([
    { id: "a", role: "tool", text: "old x", filePath: "./src/x.ts" },
    { id: "b", role: "tool", text: "only y", filePath: "src/y.ts" },
    { id: "c", role: "tool", text: "new x", filePath: "src//x.ts" },
  ]);
  assert.deepEqual(kept.map((t) => t.id), ["b", "c"]);
  assert.deepEqual(dropped.map((t) => t.id), ["a"]);
});
