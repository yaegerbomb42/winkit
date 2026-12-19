import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { daemon, tmp } from "./helpers.mjs";

const {
  workspaceDirsFresh, workspaceFreshness, claimPoolContainer, runnerCapabilities,
  makeReleaseOnce, assertRunNotStopped, childEnvAllowlist, RunRegistry,
  startRunnerProxy, lifecycleRoute, loadOrCreateVncPassword, vncPasswordFile,
} = daemon;
const auto = await import("../src/lib/autoCompute.ts");
const ig = await import("../src/lib/ignition.ts");
const daemonSrc = fs.readFileSync(new URL("../public/winkit.mjs", import.meta.url), "utf8");

test("C1: reconcileVm cold-create has no run-scoped undefined identifiers", () => {
  const seg = daemonSrc.slice(daemonSrc.indexOf("async function reconcileVm"), daemonSrc.indexOf("/* ── GPU fallback persistence ── */"));
  assert.ok(seg.includes("await startSecretProxy(w)"), "lifecycle-owned proxy startup restored");
  for (const bad of ["registry.release(runId)", "journal.append", "journal.finish", "return json(res,", 'mode !== "runner"']) {
    assert.ok(!seg.includes(bad), "reconcileVm must not reference " + bad);
  }
  // Failed reconcile leaves truthful VM state, not "starting" forever.
  assert.match(daemonSrc, /if \(w\.vm === "starting" \|\| w\.vm === "building"\) w\.vm = "off";/);
});

test("C2: uploads contents and unreadable dirs block pool adoption (fail closed)", () => {
  assert.equal(workspaceDirsFresh({ work: ["uploads"], home: [], run: [], uploads: [] }).fresh, true);
  const withUpload = workspaceDirsFresh({ work: ["uploads"], home: [], run: [], uploads: ["doc.pdf"] });
  assert.equal(withUpload.fresh, false);
  assert.match(withUpload.reasons.join(","), /uploads has files/);
  assert.equal(workspaceDirsFresh({ work: [], home: [], run: [], unreadable: ["work"] }).fresh, false);
});

function claimFixture() {
  const root = tmp("winkit-lifecycle-pool-");
  const w = {
    id: "tenant1", name: "winkit-vm-tenant1",
    work: path.join(root, "ws", "tenant1"),
    homeDir: path.join(root, "ws", "tenant1.home"),
    runDir: path.join(root, "run", "tenant1"),
    vncPassword: "pw", vncHostPort: 0,
  };
  fs.mkdirSync(path.join(w.work, "uploads"), { recursive: true });
  fs.mkdirSync(w.homeDir, { recursive: true });
  fs.mkdirSync(w.runDir, { recursive: true });
  const slotRoot = path.join(root, "pool", "slot-1");
  const s = {
    slot: 1, id: "pool-1", name: "winkit-pool-1", state: "claimable",
    readyAt: Date.now(), immutableHash: "hash-a", hostPort: 16081,
    root: slotRoot, work: path.join(slotRoot, "work"),
    homeDir: path.join(slotRoot, "home"), runDir: path.join(slotRoot, "run"),
  };
  fs.mkdirSync(path.join(s.work, "uploads"), { recursive: true });
  fs.mkdirSync(s.homeDir, { recursive: true });
  fs.mkdirSync(s.runDir, { recursive: true });
  const pw = loadOrCreateVncPassword(s.runDir);
  fs.writeFileSync(path.join(s.runDir, "vnc.pass"), vncPasswordFile(pw));
  return { root, w, s, slots: new Map([[1, s]]) };
}
const okRunner = async () => ({ ok: true, out: "", err: "" });
const claimOpts = (slots, runner = okRunner) => ({ hash: "hash-a", runner, slots, config: { size: 2, ttlMs: 60_000 }, refill: () => {} });

test("C2: workspace with only uploads is never adopted over", async () => {
  const { w, s, slots } = claimFixture();
  fs.writeFileSync(path.join(w.work, "uploads", "only-doc.txt"), "user data");
  assert.equal(workspaceFreshness(w).fresh, false);
  const claimed = await claimPoolContainer(w, claimOpts(slots));
  assert.equal(claimed, null);
  assert.equal(s.state, "claimable");
  assert.equal(fs.readFileSync(path.join(w.work, "uploads", "only-doc.txt"), "utf8"), "user data");
});

test("C2: failed adoption rolls back transactionally, originals restored, no backups left", async () => {
  const { root, w, s, slots } = claimFixture();
  fs.rmSync(s.homeDir, { recursive: true, force: true }); // second dir move will throw
  const claimed = await claimPoolContainer(w, claimOpts(slots));
  assert.equal(claimed, null);
  assert.equal(s.state, "claimable");
  assert.ok(fs.existsSync(path.join(w.work, "uploads")), "original work dir restored");
  assert.ok(fs.existsSync(path.join(s.work, "uploads")), "slot work dir rolled back");
  const leftovers = [];
  const walk = (d) => { for (const n of fs.readdirSync(d)) { if (n.includes("winkit-claim-backup")) leftovers.push(n); const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); } };
  walk(root);
  assert.deepEqual(leftovers, [], "no claim backups remain after rollback");
});

test("H1: releaseOnce releases exactly once and clears gateway config only at zero", () => {
  const registry = new RunRegistry(3);
  const run = { runId: "r1", isolation: { kind: "workspace", cwd: "/workspace" }, sessionId: null };
  assert.equal(registry.reserve(run).ok, true);
  const w = { id: "default", run, secrets: { x: 1 }, pendingNudges: [1] };
  const state = { running: true };
  const workspaces = new Map([["default", { ...w, runs: registry }]]);
  // activeRuns reads w.runs/w.run; give the map entry the registry-backed shape.
  workspaces.get("default").run = run;
  const release = makeReleaseOnce({ registry, w, runId: "r1", state, workspaces });
  assert.equal(release(), true);
  assert.equal(registry.size, 0);
  assert.equal(w.run, null);
  assert.equal(w.secrets, null);
  assert.deepEqual(w.pendingNudges, []);
  assert.equal(release(), false, "second release is a no-op");
  assert.equal(release.released(), true);
});

test("H2: stop before spawn throws a 409 stopped error", () => {
  assert.throws(() => assertRunNotStopped({ stopRequested: true }), (e) => e.code === "stopped" && e.status === 409);
  assert.throws(() => assertRunNotStopped({ stopRequested: false }, true, true), /stopped before start/);
  assertRunNotStopped({ stopRequested: false }, true, false);
  assertRunNotStopped({ stopRequested: false }, false, true); // detached ignores client close
  // startRun checks immediately before spawn, not only during setup.
  const seg = daemonSrc.slice(daemonSrc.indexOf("async function startRun"), daemonSrc.indexOf("export function writePromptToStdin"));
  assert.ok(seg.indexOf("assertNotStopped();\n    let proc;") > 0, "pre-spawn cancellation check present");
  assert.ok(!seg.includes("await startSecretProxy(w);\n\n  state.running"), "runner mode must not start the VM proxy unconditionally");
});

test("H4: capabilities derive from mounted tools / established transport only", () => {
  assert.equal(runnerCapabilities("runner", { vmAttached: true }).computerUse, false, "attached VM alone is not computer-use for a runner");
  assert.equal(runnerCapabilities("runner", { vmAttached: true }).liveView, true);
  assert.equal(runnerCapabilities("vm", false).computerUse, false);
  assert.equal(runnerCapabilities("vm", { vmAttached: true, computerTransport: true }).computerUse, true);
  assert.equal(runnerCapabilities("runner", { mountedTools: ["winkit-contexts"] }).computerUse, false);
  assert.equal(runnerCapabilities("runner", { mountedTools: ["computer"] }).computerUse, true);
});

test("child env allowlist strips daemon secrets, keeps runtime basics + extras", () => {
  const env = childEnvAllowlist(
    { PATH: "/usr/bin", HOME: "/home/x", ANTHROPIC_API_KEY: "sk-secret", WINKIT_VAULT_KEY: "nope", GH_TOKEN: "nope" },
    { ANTHROPIC_BASE_URL: "http://127.0.0.1:1/anthropic", WINKIT_PROXY_TOKEN: "proxy-only" },
  );
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.WINKIT_VAULT_KEY, undefined);
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.WINKIT_PROXY_TOKEN, "proxy-only");
  assert.ok(!daemonSrc.includes("env: { ...process.env"), "no child inherits the full daemon env");
});

test("proxy startup coalesces concurrent runner-proxy starts into one listener", async () => {
  const root = tmp("winkit-lifecycle-proxy-");
  const w = { id: "default", work: root, runDir: root, proxyToken: "tok", secrets: {} };
  const [a, b, c] = await Promise.all([startRunnerProxy(w), startRunnerProxy(w), startRunnerProxy(w)]);
  assert.ok(a > 0);
  assert.equal(a, b);
  assert.equal(b, c);
  const server = w.runnerProxyServer;
  await new Promise((r) => server.close(r));
});

test("lifecycle lock loser does not clear the owner's busy flag", async () => {
  const w = { id: "lock-test-" + Date.now(), busy: "" };
  const fakeRes = () => ({ writableEnded: false, writeHead() {}, write() {}, end() { this.writableEnded = true; } });
  let releaseOwner;
  const owner = lifecycleRoute(w, fakeRes(), async () => {
    w.busy = "start";
    await new Promise((r) => { releaseOwner = r; });
  });
  await new Promise((r) => setTimeout(r, 10));
  await lifecycleRoute(w, fakeRes(), async () => { throw new Error("loser must not run"); });
  assert.equal(w.busy, "start", "409 loser left owner's busy flag intact");
  releaseOwner();
  await owner;
  assert.equal(w.busy, "", "owner clears busy when done");
});

test("H3: runner-ready daemon never auto-boots a VM; funnel compute done headlessly", () => {
  assert.equal(auto.decideAutoBoot({ link: "online", vm: "off", userStopped: false, attempted: false, runnerEnabled: true }), "ready");
  assert.equal(auto.decideAutoBoot({ link: "online", vm: "off", userStopped: false, attempted: false, runnerEnabled: false }), "start");
  assert.deepEqual(
    ig.derivedDone({ hasProvider: true, linkOnline: true, vmRunning: false, runnerReady: true, hasRun: false }),
    ["provider", "compute"],
  );
  const ws = fs.readFileSync(new URL("../src/components/Workspace.tsx", import.meta.url), "utf8");
  assert.match(ws, /runnerReady = !!state\?\.runner\?\.runnerEnabled/);
  assert.match(ws, /setPendingAttachments\(atts\)/, "attachments preserved while configuration incomplete");
  assert.match(ws, /void onSend\(prompt, atts\)/, "pending send replays attachments");
});
