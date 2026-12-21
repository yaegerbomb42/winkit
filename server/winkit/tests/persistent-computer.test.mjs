import test from "node:test";
import assert from "node:assert/strict";
import { PersistentRunEngine } from "../daemon/runs/persistent.mjs";
import {
  buildPersistentChainPrompt,
  normalizeHandoff,
  normalizePersistentSpec,
  parsePersistentOutcome,
} from "../shared/persistent-mode.mjs";
import { runComputerLoop } from "../daemon/tools/computer-loop.mjs";

const MIN = 60_000;
const noTimers = { setIntervalFn: () => 0, clearIntervalFn: () => {} };
const mkSpec = (extra = {}) => {
  const n = normalizePersistentSpec({ objective: "keep improving winkit", budget: { durationMs: 4 * 60 * MIN, maxChains: 10 }, ...extra });
  assert.equal(n.ok, true, JSON.stringify(n.errors));
  return n.spec;
};

test("memory: MEMORY lines accumulate deduped across chains and seed next prompt", async () => {
  const parsed = parsePersistentOutcome("built parser\nMEMORY: parser lives in src/parser.ts\nMEMORY: user prefers local Ollama\nPERSISTENT_STATUS: CONTINUE\nNEXT: wire CLI");
  assert.deepEqual(parsed.memory, ["parser lives in src/parser.ts", "user prefers local Ollama"]);
  assert.doesNotMatch(parsed.summary, /MEMORY:/);

  const prompts = [];
  const texts = [
    "chain1\nMEMORY: parser lives in src/parser.ts\nPERSISTENT_STATUS: CONTINUE\nNEXT: wire CLI",
    "chain2\nMEMORY: parser lives in src/parser.ts\nMEMORY: CLI flag is --fast\nPERSISTENT_STATUS: DONE",
  ];
  const engine = new PersistentRunEngine({
    persistentId: "p-mem", spec: mkSpec(), ...noTimers,
    executeChain: async ({ prompt }) => { prompts.push(prompt); return { status: "completed", text: texts[prompts.length - 1], tokens: 10 }; },
  });
  const snap = await engine.start();
  assert.equal(snap.state, "done");
  assert.deepEqual(snap.handoff.memory, ["parser lives in src/parser.ts", "CLI flag is --fast"]);
  assert.match(prompts[1], /Durable memory/);
  assert.match(prompts[1], /parser lives in src\/parser\.ts/);
  // Checkpoint restore keeps memory (restart continuity).
  assert.deepEqual(normalizeHandoff(snap.handoff).memory, snap.handoff.memory);
  assert.match(buildPersistentChainPrompt({ objective: "x", chainIndex: 0 }), /MEMORY: <durable fact/);
});

test("always-on: DONE self-prompts improvement chain until budget/stop, idle-done pauses", async () => {
  assert.equal(mkSpec({ alwaysOn: true }).alwaysOn, true);
  assert.equal(mkSpec().alwaysOn, false);
  const prompts = [];
  const engine = new PersistentRunEngine({
    persistentId: "p-always", spec: mkSpec({ alwaysOn: true }), ...noTimers,
    executeChain: async ({ prompt, chainIndex }) => {
      prompts.push(prompt);
      if (chainIndex >= 2) engine.stop("test stop");
      return { status: "completed", text: `improved thing ${chainIndex}\nPERSISTENT_STATUS: DONE`, tokens: 5 };
    },
  });
  const snap = await engine.start();
  assert.equal(prompts.length, 3, "DONE did not end always-on run");
  assert.match(prompts[1], /always-on/i);
  assert.match(prompts[1], /highest-value/i);
  assert.equal(snap.state, "stopped");
});

test("always-on: repeated identical DONE with no new value pauses instead of burning", async () => {
  let chains = 0;
  const engine = new PersistentRunEngine({
    persistentId: "p-idle", spec: mkSpec({ alwaysOn: true }), ...noTimers,
    executeChain: async () => { chains++; return { status: "completed", text: "nothing left\nPERSISTENT_STATUS: DONE", tokens: 5 }; },
  });
  const started = engine.start();
  // Engine should park in paused; give microtasks a chance then stop it.
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(engine.state, "paused");
  assert.match(engine.pauseReason || engine.reason || "", /no new value|idle/i);
  engine.stop("test stop");
  await started;
  assert.ok(chains <= 3, `idle chains bounded, got ${chains}`);
});

const bbox = (x, y) => ({ x, y, width: 80, height: 24 });
const desktop = ({ onAct = null, hashAfter = "b", elements = [{ label: "Send", role: "button", bbox: bbox(10, 10) }] } = {}) => {
  let acted = 0;
  return {
    acts: () => acted,
    screenshot: async () => ({ hash: acted ? hashAfter : "a", elements, url: "app://x" }),
    act: async () => { acted++; if (onAct) onAct(); },
  };
};

test("computer: UNCERTAIN verify on gated action never re-acts (exactly-once)", async () => {
  // No hash change + no expectation => UNCERTAIN. Send is external/gated.
  const d = desktop({ hashAfter: "a" });
  const r = await runComputerLoop({
    steps: [{ target: { text: "Send", role: "button" } }],
    desktop: d, approve: async () => ({ approved: true }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "UNCERTAIN");
  assert.equal(d.acts(), 1, "gated action acted exactly once");
});

test("computer: act/screenshot throws are honest UNCERTAIN results, not exceptions", async () => {
  const throwingAct = desktop({ onAct: () => { throw new Error("driver died"); } });
  const r1 = await runComputerLoop({ steps: [{ target: { text: "Send", role: "button" } }], desktop: throwingAct, approve: async () => ({ approved: true }) });
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "UNCERTAIN");
  assert.ok(r1.replay.some((e) => e.phase === "error"));

  const throwingShot = { screenshot: async () => { throw new Error("no display"); }, act: async () => {} };
  const r2 = await runComputerLoop({ steps: [{ target: { text: "Send", role: "button" } }], desktop: throwingShot });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, "SCREENSHOT_FAILED");
});
