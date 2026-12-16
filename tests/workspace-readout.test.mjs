import test from "node:test";
import assert from "node:assert/strict";

const readout = await import("../src/lib/readout.ts");

/* ── time detail ── */

test("fmtDuration is tabular m:ss, h:mm:ss past an hour, and clamps junk", () => {
  assert.equal(readout.fmtDuration(0), "0:00");
  assert.equal(readout.fmtDuration(65_000), "1:05");
  assert.equal(readout.fmtDuration(599_000), "9:59");
  assert.equal(readout.fmtDuration(3_661_000), "1:01:01");
  assert.equal(readout.fmtDuration(-5_000), "0:00");
  assert.equal(readout.fmtDuration(Number.NaN), "0:00");
});

test("timeBreakdown: running session adds in-flight time, turn starts at last user entry", () => {
  const now = 1_700_000_300_000;
  const b = readout.timeBreakdown({
    elapsedMs: 120_000,
    runStartedAt: now - 90_000,
    running: true,
    entries: [
      { kind: "user", at: now - 200_000 },
      { kind: "bash", at: now - 150_000 },
      { kind: "user", at: now - 30_000 },
      { kind: "status" }, // hydrated, no timestamp
    ],
    now,
  });
  assert.equal(b.sessionMs, 210_000);
  assert.equal(b.turnMs, 30_000);
  assert.equal(b.lastRunAt, now - 90_000);
  assert.equal(b.running, true);
});

test("timeBreakdown: idle session has no turn; last run is newest timestamped entry", () => {
  const b = readout.timeBreakdown({
    elapsedMs: 45_000,
    runStartedAt: null,
    running: false,
    entries: [{ kind: "user", at: 1_000 }, { kind: "status", at: 46_000 }, { kind: "status" }],
    now: 999_000,
  });
  assert.equal(b.sessionMs, 45_000);
  assert.equal(b.turnMs, null);
  assert.equal(b.lastRunAt, 46_000);
});

test("timeBreakdown: never-run session is all zeros/nulls, nothing fabricated", () => {
  const b = readout.timeBreakdown({ elapsedMs: 0, runStartedAt: null, running: false, entries: [], now: 123 });
  assert.deepEqual(b, { sessionMs: 0, turnMs: null, lastRunAt: null, running: false });
});

/* ── agent attributes readout ── */

test("modelReadout prefers served model, falls back to configured, else unknown", () => {
  assert.deepEqual(
    readout.modelReadout({ servedProvider: "groq", servedModel: "gpt-oss-120b", configuredProviderLabel: "Anthropic", configuredModel: "claude-sonnet-4-5" }),
    { value: "groq/gpt-oss-120b", detail: "served last turn" },
  );
  // Provider prefix already in the model name is not duplicated.
  assert.equal(readout.modelReadout({ servedProvider: "openrouter", servedModel: "openrouter/free" }).value, "openrouter/free");
  assert.deepEqual(
    readout.modelReadout({ configuredProviderLabel: "Anthropic", configuredModel: "claude-sonnet-4-5" }),
    { value: "Anthropic · claude-sonnet-4-5", detail: "configured" },
  );
  assert.equal(readout.modelReadout({}).value, "Not configured");
});

test("computeReadout labels Local vs Admin VPS and only claims known specs", () => {
  assert.deepEqual(
    readout.computeReadout({ route: "vps", vm: "running", applied: { cpus: 3, memGb: 16 }, diskGb: 40, adminWorkspace: true }),
    { value: "Admin VPS", detail: "3 vCPU · 16 GB RAM · 40 GB disk · VM running" },
  );
  assert.deepEqual(readout.computeReadout({ route: "local", vm: null, applied: null }), { value: "Local", detail: "VM unknown" });
});

test("autonomyReadout humanizes the HITL mode and approval gates", () => {
  assert.deepEqual(readout.autonomyReadout("guarded", ["execute", "destructive_or_external"]), {
    value: "Guarded",
    detail: "approval: execute, destructive or external",
  });
  assert.equal(readout.autonomyReadout(null, null).value, "Unknown");
});

test("servicesReadout is explicit when host connector state is unknown", () => {
  assert.deepEqual(readout.servicesReadout(3, 5), { value: "3 connected", detail: "5 MCP enabled" });
  assert.match(readout.servicesReadout(null, 5).detail, /unknown/);
});
