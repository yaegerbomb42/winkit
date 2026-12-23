import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Mirror audit 2026-12-23 (CEO1 lane/vmstart-wedge-1045, queued after #800
// "remaining public/winkit.mjs mirror drift audit"; 526 common fns, 106
// differ at 5e48ab4, most intentional server superset): two failure-path
// drifts where apps is strictly worse than server.
// 1. vmStartInner: server wraps reconcileVm so a throw resets
//    w.vm "starting"/"building" -> "off"; apps let the throw escape with
//    w.vm still "starting", so the workspace claims to be starting forever
//    (queued candidate "vmStartInner vm=starting wedge in apps").
// 2. atomicWrite: server unlinks the pid tmp file when write/rename fails;
//    apps leaks "<file>.<pid>.tmp" on every failed write (vault/session/
//    scheduler writes share this helper), accumulating stale tmp files in
//    ~/.winkit over a 24/7 run. Server also exports it; apps did not.
// Fix is byte-identical server ports of both functions into apps.
process.env.WINKIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-vmstart-home-"));
const daemon = await import("../../../apps/winkit/public/winkit.mjs");

function extractFn(file, name) {
  const src = fs.readFileSync(file, "utf8");
  const m = src.match(new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`, "m"));
  assert.ok(m, `${name} not found in ${file}`);
  let i = src.indexOf("{", m.index + m[0].length);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) return src.slice(m.index, j + 1);
  }
  throw new Error(`unbalanced ${name} in ${file}`);
}

const serverFile = new URL("../public/winkit.mjs", import.meta.url).pathname;
const appsFile = new URL("../../../apps/winkit/public/winkit.mjs", import.meta.url).pathname;

test("apps vmStartInner is byte-identical to server (starting-wedge guard)", () => {
  const apps = extractFn(appsFile, "vmStartInner");
  const server = extractFn(serverFile, "vmStartInner");
  assert.equal(apps, server);
  assert.match(apps, /if \(w\.vm === "starting" \|\| w\.vm === "building"\) w\.vm = "off";/);
});

test("apps atomicWrite is exported and byte-identical to server", () => {
  assert.equal(typeof daemon.atomicWrite, "function");
  assert.equal(extractFn(appsFile, "atomicWrite"), extractFn(serverFile, "atomicWrite"));
});

test("apps atomicWrite: success writes 0600, failure leaves no tmp behind", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-atomic-"));
  const target = path.join(dir, "state.json");
  daemon.atomicWrite(target, "{\"ok\":true}\n");
  assert.equal(fs.readFileSync(target, "utf8"), "{\"ok\":true}\n");
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  // Renaming a file over a non-empty directory fails; the pid tmp must be
  // cleaned up, not leaked next to the target.
  const blocked = path.join(dir, "blocked");
  fs.mkdirSync(blocked);
  fs.writeFileSync(path.join(blocked, "keep"), "x");
  assert.throws(() => daemon.atomicWrite(blocked, "data"));
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);
});
