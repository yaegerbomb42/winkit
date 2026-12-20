/**
 * Chaos: atomic writes must not leak temp files when they fail.
 *
 * Under disk-full / permission errors every failed save used to leave a
 * full-size `.tmp-*` copy behind, so a daemon retrying queue-snapshot
 * saves on a full disk made the disk fuller with each attempt.
 */
import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";
import { writeFileAtomicSync } from "../daemon/core/atomic-files.mjs";

const litter = (dir) => fs.readdirSync(dir).filter((f) => f.startsWith(".tmp-"));

test("failed rename (target is a non-empty directory) leaves no temp litter", () => {
  const dir = tmp("winkit-atomic-chaos-");
  const target = path.join(dir, "state.json");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "occupant"), "x");
  assert.throws(() => writeFileAtomicSync(target, "{}"));
  assert.deepEqual(litter(dir), []);
  // The pre-existing target is untouched.
  assert.equal(fs.readFileSync(path.join(target, "occupant"), "utf8"), "x");
});

test("repeated failures do not accumulate temp files", () => {
  const dir = tmp("winkit-atomic-chaos-");
  const target = path.join(dir, "state.json");
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, "occupant"), "x");
  for (let i = 0; i < 25; i++) {
    assert.throws(() => writeFileAtomicSync(target, "x".repeat(4096)));
  }
  assert.deepEqual(litter(dir), []);
});

test("successful write still lands with requested mode and no litter", () => {
  const dir = tmp("winkit-atomic-chaos-");
  const target = path.join(dir, "nested", "state.json");
  writeFileAtomicSync(target, "{\"ok\":true}");
  assert.equal(fs.readFileSync(target, "utf8"), "{\"ok\":true}");
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  assert.deepEqual(litter(path.dirname(target)), []);
});
