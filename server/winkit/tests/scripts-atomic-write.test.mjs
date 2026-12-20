// Predictable-temp symlink escape in scripts/ (#260/#272 fixed daemon/src
// only): "<file>.tmp" / "<file>.<pid>.tmp" writes follow a planted symlink,
// clobbering the outside target with vault/admin/token content and leaving
// the destination itself as a symlink out of the prefix.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomicSync } from "../scripts/lib/atomic-write.mjs";
import { writeHelperState } from "../scripts/lib/helper.mjs";
import { installKeepAlive, serviceUnitPath } from "../scripts/lib/service-unit.mjs";

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-scripts-atomic-"));

function plantPredictableTemps(file, outside) {
  fs.writeFileSync(outside, "ORIGINAL");
  for (const name of [`${file}.tmp`, `${file}.${process.pid}.tmp`]) {
    try { fs.symlinkSync(outside, name); } catch (e) { if (e.code !== "EEXIST") throw e; }
  }
}

test("scripts atomic write never follows planted predictable-temp symlinks", () => {
  const dir = tmpDir();
  const outside = path.join(dir, "outside.txt");
  const file = path.join(dir, "vault.enc");
  plantPredictableTemps(file, outside);
  writeFileAtomicSync(file, "SECRET-DATA", { mode: 0o600 });
  assert.equal(fs.readFileSync(outside, "utf8"), "ORIGINAL");
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(file, "utf8"), "SECRET-DATA");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // No leaked random temps beside the destination + planted links.
  const leftovers = fs.readdirSync(dir).filter((n) => n.startsWith(".tmp-"));
  assert.deepEqual(leftovers, []);
});

test("writeHelperState survives a planted helper.json.<pid>.tmp symlink", () => {
  const dir = tmpDir();
  const outside = path.join(dir, "outside.txt");
  plantPredictableTemps(path.join(dir, "helper.json"), outside);
  const file = writeHelperState(dir, { ok: true });
  assert.equal(fs.readFileSync(outside, "utf8"), "ORIGINAL");
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).ok, true);
});

test("installKeepAlive survives a planted unit.<pid>.tmp symlink", () => {
  const home = tmpDir();
  const unitPath = serviceUnitPath("linux", home);
  fs.mkdirSync(path.dirname(unitPath), { recursive: true });
  const outside = path.join(home, "outside.txt");
  plantPredictableTemps(unitPath, outside);
  const r = installKeepAlive({ prefix: home }, { platform: "linux", homeDir: home, exec: () => ({ ok: true }) });
  assert.equal(r.unitPath, unitPath);
  assert.equal(fs.readFileSync(outside, "utf8"), "ORIGINAL");
  assert.equal(fs.lstatSync(unitPath).isSymbolicLink(), false);
  assert.match(fs.readFileSync(unitPath, "utf8"), /\[Unit\]/);
});
