// 97-rehearsal.test.mjs — fast fixture rehearsal (the REAL copy run is CLI-only).
// Run: node --test tests/rehearsal.test.mjs  (from apps/winkit)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, "..", "scripts", "rehearsal.mjs");
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "winkit-rh97-"));
  const home = path.join(root, "home");
  const put = (rel, c) => { const p = path.join(home, ...rel.split("/")); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
  put("sessions.json", JSON.stringify({ sess1: { digest: "x" } }));
  put("scheduler.json", JSON.stringify({ schedules: [] }));
  put("token", "op-token-97test");
  put("vault.enc", "vault97".repeat(8));
  put("auth.json", JSON.stringify({ users: [] }));
  put("providers.json", JSON.stringify({ profiles: [] }));
  put("runs/run0.ndjson", '{"seq":1,"t":1}\n');
  put("runs/run1.ndjson", '{"seq":1,"t":2}\n');
  put("workspaces/ws1/hello.txt", "hello rehearsal test\n");
  put("workspaces/ws1/big-data.bin", "B".repeat(5000));
  put("workspaces/ws1.home/.claude/projects/t.jsonl", '{"turn":9}\n');
  put("workspaces/ws1.home/.claude/settings.json", '{"hooks":{}}\n');
  put("workspaces/ws1.home/.config/chromium/Default/History", "hist97".repeat(6));
  put("workspaces/ws1.home/.config/chromium/component_crx_cache/c.bin", "x".repeat(8000));
  put("workspaces/ws1.home/.cache/junk.bin", "z".repeat(3000));
  put("workspaces/ws1.home/notes.txt", "vm notes 97test\n");
  return { root, home };
}
function treeHashes(dir) {
  const out = {};
  const walk = (cur, rel) => {
    for (const e of fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(cur, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) out[r] = sha(fs.readFileSync(p));
    }
  };
  walk(dir, "");
  return out;
}
const runCli = (args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 180000 });

test("plan mode: copy scope + exclusions asserted, zero writes to source", () => {
  const f = makeFixture();
  const before = treeHashes(f.home);
  const r = runCli(["plan", "--source-home", f.home, "--json"]);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.planOnly, true);
  assert.ok(out.plan.includedBytes > 0 && out.plan.includedBytes < out.plan.totalBytes, "cache exclusion shrinks the copy");
  const excl = Object.fromEntries(out.plan.excludedRoots.map((x) => [x.rel, x.bytes]));
  assert.equal(excl["workspaces/ws1.home/.config/chromium/component_crx_cache"], 8000);
  assert.equal(excl["workspaces/ws1.home/.cache"], 3000);
  assert.equal(fs.existsSync(path.join(f.home, "backups")), false);
  assert.deepEqual(treeHashes(f.home), before, "plan must be read-only");
});

test("fixture rehearsal: disaster -> compose -> boot, source untouched, temp cleaned", () => {
  const f = makeFixture();
  const before = treeHashes(f.home);
  const r = runCli(["rehearse", "--source-home", f.home, "--json"]);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const rep = JSON.parse(r.stdout);
  assert.equal(rep.ok, true);
  const byId = Object.fromEntries(rep.phases.map((p) => [p.id, p]));
  for (const id of ["plan-copy", "snapshot-copy", "ceremony-64", "ceremony-78", "retention-plan", "disaster-sim", "compose", "boot-check"]) {
    assert.equal(byId[id]?.status, "ok", `${id}: ${byId[id]?.detail}`);
  }
  assert.match(byId["retention-plan"].detail, /vmhome78/, "patched 51 must classify the vmhome store");
  assert.match(byId["disaster-sim"].detail, /remaining: backups/);
  assert.equal(rep.runsBefore, 2);
  assert.equal(rep.runsAfter, 2, "run journals restored count");
  assert.equal(rep.spotOk, true, "largest workspace file spot-hash");
  assert.equal(rep.sessionsBefore.sha256, rep.sessionsAfter.sha256, "sessions preserved byte-identical (pre-boot compare)");
  assert.equal(rep.realHomeUnchanged, true);
  assert.equal(rep.cleanup.gone, true);
  assert.equal(fs.existsSync(rep.tempRoot), false, "temp tree deleted");
  assert.deepEqual(treeHashes(f.home), before, "source fixture home untouched");
  // drill passphrase never printed: no `passphrase=<value>` shaped leak in the report
  // (bare sha256 hashes are expected and are not the passphrase — it is random per run and in-process only)
  assert.ok(!/passphrase["'=:\s]+[0-9a-f]{20,}/i.test(JSON.stringify(rep)), "no passphrase assignment leak in report JSON");
});
