import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const L = await import("../src/lib/landing.ts");

test("examples: exactly three first tasks with real prompts", () => {
  assert.equal(L.EXAMPLE_TASKS.length, 3);
  for (const t of L.EXAMPLE_TASKS) assert.ok(t.label && t.prompt.length > 40);
});

test("helper profile: tolerant spellings, nested, bytes; garbage is null", () => {
  const flat = L.parseHelperProfile({ platform: "darwin", cpuCores: 10, ramGb: 32, diskFreeGb: 200, gpuName: "M-series", vramGb: 0 });
  assert.equal(flat.source, "helper");
  assert.equal(flat.cores, 10);
  assert.equal(flat.ramGb, 32);
  const nested = L.parseHelperProfile(JSON.stringify({ hardware: { cores: 8, memTotal: 16 * 1024 ** 3, gpu: { name: "RTX", vramGb: 12 } } }));
  assert.equal(nested.ramGb, 16);
  assert.equal(nested.gpuName, "RTX");
  assert.equal(nested.vramGb, 12);
  assert.equal(L.parseHelperProfile("not json"), null);
  assert.equal(L.parseHelperProfile({ platform: "darwin" }), null);
  assert.equal(L.parseHelperProfile(null), null);
});

test("daemon hardware: capabilities win, host bytes convert, absent is null", () => {
  const h = L.daemonHardware({ host: { platform: "linux", cores: 4, memTotal: 8 * 1024 ** 3 }, compute: { capabilities: { hostCores: 16, hostMemGb: 64, platform: "linux" } } });
  assert.equal(h.cores, 16);
  assert.equal(h.ramGb, 64);
  assert.equal(L.daemonHardware(null), null);
  assert.equal(L.daemonHardware({}), null);
});

test("size recommendation follows detected RAM/cores; unknown defaults medium", () => {
  assert.equal(L.recommendVmSize(L.manualHardware(8)), "small");
  assert.equal(L.recommendVmSize(L.manualHardware(16)), "medium");
  assert.equal(L.recommendVmSize({ ...L.manualHardware(32), cores: 10 }), "large");
  assert.equal(L.recommendVmSize({ ...L.manualHardware(32), cores: 4 }), "medium");
  assert.equal(L.recommendVmSize(L.UNKNOWN_HARDWARE), "medium");
});

test("size choices: fitted numbers, honest fit incl. model headroom and disk", () => {
  const choices = L.vmSizeChoices(L.manualHardware(16), "ollama");
  assert.deepEqual(choices.map((c) => c.label), ["Small", "Medium", "Large"]);
  const [small, medium, large] = choices;
  assert.equal(small.fit, "fits");
  assert.equal(medium.preset.memGb, 4);
  // 16 GB - 8 GB VM - reserve - 6 GB model < 0: honestly too big on Ollama lane.
  assert.equal(large.fit, "too-big");
  assert.match(large.fitCopy, /scaled down/);
  // Same machine on BYO-key lane has no model competing for RAM.
  assert.notEqual(L.vmSizeChoices(L.manualHardware(16), "byo-key")[2].fit, "too-big");
  const diskTight = L.vmSizeChoices({ ...L.manualHardware(64), diskFreeGb: 15 }, "byo-key");
  assert.equal(diskTight[1].fit, "too-big");
  assert.match(diskTight[1].fitCopy, /disk/);
  const unknown = L.vmSizeChoices(L.UNKNOWN_HARDWARE, "ollama");
  assert.ok(unknown.every((c) => c.fit === "unknown" && !c.fitted));
});

test("model guidance is a class by RAM, never a promised model", () => {
  assert.match(L.modelGuidance(L.manualHardware(16)), /8B-class/);
  assert.match(L.modelGuidance(L.manualHardware(32)), /32B-class/);
  assert.match(L.modelGuidance(L.manualHardware(8)), /3–4B-class/);
  assert.match(L.modelGuidance(L.UNKNOWN_HARDWARE), /Once we know/);
});

const BASE = { lane: "ollama", ollama: "unchecked", ollamaModel: null, hasProvider: false, linkOnline: false, vm: "off", vmBusy: false, runnerReady: false };

test("progress: no fake done — blocked steps say why", () => {
  const steps = L.deriveSetupProgress({ ...BASE, ollama: "offline" });
  assert.deepEqual(steps.map((s) => s.id), ["detect", "model", "vm", "ready"]);
  assert.equal(steps[0].status, "blocked");
  assert.equal(steps[2].status, "blocked"); // unpaired
  assert.equal(steps[3].status, "todo");
  assert.equal(L.setupReady({ ...BASE, ollama: "offline" }), false);
  const noModels = L.deriveSetupProgress({ ...BASE, ollama: "online-no-models", linkOnline: true });
  assert.equal(noModels[0].status, "done");
  assert.equal(noModels[1].status, "blocked");
});

test("progress: ready only when model + machine are really ready", () => {
  const ready = { ...BASE, ollama: "online", ollamaModel: "qwen:8b", hasProvider: true, linkOnline: true, vm: "running" };
  assert.equal(L.setupReady(ready), true);
  assert.ok(L.deriveSetupProgress(ready).every((s) => s.status === "done"));
  // Runner-first counts as machine-ready; VM off without runner does not.
  assert.equal(L.setupReady({ ...ready, vm: "off", runnerReady: true }), true);
  assert.equal(L.setupReady({ ...ready, vm: "off" }), false);
  assert.equal(L.setupReady({ ...ready, hasProvider: false }), false);
  const booting = L.deriveSetupProgress({ ...ready, vm: "starting" });
  assert.equal(booting[2].status, "active");
});

test("progress: BYO-key lane skips local detection honestly", () => {
  const steps = L.deriveSetupProgress({ ...BASE, lane: "byo-key" });
  assert.equal(steps[0].status, "done");
  assert.match(steps[0].detail, /No local model needed/);
  assert.equal(steps[1].status, "active");
});
