import test from "node:test";
import assert from "node:assert/strict";

const engine = await import("../src/lib/contextEngine.ts");
const traj = await import("../src/lib/trajectory.ts");
const timeline = await import("../src/lib/timeline.ts");
const memory = await import("../src/lib/memory.ts");

const NOW = Date.parse("2026-12-15T00:00:00Z");
// Deterministic PRNG for fuzz cases.
const rng = (seed) => () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const rec = (id, text, over = {}) => ({
  id, bucket: "project_facts", text, fingerprint: memory.memoryFingerprint(text),
  source: "manual", sessionId: null, paths: memory.memoryPaths(text),
  keywords: memory.memoryKeywords(text), pinned: false, hits: 0,
  createdAt: new Date(NOW - 86400000).toISOString(), updatedAt: new Date(NOW - 86400000).toISOString(), ...over,
});

test("1:1 identity holds under fuzz (budgets, controls, duplicates)", () => {
  const rand = rng(42);
  for (let iter = 0; iter < 300; iter++) {
    const turns = Array.from({ length: Math.floor(rand() * 40) }, (_, i) => ({
      id: `t${i}`, role: ["user", "assistant", "tool"][i % 3],
      text: "x".repeat(Math.floor(rand() * 2000)) + ` turn${i}`,
      ...(rand() < 0.3 ? { filePath: `src/f${i % 5}.ts` } : {}),
    }));
    const compiled = engine.compilePromptContext({
      budget: [0, 1, 7, 64, 500, 3000, 16000][Math.floor(rand() * 7)],
      task: rand() < 0.8 ? "Fix deploy scripts/deploy.mjs" : "",
      pinnedRules: ["Never commit secrets", "Never commit secrets", { text: "Run tests", id: "r1" }],
      pinnedFiles: [{ path: "src/a.ts", content: "y".repeat(500) }, "src/b.ts"],
      memories: [rec("m1", "Deploy in scripts/deploy.mjs"), rec("m2", "Deploy in scripts/deploy.mjs"), rec("m3", "Unrelated zebra fact")],
      turns,
      summaries: ["Earlier summary", "Earlier summary"],
      graveyard: ["tried polling loop"],
      controls: rand() < 0.5 ? { buckets: { memories: { weight: 2 }, workspaceDiff: { enabled: rand() < 0.5 } }, excludedRefs: ["m3"] } : undefined,
      now: NOW,
    });
    assert.deepEqual(engine.verifyContextIdentity(compiled), [], `iter ${iter}`);
    assert.ok(compiled.used <= compiled.budget);
  }
});

test("controls actually change compilation: exclude, edit, weight, pin-first", () => {
  const base = {
    budget: 4000, task: "deploy fix",
    pinnedRules: ["Rule one"], pinnedFiles: ["src/a.ts"],
    memories: [rec("m1", "deploy note alpha"), rec("m2", "deploy note beta")],
    turns: [{ id: "t1", role: "user", text: "hello deploy" }],
    now: NOW,
  };
  const plain = engine.compilePromptContext(base);
  assert.ok(plain.promptText.includes("deploy note alpha"));

  const excluded = engine.compilePromptContext({ ...base, controls: { buckets: { memories: { enabled: false } } } });
  assert.ok(!excluded.promptText.includes("deploy note"));
  assert.ok(excluded.promptText.includes("Task: deploy fix"), "task survives bucket exclusion");

  const refExcluded = engine.compilePromptContext({ ...base, controls: { excludedRefs: ["m1"] } });
  assert.ok(!refExcluded.promptText.includes("alpha") && refExcluded.promptText.includes("beta"));

  const edited = engine.compilePromptContext({ ...base, controls: { editedTexts: { m1: "EDITED BY USER" } } });
  assert.ok(edited.promptText.includes("EDITED BY USER") && !edited.promptText.includes("alpha"));

  const tight = { ...base, budget: 220, turns: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, role: "assistant", text: "z".repeat(400) })) };
  const memHeavy = engine.compilePromptContext({ ...tight, controls: { buckets: { memories: { weight: 4 }, activeWindow: { weight: 0.1 } } } });
  const liveHeavy = engine.compilePromptContext({ ...tight, controls: { buckets: { memories: { weight: 0.1 }, activeWindow: { weight: 4 } } } });
  const memTok = (c) => engine.contextBuckets(c).find((b) => b.id === "memories").tokens;
  assert.ok(memTok(memHeavy) >= memTok(liveHeavy), "weight shifts budget toward memories");

  const pinnedFirst = engine.compilePromptContext({ ...base, controls: { buckets: { pinnedFiles: { pinned: true } } } });
  const firstProtected = pinnedFirst.blocks.find((b) => b.tier === "protected");
  assert.equal(firstProtected.bucket, "pinnedFiles");
});

test("profiles differ and merge under user controls", () => {
  const coding = engine.contextProfile("coding");
  const research = engine.contextProfile("research");
  assert.equal(research.controls.buckets.workspaceDiff.enabled, false);
  assert.ok(coding.topK < research.topK);
  const merged = engine.mergeContextControls(research.controls, { buckets: { workspaceDiff: { enabled: true } } });
  assert.equal(merged.buckets.workspaceDiff.enabled, true, "user override wins");
  assert.equal(engine.contextProfile("nope").id, "balanced");
  assert.deepEqual(engine.normalizeContextControls({ buckets: { memories: { weight: 99 } }, excludedRefs: ["a", "a", 3] }).buckets.memories.weight, 4);
});

test("context diff names added/removed/changed with reasons", () => {
  const a = engine.compilePromptContext({ budget: 4000, task: "deploy one", memories: [rec("m1", "deploy alpha")], now: NOW });
  const b = engine.compilePromptContext({ budget: 4000, task: "deploy two", memories: [rec("m1", "deploy alpha"), rec("m2", "deploy beta")], now: NOW });
  const d = engine.diffCompiledContext(a, b);
  assert.ok(d.added.some((x) => x.ref === "m2" && /memory/.test(x.reason)));
  assert.ok(d.changed.some((x) => x.label === "task"));
  assert.equal(d.tokenDelta, b.used - a.used);
  assert.equal(engine.diffCompiledContext(b, b).summary, "no context change");
  assert.match(engine.diffCompiledContext(null, a).summary, /first compilation/);
});

const entries = [
  { id: 1, kind: "user", tag: "user", text: "fix src/a.ts", at: 1000 },
  { id: 2, kind: "file", tag: "edit", text: "src/a.ts", at: 2000 },
  { id: 3, kind: "assistant", tag: "assistant", text: "done", at: 3000, turn: { provider: "groq", model: "gpt-oss-20b", tokens: 42 } },
  { id: 4, kind: "checkpoint", tag: "checkpoint", text: "cp", at: 4000, checkpoint: { filesChanged: 1, insertions: 2, deletions: 1, postSha: "abc1234" } },
  { id: 5, kind: "status", tag: "focus watchdog", text: "PIVOT: loop", at: 5000 },
  { id: 6, kind: "error", tag: "bash", text: "boom", err: true, at: 6000 },
];

test("action-log audit: completeness, violations, honest gaps", () => {
  const a = traj.auditActionLog(entries);
  assert.equal(a.total, 6); assert.equal(a.tools, 1); assert.equal(a.checkpoints, 1);
  assert.equal(a.verdicts, 1); assert.deepEqual(a.models, ["gpt-oss-20b"]);
  assert.deepEqual(a.violations, []);
  const bad = traj.auditActionLog([...entries, { id: 6, kind: "tool", tag: "bash", text: "dup", at: 500 }]);
  assert.ok(bad.violations.some((v) => /duplicate/.test(v)));
  assert.ok(bad.violations.some((v) => /backwards/.test(v)));
  const gap = traj.auditActionLog([{ id: 1, kind: "assistant", tag: "assistant", text: "hi" }]);
  assert.ok(gap.gaps.some((g) => /timestamps/.test(g)) && gap.gaps.some((g) => /model badge/.test(g)));
});

test("trajectory filter by query/kind/model/file/errors", () => {
  assert.equal(traj.filterActionLog(entries, { query: "gpt-oss" }).length, 1);
  assert.equal(traj.filterActionLog(entries, { kinds: ["checkpoint"] }).length, 1);
  assert.equal(traj.filterActionLog(entries, { model: "gpt-oss-20b" })[0].id, 3);
  assert.equal(traj.filterActionLog(entries, { file: "src/a.ts" }).length, 2);
  assert.equal(traj.filterActionLog(entries, { errorsOnly: true })[0].id, 6);
});

test("replay state machine steps, seeks, clamps", () => {
  let r = traj.createReplay(entries, 0);
  assert.equal(r.current.id, 1); assert.equal(r.visible.length, 1); assert.ok(!r.atEnd);
  r = r.next().next();
  assert.equal(r.current.id, 3); assert.equal(r.visible.length, 3);
  r = r.prev(); assert.equal(r.current.id, 2);
  r = r.seek(999); assert.ok(r.atEnd); assert.equal(r.progress, 1);
  r = r.seek(-5); assert.ok(r.atStart); assert.equal(r.current, null);
  assert.equal(traj.createReplay([]).total, 0);
  assert.equal(traj.entryIndexAtTime(entries, 3500), 2);
  assert.equal(traj.entryIndexAtTime(entries, 10), -1);
});

test("export fidelity: model badge, checkpoint, verdict survive JSON + Markdown", () => {
  const json = JSON.parse(timeline.timelineJson(entries, { exportedAt: NOW }));
  assert.equal(json.entryCount, entries.length);
  assert.equal(json.entries[2].turn.model, "gpt-oss-20b");
  assert.equal(json.entries[3].checkpoint.postSha, "abc1234");
  assert.deepEqual(json.entries.map((e) => e.seq), [1, 2, 3, 4, 5, 6]);
  const md = timeline.timelineMarkdown(entries, { exportedAt: NOW });
  assert.match(md, /gpt-oss-20b/);
  assert.match(md, /PIVOT/);
  for (const e of entries) assert.ok(md.includes(e.text) || json.entries.some((j) => j.text === e.text), `entry ${e.id} exported`);
});
