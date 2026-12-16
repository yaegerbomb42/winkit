// Sprint 124 - CEILINGS REGRESSION PACK (BUILDER-124)
//
// Permanent fast cases for the ONE confirmed bug from the sprint ceiling-fuzz prototype (archived)
// (resolveProfileUpstream null-entry fallback crash) plus held-behavior guards
// for the ceilings/GPU/budget families that fuzzed clean.
// node:test style, also runnable directly:
//   node tests/ceiling-regression.test.mjs
//   node --test tests/ceiling-regression.test.mjs
//   node tests/ceiling-regression.test.mjs --selftest-buggy    (sensitivity proof)
//
// R124-1 asserts the SAFE post-patch behavior and FAILS on the current
// pre-patch daemon by design (failing-first; patch proposal in
// docs/sprint-archive/124-ceilingfuzz.md). All other cases pass now.
// Landing: copy to tests/ceiling-regression.test.mjs after applying the patch
// (imports ../public/winkit.mjs and ../shared/contexts.mjs resolve from both
// sprint/ and tests/). This pack seeds its own temp WINKIT_HOME before the
// dynamic daemon import, mirroring tests/helpers.mjs isolation.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "winkit124-reg-"));
process.env.WINKIT_HOME = tmpHome;
const providersPath = path.join(tmpHome, "providers.json");
const daemon = await import("../public/winkit.mjs");
const {
  resolveProfileUpstream, writeVault, computeCeilings, clampCompute, shmForMem,
  hostCpuReserve, planGpu, sessionCookie,
} = daemon;

test.after(() => fs.rmSync(tmpHome, { recursive: true, force: true }));

const VALID_W = { id: "w", owner: "local", label: "W", protocol: "anthropic", baseUrl: "https://w.example///", model: "mw" };
function writeProviders(obj) { fs.writeFileSync(providersPath, JSON.stringify(obj)); }

/* ── Shared assertion (real fn in tests, buggy fixture in selftest) ───────── */
function expectResolveNullEntrySafe(resolveFn) {
  writeProviders({ v: 1, profiles: { x: null, w: VALID_W }, active: { local: "w" } });
  const up = resolveFn(null, { owner: "bob" });
  assert.ok(up, "fallback must skip the null entry and resolve local active profile w");
  assert.equal(up.profileId, "w");
  assert.equal(up.baseUrl, "https://w.example"); // trailing slashes stripped
}

/* ── Buggy fixture: pre-fix fallback find((x) => x.owner === o) ───────────── */
function buggyResolve(data, profileId, owner) {
  let p = profileId ? data.profiles[profileId] : null;
  if (!p && !profileId) {
    const owners = owner ? [owner, "local"] : ["local", ...Object.keys(data.active)];
    for (const o of owners) {
      const id = data.active[o];
      const cand = id ? data.profiles[id] : Object.values(data.profiles).find((x) => x.owner === o);
      if (cand) { p = cand; break; }
    }
  }
  return p ? { profileId: p.id } : null;
}
function buggyResolveAdapter(profileId, opts) {
  const data = JSON.parse(fs.readFileSync(providersPath, "utf8"));
  return buggyResolve(data, profileId, opts && opts.owner);
}

function runSelftestBuggy() {
  const cases = [
    ["BUG resolveProfileUpstream null-entry fallback (buggy old find deref)", () => expectResolveNullEntrySafe(buggyResolveAdapter)],
  ];
  let detected = 0;
  for (const [name, fn] of cases) {
    try {
      fn();
      console.log(`FAIL sensitivity: ${name} unexpectedly PASSED against buggy fixture`);
    } catch (err) {
      detected++;
      const msg = String((err && err.message) || err).replace(/\s+/g, " ").slice(0, 160);
      console.log(`expected-failure detected: ${name} :: ${msg}`);
    }
  }
  if (detected === cases.length) {
    console.log(`sensitivity OK: ${detected}/${cases.length} buggy fixtures correctly fail the BUG assertions`);
    process.exit(0);
  }
  console.error(`sensitivity FAILED: only ${detected}/${cases.length} buggy fixtures detected`);
  process.exit(1);
}
if (process.argv.slice(2).includes("--selftest-buggy")) runSelftestBuggy();

/* ── R124-1 BUG: null profile entry must not crash fallback resolution ────── */
test("R124-1 BUG: resolveProfileUpstream skips null profile entries during owner fallback", () => {
  expectResolveNullEntrySafe(resolveProfileUpstream);
});

/* ── Held behaviors: profile-upstream decision table ──────────────────────── */
test("R124-2: resolveProfileUpstream explicit hit applies defaults + strips baseUrl slashes + vault secret", () => {
  writeProviders({ v: 1, profiles: { p1: { id: "p1", owner: "local", baseUrl: "https://api.example.com///" } }, active: {} });
  writeVault({ secrets: { "local:profile:p1": { value: "sk-p1" } } }, tmpHome);
  const up = resolveProfileUpstream("p1");
  assert.deepEqual(up, {
    profileId: "p1", label: null, providerId: null, protocol: "openai-chat",
    authScheme: "bearer", baseUrl: "https://api.example.com", apiKey: "sk-p1", model: "", tierModels: {},
  });
});

test("R124-3: resolveProfileUpstream unknown explicit id -> null (no fallback); falsy id -> owner/local active precedence", () => {
  writeProviders({ v: 1, profiles: {
    a1: { id: "a1", owner: "alice", baseUrl: "https://a.example", model: "ma" },
    l1: { id: "l1", owner: "local", baseUrl: "https://l.example", model: "ml" },
  }, active: { alice: "a1", local: "l1" } });
  assert.equal(resolveProfileUpstream("nope"), null);
  assert.equal(resolveProfileUpstream(null, { owner: "alice" }).profileId, "a1");
  assert.equal(resolveProfileUpstream(null, { owner: "carol" }).profileId, "l1"); // unknown owner -> local active
  assert.equal(resolveProfileUpstream("").profileId, "l1"); // falsy id -> local first
  assert.equal(resolveProfileUpstream("a1").model, "ma");
});

/* ── Held behaviors: ceilings boundaries (post-capNum semantics) ──────────── */
test("R124-4: computeCeilings garbage caps stay finite and ordered (capNum contract)", () => {
  for (const caps of [
    { hostCores: "abc", hostMemGb: "xyz" },
    { hostCores: NaN, hostMemGb: Infinity, engineNcpu: "8", engineMemGb: null },
    { hostCores: -4, hostMemGb: -16, engineNcpu: 0, engineMemGb: 0 },
    {},
  ]) {
    const c = computeCeilings(caps);
    assert.ok(Object.values(c).every(Number.isFinite), JSON.stringify(c));
    assert.ok(c.safeCpus >= 1 && c.safeCpus <= c.maxCpus && c.safeMemGb >= 2 && c.safeMemGb <= c.maxMemGb);
  }
  assert.deepEqual(computeCeilings({ hostCores: "8", hostMemGb: "32", engineNcpu: "8", engineMemGb: "32" }),
    { cpuReserve: 2, ramReserve: 8, engineOverhead: 0.5, safeCpus: 6, safeMemGb: 24, maxCpus: 8, maxMemGb: 32 });
});

test("R124-5: clampCompute bounds + shmForMem mem-derived bound + hostCpuReserve steps", () => {
  const a = clampCompute({ cpus: 999, memGb: 9999, swapGb: 9999, shmMb: 99999 }, { hostCores: 8, hostMemGb: 32, swapLimit: true });
  assert.ok(a.cpus >= 1 && a.cpus <= a.ceilings.safeCpus);
  assert.ok(a.memGb >= 2 && a.memGb <= a.ceilings.safeMemGb);
  assert.ok(a.swapGb >= 0 && a.swapGb <= a.memGb);
  assert.ok(a.shmMb >= 64 && a.shmMb <= 4096 && a.shmMb <= Math.floor(a.memGb * 512));
  assert.equal(shmForMem(8, 99999), 4096);
  assert.equal(shmForMem(2, 99999), 1024);
  assert.equal(hostCpuReserve(4), 1);
  assert.equal(hostCpuReserve(15), 2);
  assert.equal(hostCpuReserve(64), 9);
});

test("R124-6: planGpu decision-table spots (darwin strict/auto/sidecar, linux nvidia, wsl dxg)", () => {
  assert.equal(planGpu({ platform: "darwin" }, { gpuMode: "nvidia", gpuStrict: true }).backend, "error");
  assert.equal(planGpu({ platform: "darwin" }, { gpuMode: "auto" }).backend, "cpu");
  assert.equal(planGpu({ platform: "darwin", sidecarUrl: "http://localhost:17890" }, { gpuMode: "sidecar" }).backend, "metal-sidecar");
  assert.equal(planGpu({ platform: "linux", nvidia: true }, { gpuMode: "nvidia", gpuStrict: true }).backend, "nvidia");
  assert.equal(planGpu({ platform: "linux", wsl: true, dxg: true, wslLib: true }, { gpuMode: "dri" }).backend, "wsl-d3d12");
  assert.equal(planGpu({ platform: "linux" }, { gpuMode: "off" }).backend, "cpu");
});

test("R124-7 CHARACTERIZATION (O1 contract-boundary): sessionCookie NaN maxAgeSec emits literal Max-Age=NaN", () => {
  // Live caller passes no maxAgeSec (finite default). Flip if a future patch
  // finite-guards maxAgeSec in the builder.
  assert.ok(sessionCookie("tok", { secure: false, maxAgeSec: NaN }).includes("Max-Age=NaN"));
  assert.match(sessionCookie("tok", { secure: false }), /Max-Age=\d+;/);
});
