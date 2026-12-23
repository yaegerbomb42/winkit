// stdout-buffer (failing-first): child stdout must be bounded in the daemon run path.
// A runaway child emitting a huge newline-free stream must not grow
// daemon memory until OOM on a 24/7 long run (stderr was already
// capped; stdout was not). Oversized lines are dropped whole, named
// in telemetry, and parsing resyncs at the next newline.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { runClaudeTask, claudeAvailable, MAX_STDOUT_LINE_BYTES } from "../daemon/runs/claude-code.mjs";
import { detectOpencode } from "../daemon/platform/opencode-runner.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-stdout-"));

function fakeChild() {
  const child = new EventEmitter();
  child.pid = 4242;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  return child;
}
const adapter = { id: "fake", buildInvocation: () => ({ command: "fake", args: [], env: process.env }) };

test("default stdout line cap is finite and generous", () => {
  assert.ok(Number.isFinite(MAX_STDOUT_LINE_BYTES));
  assert.ok(MAX_STDOUT_LINE_BYTES >= 1024 * 1024);
  assert.ok(MAX_STDOUT_LINE_BYTES <= 64 * 1024 * 1024);
});

test("oversized newline-free stdout line is dropped, named, and parsing resyncs", async () => {
  const child = fakeChild();
  const run = runClaudeTask({
    prompt: "x", workspaceDir: dir, env: process.env, adapter,
    spawnFn: () => child, maxStdoutLineBytes: 1024,
  });
  // 256KiB with no newline, in chunks, then the terminator, then a
  // valid result line that must still be parsed.
  for (let i = 0; i < 64; i++) child.stdout.write("x".repeat(4096));
  child.stdout.write("\n");
  child.stdout.write(JSON.stringify({ type: "result", subtype: "success", session_id: "s1", result: "ok", usage: { input_tokens: 1, output_tokens: 1 } }) + "\n");
  child.emit("close", 0);
  const r = await run.promise;
  const dropped = r.records.filter((rec) => rec.kind === "stdout-line-dropped");
  assert.equal(dropped.length, 1, "exactly one dropped-line record");
  assert.ok(dropped[0].bytes >= 256 * 1024, `dropped bytes counted, got ${dropped[0].bytes}`);
  assert.equal(r.outcome, "done", "result line after oversized line still parsed");
  assert.equal(r.ok, true);
});

test("line at/under cap still parses normally", async () => {
  const child = fakeChild();
  const run = runClaudeTask({
    prompt: "x", workspaceDir: dir, env: process.env, adapter,
    spawnFn: () => child, maxStdoutLineBytes: 4096,
  });
  child.stdout.write(JSON.stringify({ type: "result", subtype: "success", session_id: "s2", result: "y".repeat(2000), usage: {} }) + "\n");
  child.emit("close", 0);
  const r = await run.promise;
  assert.equal(r.records.some((rec) => rec.kind === "stdout-line-dropped"), false);
  assert.equal(r.outcome, "done");
});

test("claudeAvailable version probe output is capped", async () => {
  const child = fakeChild();
  const p = claudeAvailable(process.env, () => child);
  for (let i = 0; i < 64; i++) child.stdout.write("9".repeat(4096));
  child.emit("close", 0);
  const r = await p;
  assert.equal(r.available, true);
  assert.ok(r.version.length <= 80);
});

test("opencode collect caps retained stdout/stderr", async () => {
  const child = fakeChild();
  const p = detectOpencode({ spawnFn: () => child });
  child.stdout.write("1.2.3\n");
  for (let i = 0; i < 256; i++) { child.stdout.write("x".repeat(4096)); child.stderr.write("y".repeat(4096)); }
  child.emit("close", 0);
  const r = await p;
  assert.equal(r.installed, true);
  assert.equal(r.version, "1.2.3");
});
