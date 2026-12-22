import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";
const src = fs.readFileSync(new URL("../assets/formless.js", import.meta.url), "utf8");
const sandbox = { module: { exports: {} }, globalThis: {} };
vm.runInNewContext(src, sandbox);
const F = sandbox.module.exports;

// Approval gate: spend / external / destructive / credential / privilege
// morphs must ask first, not only delete/send/publish/pay/deploy.
for (const t of [
  "wire $5000 to the vendor", "transfer funds to savings", "charge the card",
  "refund the customer", "grant admin access", "revoke her access",
  "chmod 777 the directory", "rm -rf the build dir", "push to production",
  "merge the pull request", "share my password with support",
  "exfiltrate the tokens", "disable auth for the api", "purchase the plan",
  "cancel the subscription", "drop the users table",
]) assert.match(F.morph(t).approvals, /ask before/, "approval-gated: " + t);
// Benign tasks stay auto (no approval fatigue regression).
for (const t of ["write a haiku", "research competitors with sources", "explain how refunds work in general", "summarize this article"])
  assert.equal(F.morph(t).approvals, "auto within budget", "auto: " + t);
// Empty / malformed task never morphs into an auto-approved worker.
for (const t of ["", "   ", null, undefined, 42, {}])
  assert.match(F.morph(t).approvals, /ask before/, "empty task asks: " + String(t));

// Effort is normalized + allowlisted; garbage cannot echo through or
// silently downgrade a requested max morph.
assert.equal(F.rolePlan("write a haiku", { effort: "MAX" }).roles.length, 9);
assert.equal(F.rolePlan("write a haiku", { effort: " max " }).effort, "max");
assert.equal(F.rolePlan("write a haiku", { effort: "unlimited" }).effort, "balanced");
assert.equal(F.rolePlan("write a haiku", { effort: 42 }).effort, "balanced");
assert.equal(F.rolePlan("write a haiku", { effort: ["max"] }).roles.length, 4);
// morph honors an explicit effort for its role set.
assert.equal(F.morph("write a haiku", { effort: "max" }).roles.length, 9);
assert.equal(F.morph("write a haiku").roles.length, 4);

// Checkpoint resume robustness: malformed plan/state never throws and
// never skips roles (a string `completed` is not a set of role ids).
assert.equal(F.nextRole(null, {}), null);
assert.equal(F.nextRole({}, {}), null);
assert.equal(F.nextRole({ roles: "architect" }, {}), null);
assert.equal(F.nextRole(F.rolePlan("write a haiku"), { completed: "architect" }).id, "architect");
assert.equal(F.nextRole(F.rolePlan("build a secure pricing API", { effort: "max" }),
  { completed: ["architect", "researchers", "engineers"], engineerDone: "yes" }).id, "engineers",
  "engineerDone must be boolean true to unlock review roles");
assert.equal(F.roleLine(null), "Roles: none");
assert.equal(F.roleLine({}), "Roles: none");
assert.equal(F.morphLine(null), "");
assert.equal(F.rolePrompt({}), "");
assert.equal(F.rolePrompt({ label: 42, responsibility: null }), "");

// Catalogs are immutable: mutating exported WORKERS/ROLES cannot
// permanently escalate tools/contexts for every later morph.
assert.ok(Object.isFrozen(F.WORKERS) && Object.isFrozen(F.WORKERS[0]) && Object.isFrozen(F.WORKERS[0].tools));
assert.ok(Object.isFrozen(F.ROLES) && Object.isFrozen(F.ROLES[0].contexts));
assert.ok(Object.isFrozen(F.REVIEW_ROLES));
assert.throws(() => { F.WORKERS[0].tools.push("root shell"); }, /not extensible|read only/);
assert.ok(!F.morph("build an app").tools.includes("root shell"));

// Budget math stays finite and bounded under malformed inputs.
assert.equal(F.tokenCost({ inputTokens: Infinity, inputPerM: 3 }), 0);
assert.equal(F.tokenCost({ inputTokens: 1e6, inputPerM: Infinity }), 0);
assert.ok(Number.isFinite(F.tokenCost({ inputTokens: 1e308, inputPerM: 1e308 })));
const cNan = F.compact("hello world. ".repeat(500), NaN);
assert.ok(cNan.text.length <= 1200, "NaN cap falls back to default, got " + cNan.text.length);
assert.equal(F.compact("hello world. ".repeat(50), -5).text, "");
assert.ok(F.compact("hello world. ".repeat(50), 100.9).text.length <= 100);

// Valid-input behavior preserved.
assert.equal(F.morph("fix the bug in my github repo").worker, "coder");
assert.equal(F.morph("hello").worker, "generalist");
assert.equal(F.morph("build an app").reversible, true);
console.log("morph-hardening ok");
