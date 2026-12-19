import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ft = await import("../src/lib/firstTask.ts");

const hw = (ramGb, extra = {}) => ({ ...ft.UNKNOWN_HARDWARE, ramGb, cpuCores: 8, source: "helper", ...extra });

/* ── landing shape ── */

test("landing: exactly three example tasks, each a real prompt", () => {
  assert.equal(ft.EXAMPLE_TASKS.length, 3);
  assert.deepEqual(
    ft.EXAMPLE_TASKS.map((e) => e.label),
    ["Organize these files", "Build me a landing page", "Research X and write a brief"],
  );
  for (const e of ft.EXAMPLE_TASKS) assert.ok(e.prompt.length > 60, e.id);
});

test("landing component: one input, two lanes, no cloud-quota/paid/ads copy, no raw logs", () => {
  const src = readFileSync(new URL("../src/components/Onboarding.tsx", import.meta.url), "utf8");
  assert.match(src, /Power it with your machine/);
  assert.match(src, /Bring your own key/);
  assert.match(src, /EXAMPLE_TASKS/);
  assert.match(src, /deriveSetupProgress/); // union: focus-plan progress fn (mirror landingProgress stays in firstTask.ts)
  assert.doesNotMatch(src, /cloud quota|free cloud|paid lane|ads?\b.*sponsor/i);
  assert.doesNotMatch(src, /buildLine/); // raw boot log line is not rendered on the landing
});

/* ── hardware detect contract ── */

test("detect: helper camelCase, snake_case, bytes and daemon shapes all parse", () => {
  const a = ft.parseHardwareDetect({ ramGb: 32, cpuCores: 12, gpu: { name: "RTX 4070", vramGb: 12 }, diskFreeGb: 200, ollama: { online: true, models: ["qwen2.5-coder:7b", { id: "llama3.1:8b" }] } });
  assert.equal(a.ramGb, 32);
  assert.equal(a.vramGb, 12);
  assert.deepEqual(a.ollamaModels, ["qwen2.5-coder:7b", "llama3.1:8b"]);
  assert.equal(a.source, "helper");
  const b = ft.parseHardwareDetect({ ram_gb: 16, cores: 8, vram_gb: 8 });
  assert.equal(b.ramGb, 16);
  assert.equal(b.cpuCores, 8);
  const c = ft.parseHardwareDetect({ cores: 4, memTotal: 16 * 1024 ** 3 }, "daemon");
  assert.equal(c.ramGb, 16);
  assert.equal(c.source, "daemon");
  assert.equal(ft.parseHardwareDetect(null).source, "unknown");
  assert.equal(ft.parseHardwareDetect("junk").ramGb, null);
  assert.equal(ft.manualHardware(24).source, "manual");
});

/* ── VM size picker ── */

test("vm sizes: Small/Medium/Large with honest what-fits copy", () => {
  assert.deepEqual(ft.VM_SIZES.map((s) => s.label), ["Small", "Medium", "Large"]);
  for (const s of ft.VM_SIZES) assert.ok(s.whatFits.length > 30);
  assert.deepEqual(ft.vmSizeSettingsPatch("medium"), { computeAuto: false, cpus: 4, memGb: 8, diskGb: 40 });
});

test("vm fit: constrained by RAM (VM + host reserve + model), cores and disk", () => {
  const opts = Object.fromEntries(ft.vmSizeOptions(hw(16), 6).map((o) => [o.size.id, o]));
  assert.equal(opts.small.fits, true); // 4+4+6=14 <= 16
  assert.equal(opts.medium.fits, false); // 8+4+6=18 > 16
  assert.match(opts.medium.reason, /Doesn't fit/);
  const fewCores = ft.vmSizeFit(ft.vmSizeById("large"), hw(64, { cpuCores: 4 }));
  assert.equal(fewCores.fits, false);
  const lowDisk = ft.vmSizeFit(ft.vmSizeById("large"), hw(64, { diskFreeGb: 50 }));
  assert.equal(lowDisk.fits, false);
  const unknown = ft.vmSizeFit(ft.vmSizeById("large"), ft.UNKNOWN_HARDWARE);
  assert.equal(unknown.fits, true);
  assert.match(unknown.reason, /unverified/);
});

test("vm default preselected: medium everyday, small when tight, large only with room", () => {
  assert.equal(ft.recommendedVmSize(hw(16), 0), "medium");
  assert.equal(ft.recommendedVmSize(hw(16), 6), "small"); // model needs the RAM
  assert.equal(ft.recommendedVmSize(hw(8), 0), "small");
  assert.equal(ft.recommendedVmSize(hw(64, { cpuCores: 16 }), 6), "large");
  assert.equal(ft.recommendedVmSize(ft.UNKNOWN_HARDWARE), "medium");
});

/* ── Ollama catalog ── */

test("catalog: sized by RAM/VRAM, tool expectations honest, native ids only", async () => {
  for (const e of ft.OLLAMA_CATALOG) {
    assert.match(e.id, /^[a-z0-9.-]+:[a-z0-9.]+$/);
    assert.ok(e.footprintGb > e.downloadGb);
    assert.ok(e.minMachineRamGb >= 6);
  }
  // One source of truth: entries derive from shared/ollama-catalog.mjs.
  const shared = await import("../shared/ollama-catalog.mjs");
  assert.deepEqual(ft.OLLAMA_CATALOG.map((e) => e.id), shared.HELPER_OLLAMA_CATALOG.map((e) => e.id)); // union seam: helper subset
  assert.deepEqual(ft.VM_SIZES.map(({ id, cpus, memGb, diskGb }) => ({ id, cpus, memGb, diskGb })),
    shared.VM_PRESETS.map(({ id, cpus, memGb, diskGb }) => ({ id, cpus, memGb, diskGb })));
  const fits16 = Object.fromEntries(ft.catalogForHardware(hw(16), 4).map((f) => [f.entry.id, f]));
  assert.equal(fits16["qwen2.5-coder:7b"].fits, true); // budget 16-4-4=8 >= 6
  assert.equal(fits16["qwen2.5-coder:32b"].fits, false);
  assert.match(fits16["qwen2.5-coder:32b"].reason, /Too big here/);
  // VRAM budget: 12 GB GPU holds the 14B even on a 16 GB machine.
  const gpu = Object.fromEntries(ft.catalogForHardware(hw(16, { vramGb: 12, gpuName: "GPU" }), 8).map((f) => [f.entry.id, f]));
  assert.equal(gpu["qwen2.5-coder:14b"].fits, true);
});

test("recommended model: largest fitting tool model, installed preferred, null when nothing fits", () => {
  assert.equal(ft.recommendedOllamaModel(hw(16), 4, []).entry.id, "qwen2.5-coder:7b");
  assert.equal(ft.recommendedOllamaModel(hw(32, { cpuCores: 12 }), 8, []).entry.id, "qwen2.5-coder:14b");
  assert.equal(ft.recommendedOllamaModel(hw(16), 4, ["llama3.1:8b"]).entry.id, "llama3.1:8b"); // installed beats download
  assert.equal(ft.recommendedOllamaModel(hw(8), 8, []), null); // budget 0 → honest null, BYO lane
});

/* ── reliability harness ── */

const ollamaReply = (name, args) => ({ message: { role: "assistant", content: "", tool_calls: [{ function: { name, arguments: args } }] } });

test("reliability scoring: right tool+args passes, wrong tool/bad args/no-call fail with reasons", () => {
  const byId = Object.fromEntries(ft.TOOL_CALL_FIXTURES.map((f) => [f.id, f]));
  assert.equal(ft.TOOL_CALL_FIXTURES.length, 8);
  assert.equal(ft.scoreFixture(byId["read-path"], ollamaReply("read_file", { path: "src/index.ts" })).pass, true);
  assert.equal(ft.scoreFixture(byId["read-path"], ollamaReply("list_dir", { path: "src" })).pass, false);
  assert.match(ft.scoreFixture(byId["read-path"], { message: { content: "sure!" } }).reason, /no tool call/);
  assert.equal(ft.scoreFixture(byId["numeric-arg"], ollamaReply("wait_seconds", { seconds: "5", interruptible: true })).pass, false); // string ≠ number
  assert.equal(ft.scoreFixture(byId["numeric-arg"], ollamaReply("wait_seconds", { seconds: 5, interruptible: true })).pass, true);
  assert.equal(ft.scoreFixture(byId["no-call"], { message: { content: "A VM is…" } }).pass, true);
  assert.equal(ft.scoreFixture(byId["no-call"], ollamaReply("read_file", { path: "x" })).pass, false);
  // OpenAI-style shape + stringified args also parse.
  const openAi = { choices: [{ message: { tool_calls: [{ function: { name: "run_command", arguments: '{"command":"npm test"}' } }] } }] };
  assert.equal(ft.scoreFixture(byId["run-tests"], openAi).pass, true);
});

test("reliability benchmark: mocked Ollama yields measured rate, failures, median latency", async () => {
  let t = 1000;
  const fetchImpl = async (url, init) => {
    assert.match(String(url), /\/api\/chat$/);
    const body = JSON.parse(init.body);
    t += 100;
    const prompt = body.messages.at(-1).content;
    const reply = prompt.includes("src/index.ts")
      ? ollamaReply("read_file", { path: "src/index.ts" })
      : prompt.includes("notes.txt")
        ? ollamaReply("write_file", { path: "notes.txt", content: "hello winkit" })
        : { message: { content: "no tools for me" } };
    return { ok: true, status: 200, json: async () => reply };
  };
  const r = await ft.runReliabilityBenchmark({ model: "mock:7b", fetchImpl, now: () => t });
  assert.equal(r.cases, 8);
  assert.equal(r.passed, 3); // read-path, write-content, no-call
  assert.equal(r.rate, 3 / 8);
  assert.equal(r.failures.length, 5);
  assert.ok(r.medianLatencyMs > 0);
  assert.match(ft.reliabilityLabel(r), /Shaky · 3\/8 \(38%\) measured/);
  assert.match(ft.reliabilityLabel(null), /not measured yet/);
  const down = await ft.runReliabilityBenchmark({
    model: "mock:7b",
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  assert.equal(down.rate, 0);
  assert.ok(down.failures.every((f) => f.reason === "Ollama unreachable"));
  assert.deepEqual(ft.parseReliabilityStore(JSON.stringify({ "mock:7b": r }))["mock:7b"].passed, 3);
  assert.deepEqual(ft.parseReliabilityStore("junk"), {});
});

/* ── fallback ladder ── */

test("fallback ladder: installed tool models → pull recommendation → BYO-key, always ends usable", () => {
  const ladder = ft.fallbackLadder(hw(16), 4, [
    { id: "llama3.1:8b", tools: true },
    { id: "some-embed:latest", tools: false },
  ]);
  assert.equal(ladder[0].kind, "ollama-installed");
  assert.equal(ladder[0].model, "llama3.1:8b");
  assert.equal(ladder.at(-1).kind, "byo-key");
  const bare = ft.fallbackLadder(hw(16), 4, []);
  assert.equal(bare[0].kind, "ollama-pull");
  assert.equal(bare[0].model, "qwen2.5-coder:7b");
  assert.equal(bare.at(-1).kind, "byo-key");
  const tiny = ft.fallbackLadder(hw(8), 8, []);
  assert.deepEqual(tiny.map((r) => r.kind), ["byo-key"]); // nothing fits → straight to BYO, no dead end
});

/* ── progress + timed flow gate ── */

test("progress: four calm steps, exactly one current, no raw log detail", () => {
  const steps = ft.landingProgress({ lane: "machine", hasTask: true, modelReady: false, vmReady: false, submitted: false });
  assert.deepEqual(steps.map((s) => s.label), ["Your task", "Your machine", "Workspace", "Agent working"]);
  assert.equal(steps.filter((s) => s.status === "current").length, 1);
  assert.equal(steps[0].status, "done");
  const byo = ft.landingProgress({ lane: "byo-key", hasTask: true, modelReady: true, vmReady: true, submitted: true });
  assert.equal(byo[1].label, "Your key");
  assert.ok(byo.every((s) => s.status === "done"));
});

test("TIMED GATE: mocked detect+Ollama landing→first task submitted well under 2 minutes", async () => {
  let t = 0;
  const tick = (ms) => { t += ms; };
  const result = await ft.runFirstTaskFlow(
    { prompt: ft.EXAMPLE_TASKS[1].prompt, lane: "machine" },
    {
      now: () => t,
      detect: async () => { tick(800); return hw(16, { ollamaOnline: true, ollamaModels: ["qwen2.5-coder:7b"] }); },
      connectOllama: async (detected, vm) => {
        tick(1500); // probe /api/tags + /api/show
        const rec = ft.recommendedOllamaModel(detected, vm.memGb, detected.ollamaModels);
        tick(400); // register profile
        return rec?.entry.id ?? null;
      },
      connectByoKey: async () => { throw new Error("BYO must not run when Ollama serves"); },
      submit: async (prompt) => { tick(20_000); return prompt.length > 0; }, // incl. VM boot wait
    },
  );
  assert.equal(result.submitted, true);
  assert.equal(result.lane, "machine");
  assert.equal(result.model, "qwen2.5-coder:7b");
  assert.equal(result.vmSize, "small"); // 16 GB + 6 GB model → honest small default
  assert.ok(result.elapsedMs < ft.FIRST_TASK_BUDGET_MS, `${result.elapsedMs}ms`);
  assert.equal(result.withinBudget, true);
  assert.ok(result.steps.every((s) => s.status === "done"));
});

test("TIMED GATE: BYO-key lane equally two-click and under budget; machine failure falls back to BYO", async () => {
  let t = 0;
  const byo = await ft.runFirstTaskFlow(
    { prompt: "organize these files", lane: "byo-key" },
    {
      now: () => t,
      detect: async () => { t += 500; return ft.UNKNOWN_HARDWARE; },
      connectOllama: async () => { throw new Error("Ollama must not run on BYO lane"); },
      connectByoKey: async () => { t += 3000; return "Groq"; }, // paste → probe/validate → vault save
      submit: async () => { t += 15_000; return true; },
    },
  );
  assert.equal(byo.submitted, true);
  assert.equal(byo.withinBudget, true);

  t = 0;
  const fellBack = await ft.runFirstTaskFlow(
    { prompt: "organize these files", lane: "machine" },
    {
      now: () => t,
      detect: async () => { t += 800; return hw(16, { ollamaOnline: false }); },
      connectOllama: async () => { t += 1000; return null; }, // offline → ladder falls to BYO
      connectByoKey: async () => { t += 3000; return "Gemini"; },
      submit: async () => { t += 10_000; return true; },
    },
  );
  assert.equal(fellBack.lane, "byo-key");
  assert.equal(fellBack.submitted, true);
  assert.equal(fellBack.withinBudget, true);
});

test("persistent mode seam: budget reflected in progress copy, controls slot reserved, no engine duplicated", () => {
  const steps = ft.landingProgress({ lane: "machine", hasTask: true, modelReady: true, vmReady: true, submitted: true, persistentBudgetMinutes: 240 });
  assert.match(steps.at(-1).detail, /Persistent run · up to 240 min · checkpoints land in the journal/);
  const ordinary = ft.landingProgress({ lane: "machine", hasTask: true, modelReady: true, vmReady: true, submitted: true });
  assert.doesNotMatch(ordinary.at(-1).detail, /Persistent/);
  const src = readFileSync(new URL("../src/components/Onboarding.tsx", import.meta.url), "utf8");
  assert.match(src, /persistentControls/);
  assert.doesNotMatch(src, /budgetGovernor|stallDetect|killSwitch/); // engine stays in its lane
});
