/* Verified-or-UNCERTAIN for the no-VM browser loop: a finished browser
   run must get a separate-context verify pass (task + output only, never
   the work notes) and may say "verified" only on an explicit clean
   verdict. Anything else — issues, unparseable reply, verify-call
   failure — stays unverified/UNCERTAIN, never silently verified. */
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const html = readFileSync(new URL("../landing/index.html", import.meta.url), "utf8");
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

const fns = eval(`(() => {
  ${["verifyMessages", "parseVerdict", "applyVerdict"].map(extract).join("\n")};
  return { verifyMessages, parseVerdict, applyVerdict };
})()`);

/* Verify prompt: separate context — task and output only, capped so the
   proof call stays cheap, truncation disclosed to the verifier. */
const msgs = fns.verifyMessages("T".repeat(5000), "O".repeat(20000), "evidence");
assert.equal(msgs.length, 2);
const body = msgs.map((m) => m.content).join("\n");
assert.ok(body.length < 10000, "verify prompt is capped, got " + body.length);
assert.ok(/truncated/i.test(body), "truncation is disclosed");
assert.ok(/VERDICT/.test(body) && /uncertain/i.test(body), "verdict shape demanded");
assert.ok(!body.includes("Work so far"), "work notes never leak into verify context");

/* Verdict parsing: verified only on explicit clean verdict. */
assert.equal(fns.parseVerdict("VERDICT: verified\nISSUES: none").verdict, "verified");
assert.equal(fns.parseVerdict("VERDICT: verified").verdict, "verified");
const withIssues = fns.parseVerdict("VERDICT: verified\nISSUES: claim X has no source");
assert.equal(withIssues.verdict, "uncertain", "verified+issues is not verified");
assert.ok(withIssues.issues.includes("claim X"));
assert.equal(fns.parseVerdict("VERDICT: uncertain\nISSUES: missing section").verdict, "uncertain");
assert.equal(fns.parseVerdict("Looks great to me!").verdict, "uncertain", "no verdict line = uncertain");
assert.equal(fns.parseVerdict("").verdict, "uncertain");
assert.equal(fns.parseVerdict(null).verdict, "uncertain");
assert.equal(fns.parseVerdict("VERDICT: VERIFIED\nISSUES: None.").verdict, "verified");

/* Applying a verdict records method/model/issues and only a clean
   verified verdict flips run.verification. */
const run = { verification: undefined };
const note = fns.applyVerdict(run, fns.parseVerdict("VERDICT: verified\nISSUES: none"), "some-model");
assert.equal(run.verification, "verified");
assert.equal(run.verificationDetail.method, "separate-context");
assert.equal(run.verificationDetail.model, "some-model");
assert.ok(/verified/i.test(note));

const run2 = {};
const note2 = fns.applyVerdict(run2, fns.parseVerdict("VERDICT: uncertain\nISSUES: " + "x".repeat(5000)), "m");
assert.notEqual(run2.verification, "verified");
assert.ok(run2.verificationDetail.issues.length <= 1000, "issues capped");
assert.ok(/UNCERTAIN/.test(note2), "uncertain verdict says UNCERTAIN");

/* Wiring: the browser loop runs the verify pass before finishing, and a
   verify-call failure is journaled UNCERTAIN instead of failing the run
   or claiming verified. */
const loop = js.slice(js.indexOf("async function runInBrowser"));
assert.ok(loop.includes("verifyMessages(task, finalOutput"), "loop builds verify prompt from task+output");
assert.ok(loop.includes("applyVerdict(run, parseVerdict("), "loop applies parsed verdict");
assert.ok(/verify pass failed[\s\S]{0,200}UNCERTAIN/.test(loop), "verify failure is UNCERTAIN, not verified");

console.log("verify-pass: ok");
