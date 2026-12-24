import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { daemon } from "./helpers.mjs";

test("enginePreflight: missing binary -> structured 503 with install next-step", () => {
  const r = daemon.enginePreflight({ WINKIT_CLAUDE_BIN: "/nonexistent/claude-xyz", PATH: "/nonexistent" });
  assert.equal(r.status, 503);
  assert.equal(r.code, "engine_missing");
  assert.match(r.error, /WINKIT_CLAUDE_BIN/);
});

test("enginePreflight: executable on PATH -> null", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-engine-"));
  const bin = path.join(dir, "claude");
  fs.writeFileSync(bin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  assert.equal(daemon.enginePreflight({ PATH: dir }), null);
  assert.equal(daemon.enginePreflight({ WINKIT_CLAUDE_BIN: bin, PATH: "" }), null);
});

test("enginePreflight: non-executable file does not pass", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-engine-"));
  const bin = path.join(dir, "claude");
  fs.writeFileSync(bin, "not a program", { mode: 0o644 });
  const r = daemon.enginePreflight({ WINKIT_CLAUDE_BIN: bin, PATH: "" });
  assert.equal(r.code, "engine_missing");
});
