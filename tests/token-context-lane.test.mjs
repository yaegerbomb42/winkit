// Overnight lane B (token-context): real multi-context plugs, stale
// tool-result elision/summarization (OpenCode prune / Claude context-
// editing pattern, clean-room), prompt-cache-friendly stable prefix
// (stable layers first, volatile brain/run tail last, deterministic
// tool order), and approval-gated de facto self-mod (agent-initiated
// skill/MCP install or enable can never self-approve).
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { tmp } from "./helpers.mjs";
import {
  createMultiContext,
  plugRunContexts,
  elideStaleToolResults,
  stablePrefixRequest,
  sliceRequestToolResults,
} from "../daemon/runs/wiring.mjs";
import { ExtensionStore } from "../daemon/platform/extensions.mjs";

const daemon = await import("../public/winkit.mjs");
const est = (s) => Math.ceil(Buffer.byteLength(String(s ?? ""), "utf8") / 4);
const reqTokens = (req) => est(req.system || "")
  + (req.tools || []).reduce((n, t) => n + est(JSON.stringify(t)), 0)
  + (req.messages || []).flatMap((m) => m.content || [])
    .reduce((n, b) => n + est(b.text || JSON.stringify(b.input || "")), 0);

/** Fixture trajectory: 16 bulky old tool results + a recent tail.
 *  Lines are varied prose (no common prefix/repeats) so per-result
 *  factoring steps cannot shrink them first — stale elision is what
 *  is being measured. */
function fixtureReq() {
  const words = "amber birch cedar delta ember fjord granite harbor island juniper kettle lagoon marble nectar onyx prairie quartz river saddle timber umbra velvet willow xenon yellow zephyr".split(" ");
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const messages = [{ role: "user", content: [{ type: "text",
    text: "Fix the gateway checkpoint token budget bug." }] }];
  for (let i = 0; i < 16; i++) {
    messages.push({ role: "assistant", content: [{ type: "tool_use",
      id: "t" + i, name: "bash", input: { command: "grep -rn checkpoint src/" + i } }] });
    const lines = Array.from({ length: 90 }, () =>
      Array.from({ length: 18 }, () => words[Math.floor(rnd() * words.length)]).join(" "));
    lines.push(`ERROR checkpoint-${i} failed exit code 1`);
    messages.push({ role: "user", content: [{ type: "tool_result",
      toolUseId: "t" + i, text: lines.join("\n") }] });
  }
  messages.push({ role: "assistant", content: [{ type: "tool_use",
    id: "t-recent", name: "bash", input: { command: "npm test" } }] });
  messages.push({ role: "user", content: [{ type: "tool_result",
    toolUseId: "t-recent", text: "RECENT-RESULT all 42 tests passed" }] });
  return {
    model: "fixture",
    system: "SYSTEM POLICY\n\n<winkit_brain_context>\nvolatile per-turn brain\n</winkit_brain_context>\n\nRUNTIME POLICY stable\n\n<winkit_run:run-123>",
    tools: [
      { name: "zeta", description: "z", inputSchema: { type: "object",
        properties: { b: { type: "string" }, a: { type: "number" } }, required: ["b"] } },
      { name: "alpha", description: "a", inputSchema: { properties: {}, type: "object" } },
    ],
    messages,
  };
}

test("plugs: plugRunContexts really plugs task/repo/docs/chat/tools/memory", () => {
  const mgr = createMultiContext({});
  const view = plugRunContexts(mgr, {
    task: "Fix the gateway checkpoint token budget bug.",
    repo: [{ kind: "constraint", key: "rule", text: "NEVER drop the gateway rule." },
      { kind: "fact", key: "gw", text: "gateway checkpoint handler lives in wiring.mjs token budget" }],
    docs: ["gateway checkpoint token budget documentation summary"],
    chat: ["user asked about gateway checkpoint earlier"],
    tools: ["bash grep read edit test tools available"],
    memory: [{ kind: "fact", key: "pref", text: "gateway checkpoint preference: small turns" }],
  });
  assert.deepEqual(view.plugs.map((p) => p.id).sort(),
    ["chat", "docs", "memory", "repo", "task", "tools"]);
  assert.ok(view.plugs.every((p) => p.pages >= 1), "every plug ingested pages");
  const turn = mgr.assembleTurn("gateway checkpoint token budget");
  assert.match(turn.text, /NEVER drop the gateway rule/, "protected recall kept");
  assert.ok(turn.tokens <= turn.capTokens, "turn under hard cap");
  // Idempotent re-plug (next run, same workspace manager): no throw, dedupe.
  const again = plugRunContexts(mgr, { task: "Fix the gateway checkpoint token budget bug." });
  assert.equal(again.plugs.length, 6);
});

test("stale tool results: batch elision to deterministic summary stubs", () => {
  const req = fixtureReq();
  const before = reqTokens(req);
  const out = elideStaleToolResults(req, {});
  assert.ok(out.staleElided >= 8, `elided ${out.staleElided} stale results`);
  assert.ok(out.savedTokens > 8_000, `saved ${out.savedTokens}`);
  const texts = out.req.messages.flatMap((m) => m.content)
    .filter((b) => b.type === "tool_result").map((b) => b.text);
  assert.ok(texts.some((t) => t.includes("RECENT-RESULT")),
    "recent tail retained verbatim");
  const stub = texts.find((t) => t.includes("stale tool result elided"));
  assert.ok(stub, "summary stub present");
  assert.match(stub, /sha256:[0-9a-f]{12}/, "stub carries content hash");
  assert.match(stub, /ERROR checkpoint-\d+ failed exit code 1/,
    "protected error line survives in stub");
  assert.ok(est(stub) < 220, `stub is small (${est(stub)} tok)`);
  // Caller request unmutated; second pass is a byte-stable no-op.
  assert.ok(req.messages[2].content[0].text.length > 4_000, "input unmutated");
  const again = elideStaleToolResults(out.req, {});
  assert.equal(again.staleElided, 0, "idempotent");
  assert.equal(JSON.stringify(again.req), JSON.stringify(out.req));
  console.log(`MEASURE stale-elision fixture: ${before} -> ${reqTokens(out.req)} tok est, `
    + `saved ${out.savedTokens} (${Math.round(1000 * out.savedTokens / before) / 10}%), `
    + `elided ${out.staleElided}`);
});

test("stale elision is batch-gated: small stale bulk rides verbatim (cache)", () => {
  const req = fixtureReq();
  req.messages = req.messages.slice(0, 5); // only 2 bulky results
  const out = elideStaleToolResults(req, {});
  assert.equal(out.staleElided, 0, "under batch floor: no prefix churn");
  assert.equal(out.req, req, "identity when nothing elides");
});

test("stable prefix: tool order + schema keys + volatile system tail", () => {
  const a = stablePrefixRequest(fixtureReq());
  assert.deepEqual(a.req.tools.map((t) => t.name), ["alpha", "zeta"],
    "tools sorted by name");
  const zeta = JSON.stringify(a.req.tools[1].inputSchema);
  assert.ok(zeta.indexOf('"a"') < zeta.indexOf('"b"'), "schema keys canonical");
  assert.ok(a.req.system.indexOf("RUNTIME POLICY") < a.req.system.indexOf("<winkit_brain_context>"),
    "stable policy before volatile brain");
  assert.ok(a.req.system.trimEnd().endsWith("<winkit_run:run-123>"),
    "run tag stays at the very tail");
  assert.ok(a.prefixTokens > 0 && /^[0-9a-f]{64}$/.test(a.prefixHash));
  // Same stable layers, different volatile tail + tool order => same prefix.
  const variant = fixtureReq();
  variant.tools.reverse();
  variant.system = variant.system
    .replace("volatile per-turn brain", "completely different brain")
    .replace("run-123", "run-999");
  const b = stablePrefixRequest(variant);
  assert.equal(b.prefixHash, a.prefixHash, "prefix hash ignores volatile tail");
  // Already-stable request is returned by identity (no churn).
  const c = stablePrefixRequest(a.req);
  assert.equal(c.req, a.req);
  assert.equal(c.toolsReordered, 0);
});

test("slice integration: gateway path elides stale + stabilizes prefix", () => {
  const req = fixtureReq();
  const before = reqTokens(req);
  const out = sliceRequestToolResults(req, { query: "gateway checkpoint" });
  assert.ok(out.staleElided >= 8, `staleElided=${out.staleElided}`);
  assert.ok(out.prefixStable >= 1, "prefix stabilization counted");
  assert.ok(out.savedTokens > 8_000);
  assert.deepEqual(out.req.tools.map((t) => t.name), ["alpha", "zeta"]);
  const again = sliceRequestToolResults(out.req, { query: "other" });
  assert.equal(again.staleElided, 0, "second turn: stubs stable, no re-elision");
  console.log(`MEASURE slice fixture trajectory: ${before} -> ${reqTokens(out.req)} tok est, `
    + `savedTokens=${out.savedTokens} staleElided=${out.staleElided}`);
});

test("system prompt assembly: runtime policy before volatile brain", () => {
  const parts = daemon.assembleSystemPromptParts({
    brainContext: { text: "volatile brain body", budget: 100, used: 10, memories: 0, dedupedFiles: [] },
    plan: { runtimePolicy: "RUNTIME POLICY MARKER" },
  });
  assert.ok(parts.systemPrompt.indexOf("RUNTIME POLICY MARKER")
    < parts.systemPrompt.indexOf("<winkit_brain_context>"),
    "stable policy precedes per-turn brain (cache prefix)");
  assert.match(parts.systemPrompt, /volatile brain body/);
});

test("self-mod gate: agent cannot self-approve skill/MCP install or enable", async () => {
  const installed = [];
  const store = new ExtensionStore({
    dir: tmp("winkit-selfmod-"),
    installSkillFile: async ({ listing }) => { installed.push(listing.id); return { ok: true }; },
    uninstallSkillFile: async () => ({ ok: true }),
  });
  // Agent + blanket self-approval in one call: refused, nothing written.
  await assert.rejects(
    store.act("alice", "code-review", "install",
      { installedBy: "agent", approveScopes: true }),
    (e) => e.code === "approval_required" && e.scopes.includes("self-mod:install"));
  assert.deepEqual(installed, [], "skill file not written for agent");
  await assert.rejects(
    store.act("alice", "mcp-context7", "install",
      { installedBy: "agent", approveScopes: ["self-mod:install"] }),
    (e) => e.code === "approval_required" && e.scopes.includes("self-mod:install"));
  // Human approval of the exact scope installs.
  const ok = await store.act("alice", "code-review", "install",
    { installedBy: "user", approveScopes: true });
  assert.equal(ok.outcome, "installed");
  assert.deepEqual(installed, ["code-review"]);
  const mcp = await store.act("alice", "mcp-context7", "install",
    { installedBy: "user", approveScopes: true });
  assert.equal(mcp.outcome, "planned", "MCP without installer stays planned");
  // Agent re-enable after human disable is also self-mod: refused.
  await store.act("alice", "code-review", "disable", { installedBy: "user" });
  await assert.rejects(
    store.act("alice", "code-review", "enable",
      { installedBy: "agent", approveScopes: true }),
    (e) => e.code === "approval_required");
  const on = await store.act("alice", "code-review", "enable",
    { installedBy: "user", approveScopes: true });
  assert.equal(on.outcome, "enabled");
});
