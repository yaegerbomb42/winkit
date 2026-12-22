import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const daemon = await import("../public/winkit.mjs");
const {
  AutoVerifyLoop,
  normalizeVerifyConfig,
  detectVerifyCheckCommands,
  isCodeFilePath,
  buildVerifyRepairPrompt,
  trimVerifyTrace,
} = daemon;

const CMD = { id: "package:typecheck", label: "npm run typecheck", command: "npm", args: ["run", "typecheck"] };

function harness({ results, config = { enabled: true } }) {
  const states = [];
  const prompts = [];
  let i = 0;
  const loop = new AutoVerifyLoop({
    config,
    deps: {
      execCheck: async () => results[Math.min(i++, results.length - 1)],
      repairTurn: async (prompt) => { prompts.push(prompt); },
      onState: (badge) => states.push(badge.status),
      now: () => Date.parse("2026-12-12T00:00:00Z"),
    },
  });
  return { loop, states, prompts };
}

test("gating: disabled config never runs the check", async () => {
  let execs = 0;
  const loop = new AutoVerifyLoop({
    config: { enabled: false },
    deps: { execCheck: async () => { execs++; return { ok: true, output: "" }; } },
  });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD] });
  assert.equal(badge.status, "skipped");
  assert.equal(execs, 0);
});

test("gating: enabled but no code changes skips; docs-only changes skip", async () => {
  const { loop, states } = harness({ results: [{ ok: true, output: "" }] });
  assert.equal((await loop.run({ changedFiles: [], commands: [CMD] })).status, "skipped");
  assert.equal((await loop.run({ changedFiles: ["README.md", "docs/x.png", ".winkit/autonomous/state.md"], commands: [CMD] })).status, "skipped");
  assert.ok(!states.includes("running"));
});

test("gating: enabled + code changes runs the detected check and passes", async () => {
  const { loop, states, prompts } = harness({ results: [{ ok: true, output: "" }] });
  const badge = await loop.run({ changedFiles: ["src/a.ts", "README.md"], commands: [CMD] });
  assert.equal(badge.status, "passed");
  assert.equal(badge.command, "npm run typecheck");
  assert.equal(badge.attempts, 1);
  assert.equal(badge.repairs, 0);
  assert.equal(prompts.length, 0);
  assert.deepEqual(states, ["running", "passed"]);
});

test("no detected check surfaces unavailable, not failure", async () => {
  const { loop } = harness({ results: [{ ok: true, output: "" }] });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [] });
  assert.equal(badge.status, "unavailable");
});

test("check that cannot run (VM down / timeout) is unavailable, no repair spent", async () => {
  const { loop, prompts } = harness({ results: [{ ok: false, unavailable: true, output: "VM is not running" }] });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD] });
  assert.equal(badge.status, "unavailable");
  assert.equal(prompts.length, 0);
});

test("repair bounding: at most 2 repair turns, then failed badge with trace", async () => {
  const fail = { ok: false, output: "src/a.ts(1,1): error TS2304: Cannot find name 'x'." };
  const { loop, states, prompts } = harness({ results: [fail, fail, fail, fail] });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD] });
  assert.equal(badge.status, "failed");
  assert.equal(badge.repairs, 2);
  assert.equal(badge.attempts, 3);
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /repair attempt 1 of 2/);
  assert.match(prompts[0], /TS2304/);
  assert.match(prompts[1], /repair attempt 2 of 2/);
  assert.deepEqual(states, ["running", "repairing", "running", "repairing", "running", "failed"]);
});

test("repair stops on pass: fail then pass spends exactly 1 repair", async () => {
  const { loop, prompts } = harness({
    results: [{ ok: false, output: "boom" }, { ok: true, output: "" }],
  });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD] });
  assert.equal(badge.status, "passed");
  assert.equal(badge.repairs, 1);
  assert.match(badge.message, /passed after 1 repair turn/);
  assert.equal(prompts.length, 1);
});

test("maxRepairs 0 means badge-only: failure with zero repair turns", async () => {
  const { loop, prompts } = harness({
    results: [{ ok: false, output: "boom" }],
    config: { enabled: true, maxRepairs: 0 },
  });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD] });
  assert.equal(badge.status, "failed");
  assert.equal(prompts.length, 0);
});

test("repair turn that cannot start ends failed, does not loop", async () => {
  const loop = new AutoVerifyLoop({
    config: { enabled: true },
    deps: {
      execCheck: async () => ({ ok: false, output: "boom" }),
      repairTurn: async () => { throw new Error("an agent run is already active"); },
    },
  });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD] });
  assert.equal(badge.status, "failed");
  assert.match(badge.message, /repair turn could not start/);
});

test("config normalization: disabled by default, repairs clamped to 2, timeout bounded", () => {
  assert.deepEqual(normalizeVerifyConfig(), { enabled: false, maxRepairs: 2, timeoutMs: 120000 });
  assert.equal(normalizeVerifyConfig({ enabled: true, maxRepairs: 99 }).maxRepairs, 2);
  assert.equal(normalizeVerifyConfig({ enabled: "yes" }).enabled, false);
  assert.equal(normalizeVerifyConfig({ timeoutMs: 1 }).timeoutMs, 10000);
  assert.equal(normalizeVerifyConfig({ timeoutMs: 99999999 }).timeoutMs, 600000);
});

test("check detection: package.json order typecheck > lint > test, no build, pm from lockfile", () => {
  const pkg = JSON.stringify({ scripts: { build: "next build", test: "vitest", lint: "eslint .", typecheck: "tsc --noEmit", deploy: "evil" } });
  assert.deepEqual(
    detectVerifyCheckCommands({ packageJson: pkg }).map((c) => c.label),
    ["npm run typecheck", "npm run lint", "npm test"],
  );
  assert.deepEqual(
    detectVerifyCheckCommands({ packageJson: { scripts: { test: "vitest" } }, lockfiles: ["pnpm-lock.yaml"] }).map((c) => c.label),
    ["pnpm run test"],
  );
  assert.deepEqual(detectVerifyCheckCommands({ packageJson: "{nope" }), []);
  assert.deepEqual(detectVerifyCheckCommands({ packageJson: { scripts: { build: "x" } } }), []);
});

test("check detection: Makefile and pyproject shapes", () => {
  assert.deepEqual(
    detectVerifyCheckCommands({ makefile: "build:\n\techo hi\ntest:\n\tpytest\ncheck: test\n" }).map((c) => c.label),
    ["make test"],
  );
  assert.deepEqual(
    detectVerifyCheckCommands({ pyproject: "[tool.ruff]\n[tool.pytest.ini_options]\n" }).map((c) => c.label),
    ["python -m ruff check .", "python -m pytest"],
  );
});

test("code-file classification excludes docs, images, and winkit state", () => {
  for (const f of ["src/a.ts", "lib/x.py", "main.go", "styles.css", "scripts/run.sh"]) assert.equal(isCodeFilePath(f), true, f);
  for (const f of ["README.md", "img.png", ".winkit/autonomous/state.md", "data.json", "LICENSE", ""]) assert.equal(isCodeFilePath(f), false, f);
});

test("repair prompt carries exact trace and bounds; trace trimming is bounded", () => {
  const prompt = buildVerifyRepairPrompt({ command: CMD, trace: "error TS1: exact", attempt: 1, maxRepairs: 2, changedFiles: ["src/a.ts"] });
  assert.match(prompt, /npm run typecheck/);
  assert.match(prompt, /error TS1: exact/);
  assert.match(prompt, /Do not weaken/);
  const long = "x".repeat(20000);
  assert.ok(trimVerifyTrace(long).length <= 6000);
});

const CMD2 = { id: "package:test", label: "npm test", command: "npm", args: ["test"] };

test("all detected checks run: first pass + second fail is failed, never passed", async () => {
  const ran = [];
  const prompts = [];
  const loop = new AutoVerifyLoop({
    config: { enabled: true, maxRepairs: 0 },
    deps: {
      execCheck: async (c) => { ran.push(c.label); return c.label === "npm test" ? { ok: false, output: "1 failing" } : { ok: true, output: "" }; },
      repairTurn: async (p) => { prompts.push(p); },
      now: () => Date.parse("2026-12-22T00:00:00Z"),
    },
  });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD, CMD2] });
  assert.deepEqual(ran, ["npm run typecheck", "npm test"]);
  assert.equal(badge.status, "failed");
  assert.match(badge.command, /npm test/);
  assert.equal(prompts.length, 0);
});

test("passed only when every detected check passes; badge names all", async () => {
  const ran = [];
  const loop = new AutoVerifyLoop({
    config: { enabled: true },
    deps: { execCheck: async (c) => { ran.push(c.label); return { ok: true, output: "" }; } },
  });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD, CMD2] });
  assert.equal(badge.status, "passed");
  assert.deepEqual(ran, ["npm run typecheck", "npm test"]);
  assert.match(badge.command, /npm run typecheck/);
  assert.match(badge.command, /npm test/);
  assert.match(badge.message, /2 checks passed/);
});

test("one unavailable check blocks passed even when the rest pass; no repair spent", async () => {
  const prompts = [];
  const loop = new AutoVerifyLoop({
    config: { enabled: true },
    deps: {
      execCheck: async (c) => c.label === "npm test" ? { ok: false, unavailable: true, output: "timed out" } : { ok: true, output: "" },
      repairTurn: async (p) => { prompts.push(p); },
    },
  });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD, CMD2] });
  assert.equal(badge.status, "unavailable");
  assert.match(badge.message, /npm test/);
  assert.equal(prompts.length, 0);
});

test("repair re-runs every check from the start, not only the failing one", async () => {
  const ran = [];
  let testRuns = 0;
  const loop = new AutoVerifyLoop({
    config: { enabled: true },
    deps: {
      execCheck: async (c) => {
        ran.push(c.label);
        if (c.label === "npm test") { testRuns++; return testRuns === 1 ? { ok: false, output: "boom" } : { ok: true, output: "" }; }
        return { ok: true, output: "" };
      },
      repairTurn: async () => {},
    },
  });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD, CMD2] });
  assert.equal(badge.status, "passed");
  assert.equal(badge.repairs, 1);
  assert.deepEqual(ran, ["npm run typecheck", "npm test", "npm run typecheck", "npm test"]);
});

test("duplicate detected checks run once", async () => {
  const ran = [];
  const loop = new AutoVerifyLoop({
    config: { enabled: true },
    deps: { execCheck: async (c) => { ran.push(c.label); return { ok: true, output: "" }; } },
  });
  const badge = await loop.run({ changedFiles: ["src/a.ts"], commands: [CMD, { ...CMD }] });
  assert.equal(badge.status, "passed");
  assert.deepEqual(ran, ["npm run typecheck"]);
});
