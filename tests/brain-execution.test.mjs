// Regression: Brain init must never throw EACCES on a read-only tool root.
// Live bug (api.winkit.live/brain/state): the daemon cwd (/opt/winkit) is
// read-only, and createMediaLibrary eagerly mkdir'd <root>/media-library at
// construction, so every Brain init fell back to legacy with
// "EACCES: permission denied, mkdir '/opt/winkit/media-library'".
// Construction + reads stay writable-free; dirs appear only on first write.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createMediaLibrary } from "../daemon/tools/media.mjs";
import { createToolRegistry } from "../daemon/tools/index.mjs";
import { createIntelligenceCore, resolveToolRoot }
  from "../daemon/runs/intelligence/index.mjs";
import { prepareRun } from "../daemon/runs/executor.mjs";

const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

function readOnlyRoot() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-brain-ro-"));
  const ro = path.join(base, "ro");
  fs.mkdirSync(ro);
  fs.chmodSync(ro, 0o555);
  return { base, ro };
}

function cleanup({ base, ro }) {
  try { fs.chmodSync(ro, 0o755); } catch { /* already gone */ }
  fs.rmSync(base, { recursive: true, force: true });
}

test("media library: construction + reads on a read-only root never throw or write", () => {
  const ctx = readOnlyRoot();
  try {
    const lib = createMediaLibrary({ root: ctx.ro });
    assert.equal(lib.dir, path.join(fs.realpathSync(ctx.ro), "media-library"));
    assert.deepEqual(lib.list(), []);
    assert.equal(lib.get("missing"), null);
    assert.equal(fs.existsSync(path.join(ctx.ro, "media-library")), false,
      "construction/reads must not create the library dir");
  } finally { cleanup(ctx); }
});

test("media library: first write on a writable root creates dirs lazily", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-brain-wr-"));
  try {
    const root = path.join(base, "ws");
    const lib = createMediaLibrary({ root });
    assert.equal(fs.existsSync(root), false, "construction creates nothing");
    const item = lib.generateImage({ prompt: "icon" });
    assert.equal(item.kind, "image");
    assert.ok(fs.existsSync(path.join(root, "media-library", "index.json")));
    assert.equal(lib.list().length, 1);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test("tool registry: construction on a read-only root succeeds, reads stay clean", async () => {
  const ctx = readOnlyRoot();
  try {
    const reg = createToolRegistry({ root: ctx.ro });
    assert.ok(reg.list().length > 0);
    assert.equal(fs.existsSync(path.join(ctx.ro, "media-library")), false);
    assert.equal(fs.existsSync(path.join(ctx.ro, ".winkit-sandbox")), false);
    const listed = await reg.invoke("media.library", {}, { granted: ["fs:read"] });
    assert.equal(listed.outcome, "ok");
    assert.deepEqual(listed.result, { items: [] });
  } finally { cleanup(ctx); }
});

test("intelligence core + prepareRun: read-only toolRoot no longer falls back to legacy", async () => {
  const ctx = readOnlyRoot();
  try {
    const core = createIntelligenceCore({ toolRoot: ctx.ro });
    assert.equal(core.organs.toolRoot, ctx.ro);
    assert.ok(core.organs.tools.list().length > 0);
    const prep = await prepareRun({ task: "write update, verify 44/11",
      runId: "ro-brain", models: [{ id: "m1" }], env: {}, toolRoot: ctx.ro });
    assert.equal(prep.mode, "brain");
    assert.ok(prep.state.tools > 0);
  } finally { cleanup(ctx); }
});

test("resolveToolRoot: explicit wins; then calibrationHome, WINKIT_HOME, writable cwd, tmpdir", () => {
  const ctx = readOnlyRoot();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-brain-root-"));
  try {
    const wr = path.join(base, "wr");
    const wr2 = path.join(base, "wr2");
    fs.mkdirSync(wr);
    fs.mkdirSync(wr2);
    // Explicit toolRoot is honored as-is, even when read-only.
    assert.equal(resolveToolRoot({ toolRoot: ctx.ro, calibrationHome: wr,
      env: { WINKIT_HOME: wr2 }, cwd: wr }), ctx.ro);
    // calibrationHome beats WINKIT_HOME; WINKIT_HOME beats cwd.
    assert.equal(resolveToolRoot({ calibrationHome: wr,
      env: { WINKIT_HOME: wr2 }, cwd: ctx.ro }), wr);
    assert.equal(resolveToolRoot({ env: { WINKIT_HOME: wr2 }, cwd: ctx.ro }), wr2);
    assert.equal(resolveToolRoot({ env: {}, cwd: wr }), wr);
    if (!isRoot) {
      // Read-only WINKIT_HOME + read-only cwd (the production /opt/winkit
      // shape) falls through to a writable tmpdir instead of the cwd.
      assert.equal(resolveToolRoot({ env: { WINKIT_HOME: ctx.ro }, cwd: ctx.ro }),
        os.tmpdir());
      // With WINKIT_HOME read-only, the core's default root still lands on a
      // writable dir (writable cwd here; tmpdir when cwd is read-only too).
      const core = createIntelligenceCore({ env: { WINKIT_HOME: ctx.ro } });
      assert.doesNotThrow(() => fs.accessSync(core.organs.toolRoot, fs.constants.W_OK));
    }
  } finally {
    cleanup(ctx);
    fs.rmSync(base, { recursive: true, force: true });
  }
});
