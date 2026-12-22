/* Replay reconstruction, share links, qualification exclusions, next-action ranking. */
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.equal(scripts.length, 1);
new Script(scripts[0], { filename: "index.html:inline" });
const js = scripts[0];

function extract(name) {
  const start = js.indexOf("function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  let depth = 0;
  for (let i = js.indexOf("{", start); i < js.length; i++) {
    if (js[i] === "{") depth++;
    if (js[i] === "}" && --depth === 0) return js.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}

const src = [
  "normalizeJournalEntry", "normalizeJournal", "registryStepsToJournal", "runJournal",
  "tokCount", "runTokens", "reconstructReplay", "isQualifiedTask", "normalizeTaskText",
  "classifyTaskAttempt", "completionCheckPassed", "qualifyFinishedRun",
  "freeAllowance", "rankNextActions", "curatedNextActions",
  "shareSecretPatterns", "redactShareText", "shareKeyIsSecret", "redactShareValue", "checkpointExport",
  "encodeReplay", "decodeReplay"
].map(extract).join("\n");

const fns = eval(`(() => {
  const FREE_TASK_ALLOWANCE = 2;
  const runVerification = (r) => r && r.verification === "verified" ? "verified" : "unverified";
  ${src};
  return { normalizeJournal, registryStepsToJournal, reconstructReplay, isQualifiedTask,
    classifyTaskAttempt, qualifyFinishedRun, freeAllowance, rankNextActions, curatedNextActions,
    encodeReplay, decodeReplay };
})()`);

/* Registry journal rendering: daemon replay steps become timeline entries. */
const registry = fns.registryStepsToJournal([
  { seq: 1, offsetMs: 0, kind: "system", title: "Session started", detail: "3 tools available" },
  { seq: 2, offsetMs: 1200, kind: "assistant", title: "Assistant", detail: "drafted the plan" },
  { seq: 3, offsetMs: 5400, kind: "result", title: "Run finished", detail: "final answer" }
]);
assert.equal(registry.length, 3);
assert.equal(registry[1].kind, "assistant");
assert.ok(registry[1].text.includes("drafted the plan"));
assert.equal(registry[2].atMs, 5400);

/* Scrub reconstruction: cursor N shows the prefix and that step's elapsed time. */
const run = {
  journal: registry, registryJournal: registry, elapsedMs: 5400,
  tokens: { prompt: 10, completion: 20, total: 30, calls: 2 },
  task: "Write a launch note", status: "done", output: "final answer",
  verification: "unverified", presetLabel: "10m", engine: "this tab", model: "m", startedAt: 1
};
const mid = fns.reconstructReplay(run, 1);
assert.equal(mid.cursor, 1);
assert.equal(mid.length, 3);
assert.equal(mid.journal.length, 2);
assert.equal(mid.elapsedMs, 1200);
assert.equal(mid.current.kind, "assistant");
const end = fns.reconstructReplay(run, 99);
assert.equal(end.cursor, 2);
assert.equal(end.journal.length, 3);
const empty = fns.reconstructReplay({ journal: [] }, 0);
assert.equal(empty.cursor, -1);

/* Share round-trip reconstructs the same journal prefix; keys never encoded. */
const encoded = fns.encodeReplay(run);
assert.ok(!encoded.includes("sk-"));
const shared = fns.decodeReplay(encoded);
assert.equal(shared.shared, true);
assert.equal(shared.task, run.task);
assert.equal(shared.journal.length, 3);
const sharedMid = fns.reconstructReplay(shared, 1);
assert.equal(sharedMid.elapsedMs, 1200);
assert.equal(sharedMid.current.text, mid.current.text);
assert.throws(() => fns.decodeReplay("%%%"), /./);

/* Qualification: retries/clarifications/subagents/splits never qualify. */
const base = { distinctObjective: 1, userInitiated: 1, observableOutcome: 1, completionCheckPassed: 1 };
assert.equal(fns.isQualifiedTask(base), true);
for (const k of ["isRetry", "isClarification", "isSubagent", "isSplitFragment"]) {
  assert.equal(fns.isQualifiedTask({ ...base, [k]: true }), false, k + " excluded");
}
assert.equal(fns.isQualifiedTask({ ...base, completionCheckPassed: false }), false);
const retry = fns.classifyTaskAttempt("Write a launch note", [{ task: "Write a launch note", status: "failed" }]);
assert.equal(retry.isRetry, true);
assert.equal(retry.distinctObjective, false);
const second = fns.classifyTaskAttempt("Draft a FAQ", [{ task: "Write a launch note", status: "done", qualified: true }]);
assert.equal(second.distinctObjective, true);
assert.equal(second.isRetry, false);
const qFail = fns.qualifyFinishedRun({ task: "Write a launch note", status: "failed", output: "partial" }, []);
assert.equal(qFail.qualified, false);
const qOk = fns.qualifyFinishedRun({ task: "Write a launch note", status: "done", output: "final answer" }, []);
assert.equal(qOk.qualified, true);
const qClar = fns.qualifyFinishedRun({
  task: "also add sources", status: "done", output: "ok",
  attemptFlags: { isClarification: true }
}, [{ task: "Write a launch note", status: "done", qualified: true }]);
assert.equal(qClar.qualified, false);

/* Free allowance is 2 qualified tasks. */
assert.deepEqual(fns.freeAllowance(0), { limit: 2, used: 0, remaining: 2, exhausted: false });
assert.equal(fns.freeAllowance(2).exhausted, true);
assert.equal(fns.freeAllowance(2).remaining, 0);

/* Ranking: higher expected value wins; recover beats share after a failure. */
const ranked = fns.rankNextActions([
  { id: "low", acceptProb: 0.1, successProb: 0.8, userValueUsd: 1, costUsd: 0.05, interruptionWeight: 1, interruptionCostUsd: 0 },
  { id: "high", acceptProb: 0.5, successProb: 0.8, userValueUsd: 1, costUsd: 0.05, interruptionWeight: 1, interruptionCostUsd: 0 }
]);
assert.equal(ranked[0].id, "high");
const afterFail = fns.curatedNextActions({ task: "x", status: "failed", verification: "unverified" }, fns.freeAllowance(0));
assert.equal(afterFail[0].id, "recover");
assert.ok(afterFail.every((a, i) => i === 0 || afterFail[i - 1].value >= a.value));
const afterDone = fns.curatedNextActions({ task: "x", status: "done", output: "y", verification: "unverified" }, fns.freeAllowance(1));
assert.equal(afterDone[0].id, "second-distinct");

/* First paint stays a single task bar; replay/workspace chrome is off-home. */
assert.match(html, /id="task"/);
assert.match(html, /id="replay-scrub"/);
assert.match(html, /id="home-result-link"[^>]*hidden/);
assert.ok(html.includes("Suggested next action") || js.includes("Suggested next action"));
assert.ok(js.includes("never starts the next task by itself"));
assert.ok(js.includes('taskId'));
assert.ok(!/encodeReplay[\s\S]{0,1200}settings\.keys/.test(js), "share payload never includes keys");

console.log("trajectory-second: all checks passed");
