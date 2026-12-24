import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmp, daemon } from "./helpers.mjs";
import { writeFileAtomicSync } from "../daemon/core/atomic-files.mjs";

// Reliability hunt 2026-12-23 (queued from #882 closeout): atomicWrite in
// both public/winkit.mjs mirrors was writeFileSync(tmp) + rename with NO
// fsync at all, and writeFileAtomicSync (daemon/core, src atomic-write.ts,
// scripts/lib) fsynced the temp file but never the parent directory.
// Rename is atomic against a process crash, not against power loss: the
// directory entry itself can roll back, resurrecting the previous (or a
// zero-length) sessions/vault/scheduler/goals state after reboot even
// though the write "succeeded". Durable atomic write = fsync temp BEFORE
// rename + fsync parent dir AFTER rename. Directory fsync is best-effort
// (some filesystems/platforms refuse it; the rename has already landed,
// so failing the caller then would report failure for committed state).
// Durability cannot be observed in CI, so this guard pins the ordering
// in every mirror; behavior (content/mode/no litter) is exercised below.
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..", "..");
const surfaces = {
  "server public": path.join(here, "..", "public", "winkit.mjs"),
  "apps public": path.join(root, "apps", "winkit", "public", "winkit.mjs"),
  "server atomic-files": path.join(here, "..", "daemon", "core", "atomic-files.mjs"),
  "apps atomic-files": path.join(root, "apps", "winkit", "daemon", "core", "atomic-files.mjs"),
  "server atomic-write.ts": path.join(here, "..", "src", "lib", "server", "atomic-write.ts"),
  "apps atomic-write.ts": path.join(root, "apps", "winkit", "src", "lib", "server", "atomic-write.ts"),
  "server scripts atomic-write": path.join(here, "..", "scripts", "lib", "atomic-write.mjs"),
  "apps scripts atomic-write": path.join(root, "apps", "winkit", "scripts", "lib", "atomic-write.mjs"),
};

function sliceFn(src, marker) {
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `missing ${marker}`);
  const end = src.indexOf("\n}\n", start);
  assert.notEqual(end, -1, `unterminated ${marker}`);
  return src.slice(start, end + 3);
}

function assertDurableOrder(body, label) {
  const fsync = body.indexOf("fs.fsyncSync(");
  const rename = body.indexOf("fs.renameSync(");
  const dirSync = body.indexOf("fsyncDirSync(");
  assert.ok(fsync !== -1 && rename !== -1 && fsync < rename,
    `${label}: temp file is fsynced before rename`);
  assert.ok(dirSync !== -1 && dirSync > rename,
    `${label}: parent directory is fsynced after rename`);
}

const bodies = {};
for (const [name, file] of Object.entries(surfaces)) {
  test(`atomic fsync durability (${name})`, (t) => {
    if (!fs.existsSync(file)) { t.skip(`${name} tree absent (standalone checkout)`); return; }
    const src = fs.readFileSync(file, "utf8");
    const marker = name.includes("public")
      ? "export function atomicWrite(file, data) {"
      : "export function writeFileAtomicSync(";
    const body = sliceFn(src, marker);
    bodies[name] = body;
    assertDurableOrder(body, name);
    const helper = sliceFn(src, "function fsyncDirSync(");
    assert.ok(helper.includes('fs.openSync(dir, "r")') && helper.includes("fs.fsyncSync("),
      `${name}: fsyncDirSync opens the directory and fsyncs it`);
  });
}

test("atomicWrite body is byte-identical across public mirrors", (t) => {
  if (!bodies["server public"] || !bodies["apps public"]) { t.skip("mirror absent"); return; }
  assert.equal(bodies["apps public"], bodies["server public"]);
});

test("durable writes still land with content, mode, and no litter", () => {
  const dir = tmp("winkit-atomic-fsync-");
  const a = path.join(dir, "a.json");
  daemon.atomicWrite(a, "{\"ok\":true}");
  assert.equal(fs.readFileSync(a, "utf8"), "{\"ok\":true}");
  assert.equal(fs.statSync(a).mode & 0o777, 0o600);
  const b = path.join(dir, "nested", "b.json");
  writeFileAtomicSync(b, "{\"ok\":2}");
  assert.equal(fs.readFileSync(b, "utf8"), "{\"ok\":2}");
  assert.equal(fs.statSync(b).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes(".tmp")), []);
  assert.deepEqual(fs.readdirSync(path.dirname(b)).filter((f) => f.includes(".tmp")), []);
});
