/* Replay reconstruction, share links, qualification exclusions, next-action ranking. */
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
assert.equal(scripts.length, 1);
const js = readFileSync(new URL("../trajectory-run-view.js", import.meta.url), "utf8") + "\n" + scripts[0];
new Script(js, { filename: "trajectory-run-view.js + index.html:inline" });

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
  "normalizeJournalEntry", "normalizeJournal", "journalFrameToEntry", "registryStepsToJournal", "runJournal",
  "tokCount", "runTokens", "reconstructReplay", "isQualifiedTask", "normalizeTaskText",
  "deriveTrajectoryPhases", "phaseStripHtml", "journalGapCards", "boundedJournalWindow", "journalHtml", "trajKindClass", "fmtDuration",
  "classifyTaskAttempt", "completionCheckPassed", "qualifyFinishedRun",
  "freeAllowance", "rankNextActions", "curatedNextActions",
  "shareSecretPatterns", "redactShareText", "shareKeyIsSecret", "redactShareValue", "checkpointExport",
  "encodeReplay", "decodeReplay"
].map(extract).join("\n");

const fns = eval(`(() => {
  const FREE_TASK_ALLOWANCE = 2;
  const TRAJ_WINDOW_SIZE = 80;
  let trajFilter = "all";
  const setFilter = (value) => { trajFilter = value; };
  const trajMatches = (kind) => trajFilter === "all" || (trajFilter === "error" && /error|uncertain|gap/i.test(kind));
  const esc = (value) => String(value).replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const runVerification = (r) => r && r.verification === "verified" ? "verified" : "unverified";
  ${src};
  return { normalizeJournal, registryStepsToJournal, reconstructReplay, isQualifiedTask,
    classifyTaskAttempt, qualifyFinishedRun, freeAllowance, rankNextActions, curatedNextActions,
    encodeReplay, decodeReplay, deriveTrajectoryPhases, phaseStripHtml, journalFrameToEntry,
    journalGapCards, boundedJournalWindow, journalHtml, setFilter };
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

/* Honest phase transitions: only journal evidence advances or marks uncertainty. */
assert.deepEqual(fns.deriveTrajectoryPhases([]).map((p) => p.state), ["pending", "pending", "pending", "pending"]);
const phasesLive = fns.deriveTrajectoryPhases([
  { seq: 1, kind: "plan", text: "Plan: inspect the launch note" },
  { seq: 2, kind: "step", text: "Working: edit the note" },
  { seq: 3, kind: "checkpoint", text: "Checkpoint saved" },
  { seq: 4, kind: "verification", text: "Verified — output checked against the task" }
]);
assert.deepEqual(phasesLive.map((p) => p.state), ["complete", "complete", "complete", "complete"]);
assert.deepEqual(
  fns.deriveTrajectoryPhases([{ seq: 1, kind: "start", text: "Run started" }]).map((p) => p.state),
  ["active", "pending", "pending", "pending"]
);
assert.equal(
  fns.deriveTrajectoryPhases([
    { seq: 1, kind: "plan", text: "Plan" },
    { seq: 2, kind: "step", text: "Work started" },
    { seq: 3, kind: "checkpoint", text: "Checkpoint saved" },
    { seq: 4, kind: "step", text: "Work resumed" }
  ]).find((p) => p.id === "work").state,
  "active",
  "a prior checkpoint cannot mark newer work complete"
);
assert.equal(
  fns.deriveTrajectoryPhases([
    { seq: 1, kind: "plan", text: "Plan" },
    { seq: 2, kind: "step", text: "Work before gap" },
    { seq: 5, kind: "step", text: "Work after gap" }
  ]).find((p) => p.id === "work").state,
  "uncertain",
  "journal loss between work entries keeps Work uncertain"
);
assert.equal(
  fns.deriveTrajectoryPhases([
    { seq: 1, kind: "step", text: "Work happened" },
    { seq: 2, kind: "result", text: "Output exists" }
  ]).find((p) => p.id === "proof").state,
  "uncertain",
  "a result without explicit verification is not proof"
);
assert.equal(
  fns.deriveTrajectoryPhases([{ seq: 1, kind: "verification", text: "Verification failed" }])
    .find((p) => p.id === "proof").state,
  "failed"
);
const phasesGap = fns.deriveTrajectoryPhases([
  { seq: 1, kind: "plan", text: "Plan" },
  { seq: 2, kind: "journal-gap", text: "Recording loss", gaps: [{ from: 3, to: 5 }] },
  { seq: 6, kind: "step", text: "Work resumed" }
]);
assert.equal(phasesGap.find((p) => p.id === "proof").state, "pending");
assert.equal(phasesGap.find((p) => p.id === "work").state, "uncertain");

/* Sequence holes and explicit journal-loss events become first-class gap cards;
   replay prefixes use the same cards and never synthesize successful steps. */
const gapEntries = fns.normalizeJournal([
  { seq: 1, kind: "plan", text: "Plan" },
  { seq: 4, kind: "step", text: "Step resumed" },
  { seq: 5, kind: "journal-gap", text: "Append failed", gaps: [{ from: 6, to: 7 }], recordingDegraded: true }
]);
const gaps = fns.journalGapCards(gapEntries);
assert.ok(gaps.some((g) => g.from === 2 && g.to === 3));
assert.ok(gaps.some((g) => g.from === 6 && g.to === 7));
const overlappingGapCards = fns.journalGapCards(fns.normalizeJournal([
  { seq: 1, kind: "step", text: "Work" },
  { seq: 4, kind: "journal-gap", text: "Append failed", gaps: [{ from: 4, to: 5 }] },
  { seq: 6, kind: "result", text: "Output" }
]));
assert.deepEqual(
  overlappingGapCards.filter((g) => !g.unknown).map(({ from, to }) => [from, to]),
  [[2, 3], [4, 5]],
  "sequence holes already covered by explicit journal gaps are not duplicated"
);
const gapReplay = fns.reconstructReplay({ journal: gapEntries }, 1);
assert.equal(gapReplay.journal.length, 2);
assert.equal(fns.deriveTrajectoryPhases(gapReplay.journal).find((p) => p.id === "proof").state, "pending");
const replayPrefixHtml = fns.journalHtml(gapReplay.journal);
assert.ok(replayPrefixHtml.includes("Missing sequence #2–#3"));
assert.ok(!replayPrefixHtml.includes("Missing sequence #6–#7"), "future gaps are not backfilled into this replay prefix");
assert.ok(fns.journalHtml(gapEntries, 1).includes("class=\"tnode gap ahead\""), "future replay gaps are visibly ahead of the cursor");
assert.ok(!gapReplay.journal.some((e) => /^step.*verified/i.test(e.kind + " " + e.text)));
const orderedHtml = fns.journalHtml([
  { seq: 1, kind: "plan", text: "Plan happened" },
  { seq: 4, kind: "step", text: "Work resumed" },
  { seq: 8, kind: "verification", text: "Verified output" }
]);
assert.ok(orderedHtml.indexOf("Plan happened") < orderedHtml.indexOf("Missing sequence #2–#3"));
assert.ok(orderedHtml.indexOf("Missing sequence #2–#3") < orderedHtml.indexOf("Work resumed"));
assert.ok(orderedHtml.indexOf("Work resumed") < orderedHtml.indexOf("Missing sequence #5–#7"));
assert.ok(orderedHtml.indexOf("Missing sequence #5–#7") < orderedHtml.indexOf("Verified output"));
assert.ok(!orderedHtml.includes("Success"));
fns.setFilter("step");
assert.ok(!fns.journalHtml([
  { seq: 1, kind: "step", text: "Visible one" },
  { seq: 2, kind: "routing", text: "Filtered but recorded" },
  { seq: 3, kind: "step", text: "Visible two" }
]).includes("UNCERTAIN"));
fns.setFilter("all");

const streamCheckpoint = fns.journalFrameToEntry({
  type: "winkit", event: "checkpoint", seq: 9, t: 1500, text: "Checkpoint saved"
}, 1000);
assert.equal(streamCheckpoint.kind, "checkpoint");
assert.equal(streamCheckpoint.atMs, 500);
assert.equal(streamCheckpoint.seq, 9);
const streamGap = fns.journalFrameToEntry({
  type: "winkit", event: "journal-gap", seq: 10, t: 1600,
  gaps: [{ from: 10, to: 10 }], recordingDegraded: true
}, 1000);
assert.equal(streamGap.kind, "journal-gap");
assert.deepEqual(streamGap.gaps, [{ from: 10, to: 10 }]);
assert.equal(streamGap.recordingDegraded, true);
const unknownSequence = fns.journalFrameToEntry({
  type: "assistant", seq: null, t: 1700, text: "Observed without a sequence"
}, 1000);
assert.equal(unknownSequence.seq, null, "an unknown sequence is never replaced with an invented one");
assert.ok(fns.journalHtml([unknownSequence]).includes("Sequence unknown; journal position cannot be verified."));

/* 1,000+ entries render only a bounded window; render work stays under the
   existing 250ms trajectory-render fail budget. */
const many = fns.normalizeJournal(Array.from({ length: 1200 }, (_, i) => ({
  seq: i + 1, atMs: i * 10, kind: i % 9 === 0 ? "error" : "step", text: "Entry " + (i + 1)
})));
const bounded = fns.boundedJournalWindow(many, 1199, 80);
assert.ok(bounded.length <= 80);
assert.equal(bounded[bounded.length - 1].seq, 1200);
assert.equal(fns.boundedJournalWindow(many, 1199, 80, 40)[0].seq, 41);
const rendered = fns.journalHtml(many, 1199);
assert.ok((rendered.match(/class="tnode/g) || []).length <= 80, "only one window mounts");
const renderSamples = [];
for (let i = 0; i < 30; i++) {
  const t0 = performance.now();
  fns.journalHtml(many, 1199);
  if (i >= 5) renderSamples.push(performance.now() - t0);
}
renderSamples.sort((a, b) => a - b);
const renderP95 = renderSamples[Math.ceil(renderSamples.length * 0.95) - 1];
assert.ok(renderP95 < 250, "1,200-entry trajectory render p95 was " + renderP95.toFixed(1) + "ms");
console.log("trajectory render: 1,200 entries, " + renderP95.toFixed(3) + "ms p95, <=80 mounted rows (250ms fail budget)");
assert.doesNotMatch(extract("renderRunJournal"), /scrollHeight|scrollIntoView|getBoundingClientRect|offsetHeight/,
  "live journal rendering must not read layout after writes");
assert.ok(js.includes('previous.id = "traj-window-prev"') && js.includes('next.id = "traj-window-next"'), "long runs have keyboard-accessible window controls");
assert.ok(js.includes('"/stream?after=" + after'), "live daemon journal uses the subscribe-before-replay stream endpoint");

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
