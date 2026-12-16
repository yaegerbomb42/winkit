// BUILDER-77 tests: node --test tests/vmboot.test.mjs
// Preflight logic with injected runners + a fake `docker` stub script on PATH.
// The REAL VM boot is exercised manually via CLI (see 77-vmboot.md), never here.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  runChecks, defaultRunner, inspectContainer, removeExactDrillContainer,
  execInDrillVm, listWinkitContainers, parseArgs, DRILL_CONTAINER,
} from "../scripts/vmboot.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tmpRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "winkit77-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseDeps(overrides = {}) {
  return {
    run: async () => ({ ok: true, code: 0, out: "", err: "" }),
    portFree: async () => true,
    diskFreeBytes: () => 10 * 1024 * 1024 * 1024,
    expectedImage: "winkit-vm:0123456789",
    expectedImageError: null,
    port: 17995,
    diskPath: os.tmpdir(),
    daemonEntry: path.join(REPO, "public", "winkit.mjs"),
    chainScripts: {},
    ...overrides,
  };
}

test("runChecks: no docker CLI -> NO-GO", async () => {
  const deps = baseDeps({
    run: async () => ({ ok: false, code: -1, out: "", err: "spawn docker ENOENT" }),
  });
  const r = await runChecks(deps);
  assert.equal(r.verdict, "NO-GO");
  assert.equal(r.checks.find((c) => c.id === "docker-cli").result, "NO-GO");
  assert.equal(r.checks.find((c) => c.id === "docker-daemon").result, "NO-GO");
});

test("runChecks: docker up but exact image absent -> SKIP-NO-IMAGE (never GO)", async () => {
  const deps = baseDeps({
    run: async (cmd, args) => {
      if (args[0] === "--version") return { ok: true, code: 0, out: "Docker version fake", err: "" };
      if (args[0] === "info") return { ok: true, code: 0, out: "29.2.1", err: "" };
      if (args[0] === "images") return { ok: true, code: 0, out: "winkit-vm:aaaaaaaaaa\nghcr.io/yaegerbomb42/winkit-desktop:bbbbbbbbbb\n", err: "" };
      return { ok: false, code: 1, out: "", err: "unexpected" };
    },
  });
  const r = await runChecks(deps);
  assert.equal(r.verdict, "SKIP-NO-IMAGE");
  const img = r.checks.find((c) => c.id === "vm-image");
  assert.equal(img.result, "SKIP");
  assert.match(img.detail, /winkit-vm:0123456789 absent/);
  assert.match(img.detail, /never build/);
  assert.deepEqual(r.imagesFound, ["winkit-vm:aaaaaaaaaa", "ghcr.io/yaegerbomb42/winkit-desktop:bbbbbbbbbb"]);
});

test("runChecks: happy path with exact image -> GO", async () => {
  const deps = baseDeps({
    run: async (cmd, args) => {
      if (args[0] === "--version") return { ok: true, code: 0, out: "Docker version fake", err: "" };
      if (args[0] === "info") return { ok: true, code: 0, out: "29.2.1", err: "" };
      if (args[0] === "images") return { ok: true, code: 0, out: "winkit-vm:0123456789\nother:latest\n", err: "" };
      return { ok: false, code: 1, out: "", err: "unexpected" };
    },
  });
  const r = await runChecks(deps);
  assert.equal(r.verdict, "GO");
  assert.ok(r.checks.every((c) => c.result === "GO"), JSON.stringify(r.checks));
});

/* ------- fake docker stub script on PATH ------- */

function writeStubDocker(t) {
  const root = tmpRoot(t);
  const binDir = path.join(root, "bin");
  const stateDir = path.join(root, "docker-state");
  fs.mkdirSync(path.join(stateDir, "containers"), { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  const lines = [
    "#!/bin/sh",
    'STATE_DIR="${FAKE_DOCKER_DIR:?}"',
    'case "$1" in',
    '  --version) echo "Docker version fake-29.0" ;;',
    '  info) echo "29.2.1" ;;',
    '  images) cat "$STATE_DIR/images.txt" 2>/dev/null ;;',
    '  inspect)',
    '    name="$2"',
    '    if [ -f "$STATE_DIR/containers/$name.json" ]; then cat "$STATE_DIR/containers/$name.json"; else echo "Error: No such object: $name" >&2; exit 1; fi ;;',
    '  exec)',
    '    name="$2"',
    '    if [ -f "$STATE_DIR/containers/$name.json" ]; then echo "fake-vm-host"; echo "drill77 workspace marker"; else echo "Error: No such container: $name" >&2; exit 1; fi ;;',
    '  ps)',
    '    if [ -f "$STATE_DIR/ps.txt" ]; then cat "$STATE_DIR/ps.txt"; fi ;;',
    '  rm)',
    '    echo "rm $*" >> "$STATE_DIR/calls.log"',
    '    rm -f "$STATE_DIR/containers/$3.json"',
    '    echo "$3" ;;',
    '  *) echo "fake docker: unsupported $*" >&2; exit 1 ;;',
    "esac",
    "",
  ];
  const stubPath = path.join(binDir, "docker");
  fs.writeFileSync(stubPath, lines.join("\n"), { mode: 0o755 });
  fs.chmodSync(stubPath, 0o755);
  const runner = (cmd, args, opts = {}) => defaultRunner(cmd, args, {
    ...opts,
    env: { ...process.env, PATH: binDir + path.delimiter + (process.env.PATH || ""), FAKE_DOCKER_DIR: stateDir },
  });
  const seed = (name, { id, status = "running", running = true, labelWs = "drill77", inspectName = null } = {}) => {
    const obj = [{
      Id: id || ("id-" + name),
      Name: "/" + (inspectName || name),
      Config: { Image: "winkit-vm:0123456789", Labels: { "com.winkit.workspace": labelWs } },
      State: { Status: status, Running: running, Paused: false },
    }];
    fs.writeFileSync(path.join(stateDir, "containers", `${name}.json`), JSON.stringify(obj));
  };
  return { root, binDir, stateDir, runner, seed };
}

test("stub docker on PATH: preflight GO, exact-name cleanup removes only drill77, default untouched", async (t) => {
  const stub = writeStubDocker(t);
  fs.writeFileSync(path.join(stub.stateDir, "images.txt"), "winkit-vm:0123456789\nother:latest\n");
  stub.seed(DRILL_CONTAINER, { id: "aaa-drill77-id", status: "running", running: true });
  stub.seed("winkit-vm-default", { id: "zzz-default-id", status: "exited", running: false, labelWs: "default" });
  fs.writeFileSync(path.join(stub.stateDir, "ps.txt"), "winkit-vm-default|Exited (143) 2 days ago|zzz-default\nwinkit-vm-drill77|Up 1 minute|aaa-drill\n");

  const pf = await runChecks(baseDeps({ run: stub.runner }));
  assert.equal(pf.verdict, "GO", JSON.stringify(pf.checks));

  const beforeDefault = await inspectContainer(stub.runner, "winkit-vm-default");
  assert.equal(beforeDefault.exists, true);

  const exec = await execInDrillVm(stub.runner, "hostname; cat /workspace/DRILL77.md");
  assert.equal(exec.ok, true);
  assert.ok(exec.out.includes("drill77 workspace marker"));

  const removed = await removeExactDrillContainer(stub.runner);
  assert.equal(removed.removed, true);
  assert.equal(removed.id, "aaa-drill77-id");

  const afterDrill = await inspectContainer(stub.runner, DRILL_CONTAINER);
  assert.equal(afterDrill.exists, false);
  const afterDefault = await inspectContainer(stub.runner, "winkit-vm-default");
  assert.equal(afterDefault.exists, true, "winkit-vm-default must still exist");
  assert.equal(afterDefault.id, "zzz-default-id");
  assert.equal(afterDefault.status, "exited");

  const calls = fs.readFileSync(path.join(stub.stateDir, "calls.log"), "utf8");
  assert.ok(calls.includes(`rm -f ${DRILL_CONTAINER}`), `calls.log should show exact rm:\n${calls}`);
  assert.ok(!calls.includes("winkit-vm-default"), `rm must never name winkit-vm-default:\n${calls}`);

  const listed = await listWinkitContainers(stub.runner);
  assert.ok(listed.some((c) => c.name === "winkit-vm-default"));
});

test("exact-name guard: inspect name/label mismatch refuses rm and removes nothing", async (t) => {
  const stub = writeStubDocker(t);
  stub.seed(DRILL_CONTAINER, { id: "evil-id", inspectName: "winkit-vm-other", labelWs: "something-else" });
  await assert.rejects(() => removeExactDrillContainer(stub.runner), /refusing rm/);
  assert.ok(fs.existsSync(path.join(stub.stateDir, "containers", `${DRILL_CONTAINER}.json`)), "container file must remain");
  const callsPath = path.join(stub.stateDir, "calls.log");
  assert.ok(!fs.existsSync(callsPath) || !fs.readFileSync(callsPath, "utf8").includes("rm"), "no rm call may be issued");
});

test("parseArgs: preflight flag, vm timeout default, argv passphrase refused", () => {
  const d = parseArgs([]);
  assert.equal(d.preflightOnly, false);
  assert.equal(d.vmTimeoutSec, 600);
  assert.equal(parseArgs(["--preflight-only"]).preflightOnly, true);
  assert.throws(() => parseArgs(["--passphrase", "x"]), /refused/);
  assert.throws(() => parseArgs(["--passphrase=x"]), /refused/);
  assert.throws(() => parseArgs(["--port", "0"]), /--port/);
});
