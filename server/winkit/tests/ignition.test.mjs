import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const ig = await import("../src/lib/ignition.ts");
const { normalizeScoreboard } = await import("../src/lib/gradient.ts");
const { PROVIDER_ENV_KEYS } = await import("../shared/providers.mjs");

const NEW_USER = { hasProvider: false, linkOnline: false, vmRunning: false, hasRun: false };
const RETURNING = { hasProvider: true, linkOnline: true, vmRunning: true, hasRun: true };

/* ── funnel state machine ── */

test("funnel: new user starts at provider and walks the steps", () => {
  let s = ig.freshFunnel(1000);
  assert.equal(ig.currentStep(s, NEW_USER), "provider");
  assert.equal(ig.shouldShowOnboarding(s, NEW_USER), false); // first paint: workspace, no setup wall
  assert.equal(ig.shouldShowOnboarding(s, NEW_USER, true), true); // explicit action opens setup
  s = ig.completeStep(s, "provider", 2000);
  assert.equal(ig.currentStep(s, NEW_USER), "compute");
  // Reality can finish steps the user never clicked.
  assert.equal(ig.currentStep(s, { ...NEW_USER, hasProvider: true, linkOnline: true, vmRunning: true }), "starter");
  s = ig.finishFunnel(s, 3000);
  assert.equal(s.status, "completed");
  assert.equal(ig.currentStep(s, NEW_USER), null);
  assert.equal(ig.shouldShowOnboarding(s, NEW_USER), false);
});

test("funnel: skip/dismiss is permanent, even for a provider-less user", () => {
  const s = ig.dismissFunnel(ig.freshFunnel(1000), 2000);
  assert.equal(s.status, "dismissed");
  assert.equal(ig.shouldShowOnboarding(s, NEW_USER), false);
  // Persisted + reloaded: still dismissed.
  const reloaded = ig.parseFunnel(ig.serializeFunnel(s));
  assert.equal(reloaded.status, "dismissed");
  assert.equal(ig.shouldShowOnboarding(reloaded, NEW_USER), false);
  assert.equal(ig.shouldShowOnboarding(reloaded, NEW_USER, true), false);
});

test("funnel: returning user (provider + past run) never sees onboarding", () => {
  const s = ig.freshFunnel(1000);
  assert.equal(ig.shouldShowOnboarding(s, RETURNING), false);
  const synced = ig.syncFunnel(s, RETURNING, 2000);
  assert.equal(synced.status, "completed");
  assert.deepEqual(new Set(synced.done), new Set(["provider", "compute", "starter"]));
});

test("funnel: persistence round-trips and garbage resets safely", () => {
  const s = ig.completeStep(ig.freshFunnel(1000), "provider", 2000);
  const back = ig.parseFunnel(ig.serializeFunnel(s));
  assert.deepEqual(back.done, ["provider"]);
  assert.equal(back.startedAt, 1000);
  for (const raw of [null, "", "not json", '{"version":9}', '{"version":1,"status":"bogus"}', "[]"]) {
    const f = ig.parseFunnel(raw, 5000);
    assert.equal(f.status, "active");
    assert.deepEqual(f.done, []);
  }
  // Unknown steps in storage are dropped, known ones kept.
  const f = ig.parseFunnel('{"version":1,"status":"active","done":["provider","nope","provider"]}');
  assert.deepEqual(f.done, ["provider"]);
});

test("funnel: progress persists mid-way (provider done, VM pending)", () => {
  let s = ig.syncFunnel(ig.freshFunnel(1000), { ...NEW_USER, hasProvider: true }, 2000);
  s = ig.parseFunnel(ig.serializeFunnel(s));
  assert.equal(ig.currentStep(s, { ...NEW_USER, hasProvider: true }), "compute");
  assert.equal(ig.shouldShowOnboarding(s, { ...NEW_USER, hasProvider: true }), false);
  assert.equal(ig.shouldShowOnboarding(s, { ...NEW_USER, hasProvider: true }, true), true);
});

test("funnel: click accounting improves and dead ends are removed", () => {
  assert.ok(ig.FUNNEL_CLICKS.after < ig.FUNNEL_CLICKS.before);
  assert.ok(ig.FUNNEL_CLICKS.deadEndsRemoved >= 3);
});

/* ── paste-anything key parsing ── */

test("keys: bare keys detected by prefix", () => {
  assert.equal(ig.parsePastedKeys("gsk_abcdefghijklmnopqrstuvwxyz012345")[0].providerId, "groq");
  assert.equal(ig.parsePastedKeys("AIzaSyAabcdefghijklmnopqrstuvwxyz01234")[0].providerId, "gemini");
  assert.equal(ig.parsePastedKeys("sk-ant-api03-abcdefghijklmnopqrstuvwxyz")[0].providerId, "anthropic");
  assert.equal(ig.parsePastedKeys("sk-or-v1-abcdefghijklmnopqrstuvwxyz")[0].providerId, "openrouter");
});

test("keys: .env blob — env name beats ambiguous sk- prefix, multiple keys kept", () => {
  const blob = [
    "# my keys",
    "DEEPSEEK_API_KEY=sk-deepseekfake1234567890abcd",
    'export GROQ_API_KEY="gsk_fakefakefakefake123456"',
    "MISTRAL_API_KEY='mistralfake1234567890abcdef'",
    "SOME_OTHER_SECRET=whatever123456789",
    "EMPTY_KEY=",
  ].join("\n");
  const keys = ig.parsePastedKeys(blob);
  assert.deepEqual(keys.map((k) => k.providerId), ["deepseek", "groq", "mistral"]);
  assert.ok(keys.every((k) => k.source === "env" && k.confidence === "high"));
});

test("keys: placeholders and garbage yield nothing to save", () => {
  assert.deepEqual(ig.parsePastedKeys(""), []);
  assert.deepEqual(ig.parsePastedKeys("hello world this is not a key"), []);
  assert.deepEqual(ig.parsePastedKeys("OPENAI_API_KEY=your-api-key-here"), []);
  assert.deepEqual(ig.parsePastedKeys("GROQ_API_KEY=<paste yours>"), []);
  assert.deepEqual(ig.parsePastedKeys("https://example.com/docs/getting-started"), []);
});

test("keys: duplicates collapse; curl example still parses", () => {
  const dup = "GROQ_API_KEY=gsk_fakefakefakefake123456\ngsk_fakefakefakefake123456";
  assert.equal(ig.parsePastedKeys(dup).length, 1);
  const curl = 'curl https://api.groq.com/openai/v1/chat/completions -H "Authorization: Bearer gsk_fakefakefakefake123456"';
  const keys = ig.parsePastedKeys(curl);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].providerId, "groq");
});

test("keys: unknown lone token offered as low-confidence custom only", () => {
  const keys = ig.parsePastedKeys("someopaque-token-1234567890abcdef");
  assert.equal(keys.length, 1);
  assert.equal(keys[0].providerId, "custom");
  assert.equal(keys[0].confidence, "low");
});


test("keys: every catalog env name identifies its provider (no hand-list drift)", () => {
  const opaque = "opaqueToken1234567890abcdef";
  for (const [id, names] of Object.entries(PROVIDER_ENV_KEYS)) {
    for (const name of names) {
      const keys = ig.parsePastedKeys(name + "=" + opaque);
      assert.equal(keys.length, 1, name);
      assert.equal(keys[0].providerId, id, name);
      assert.equal(keys[0].source, "env", name);
    }
  }
  // Aliases people paste that are not catalog import names stay working.
  for (const [name, id] of [["GROK_API_KEY", "xai"], ["NIM_API_KEY", "nvidia"], ["TOGETHER_AI_API_KEY", "together"], ["MERCURY_API_KEY", "mercury"]]) {
    assert.equal(ig.parsePastedKeys(name + "=" + opaque)[0]?.providerId, id, name);
  }
});

test("keys: env paste tolerates lowercase names and inline comments", () => {
  const opaque = "opaqueToken1234567890abcdef";
  assert.equal(ig.parsePastedKeys("zai_api_key=" + opaque)[0]?.providerId, "zai");
  assert.equal(ig.parsePastedKeys("MISTRAL_API_KEY=" + opaque + " # mine")[0]?.providerId, "mistral");
  assert.equal(ig.parsePastedKeys('export ZAI_API_KEY="' + opaque + '" # free tier')[0]?.providerId, "zai");
});

test("keys: one key per provider — catalog preference wins over _1/duplicate pastes", () => {
  const first = "gsk_" + "a".repeat(40);
  const second = "gsk_" + "b".repeat(40);
  const keys = ig.parsePastedKeys("GROQ_API_KEY_1=" + second + "\nGROQ_API_KEY=" + first);
  assert.equal(keys.length, 1);
  assert.equal(keys[0].apiKey, first);
  const bare = ig.parsePastedKeys(first + " " + second);
  assert.equal(bare.length, 1);
  assert.equal(bare[0].apiKey, first);
});

/* ── free paths + error explanations ── */

test("free paths come first and need no paid account", () => {
  assert.ok(ig.FREE_PATHS.length >= 4);
  assert.ok(ig.FREE_PATHS.every((f) => f.getKey && f.note));
  assert.ok(!ig.FREE_PATHS.some((f) => f.providerId === "anthropic"));
  assert.equal(ig.isFreePath("groq"), true);
  assert.equal(ig.isFreePath("anthropic"), false);
});

test("provider errors explain themselves with verdicts", () => {
  assert.equal(ig.explainProviderError("HTTP 401 invalid api key", "Groq").verdict, "Invalid");
  assert.equal(ig.explainProviderError("429 rate limit exceeded", "Groq").kind, "rate-limited");
  assert.equal(ig.explainProviderError("model not found: llama-x", "Groq").kind, "model-not-found");
  assert.equal(ig.explainProviderError("fetch failed", "Ollama").kind, "unreachable");
  for (const raw of ["401", "429", "404 model", "fetch failed", "weird", "", null]) {
    const info = ig.explainProviderError(raw, "Groq");
    assert.ok(info.title.length > 0 && info.action.length > 0);
    assert.ok(["Verified", "Invalid", "Unchecked"].includes(info.verdict));
  }
  assert.equal(ig.verifiedInfo("Groq", 12).verdict, "Verified");
});

/* ── starters ── */

test("starters: 3-4 one-click objectives, all schema-valid with scoreboards", () => {
  assert.ok(ig.STARTER_OBJECTIVES.length >= 3 && ig.STARTER_OBJECTIVES.length <= 4);
  for (const s of ig.STARTER_OBJECTIVES) {
    assert.equal(ig.starterIsValid(s), true, s.id);
    const sb = normalizeScoreboard(s.scoreboard);
    assert.ok(sb && sb.metrics.length >= 1, s.id);
    assert.ok(s.prompt.includes(".winkit/autonomous/scoreboard.json"), s.id);
    assert.ok(s.expectedOutcome.trim().length > 0, s.id);
    // No follow-up-question starters: the first win cannot wait on a reply.
    assert.ok(!/ask me/i.test(s.prompt), s.id);
  }
  assert.ok(ig.STARTER_OBJECTIVES.some((s) => s.mode === "autonomous"));
  assert.ok(ig.STARTER_OBJECTIVES.some((s) => s.mode === "run"));
  assert.equal(new Set(ig.STARTER_OBJECTIVES.map((s) => s.id)).size, ig.STARTER_OBJECTIVES.length);
});

/* ── empty states ── */

test("empty states: every surface has one calm next action", () => {
  for (const surface of ["profiles", "memories", "runs", "connectors", "workspace"]) {
    const copy = ig.emptyStateFor(surface);
    assert.ok(copy.title && copy.hint && copy.action, surface);
  }
  assert.match(ig.emptyStateFor("profiles").hint, /free/i);
});
