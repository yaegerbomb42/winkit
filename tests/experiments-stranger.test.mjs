/* Sticky assignment, immutable registry, 2-arm gate, funnel, landing guards. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseYaml } from "../experiments/yaml.mjs";
import { assignVariant, stickyAssign } from "../experiments/sticky.mjs";
import { validateTwoArmSpec, validateRegisteredExperiment } from "../experiments/two-arm.mjs";
import {
  loadRegistry,
  parseRegistry,
  mutateRegistry,
  LANDING_ABC_VARIANTS,
} from "../experiments/registry.mjs";
import { aggregateFunnel, FUNNEL_STAGES } from "../experiments/funnel.mjs";
import { consentGranted, recordReview, setConsent, redactSecrets } from "../experiments/feedback.mjs";
import { FIRST_TASK_TEMPLATES, isRunnablePrompt } from "../experiments/templates.mjs";
import { EXPERIMENT_REGISTRY, assignVariant as daemonAssign } from "../apps/winkit/shared/experiments.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "landing/index.html"), "utf8");

function memStore(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
  };
}

test("yaml parser reads nested registry maps and lists", () => {
  const doc = parseYaml("version: 1\nimmutable: true\nitems:\n  - id: a\n    n: 2\n");
  assert.equal(doc.version, 1);
  assert.equal(doc.immutable, true);
  assert.equal(doc.items[0].id, "a");
  assert.equal(doc.items[0].n, 2);
});

test("registry is immutable and landing-abc is frozen unmutated", () => {
  const { registry, fingerprint } = loadRegistry();
  assert.equal(registry.immutable, true);
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  const landing = registry.experiments.find((e) => e.id === "landing-abc");
  assert.equal(landing.frozen, true);
  assert.deepEqual(landing.variants.map((v) => v.id), LANDING_ABC_VARIANTS);
  const live = EXPERIMENT_REGISTRY.find((e) => e.id === "landing-abc");
  assert.deepEqual(live.variants.map((v) => v.id), LANDING_ABC_VARIANTS);
  assert.equal(live.hypothesis, landing.hypothesis);
  assert.throws(() => mutateRegistry(), /registry-immutable/);
  assert.throws(() => {
    landing.variants.push({ id: "x" });
  });
  const mutated = readFileSync(join(root, "experiments/registry.yaml"), "utf8")
    .replace("id: deadline", "id: deadline-changed");
  assert.throws(() => parseRegistry(mutated), /landing-abc-mutated/);
});

test("new landing experiments must pass the 2-arm validator", () => {
  const { registry } = loadRegistry();
  const next = registry.experiments.find((e) => e.id === "stranger-connect");
  assert.equal(validateRegisteredExperiment(next).valid, true);
  assert.equal(next.variants.length, 2);
  assert.ok(validateTwoArmSpec({ ...next, variants: [1, 2, 3] }).errors.includes("exactly-2-arms-required"));
  assert.ok(validateTwoArmSpec({ ...next, method: "bandit" }).errors.includes("bandit-not-for-landing"));
  const frozen = registry.experiments.find((e) => e.id === "landing-abc");
  assert.equal(validateRegisteredExperiment(frozen).grandfathered, true);
});

test("sticky assignment is deterministic and matches daemon landing-abc", () => {
  const live = EXPERIMENT_REGISTRY[0];
  assert.equal(live.id, "landing-abc");
  for (const anon of ["anon-aaaaaaaa", "anon-bbbbbbbb", "visitor-01"]) {
    assert.equal(assignVariant(live, anon), daemonAssign(live, anon));
    const first = assignVariant(live, anon);
    for (let i = 0; i < 5; i++) assert.equal(assignVariant(live, anon), first);
  }
  const { registry } = loadRegistry();
  const exp = registry.experiments.find((e) => e.id === "stranger-connect");
  const store = memStore();
  const a = stickyAssign(exp, "anon-aaaaaaaa", store);
  const b = stickyAssign(exp, "anon-rotated1", store);
  assert.equal(a, b, "stored variant survives anon rotation");
  const seen = new Set(Array.from({ length: 200 }, (_, i) => assignVariant(exp, "anon-" + i + "xxxx")));
  assert.equal(seen.size, 2);
});

test("funnel counts unique anons for visit/connect/first/second", () => {
  const empty = aggregateFunnel([]);
  assert.equal(empty.empty, true);
  assert.deepEqual(empty.funnel.map((r) => r.users), [0, 0, 0, 0]);
  assert.equal(empty.funnel[0].conversionFromVisit, null);
  const events = [
    { type: "visit", anonId: "anon-aaaaaaa1", experiment: "stranger-connect", variant: "free-provider" },
    { type: "visit", anonId: "anon-aaaaaaa1" },
    { type: "connect", anonId: "anon-aaaaaaa1", experiment: "stranger-connect", variant: "free-provider" },
    { type: "first_run", anonId: "anon-aaaaaaa1", experiment: "stranger-connect", variant: "local-ollama" },
    { type: "second_task", anonId: "anon-aaaaaaa1" },
    { type: "visit", anonId: "anon-bbbbbbb2", experiment: "stranger-connect", variant: "local-ollama" },
    { type: "connect", anonId: "bad" },
    { type: "paid", anonId: "anon-bbbbbbb2" },
  ];
  const s = aggregateFunnel(events);
  assert.deepEqual(s.funnel.map((r) => [r.stage, r.users]), [
    ["visit", 2],
    ["connect", 1],
    ["first_run", 1],
    ["second_task", 1],
  ]);
  assert.equal(s.funnel[1].conversionFromVisit, 0.5);
  // Sticky attribution: first tagged variant wins, later tags ignored.
  assert.equal(s.experiments["stranger-connect"]["free-provider"].first_run, 1);
  assert.equal(s.experiments["stranger-connect"]["local-ollama"]?.first_run || 0, 0);
  assert.deepEqual(FUNNEL_STAGES, ["visit", "connect", "first_run", "second_task"]);
});

test("feedback is opt-in and redacts key-shaped strings", () => {
  const store = memStore();
  assert.equal(consentGranted(store), false);
  assert.equal(recordReview(store, { rating: 5, text: "great" }).error, "consent-required");
  setConsent(store, true);
  const bad = recordReview(store, { rating: 9 });
  assert.equal(bad.ok, false);
  const ok = recordReview(store, { rating: 4, category: "speed", text: "key sk-abcdefghijk and ok" });
  assert.equal(ok.ok, true);
  const saved = JSON.parse(store.getItem("winkit.feedback.reviews.v1"));
  assert.equal(saved[0].text.includes("sk-"), false);
  assert.equal(redactSecrets("AIzaSyABCDEFGH"), "[redacted]");
});

test("landing is task-first, no signup wall, runnable templates, couple-click connect", () => {
  assert.match(html, /id="task"/);
  assert.match(html, /No account/);
  assert.doesNotMatch(html, /id="signup"|Create account|Sign up to start/i);
  assert.match(html, /id="first-task-row"/);
  assert.match(html, /id="connect-free"/);
  assert.match(html, /id="connect-local"/);
  assert.match(html, /id="feedback-optin"/);
  for (const t of FIRST_TASK_TEMPLATES) {
    assert.equal(isRunnablePrompt(t.prompt), true, t.id);
    assert.ok(html.includes(t.prompt), "landing ships runnable prompt " + t.id);
  }
  assert.ok(html.includes("stranger-connect"), "landing assigns the 2-arm stranger experiment");
  assert.ok(!html.includes("deadline-changed"));
  // landing-abc copy/assignment stays off this patch: static landing does not rewrite it.
  assert.equal(html.includes('LANDING_EXPERIMENT_ID = "landing-abc"'), false);
});
