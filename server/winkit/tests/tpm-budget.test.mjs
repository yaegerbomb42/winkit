import test from "node:test";
import assert from "node:assert/strict";
import { daemon } from "./helpers.mjs";

const { planTpmBudget, slimHarnessForBudget, candidateTokenLimits, estimateCanonicalTokens } = daemon;

// Simulated real task: full harness (system + 12 tool schemas + reminders)
// ~22k estimated tokens, the shape that 413'd Groq free 8k TPM on 2026-12-22.
function realTaskReq() {
  const tools = Array.from({ length: 12 }, (_, i) => ({
    name: "Tool" + i,
    description: "Detailed tool guidance. ".repeat(120),
    inputSchema: { type: "object", description: "schema notes ".repeat(80),
      properties: { path: { type: "string", description: "a path ".repeat(40) } } },
  }));
  return {
    model: "openai/gpt-oss-120b",
    system: "You are Winkit, an autonomous agent. " + "Follow the harness rules carefully. ".repeat(900),
    tools,
    messages: [
      { role: "user", content: [{ type: "text", text: "<system-reminder>" + "workspace context ".repeat(400) + "</system-reminder>" }] },
      { role: "user", content: [{ type: "text", text: "Refactor the billing module, run its tests, and report what changed with file paths." }] },
    ],
    stream: false, maxTokens: 4096,
  };
}
const groqFree = { providerId: "groq", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", profileId: "free-groq" };
const bigPool = { providerId: "litellm", baseUrl: "https://litellm.winkit.live/v1", model: "pool", profileId: "pool", tpm: 250_000 };

test("candidate metadata: documented groq-free TPM, explicit TPM, unknown stays unknown", () => {
  assert.equal(candidateTokenLimits(groqFree, groqFree.model).tpm, 8_000);
  assert.equal(candidateTokenLimits(bigPool, "pool").tpm, 250_000);
  const unknown = candidateTokenLimits({ providerId: "mystery", baseUrl: "https://example.com/v1", model: "x" }, "x");
  assert.equal(unknown.tpm, null);
  assert.equal(unknown.tpmSource, "unknown");
});

test("8k TPM real task: routes to higher-TPM candidate with honest reason", () => {
  const req = realTaskReq();
  const est = estimateCanonicalTokens(req);
  assert.ok(est > 8_000, "harness estimate exceeds 8k: " + est);
  const plan = planTpmBudget({ estimatedInputTokens: est, reservedOutputTokens: 1024,
    candidates: [groqFree, bigPool].map((c) => ({ candidate: c, ...candidateTokenLimits(c, c.model) })) });
  assert.equal(plan.action, "route");
  assert.equal(plan.candidates[0].candidate.profileId, "pool");
  assert.match(plan.reason, /8000|8,000/);
  assert.match(plan.reason, /TPM/);
});

test("8k TPM only candidate: harness slims to fit, task and tool names preserved", () => {
  const req = realTaskReq();
  const out = slimHarnessForBudget(req, { inputBudgetTokens: 8_000 - 1024 });
  assert.ok(out.after + 1024 <= 8_000, "fits: " + out.after);
  assert.equal(out.fits, true);
  const texts = out.req.messages.flatMap((m) => m.content.map((b) => b.text || ""));
  assert.ok(texts.some((t) => t.includes("Refactor the billing module")));
  assert.deepEqual(out.req.tools.map((t) => t.name), req.tools.map((t) => t.name));
});

test("no candidate fits even slimmed: UNCERTAIN plan, never dispatch", () => {
  const plan = planTpmBudget({ estimatedInputTokens: 22_000, slimmedInputTokens: 19_000,
    reservedOutputTokens: 1024,
    candidates: [{ candidate: groqFree, ...candidateTokenLimits(groqFree, groqFree.model) }] });
  assert.equal(plan.action, "uncertain");
  assert.match(plan.reason, /UNCERTAIN/);
});

test("unknown TPM candidate is not invented into a rejection", () => {
  const c = { providerId: "mystery", baseUrl: "https://example.com/v1", model: "x", profileId: "m" };
  const plan = planTpmBudget({ estimatedInputTokens: 22_000, reservedOutputTokens: 1024,
    candidates: [{ candidate: c, ...candidateTokenLimits(c, "x") }] });
  assert.equal(plan.action, "dispatch");
});
