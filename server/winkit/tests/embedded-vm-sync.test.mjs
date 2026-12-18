import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import "./helpers.mjs";

const daemon = await import("../public/winkit.mjs");

const VM_DIR = path.resolve(import.meta.dirname, "..", "vm");
const VM_FILES = ["winkit_daemon.py", "computer-mcp.cjs", "browser-mcp.cjs", "plugins-mcp.cjs", "contexts-mcp.cjs", "library-mcp.cjs", "models-mcp.cjs", "connectors-mcp.cjs", "pretool-hook.cjs", "scene.cjs", "verified.cjs", "authority.cjs", "browser-fast.cjs", "fast-tools.cjs"];

test("embedded fallback VM scripts match the real vm/ sources", () => {
  for (const name of VM_FILES) {
    const disk = fs.readFileSync(path.join(VM_DIR, name), "utf8");
    assert.equal(daemon.EMBEDDED_VM_FILES[name], disk, name + " is stale; run `node scripts/sync-embedded-vm.mjs`");
  }
  assert.deepEqual(Object.keys(daemon.EMBEDDED_VM_FILES).sort(), [...VM_FILES].sort());
});
