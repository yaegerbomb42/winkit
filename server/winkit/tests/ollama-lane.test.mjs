import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const cat = await import("../shared/ollama-catalog.mjs");
const harness = await import("../shared/ollama-tool-harness.mjs");
const mr = await import("../src/lib/modelRouter.ts");
const ollama = await import("../src/lib/connectors/ollama.ts");

/* ── catalog ── */

test("catalog: data-driven, sane, unique, tool support explicit", () => {
  const ids = cat.OLLAMA_CATALOG.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, "unique ids");
  for (const e of cat.OLLAMA_CATALOG) {
    assert.ok(e.paramsB > 0 && e.sizeGB > 0 && e.minRamGB >= e.sizeGB, e.id + " ram covers weights");
    assert.ok(e.minVramGB >= e.sizeGB, e.id + " vram covers weights");
    assert.ok(e.contextWindow >= 32768, e.id + " context");
    assert.ok(["native", "partial", "none"].includes(e.toolCalling), e.id);
  }
  // sorted smallest-first so ladders/recommendations are deterministic
  const params = cat.OLLAMA_CATALOG.map((e) => e.paramsB);
  assert.deepEqual(params, [...params].sort((a, b) => a - b));
  assert.equal(cat.catalogEntry("qwen3:8b").paramsB, 8.2);
  assert.equal(cat.catalogEntry("ollama/qwen3:8b").id, "qwen3:8b");
  assert.equal(cat.catalogEntry("not-a-model:99b"), null, "unknown is null, never a guess");
  assert.equal(cat.sizeClass(cat.catalogEntry("llama3.1:8b")), "8B-class");
  assert.equal(ollama.recommendOllamaModel, cat.recommendOllamaModel, "connector re-exports shared contract");
});

/* ── recommendation ── */

test("recommend: spec examples 16GB→8B-class, 32GB→32B-class", () => {
  const r16 = cat.recommendOllamaModel({ ramGB: 16 });
  assert.equal(cat.sizeClass(r16.primary), "8B-class", r16.copy);
  assert.equal(r16.primary.toolCalling, "native");
  const r32 = cat.recommendOllamaModel({ ramGB: 32 });
  assert.equal(cat.sizeClass(r32.primary), "32B-class", r32.copy);
  const r64 = cat.recommendOllamaModel({ ramGB: 64 });
  assert.equal(r64.primary.id, "llama3.3:70b");
  const r8 = cat.recommendOllamaModel({ ramGB: 8 });
  assert.ok(r8.primary.paramsB <= 4.3, "8GB machine gets a small model, got " + r8.primary.id);
  assert.ok(r8.warnings.some((w) => /small model/.test(w)), "honest small-model warning");
});

test("recommend: GPU fit, unified memory, partial offload honesty", () => {
  // 32GB RAM + 12GB VRAM: 14B fully offloads and beats partial 32B on speed,
  // and the trade-off is named.
  const gpu = cat.recommendOllamaModel({ ramGB: 32, vramGB: 12 });
  assert.equal(gpu.fit, "gpu");
  assert.ok(gpu.primary.paramsB <= 15, gpu.primary.id);
  assert.ok(gpu.warnings.some((w) => /partially fits your GPU/.test(w)), gpu.warnings.join(";"));
  // Unified memory: RAM is VRAM.
  const mac = cat.recommendOllamaModel({ ramGB: 32, unifiedMemory: true });
  assert.equal(cat.sizeClass(mac.primary), "32B-class");
  assert.equal(mac.fit, "gpu");
  // Tiny GPU must not drag a 64GB machine down to a 3B model.
  const big = cat.recommendOllamaModel({ ramGB: 64, vramGB: 4 });
  assert.ok(big.primary.paramsB >= 32, big.primary.id);
  // Nothing fits: honest null, cloud lane named.
  const tiny = cat.recommendOllamaModel({ ramGB: 4 });
  assert.equal(tiny.primary, null);
  assert.match(tiny.copy, /too small/);
  // Reserve is honoured: with no reserve a 16GB machine can take 12B.
  const noReserve = cat.recommendOllamaModel({ ramGB: 16 }, { reserveGB: 0 });
  assert.ok(noReserve.primary.paramsB > cat.recommendOllamaModel({ ramGB: 16 }).primary.paramsB);
  // Not-installed download size is surfaced.
  const dl = cat.recommendOllamaModel({ ramGB: 16 }, { installed: ["llama3.2:3b"] });
  assert.ok(dl.warnings.some((w) => /not installed yet/.test(w)));
});

test("fitLevel: gpu/ram/partial/too-big", () => {
  const e = cat.catalogEntry("qwen3:14b");
  assert.equal(cat.fitLevel(e, { ramGB: 32, vramGB: 16 }), "gpu");
  assert.equal(cat.fitLevel(e, { ramGB: 32 }), "ram");
  assert.equal(cat.fitLevel(e, { ramGB: 32, vramGB: 8 }), "partial");
  assert.equal(cat.fitLevel(e, { ramGB: 16, vramGB: 8 }), "too-big");
});

/* ── fallback ladder ── */

test("fallback: steps down, skips tried, honest messages, gives up at bottom", () => {
  const ladder = cat.fallbackLadder("qwen3:32b");
  assert.ok(ladder.length > 5 && ladder.every((e) => e.paramsB < 32.8));
  assert.ok(ladder[0].paramsB >= ladder[ladder.length - 1].paramsB);

  const plan = cat.planOllamaFallback({ current: "qwen3:32b", reason: "oom", hardware: { ramGB: 32 } });
  assert.equal(plan.action, "retry-model");
  assert.ok(cat.catalogEntry(plan.model).paramsB < 32.8);
  assert.match(plan.message, /ran out of memory/);
  assert.match(plan.message, /smaller/);

  // Tried models are never retried; ladder terminates.
  let current = "llama3.3:70b";
  const tried = [];
  for (let i = 0; i < 30; i++) {
    const p = cat.planOllamaFallback({ current, reason: "oom", tried, hardware: { ramGB: 64 } });
    if (p.action === "give-up") { assert.match(p.message, /no smaller/); break; }
    assert.ok(!tried.includes(p.model) && p.model !== current, "no loops");
    tried.push(current);
    current = p.model;
    assert.ok(i < 29, "ladder must terminate");
  }

  // Unreachable Ollama: switching models is not the fix, say so.
  const down = cat.planOllamaFallback({ current: "qwen3:8b", reason: "unreachable" });
  assert.equal(down.action, "give-up");
  assert.match(down.message, /Start Ollama/);

  // Installed models are preferred over a mid-failure download.
  const inst = cat.planOllamaFallback({ current: "qwen3:32b", reason: "oom", installed: ["llama3.1:8b", "qwen3:32b"] });
  assert.equal(inst.model, "llama3.1:8b");
  assert.equal(inst.needsDownload, false);
});

test("classifyOllamaFailure: oom / not-found / timeout / unreachable", () => {
  assert.equal(cat.classifyOllamaFailure(new Error("model requires more system memory (24.0 GiB) than is available")), "oom");
  assert.equal(cat.classifyOllamaFailure(Object.assign(new Error("model 'x' not found, try pulling it first"), { status: 404 })), "not-found");
  assert.equal(cat.classifyOllamaFailure(new Error("The operation timed out")), "timeout");
  assert.equal(cat.classifyOllamaFailure(new Error("fetch failed: connect ECONNREFUSED 127.0.0.1:11434")), "unreachable");
  assert.equal(cat.classifyOllamaFailure(new Error("something else")), "unknown");
});

/* ── measured capability → routing tier ── */

test("routing tier: pro is earned by measurement, never by size alone", () => {
  assert.equal(cat.routingTierForOllamaModel("llama3.3:70b"), "standard", "unmeasured 70B is not pro");
  assert.equal(cat.routingTierForOllamaModel("llama3.3:70b", { score: 0.93, tasks: 14 }), "pro");
  assert.equal(cat.routingTierForOllamaModel("qwen3:8b", { score: 0.95, tasks: 14 }), "grunt", "small model caps below pro/standard");
  assert.equal(cat.routingTierForOllamaModel("qwen3:32b", { score: 0.4, tasks: 14 }), "compactor", "measured fumbles demote");
  assert.equal(cat.routingTierForOllamaModel("qwen3:32b", { score: 0.95, tasks: 3 }), "standard", "too few tasks to move tier");
  assert.equal(cat.routingTierForOllamaModel("gemma3:4b", { score: 0.95, tasks: 14 }), null, "no tool calling, no agent tier");
  assert.equal(cat.routingTierForOllamaModel("unknown:7b"), null);
  // Simulated scores are refused.
  assert.equal(cat.routingTierForOllamaModel("llama3.3:70b", { score: 1, tasks: 14, simulated: true }), "standard");
  assert.equal(cat.ollamaCapabilityScore("llama3.3:70b", { score: 1, tasks: 14, simulated: true }), 85);
  assert.ok(cat.ollamaCapabilityScore("llama3.3:70b", { score: 0.95, tasks: 14 }) >= 90, "measured excellence reaches pro floor");
  assert.equal(cat.ollamaCapabilityScore("claude-opus-4-1"), null, "non-catalog models untouched");
});

test("catalog inputs: out-of-contract numerics never earn pro, demote, or oversize the pick", () => {
  // A percent-shaped score (85, not 0.85) is out of the documented 0..1
  // contract: it must read as unmeasured, not as measured excellence.
  assert.equal(cat.routingTierForOllamaModel("llama3.3:70b", { score: 85, tasks: 14 }), "standard");
  assert.equal(cat.ollamaCapabilityScore("llama3.3:70b", { score: 85, tasks: 14 }), 85);
  assert.equal(cat.routingTierForOllamaModel("llama3.3:70b", { score: 0.95, tasks: Infinity }), "standard");
  // A negative score is corrupt data, not a measured fumble: no demotion.
  assert.equal(cat.routingTierForOllamaModel("qwen3:32b", { score: -1, tasks: 14 }), "standard");
  // Negative reserve must not make a 120B model "fit" a 4GB machine, and a
  // NaN reserve falls back to the default instead of recommending nothing.
  assert.equal(cat.recommendOllamaModel({ ramGB: 4 }, { reserveGB: -100 }).primary, null);
  assert.equal(cat.sizeClass(cat.recommendOllamaModel({ ramGB: 16 }, { reserveGB: NaN }).primary), "8B-class");
  // Non-finite hardware is unknown hardware, never an infinite machine.
  const inf = cat.recommendOllamaModel({ ramGB: Infinity, vramGB: Infinity });
  assert.equal(inf.primary, null);
  assert.doesNotMatch(inf.copy + inf.warnings.join(" "), /Infinity/);
  // Prototype-named failure reasons read as unknown, never native code.
  const plan = cat.planOllamaFallback({ current: "qwen3:8b", reason: "constructor" });
  assert.doesNotMatch(plan.message, /native code|function Object/);
});

test("routing integration: ollamaTierAssignments + capabilityScore + selectTierModel", () => {
  const models = ["qwen3:32b", "qwen3:8b", "qwen3:4b"];
  const unmeasured = mr.ollamaTierAssignments("local", models);
  assert.equal(unmeasured.assignments.architect.model, "qwen3:32b");
  assert.equal(unmeasured.tiers["qwen3:32b"], "standard");
  assert.ok(unmeasured.reasons.some((r) => /pro requires a measured/.test(r)), unmeasured.reasons.join(";"));
  assert.equal(unmeasured.assignments.compactor.model, "qwen3:4b");

  const measured = mr.ollamaTierAssignments("local", models, { "qwen3:32b": { score: 0.93, tasks: 14 } });
  assert.equal(measured.tiers["qwen3:32b"], "pro");
  assert.ok(measured.reasons.some((r) => /earned architect\/pro/.test(r)));

  // capabilityScore: catalog ids use the size proxy, cloud ids unchanged.
  assert.equal(mr.capabilityScore({ profileId: "l", model: "qwen3:32b" }), 78);
  assert.equal(mr.capabilityScore({ profileId: "l", model: "qwen3:8b" }), 55);
  assert.ok(mr.capabilityScore({ profileId: "a", model: "claude-opus-4-1" }) >= 90);

  // selectTierModel over a local-only profile: measured 32B is pro-adequate,
  // unmeasured still picks it as best available with honest reason.
  const settings = { profiles: { local: { id: "local", label: "Ollama", providerId: "ollama", protocol: "openai-chat", authScheme: "none", baseUrl: "http://localhost:11434/v1", model: "qwen3:32b", models, credentialMeta: { hasSecret: false, fingerprint: null } } }, routing: { strategy: "priority", priority: [], fallback: [] } };
  const proMeasured = mr.selectTierModel(settings, "pro", { measuredByModel: { "qwen3:32b": { score: 0.93, tasks: 14 } } });
  assert.equal(proMeasured.ref.model, "qwen3:32b");
  assert.ok(!proMeasured.reasons.some((r) => /no adequate/.test(r)), proMeasured.reasons.join(";"));
  const proUnmeasured = mr.selectTierModel(settings, "pro");
  assert.equal(proUnmeasured.ref.model, "qwen3:32b");
  assert.ok(proUnmeasured.reasons.some((r) => /no adequate/.test(r)), "honest: unmeasured local is not claimed pro-adequate");
  const grunt = mr.selectTierModel(settings, "grunt");
  assert.ok(["qwen3:8b", "qwen3:4b", "qwen3:32b"].includes(grunt.ref.model));
});

/* ── harness (simulated endpoint — mock scores, not real models) ── */

test("harness scoring: pass/fail kinds are exact", () => {
  const exp = { tool: "read_file", args: { path: { equals: "a.txt" } } };
  assert.equal(harness.scoreToolCall({ tool_calls: [{ function: { name: "read_file", arguments: { path: "a.txt" } } }] }, exp).pass, true);
  assert.equal(harness.scoreToolCall({ tool_calls: [{ function: { name: "read_file", arguments: "{\"path\":\"a.txt\"}" } }] }, exp).pass, true, "string args parsed");
  assert.equal(harness.scoreToolCall({ content: "I will read it" }, exp).failure, "no-tool-call");
  assert.equal(harness.scoreToolCall({ tool_calls: [{ function: { name: "write_file", arguments: {} } }] }, exp).failure, "wrong-tool");
  assert.equal(harness.scoreToolCall({ tool_calls: [{ function: { name: "read_file", arguments: { path: "b.txt" } } }] }, exp).failure, "bad-args");
  assert.equal(harness.scoreToolCall({ tool_calls: [{ function: { name: "read_file", arguments: "{nope" } }] }, exp).failure, "malformed-args");
  assert.equal(harness.scoreToolCall({ content: "404 = not found" }, { tool: null }).pass, true);
  assert.equal(harness.scoreToolCall({ tool_calls: [{ function: { name: "search_web", arguments: {} } }] }, { tool: null }).failure, "unneeded-tool-call");
});

test("harness vs SIMULATED endpoint: strong mock passes, weak mock fails characteristically", async () => {
  const strong = await harness.runToolHarness({ model: "simulated-strong", fetchImpl: harness.createSimulatedOllamaFetch("strong"), simulated: true });
  assert.equal(strong.simulated, true);
  assert.equal(strong.total, harness.TOOL_FIXTURE_TASKS.length);
  assert.equal(strong.passed, strong.total, JSON.stringify(strong.results.filter((r) => !r.pass)));
  assert.equal(strong.score, 1);

  const weak = await harness.runToolHarness({ model: "simulated-weak", fetchImpl: harness.createSimulatedOllamaFetch("weak"), simulated: true });
  assert.ok(weak.score < strong.score && weak.score > 0, "weak mock partial score " + weak.score);
  const failures = Object.fromEntries(weak.results.filter((r) => !r.pass).map((r) => [r.id, r.failure]));
  assert.equal(failures["write-exact"], "no-tool-call");
  assert.equal(failures["search-code"], "wrong-tool");
  assert.equal(failures["typed-setting"], "bad-args", "stringly-typed number caught");
  assert.equal(failures["no-tool-answer"], "unneeded-tool-call");
  assert.equal(failures["two-turn-edit"], "no-tool-call");
  assert.ok(weak.byCategory.read.total >= 3);

  // Report banners simulation; measured shape stays labelled and unusable for routing.
  const report = harness.formatHarnessReport([strong, weak]);
  assert.match(report, /SIMULATED RESULTS/);
  assert.match(report, /simulated \(mock\)/);
  const measured = harness.measuredFromHarness(strong);
  assert.equal(measured.simulated, true);
  assert.equal(cat.routingTierForOllamaModel("llama3.3:70b", measured), "standard", "mock score cannot earn pro");
});

test("harness vs failing endpoint: errors score as failures, never throw", async () => {
  const down = await harness.runToolHarness({
    model: "qwen3:8b",
    fetchImpl: async () => { throw new Error("fetch failed: connect ECONNREFUSED"); },
    tasks: harness.TOOL_FIXTURE_TASKS.slice(0, 2),
  });
  assert.equal(down.score, 0);
  assert.ok(down.results.every((r) => r.failure === "endpoint-error"));
  assert.equal(down.simulated, false);
});
