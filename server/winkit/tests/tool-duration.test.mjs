import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Per-tool elapsed (Claude Code/Codex pattern, clean-room): the hydrate
// projector already resolves toolLatencyMs from daemon timestamps, but the
// live Entry drops it and no trajectory row renders a duration. Chips come
// only from real tool_use -> tool_result wall time; missing or backwards
// timestamps render nothing, never an invented number.
const td = await import("../src/lib/toolDuration.ts");

test("formatToolDuration: ms, seconds, minutes; invalid -> null", () => {
  assert.equal(td.formatToolDuration(0), "0ms");
  assert.equal(td.formatToolDuration(412), "412ms");
  assert.equal(td.formatToolDuration(999.6), "1.0s");
  assert.equal(td.formatToolDuration(2400), "2.4s");
  assert.equal(td.formatToolDuration(59949), "59.9s");
  assert.equal(td.formatToolDuration(75400), "1m 15s");
  assert.equal(td.formatToolDuration(3600000), "60m 0s");
  assert.equal(td.formatToolDuration(-1), null);
  assert.equal(td.formatToolDuration(NaN), null);
  assert.equal(td.formatToolDuration(undefined), null);
  assert.equal(td.formatToolDuration(null), null);
});

test("resolveToolLatencyMs only from real, ordered timestamps", () => {
  assert.equal(td.resolveToolLatencyMs(1000, 3400), 2400);
  assert.equal(td.resolveToolLatencyMs(1000, 1000), 0);
  assert.equal(td.resolveToolLatencyMs(3400, 1000), undefined);
  assert.equal(td.resolveToolLatencyMs(undefined, 3400), undefined);
  assert.equal(td.resolveToolLatencyMs(1000, undefined), undefined);
  assert.equal(td.resolveToolLatencyMs(0, 3400), undefined);
});

test("duration chip: label + slow flag at >=10s, absent when unmeasured", () => {
  assert.deepEqual(td.toolDurationChip({ toolLatencyMs: 2400 }), { label: "2.4s", slow: false });
  assert.deepEqual(td.toolDurationChip({ toolLatencyMs: 12300 }), { label: "12.3s", slow: true });
  assert.equal(td.toolDurationChip({}), null);
  assert.equal(td.toolDurationChip({ toolLatencyMs: -5 }), null);
});

test("step total sums measured tools only and says how many", () => {
  const s = td.stepToolTime([{ toolLatencyMs: 1000 }, {}, { toolLatencyMs: 2400 }, { toolLatencyMs: -1 }]);
  assert.deepEqual(s, { totalMs: 3400, measured: 2, label: "tools 3.4s" });
  assert.equal(td.stepToolTime([{}, {}]), null);
  assert.equal(td.stepToolTime([]), null);
});

test("wiring: live stamp, hydrate carry, row + step chips", () => {
  const agent = readFileSync(new URL("../src/lib/agent.ts", import.meta.url), "utf8");
  assert.ok(agent.includes("toolLatencyMs"), "Entry must carry toolLatencyMs");
  assert.ok(agent.includes("resolveToolLatencyMs"), "live tool_result must resolve latency");
  assert.ok(agent.includes("e.toolLatencyMs"), "hydrate must carry projector latency");
  const log = readFileSync(new URL("../src/components/ActivityLog.tsx", import.meta.url), "utf8");
  assert.ok(log.includes("toolDurationChip"), "tool rows must render the chip");
  assert.ok(log.includes("stepToolTime"), "collapsed step must show measured total");
  assert.ok(log.includes("tool wall time"), "chip title must explain the measurement");
});
