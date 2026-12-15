import test from "node:test";
import assert from "node:assert/strict";

const taste = await import("../src/lib/tasteLedger.ts");
const watchdog = await import("../src/lib/focusWatchdog.ts");
const engine = await import("../src/lib/contextEngine.ts");
const memory = await import("../src/lib/memory.ts");

const NOW = Date.parse("2026-12-13T12:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();
const sig = (kind, topic, days = 0, extra = {}) => ({ id: `sig_${kind}_${topic}_${days}_${Math.random()}`, kind, topic, at: daysAgo(days), ...extra });
const rule = (over = {}) => ({
  id: "taste_x",
  text: "User reverts changes touching auth — prefer smaller steps.",
  topic: "auth",
  kind: "checkpoint-reverted",
  evidence: 3,
  weight: 3,
  boost: 1,
  pinned: false,
  source: "distilled",
  supersededAt: null,
  supersededBy: null,
  createdAt: daysAgo(5),
  updatedAt: daysAgo(1),
  lastSignalAt: daysAgo(1),
  ...over,
});

/* ── taste distillation ── */

test("taste: a single signal never becomes a steering rule", () => {
  const { upserts, pending } = taste.distillTasteRules([sig("checkpoint-reverted", "auth refactor")], [], { now: NOW });
  assert.equal(upserts.length, 0);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].evidence, 1);
});

test("taste: repeated signals distill into one weighted rule", () => {
  const signals = [sig("checkpoint-reverted", "auth refactor", 2), sig("checkpoint-reverted", "auth refactor", 1), sig("checkpoint-reverted", "auth refactor", 0)];
  const { upserts } = taste.distillTasteRules(signals, [], { now: NOW });
  assert.equal(upserts.length, 1);
  assert.equal(upserts[0].evidence, 3);
  assert.ok(upserts[0].weight > 3, `weight ${upserts[0].weight}`);
  assert.match(upserts[0].text, /reverts changes touching auth refactor/);
  assert.ok(taste.isSteeringTasteRule(upserts[0]));
});

test("taste: re-distillation merges into the existing rule instead of stacking", () => {
  const existing = rule({ evidence: 2, weight: 2.4 });
  const signals = [sig("checkpoint-reverted", "auth", 1), sig("checkpoint-reverted", "auth", 0), sig("checkpoint-reverted", "auth", 0)];
  const { upserts } = taste.distillTasteRules(signals, [existing], { now: NOW });
  assert.equal(upserts.length, 1);
  assert.equal(upserts[0].id, existing.id);
  assert.equal(upserts[0].evidence, 3);
});

test("taste: weight decays with a 30-day half-life; pinned rules keep a floor", () => {
  const fresh = taste.decayedSignalWeight(sig("run-canceled", "x", 0), NOW);
  const month = taste.decayedSignalWeight(sig("run-canceled", "x", 30), NOW);
  assert.ok(Math.abs(month - fresh / 2) < 0.01, `${fresh} -> ${month}`);
  const stale = rule({ weight: 4, lastSignalAt: daysAgo(120), updatedAt: daysAgo(120) });
  assert.ok(taste.tasteRuleWeight(stale, NOW) < 0.3);
  assert.ok(taste.tasteRuleWeight({ ...stale, pinned: true }, NOW) >= 2);
  assert.ok(taste.tasteRuleWeight({ ...stale, boost: 2 }, NOW) > taste.tasteRuleWeight(stale, NOW));
});

test("taste: stronger opposite polarity supersedes; pinned/manual are protected", () => {
  const weak = rule({ id: "weak", kind: "diff-accepted", topic: "auth", text: "User accepts diffs on auth as-is.", weight: 1.2, evidence: 2 });
  const signals = [sig("checkpoint-reverted", "auth", 0), sig("checkpoint-reverted", "auth", 0), sig("checkpoint-reverted", "auth", 0)];
  const { superseded } = taste.distillTasteRules(signals, [weak], { now: NOW });
  assert.deepEqual(superseded.map((s) => s.id), ["weak"]);

  const pinnedWeak = { ...weak, id: "pinned", pinned: true };
  const manualWeak = { ...weak, id: "manual", source: "manual" };
  const again = taste.distillTasteRules(signals, [pinnedWeak, manualWeak], { now: NOW });
  assert.equal(again.superseded.length, 0);
});

test("taste: top rules rank pinned first, then relevance + weight; empty ledger steers nothing", () => {
  assert.deepEqual(taste.topTasteRules([], "fix auth", { now: NOW }), []);
  assert.deepEqual(taste.topTasteRules([rule({ evidence: 1 })], "fix auth", { now: NOW }), []);
  const pinned = rule({ id: "p", pinned: true, weight: 0.5, text: "Always keep diffs small.", topic: "diffs" });
  const relevant = rule({ id: "r", weight: 3 });
  const top = taste.topTasteRules([relevant, pinned], "fix the auth flow", { now: NOW });
  assert.equal(top[0].id, "p");
  assert.equal(top[1].id, "r");
});

test("taste: literal/latent pre-pass applies steering rules and degrades without them", () => {
  const bare = taste.literalLatentPrePass("fix the login crash", [], { now: NOW });
  assert.match(bare.literal, /fix the login crash/);
  assert.match(bare.latent, /root cause/);
  assert.deepEqual(bare.appliedRuleIds, []);

  const concise = rule({ id: "c", kind: "output-shortened", text: "User shortens verbose output about reports — default to concise answers there.", topic: "reports" });
  const pass = taste.literalLatentPrePass("write the reports summary", [concise], { now: NOW });
  assert.deepEqual(pass.appliedRuleIds, ["c"]);
  assert.match(pass.latent, /concise/);
  assert.match(pass.successFeel, /concise/);
  assert.match(taste.renderTastePrePass(pass, [concise]), /Literal ask:/);
  assert.equal(taste.renderTastePrePass(null, []), "");
});

test("taste: model refinement seam falls back deterministically on failure/garbage", async () => {
  const rules = [rule()];
  const refined = await taste.refineLiteralLatent("fix auth", rules, async () => ({ latent: "auth just works", successFeel: "no revert" }), { now: NOW });
  assert.equal(refined.latent, "auth just works");
  const failed = await taste.refineLiteralLatent("fix auth", rules, async () => { throw new Error("no provider"); }, { now: NOW });
  assert.match(failed.latent, /root cause|learned taste/);
  const garbage = await taste.refineLiteralLatent("fix auth", rules, async () => ({ latent: 42 }), { now: NOW });
  assert.ok(garbage.latent.length > 10);
  const none = await taste.refineLiteralLatent("fix auth", rules, null, { now: NOW });
  assert.equal(none.literal, "fix auth");
});

test("taste: client distills locally with an injected store (offline path)", async () => {
  const data = { rules: new Map(), signals: new Map(), graveyard: new Map(), alerts: new Map() };
  const local = {
    list: async (store) => [...data[store].values()],
    put: async (store, rec) => data[store].set(rec.id, rec),
    delete: async (store, id) => data[store].delete(id),
  };
  const client = new taste.TasteClient(local, "default");
  client.mode = "indexeddb";
  await client.recordSignal({ kind: "run-canceled", topic: "big refactor" });
  assert.equal((await client.listRules()).length, 0);
  await client.recordSignal({ kind: "run-canceled", topic: "big refactor" });
  const rules = await client.listRules();
  assert.equal(rules.length, 1);
  assert.match(rules[0].text, /cancels runs/);
  const boosted = await client.updateRule(rules[0].id, { boost: 2, pinned: true });
  assert.equal(boosted.boost, 2);
  assert.equal(boosted.pinned, true);
  assert.equal(await client.deleteRule(rules[0].id), true);
  assert.equal((await client.listRules()).length, 0);
});

test("memory: taste-ledger rules are protected from auto-extraction superseding", () => {
  assert.ok(memory.isUserAuthoredMemory({ source: "taste:ledger" }));
  const plan = memory.planMemorySave(
    { bucket: "behavior_rules", text: "User loves huge refactors and broad edits everywhere", source: "auto:run" },
    [{ text: "User reverts broad edits and huge refactors", bucket: "behavior_rules", source: "taste:ledger", pinned: false }],
  );
  assert.notEqual(plan.action, "supersede");
});

/* ── focus watchdog detectors ── */

const call = (tool, argsText, extra = {}) => ({ tool, argsText, outcome: "ok", ...extra });

test("watchdog: identical repeat streak is detected with severity scaling", () => {
  const events = Array.from({ length: 3 }, () => call("Bash", "npm run build", { outcome: "error" }));
  const signals = watchdog.detectDrift(events);
  assert.equal(signals[0].kind, "identical-repeat");
  assert.equal(signals[0].severity, 2);
  const worse = watchdog.detectDrift(Array.from({ length: 6 }, () => call("Bash", "npm run build", { outcome: "error" })));
  assert.equal(worse[0].severity, 3);
  // Configurable threshold: 3 repeats is fine when the bar is 5.
  assert.equal(watchdog.detectDrift(events, { repeatThreshold: 5 }).filter((s) => s.kind === "identical-repeat").length, 0);
});

test("watchdog: near-identical calls cluster-detect without exact equality", () => {
  const events = [
    call("Grep", "search auth token refresh handler in src"),
    call("Read", "src/lib/auth.ts"),
    call("Grep", "search auth token refresh handler in src again"),
    call("Grep", "search auth token refresh handler in src files"),
    call("Grep", "search auth token refresh handler in src"),
  ];
  const signals = watchdog.detectDrift(events);
  assert.ok(signals.some((s) => s.kind === "near-identical-repeat"), JSON.stringify(signals));
});

test("watchdog: edit-test-fail loops count cycles and reset on green", () => {
  const cycle = [call("Edit", "src/a.ts"), call("Bash", "npm test", { outcome: "error" })];
  const loop = [...cycle, ...cycle, ...cycle];
  assert.ok(watchdog.detectDrift(loop).some((s) => s.kind === "edit-test-fail-loop"));
  const recovered = [...loop, call("Edit", "src/a.ts"), call("Bash", "npm test", { outcome: "ok" })];
  assert.ok(!watchdog.detectDrift(recovered).some((s) => s.kind === "edit-test-fail-loop"));
  assert.ok(!watchdog.detectDrift([...cycle, ...cycle], { editTestFailThreshold: 5 }).some((s) => s.kind === "edit-test-fail-loop"));
});

test("watchdog: token burn without file/test progress; progress resets the meter", () => {
  const burn = Array.from({ length: 8 }, (_, i) => call("Read", `src/file${i}.ts`, { tokens: 10_000 }));
  assert.ok(watchdog.detectDrift(burn).some((s) => s.kind === "token-burn-no-progress"));
  const progressed = [...burn, call("Edit", "src/file0.ts", { tokens: 500, filesChanged: 1 })];
  assert.ok(!watchdog.detectDrift(progressed).some((s) => s.kind === "token-burn-no-progress"));
  const greenTest = [...burn, call("Bash", "npm test", { outcome: "ok", tokens: 500 })];
  assert.ok(!watchdog.detectDrift(greenTest).some((s) => s.kind === "token-burn-no-progress"));
});

test("watchdog: busywork drift needs a full low-novelty window with no edits/tests", () => {
  const busy = Array.from({ length: 20 }, (_, i) => call(i % 2 ? "Grep" : "Read", `search topic ${i % 3} in src`));
  assert.ok(watchdog.detectDrift(busy).some((s) => s.kind === "busywork-drift"));
  const working = [...busy.slice(0, 19), call("Edit", "src/a.ts", { filesChanged: 1 })];
  assert.ok(!watchdog.detectDrift(working).some((s) => s.kind === "busywork-drift"));
  assert.ok(!watchdog.detectDrift(busy.slice(0, 10)).some((s) => s.kind === "busywork-drift"));
});

test("watchdog: graveyard repeat is severity 3 and approach shape ignores exact args", () => {
  const approach = [call("Grep", "auth token"), call("Read", "src/auth.ts"), call("Edit", "src/auth.ts"), call("Bash", "npm test", { outcome: "error" })];
  const entry = watchdog.graveyardEntryFor(approach, "PIVOT", "loop", { now: NOW });
  assert.equal(entry.verdict, "PIVOT");
  assert.ok(entry.approachFingerprint);
  const again = watchdog.detectDrift(approach, {}, [entry]);
  assert.ok(again.some((s) => s.kind === "graveyard-repeat" && s.severity === 3));
  const different = [call("Read", "docs/readme.md"), call("Bash", "ls"), call("Write", "notes.md"), call("Bash", "npm run build")];
  assert.ok(!watchdog.detectDrift(different, {}, [entry]).some((s) => s.kind === "graveyard-repeat"));
});

test("watchdog: digest is <=10 lines with goal, budget math, and drift", () => {
  const events = Array.from({ length: 30 }, (_, i) => call("Read", `src/f${i}.ts`, { tokens: 1000, outcome: i % 5 ? "ok" : "error" }));
  const digest = watchdog.buildFocusDigest({
    goal: "ship the thing",
    events,
    tokenBudget: 100_000,
    elapsedMs: 125_000,
    signals: watchdog.detectDrift(events),
    graveyardCount: 2,
  });
  const lines = digest.split("\n");
  assert.ok(lines.length <= 10, `${lines.length} lines`);
  assert.match(digest, /Goal: ship the thing/);
  assert.match(digest, /30\.0k \/ 100\.0k tokens \(30%\)/);
  assert.match(digest, /125s elapsed/);
  assert.match(digest, /Graveyard: 2/);
});

test("watchdog: verdict logic — continue/pivot/escalate incl. pivot exhaustion", () => {
  const digest = "Goal: x";
  assert.equal(watchdog.decideWatchdogVerdict({ digest, signals: [] }).kind, "CONTINUE");
  const sev2 = [{ kind: "identical-repeat", severity: 2, message: "loop", evidence: "" }];
  const pivot = watchdog.decideWatchdogVerdict({ digest, signals: sev2 });
  assert.equal(pivot.kind, "PIVOT");
  assert.ok(pivot.alternative.length > 10);
  const sev3 = [{ kind: "graveyard-repeat", severity: 3, message: "dead end", evidence: "" }];
  assert.equal(watchdog.decideWatchdogVerdict({ digest, signals: sev3 }).kind, "ESCALATE_TO_USER");
  assert.equal(watchdog.decideWatchdogVerdict({ digest, signals: sev2, pivotsIssued: 2 }).kind, "ESCALATE_TO_USER");
});

test("watchdog: model verdict normalization accepts aliases, rejects garbage", () => {
  assert.equal(watchdog.normalizeWatchdogVerdict({ verdict: "pivot", reason: "looping" }).kind, "PIVOT");
  assert.equal(watchdog.normalizeWatchdogVerdict({ verdict: "STOP_ASK", reason: "need a decision" }).kind, "ESCALATE_TO_USER");
  assert.equal(watchdog.normalizeWatchdogVerdict({ verdict: "CONTINUE" }).kind, "CONTINUE");
  assert.equal(watchdog.normalizeWatchdogVerdict({ verdict: "PIVOT" }), null);
  assert.equal(watchdog.normalizeWatchdogVerdict({ verdict: "yolo", reason: "x" }), null);
  assert.equal(watchdog.normalizeWatchdogVerdict(null), null);
});

test("watchdog: class interrupts on drift, graveyards the approach, cools down", () => {
  const dog = new watchdog.FocusWatchdog({ goal: "fix build", config: { interruptEvery: 100 } });
  let last;
  for (let i = 0; i < 3; i++) last = dog.observe(call("Bash", "npm run build", { outcome: "error" }), NOW + i);
  assert.equal(last.interrupt.kind, "PIVOT");
  assert.ok(last.graveyard);
  assert.equal(last.graveyard.verdict, "PIVOT");
  // Cooldown: immediate next identical call does not re-interrupt.
  const next = dog.observe(call("Bash", "npm run build", { outcome: "error" }), NOW + 10);
  assert.equal(next.interrupt, null);
  const alert = dog.alertFor(last.interrupt);
  assert.equal(alert.verdict, "PIVOT");
  assert.ok(alert.digest.split("\n").length <= 10);
});

test("watchdog: cadence interrupt fires every N calls with CONTINUE when healthy", () => {
  const dog = new watchdog.FocusWatchdog({ goal: "explore", config: { interruptEvery: 5 } });
  let interrupt = null;
  for (let i = 0; i < 5; i++) {
    const out = dog.observe(call("Read", `src/module${i}.ts`, { tokens: 100 }), NOW + i);
    if (out.interrupt) interrupt = out.interrupt;
  }
  assert.equal(interrupt.kind, "CONTINUE");
  assert.equal(dog.pivotCount, 0);
});

test("watchdog: cadence counter stays monotonic after the retained window caps", () => {
  const dog = new watchdog.FocusWatchdog({ goal: "explore", config: { interruptEvery: 50, busyworkWindow: 500, noveltyFloor: 0 } });
  let interrupts = 0;
  for (let i = 1; i <= 450; i++) {
    const out = dog.observe(call("Edit", `notes/${i}.md`, { filesChanged: 1 }), NOW + i);
    if (out.interrupt) {
      interrupts++;
      assert.equal(out.interrupt.kind, "CONTINUE");
    }
  }
  assert.equal(dog.callCount, 450);
  assert.equal(interrupts, 9, "cadence keeps firing past the 400-event window");
});

test("watchdog: config normalization clamps and disables cleanly", () => {
  const cfg = watchdog.normalizeWatchdogConfig({ repeatThreshold: 0, interruptEvery: 99999, noveltyFloor: 7 });
  assert.equal(cfg.repeatThreshold, 2);
  assert.equal(cfg.interruptEvery, 500);
  assert.equal(cfg.noveltyFloor, 1);
  const dog = new watchdog.FocusWatchdog({ config: { enabled: false } });
  for (let i = 0; i < 6; i++) assert.equal(dog.observe(call("Bash", "x", { outcome: "error" })).interrupt, null);
});

/* ── context gravity breaker ── */

test("handoff: triggers — manual, pivot, phase, token pressure, lean", () => {
  assert.equal(engine.shouldHandoff({ manual: true }).trigger, "manual");
  assert.equal(engine.shouldHandoff({ verdict: "PIVOT" }).trigger, "watchdog-pivot");
  assert.equal(engine.shouldHandoff({ verdict: "ESCALATE_TO_USER" }).handoff, true);
  assert.equal(engine.shouldHandoff({ phaseChanged: true }).trigger, "phase-change");
  assert.equal(engine.shouldHandoff({ usedTokens: 9000, budget: 10_000 }).trigger, "token-pressure");
  assert.equal(engine.shouldHandoff({ usedTokens: 1000, budget: 10_000 }).handoff, false);
  assert.equal(engine.shouldHandoff({ usedTokens: 6000, budget: 10_000, thresholdPct: 0.5 }).handoff, true);
});

test("handoff: packet is measurably smaller and retains facts/paths/rules/constraints", () => {
  const turns = Array.from({ length: 60 }, (_, i) => ({
    id: `t${i}`,
    role: i % 3 === 0 ? "user" : i % 3 === 1 ? "assistant" : "tool",
    text: `turn ${i} ` + "reasoning about the auth module and its token refresh path ".repeat(6),
    ...(i % 7 === 0 ? { filePath: "src/lib/auth.ts" } : {}),
  }));
  turns.push({ id: "fact", role: "system", text: "Checkpoint verified: auth tests pass (42/42)" });
  const packet = engine.buildHandoffPacket({
    goal: "fix auth token refresh",
    turns,
    summaries: ["Earlier: root cause was a stale cache key in src/lib/auth.ts"],
    tasteRules: ["User reverts changes touching auth — prefer smaller, reversible steps there."],
    graveyard: ["grep → read → edit src/auth.ts — killed: loop"],
    budget: 800,
  });
  assert.ok(packet.tokens <= 800, `${packet.tokens} tokens`);
  assert.ok(packet.tokens < packet.replacedTokens / 4, `${packet.tokens} vs replaced ${packet.replacedTokens}`);
  assert.match(packet.text, /Goal: fix auth token refresh/);
  assert.ok(packet.verifiedFacts.some((f) => /tests pass|root cause/.test(f)), JSON.stringify(packet.verifiedFacts));
  assert.ok(packet.activePaths.includes("src/lib/auth.ts"));
  assert.equal(packet.tasteRules.length, 1);
  assert.match(packet.constraints[0], /^Do not repeat:/);
  assert.equal(packet.droppedTurns, turns.length);
});

test("handoff: compileInput plugs into compilePromptContext within budget", () => {
  const packet = engine.buildHandoffPacket({
    goal: "ship it",
    turns: [{ id: "t1", role: "user", text: "ship it please" }],
    facts: ["Build verified green"],
    tasteRules: ["Keep diffs small."],
    graveyard: ["big rewrite — killed: regressions"],
    activePaths: ["src/app.ts"],
  });
  const compiled = engine.compilePromptContext(packet.compileInput);
  assert.ok(compiled.used <= compiled.budget);
  assert.match(compiled.promptText, /Keep diffs small/);
  assert.match(compiled.promptText, /Do not repeat/);
  assert.match(compiled.promptText, /Fresh slate/);
});

test("handoff: tiny budget still respects the cap and keeps constraints", () => {
  const packet = engine.buildHandoffPacket({
    goal: "x".repeat(500),
    facts: Array.from({ length: 24 }, (_, i) => `Verified fact number ${i} with plenty of detail to spend tokens on`),
    tasteRules: ["Keep diffs small."],
    graveyard: ["dead end approach — killed: loop"],
    budget: 200,
  });
  assert.ok(packet.tokens <= 200, `${packet.tokens}`);
  assert.equal(packet.constraints.length, 1);
});

/* ── legacy adapters + origin-main compass tests (union) ──
 * Origin main's thin-ledger tests, adapted to the unified API: supervise/
 * cleanContextDigest/addGraveyardEntry/distillTaste/rankTasteRules/
 * intentPrepass/freshSlateHandoff are adapters over the fuller core above.
 * Assertions unchanged except where noted. */
const { supervise, cleanContextDigest, addGraveyardEntry } = watchdog;
const { distillTaste, rankTasteRules, intentPrepass } = taste;
const { freshSlateHandoff } = engine;
const obs = (tool, input, extra = {}) => ({ tool, input, ...extra });

test('detects repeated calls and cadence without flagging distinct short calls', () => {
  assert.equal(supervise([obs('read', 'x'), obs('read', 'y'), obs('read', 'z')]).verdict, 'CONTINUE');
  const result = supervise(Array.from({length: 3}, () => obs('read', 'src/app/file.ts')));
  assert.equal(result.verdict, 'PIVOT');
  assert.equal(result.alerts[0].code, 'repeat');
  assert.equal(supervise([obs('x', 'a'), obs('y', 'b')], {cadence: 2}).interrupt, true);
  assert.equal(supervise([], {cadence: 2}).interrupt, false);
});
test('failure loop, token burn and inspection drift reset on verified progress', () => {
  const calls = [obs('edit', 'x', {kind:'edit'}), ...Array.from({length:3}, (_, i) => obs('test', String(i), {kind:'test', failed:true, tokens:5000}))];
  const verdict = supervise(calls);
  assert.deepEqual(verdict.alerts.map(x => x.code), ['fail_loop', 'token_burn']);
  assert.equal(verdict.verdict, 'ESCALATE_TO_USER');
  assert.equal(supervise([...calls, obs('test', 'pass', {progress:true})]).alerts.length, 0);
  assert.equal(supervise(Array.from({length: 8}, (_, i) => obs('read', String(i), {kind:'inspect'}))).alerts[0].code, 'busywork');
});
test('digest has ten bounded single-line fields and no raw call input', () => {
  const digest = cleanContextDigest({goal:'ship\nquickly', calls:[obs('read', 'SECRET raw input', {outcome:'ok\npassed'})]});
  assert.equal(digest.split('\n').length, 10);
  assert.ok(!digest.includes('SECRET'));
  assert.match(digest, /Goal: ship quickly/);
});
test('taste distillation deduplicates and ranks active pinned and reinforced rules', () => {
  const signals = [{kind:'shortened',subject:'release notes'}, {kind:'shortened',subject:' release  notes '}, {kind:'accepted',subject:'small diffs'}, {kind:'retry',subject:' '}];
  const rules = distillTaste(signals);
  assert.equal(rules.length, 2);
  const memRow = (text, hits, pinned = false, supersededAt = null) => ({id:text, text, bucket:'behavior_rules', hits, pinned, updatedAt:'2026-01-01', supersededAt});
  const memories = [memRow('strong', 5), memRow('pinned', 0, true), memRow('retired', 99, false, '2026')];
  assert.deepEqual(rankTasteRules(memories).map(x => x.text), ['pinned','strong']);
  assert.equal(intentPrepass('  build it ', memories).literalIntent, 'build it');
});
test('graveyard deduplicates without mutating and survives JSON serialization', () => {
  const entry = {approach:'Use cache', reason:'stale', alternative:'invalidate', at:'2026-01-01'};
  const initial = [];
  const next = addGraveyardEntry(initial, entry);
  assert.equal(initial.length, 0);
  assert.equal(addGraveyardEntry(JSON.parse(JSON.stringify(next)), {...entry, approach:' use  cache '}).length, 1);
});
test('handoff omits duplicates and respects strict size limit', () => {
  const packet = freshSlateHandoff({goal:'Ship', facts:['tested', 'tested'], paths:['./src/a.ts', 'src/a.ts'], tasteRules:['small diffs'], graveyard:['do not retry X']});
  assert.equal((packet.match(/tested/g) || []).length, 1);
  assert.match(packet, /Avoid failed approaches: do not retry X/);
  assert.ok(freshSlateHandoff({goal:'a'.repeat(100), facts:['short'], maxChars:20}).length <= 20);
});

test('activity signals require observable feedback and do not treat completion as acceptance', async () => {
  const { signalsFromActivity } = await import('../src/lib/tasteLedger.ts');
  const events = [
    {kind:'user',text:'Improve release notes'}, {kind:'assistant',text:'Done'},
    {kind:'rollback',text:'Restored'}, {kind:'user',text:'Improve release notes'},
    {kind:'status',tag:'stopped',text:''},
  ];
  assert.deepEqual(signalsFromActivity(events).map(s => s.kind), ['reverted','retry','canceled']);
  assert.deepEqual(signalsFromActivity(events.slice(0, 2)), []);
  assert.deepEqual(distillTaste([{kind:'toString', subject:'bad'}]), []);
});
test('explicit rule boosts are persisted in the local memory mirror', async () => {
  const { MemoryClient } = await import('../src/lib/memory.ts');
  const rows = new Map();
  const store = {list: async () => [...rows.values()], get: async id => rows.get(id), put: async row => { rows.set(row.id, row); }, delete: async id => rows.delete(id)};
  const client = new MemoryClient(store);
  client.mode = 'indexeddb';
  const saved = await client.save({bucket:'behavior_rules', text:'Prefer small changes'});
  const boosted = await client.boost(saved.id);
  assert.equal(boosted.hits, 1);
  assert.equal((await client.list())[0].hits, 1);
  assert.equal(await client.boost('missing'), null);
});
test('inferred rules are available to later context compilation even without keyword overlap', async () => {
  const { retrieveMemories } = await import('../src/lib/memory.ts');
  const { compilePromptContext } = await import('../src/lib/contextEngine.ts');
  const memory = {id:'t', bucket:'behavior_rules', text:'Tentatively prefer concise summaries', source:'auto:taste', pinned:false, hits:0, updatedAt:'2000-01-01', paths:[], keywords:['concise','summaries']};
  const memories = retrieveMemories([memory], {text:'build the dashboard'}, {minScore:1});
  assert.equal(memories.length, 1);
  const compiled = compilePromptContext({budget:1000, task:'build the dashboard', memories});
  assert.match(compiled.promptText, /latent preference, inferred/);
});

test('graveyard store persists and isolates owner and session in its queries', async () => {
  const persistence = await import('../src/lib/server/persistence.ts');
  const { buryApproach, listGraveyard } = await import('../src/app/api/taste/watchdog/store.ts');
  const rows = new Map();
  const pool = { query: async (sql, args = []) => {
    const q = sql.trim().toLowerCase();
    if (q.startsWith('create ') || q.startsWith('alter ')) return { rows: [] };
    if (q.startsWith('insert into compass_graveyard')) {
      const [owner, session, fingerprint, approach, reason, alternative] = args;
      const key = [owner, session, fingerprint].join(':');
      if (!rows.has(key)) rows.set(key, {owner, session, approach, reason, alternative, created_at:'2026-01-01T00:00:00Z'});
      return { rows: [] };
    }
    if (q.startsWith('select approach, reason, alternative')) return { rows: [...rows.values()].filter(r => r.owner === args[0] && r.session === args[1]) };
    throw new Error('unexpected statement');
  }};
  persistence.setPersistencePoolForTests(pool);
  await buryApproach('owner-a','session-a','use cache','stale','invalidate');
  await buryApproach('owner-a','session-a','use cache','again','other');
  await buryApproach('owner-b','session-a','use cache','private','skip');
  assert.equal((await listGraveyard('owner-a','session-a')).length, 1);
  assert.equal((await listGraveyard('owner-a','session-a'))[0].reason, 'stale');
  assert.equal((await listGraveyard('owner-b','session-a'))[0].reason, 'private');
  assert.deepEqual(await listGraveyard('owner-a','session-b'), []);
});
test('phase boundaries add a compact explicit handoff without presenting summaries as verified', async () => {
  const { compilePromptContext } = await import('../src/lib/contextEngine.ts');
  const result = compilePromptContext({budget:1000, task:'ship', summaries:['Unverified discussion'], pinnedFiles:['src/app.ts'], turns:[]});
  assert.match(result.promptText, /Fresh-slate handoff:/);
  assert.ok(!result.promptText.includes('Verified facts: Unverified discussion'));
  assert.match(freshSlateHandoff({goal:'x'.repeat(100), maxChars:20}), /^Goal: x+$/);
});

test('daemon supervisor produces a compact pivot and escalates repeated drift', async () => {
  const { FocusSupervisor } = await import('../public/winkit.mjs');
  const watchdog = new FocusSupervisor({ cadence: 12, repeatThreshold: 3 });
  const input = { command:'npm test' };
  assert.equal(watchdog.observe({tool:'Bash', input, failed:true}), null);
  assert.equal(watchdog.observe({tool:'Bash', input, failed:true}), null);
  const pivot = watchdog.observe({tool:'Bash', input, failed:true});
  assert.equal(pivot.verdict, 'PIVOT');
  assert.equal(pivot.bury, true);
  assert.equal(pivot.digest.split('\n').length, 10);
  assert.ok(!pivot.digest.includes('npm test'));
  watchdog.observe({tool:'Bash', input, failed:true});
  watchdog.observe({tool:'Bash', input, failed:true});
  assert.equal(watchdog.observe({tool:'Bash', input, failed:true}).verdict, 'ESCALATE_TO_USER');
  const fresh = new FocusSupervisor();
  fresh.setForbidden([pivot.approach, 'invalid']);
  assert.equal(fresh.isForbidden('Bash', input), true);
  assert.equal(fresh.isForbidden('Bash', {command:'npm run lint'}), false);
});
test('daemon supervisor does not bury successful but repetitive inspections', async () => {
  const { FocusSupervisor } = await import('../public/winkit.mjs');
  const watchdog = new FocusSupervisor();
  watchdog.observe({tool:'Read',input:{file_path:'a.ts'}});
  watchdog.observe({tool:'Read',input:{file_path:'a.ts'}});
  const result = watchdog.observe({tool:'Read',input:{file_path:'a.ts'}});
  assert.equal(result.verdict, 'PIVOT');
  assert.equal(result.bury, false);
});
test('graveyard constraints reach protected prompt context', async () => {
  const { compileBrainContext } = await import('../src/lib/agent.ts');
  const compiled = compileBrainContext({prompt:'fix the issue', entries:[], ctx:[], memories:[], budget:1000, graveyard:['Bash:1234567890abcdef: failed test']});
  assert.match(compiled.compiled.promptText, /Avoid failed approach/);
});
test('shortening feedback requires a substantial intentional edit', async () => {
  const { signalForEditedOutput, tasteTopic } = await import('../src/lib/tasteLedger.ts');
  const original = 'This is a sufficiently long response that could be shortened substantially.';
  assert.equal(signalForEditedOutput(original, original), null);
  assert.equal(signalForEditedOutput(original, ''), null);
  assert.equal(signalForEditedOutput(original, 'Brief response.').kind, 'shortened');
  assert.equal(tasteTopic('Fix code token=do-not-save-me'), 'software changes');
});
test('taste signal persistence reports failures instead of silently claiming success', async () => {
  const { recordTasteSignal } = await import('../src/lib/agent.ts');
  let input;
  const store = { saveDetailed: async candidate => { input = candidate; return { memory: {id:'one'}, action:'create' }; } };
  await recordTasteSignal({kind:'accepted',subject:'small diffs'}, store);
  assert.equal(input.source, 'auto:taste');
  await assert.rejects(recordTasteSignal({kind:'accepted',subject:'small diffs'}, {saveDetailed: async () => ({memory:null, action:'blocked'})}));
});
test('daemon spots near-identical calls without retaining raw argument words', async () => {
  const { FocusSupervisor } = await import('../public/winkit.mjs');
  const watchdog = new FocusSupervisor();
  const common = 'search one two three four five six seven eight nine ten eleven twelve alpha bravo charlie delta echo foxtrot golf hotel india juliet';
  watchdog.observe({tool:'Bash', input:{command:common + ' thirteen'}});
  watchdog.observe({tool:'Bash', input:{command:common + ' fourteen'}});
  const result = watchdog.observe({tool:'Bash', input:{command:common + ' fifteen'}});
  assert.equal(result.verdict, 'PIVOT');
  assert.ok(!JSON.stringify([...watchdog.calls[0].terms]).includes('search'));
});
test('editing an inferred preference marks it as user-authored in the local store', async () => {
  const { MemoryClient, planMemorySave } = await import('../src/lib/memory.ts');
  const rows = new Map();
  const store = {list: async () => [...rows.values()], get: async id => rows.get(id), put: async row => { rows.set(row.id, row); }, delete: async id => rows.delete(id)};
  const client = new MemoryClient(store); client.mode = 'indexeddb';
  const rule = await client.save({bucket:'behavior_rules', source:'auto:taste', text:'Prefer short summaries for release notes'});
  const edited = await client.update(rule.id, {text:'Prefer detailed summaries for release notes'});
  assert.equal(edited.source, 'manual');
  const plan = planMemorySave({bucket:'behavior_rules', source:'auto:taste', text:'Prefer short summaries for release notes'}, [edited]);
  assert.notEqual(plan.action, 'supersede');
});
