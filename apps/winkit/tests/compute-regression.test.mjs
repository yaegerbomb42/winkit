// Regression pack landed from sprint/33 (fuzz-found bugs: darwin GPU strict, NaN caps);
// see sprint/19-fuzz.md + sprint/33-regression.md for provenance.
//
// Permanent, fast regression cases for the two bugs found by sprint/19-fuzz.mjs
// (see sprint/19-fuzz.md), written in node:test style. Runnable directly or
// under the test runner:
//   node tests/compute-regression.test.mjs                      (R3 mini-fuzz --iters default 300)
//   node tests/compute-regression.test.mjs --iters 1000         (larger R3 campaign)
//   node --test tests/compute-regression.test.mjs
//   node tests/compute-regression.test.mjs --selftest-buggy     (sensitivity proof, see below)
//
// Cases:
//   R1 darwin strict GPU   - planGpu strict-mode miss must return backend "error"
//                            on darwin too (was: silent cpu fallback, pre-fix).
//   R2 NaN caps            - computeCeilings/clampCompute must stay finite for
//                            garbage caps (was: NaN ceilings/cpus, pre-fix).
//   R3 invariants subset   - fixed-seed mini-fuzz asserting the core invariants
//                            that held in sprint-19 (mem/swap/shm bounds, notes,
//                            thermal factor bounds) plus R2 finiteness. < 5 s.
//
// Sensitivity proof: --selftest-buggy runs the SAME R1/R2 assertion helpers
// against inline reimplementations of the OLD (buggy) logic copied below as
// fixtures. Each buggy fixture is expected to FAIL its assertion; detecting
// all of them prints "sensitivity OK" and exits 0. These expected failures
// are never counted as suite failures. If a buggy fixture unexpectedly
// passes, the selftest exits 1 (the assertion has gone insensitive).
//
// Landing note (for the orchestrator): to promote into the ts-loader harness
// as tests/compute-regression.test.mjs, switch the static import below to the
// existing pattern in tests/helpers.mjs (lines 5-10: tmp WINKIT_HOME, then
// `export const daemon = await import("../public/winkit.mjs")`) and call
// daemon.planGpu / daemon.computeCeilings / ... exactly as other tests do
// (e.g. tests/gradient.test.mjs:3 `import { daemon } from "./helpers.mjs"`).
// From tests/ the relative path "../public/winkit.mjs" is unchanged.

import { test } from "node:test";
import assert from "node:assert/strict";
import { planGpu, computeCeilings, clampCompute, ThermalGovernor, hostCpuReserve } from "../public/winkit.mjs";

/* ── CLI ──────────────────────────────────────────────────────────────────── */
const argv = process.argv.slice(2);
const selftestBuggy = argv.includes("--selftest-buggy");
function optInt(name, dflt) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    let v = null;
    if (a === name) v = argv[i + 1];
    else if (a.startsWith(name + "=")) v = a.slice(name.length + 1);
    if (v !== null) {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) { console.error(`invalid ${name}: ${v}`); process.exit(2); }
      return n;
    }
  }
  return dflt;
}
const R3_ITERS = optInt("--iters", 300);
const R3_SEED = optInt("--seed", 42);

// Repro stringify that preserves NaN/Infinity/undefined instead of null/omission.
function repro(v) {
  return JSON.stringify(v, (k, val) => {
    if (typeof val === "number" && !Number.isFinite(val)) return `$${val}`;
    if (val === undefined) return "$undefined";
    return val;
  });
}

/* ── Shared R1/R2 assertion helpers (real fns in tests, buggy fixtures in selftest) ── */
function expectDarwinStrictError(planFn) {
  assert.equal(planFn({ platform: "darwin" }, { gpuMode: "nvidia", gpuStrict: true }).backend, "error");
  assert.equal(planFn({ platform: "darwin" }, { gpuMode: "dri", gpuStrict: true }).backend, "error");
  assert.equal(planFn({ platform: "darwin" }, { gpuMode: "sidecar", gpuStrict: true }).backend, "error");
}
function expectCeilingsFinite(caps) {
  const c = computeCeilings(caps);
  for (const [k, v] of Object.entries(c)) assert.ok(Number.isFinite(v), `${k} must be finite, got ${v} for caps=${repro(caps)}`);
  assert.ok(c.safeCpus >= 1, `safeCpus >= 1 for caps=${repro(caps)}`);
  assert.ok(c.safeMemGb >= 2, `safeMemGb >= 2 for caps=${repro(caps)}`);
  assert.ok(c.safeCpus <= c.maxCpus, `safeCpus <= maxCpus for caps=${repro(caps)}`);
  assert.ok(c.safeMemGb <= c.maxMemGb, `safeMemGb <= maxMemGb for caps=${repro(caps)}`);
  return c;
}
function expectFiniteClampedCpus(clampFn) {
  const a = clampFn({ cpus: 4, memGb: 8, swapGb: 2, shmMb: 512 }, { hostCores: "abc", hostMemGb: 32 });
  const cpus = typeof a === "number" ? a : a.cpus;
  assert.ok(Number.isFinite(cpus), `clamped cpus must be finite, got ${cpus}`);
  assert.ok(cpus > 0, `clamped cpus must be > 0, got ${cpus}`);
}

/* ── Buggy fixtures: OLD pre-fix logic, copied to prove sensitivity ─────────
 * Fixture 1 (planGpu darwin branch, pre-fix winkit.mjs:737-741 + strict :765):
 * darwin returned cpu before the strict check could fire. Only the darwin
 * branch is reproduced; the selftest only calls darwin strict cases. */
function buggyPlanGpu(hw, req = {}) {
  const mode = req.gpuMode || "auto";
  if (mode === "off" || mode === "cpu") return { backend: "cpu", args: [], env: {} };
  const wantSidecar = mode === "auto" || mode === "sidecar";
  if (hw.platform === "darwin") {
    const url = req.hostSidecarUrl || hw.sidecarUrl;
    if (wantSidecar && url) return { backend: "metal-sidecar", args: [], env: { WINKIT_GPU_SIDECAR_URL: url } };
    return { backend: "cpu", args: [], env: { LIBGL_ALWAYS_SOFTWARE: "1" }, fallbackReason: mode === "auto" ? undefined : "no Metal sidecar reachable" };
  }
  return { backend: "cpu", args: [], env: { LIBGL_ALWAYS_SOFTWARE: "1" } };
}

/* Fixture 2 (computeCeilings, pre-fix winkit.mjs:605-617): `caps.x || fallback`
 * then Math.max(1, ...) — a truthy non-numeric string coerces to NaN. */
function buggyComputeCeilings(caps, req = {}) {
  const hostCores = Math.max(1, caps.hostCores || 1);
  const engineNcpu = Math.max(1, caps.engineNcpu || hostCores);
  const hostMemGb = Math.max(1, caps.hostMemGb || 1);
  const engineMemGb = Math.max(0.5, caps.engineMemGb || hostMemGb);
  const sidecar = Math.max(0, Number(req.sidecarMemReserveGb) || 0);
  const cpuReserve = hostCpuReserve(hostCores);
  const ramReserve = Math.max(4, Math.ceil(hostMemGb * 0.25));
  const engineOverhead = caps.vmBacked ? 1 : 0.5;
  const safeCpus = Math.max(1, Math.min(hostCores - cpuReserve, engineNcpu));
  const safeMem = Math.max(2, Math.floor(Math.min(hostMemGb - ramReserve - sidecar, engineMemGb - engineOverhead) * 2) / 2);
  const maxCpus = Math.max(1, Math.min(hostCores, engineNcpu));
  const maxMem = Math.max(2, Math.floor(Math.min(hostMemGb - sidecar, engineMemGb) * 2) / 2);
  return { cpuReserve, ramReserve, engineOverhead, safeCpus, safeMemGb: safeMem, maxCpus, maxMemGb: maxMem };
}

/* Fixture 3 (clampCompute cpus path, pre-fix winkit.mjs:631-639): same ceiling
 * NaN flows straight into the clamped cpus. */
function buggyClampCpus(req, caps) {
  const c = buggyComputeCeilings(caps, req);
  const cpuCeil = req.allowUnsafeLimits === true ? c.maxCpus : c.safeCpus;
  let cpus = Number(req.cpus);
  if (!Number.isFinite(cpus) || cpus <= 0) cpus = Math.min(4, cpuCeil);
  cpus = Math.round(cpus * 2) / 2;
  return Math.min(cpuCeil, Math.max(Math.min(1, cpuCeil), cpus));
}

function runSelftestBuggy() {
  const cases = [
    ["R1 darwin strict (buggy planGpu: darwin early-return)", () => expectDarwinStrictError(buggyPlanGpu)],
    // expectCeilingsFinite closes over the real computeCeilings, so bind the buggy one explicitly:
    ["R2 ceilings finite (buggy computeCeilings: || + Math.max)", () => {
      const c = buggyComputeCeilings({ hostCores: "abc", hostMemGb: 32 });
      for (const [k, v] of Object.entries(c)) assert.ok(Number.isFinite(v), `${k} must be finite, got ${v}`);
      assert.ok(c.safeCpus >= 1, `safeCpus >= 1, got ${c.safeCpus}`);
    }],
    ["R2 clamped cpus finite (buggy clampCompute cpus path)", () => expectFiniteClampedCpus(buggyClampCpus)],
  ];
  let detected = 0;
  for (const [name, fn] of cases) {
    try {
      fn();
      console.log(`FAIL sensitivity: ${name} unexpectedly PASSED against buggy fixture`);
    } catch (err) {
      detected++;
      const msg = String((err && err.message) || err).replace(/\s+/g, " ").slice(0, 200);
      console.log(`expected-failure detected: ${name} :: ${msg}`);
    }
  }
  if (detected === cases.length) {
    console.log(`sensitivity OK: ${detected}/${cases.length} buggy fixtures correctly fail the R1/R2 assertions`);
    process.exit(0);
  }
  console.error(`sensitivity FAILED: only ${detected}/${cases.length} buggy fixtures detected`);
  process.exit(1);
}

if (selftestBuggy) {
  runSelftestBuggy();
}

/* ── R3 mini-fuzz helpers (mulberry32; same generator approach as sprint-19) ── */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── Cases ────────────────────────────────────────────────────────────────── */
test("R1: darwin strict nvidia -> error", () => {
  const r = planGpu({ platform: "darwin" }, { gpuMode: "nvidia", gpuStrict: true });
  assert.equal(r.backend, "error");
  assert.match(r.fallbackReason, /nvidia/);
});

test("R1 neighbour: darwin auto -> cpu (software, no strict error)", () => {
  const r = planGpu({ platform: "darwin" }, { gpuMode: "auto" });
  assert.equal(r.backend, "cpu");
  assert.equal(r.env.LIBGL_ALWAYS_SOFTWARE, "1");
  const r2 = planGpu({ platform: "darwin" }); // mode defaults to auto
  assert.equal(r2.backend, "cpu");
});

test("R1 neighbour: darwin sidecar with url -> metal-sidecar (hit, even strict)", () => {
  const viaHw = planGpu({ platform: "darwin", sidecarUrl: "http://localhost:17890" }, { gpuMode: "sidecar", gpuStrict: true });
  assert.equal(viaHw.backend, "metal-sidecar");
  assert.equal(viaHw.env.WINKIT_GPU_SIDECAR_URL, "http://localhost:17890");
  const viaReq = planGpu({ platform: "darwin" }, { gpuMode: "sidecar", hostSidecarUrl: "http://localhost:17890" });
  assert.equal(viaReq.backend, "metal-sidecar");
});

test("R1: darwin strict sidecar without url -> error", () => {
  assert.equal(planGpu({ platform: "darwin" }, { gpuMode: "sidecar", gpuStrict: true }).backend, "error");
  assert.equal(planGpu({ platform: "darwin", sidecarUrl: "" }, { gpuMode: "sidecar", gpuStrict: true }).backend, "error");
});

test("R1 control: linux strict miss -> error", () => {
  assert.equal(planGpu({ platform: "linux" }, { gpuMode: "nvidia", gpuStrict: true }).backend, "error");
  assert.equal(planGpu({ platform: "linux", dri: null }, { gpuMode: "dri", gpuStrict: true }).backend, "error");
  // control neighbours that must NOT error:
  assert.equal(planGpu({ platform: "linux", nvidia: true }, { gpuMode: "nvidia", gpuStrict: true }).backend, "nvidia");
  assert.equal(planGpu({ platform: "linux" }, { gpuMode: "nvidia" }).backend, "cpu"); // non-strict miss falls back
});

test("R2: garbage caps -> all ceilings finite (pre-fix NaN bug)", () => {
  expectCeilingsFinite({ hostCores: "abc", hostMemGb: 32 });
  expectCeilingsFinite({ hostCores: 8, hostMemGb: "abc" });
  expectCeilingsFinite({ hostCores: "abc", hostMemGb: "xyz", engineNcpu: "no", engineMemGb: "no" });
  expectCeilingsFinite({ hostCores: NaN, hostMemGb: Infinity, engineNcpu: NaN, engineMemGb: Infinity });
});

test("R2: clampCompute with garbage caps -> finite applied values", () => {
  expectFiniteClampedCpus(clampCompute);
  const a = clampCompute({ cpus: 4, memGb: 8, swapGb: 2, shmMb: 512 }, { hostCores: "abc", hostMemGb: 32 });
  for (const k of ["cpus", "memGb", "swapGb", "shmMb"]) assert.ok(Number.isFinite(a[k]), `${k} finite, got ${a[k]}`);
  assert.ok(a.cpus > 0 && a.memGb >= 2);
  assert.ok(Array.isArray(a.notes));
  const b = clampCompute({ cpus: "x", memGb: "y", swapGb: "z", shmMb: "w" }, { hostCores: "abc", hostMemGb: "xyz" });
  for (const k of ["cpus", "memGb", "swapGb", "shmMb"]) assert.ok(Number.isFinite(b[k]), `${k} finite, got ${b[k]}`);
});

test("R2 neighbour: stringy numerics ('8') still work", () => {
  const c = expectCeilingsFinite({ hostCores: "8", hostMemGb: "32", engineNcpu: "8", engineMemGb: "32" });
  assert.equal(c.safeCpus, 6);   // 8 cores - reserve 2
  assert.equal(c.maxCpus, 8);
  assert.equal(c.safeMemGb, 24); // 32 - ramReserve 8
  assert.equal(c.maxMemGb, 32);
  const a = clampCompute({ cpus: "4", memGb: "8" }, { hostCores: "8", hostMemGb: "32" });
  assert.equal(a.cpus, 4);
  assert.equal(a.memGb, 8);
});

test("R2 neighbour: missing caps fields -> finite defaults (mins)", () => {
  const c = expectCeilingsFinite({});
  assert.equal(c.safeCpus, 1);
  assert.equal(c.safeMemGb, 2);
  const a = clampCompute({ cpus: 4, memGb: 8 }, {});
  assert.ok(Number.isFinite(a.cpus) && a.cpus > 0);
  assert.ok(Number.isFinite(a.memGb) && a.memGb >= 2);
});

test("R2 neighbour: negative/zero caps -> finite, clamped to mins", () => {
  const c = expectCeilingsFinite({ hostCores: -4, hostMemGb: -16, engineNcpu: -2, engineMemGb: -1 });
  assert.ok(c.safeCpus >= 1 && c.safeMemGb >= 2);
  const z = expectCeilingsFinite({ hostCores: 0, hostMemGb: 0, engineNcpu: 0, engineMemGb: 0 });
  assert.ok(z.safeCpus >= 1 && z.safeMemGb >= 2);
  const a = clampCompute({ cpus: 4, memGb: 8 }, { hostCores: -4, hostMemGb: -16 });
  assert.ok(Number.isFinite(a.cpus) && a.cpus > 0);
  assert.ok(Number.isFinite(a.memGb) && a.memGb >= 2);
});

test(`R3: mini-fuzz core invariants subset (seed=${R3_SEED}, iters=${R3_ITERS}, <5s)`, (t) => {
  const rng = mulberry32(R3_SEED);
  const ri = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const weird = (lo, hi, step = 1) => {
    const r = rng();
    if (r < 0.60) return step === 1 ? ri(lo, hi) : ri(Math.ceil(lo / step), Math.floor(hi / step)) * step;
    if (r < 0.68) return NaN;
    if (r < 0.76) return -ri(1, Math.max(1, hi));
    if (r < 0.83) return 0;
    if (r < 0.90) return pick([1e6, 1e9, Infinity]);
    return pick([String(ri(lo, hi)), "abc", "", "1e3"]);
  };
  let checks = 0;
  const ok = (cond, msg) => { checks++; assert.ok(cond, msg); };
  const started = performance.now();

  for (let i = 0; i < R3_ITERS; i++) {
    const caps = {
      hostCores: rng() < 0.85 ? ri(1, 64) : pick([0, -1, NaN, "8", "abc", 1024]),
      hostMemGb: rng() < 0.85 ? ri(1, 256) : pick([0, -1, NaN, "32", "abc", 1024]),
      engineNcpu: rng() < 0.75 ? ri(1, 64) : pick([undefined, 0, NaN, "8", "abc"]),
      engineMemGb: rng() < 0.75 ? ri(1, 256) : pick([undefined, 0, NaN, "64", "abc"]),
      vmBacked: rng() < 0.40,
      swapLimit: rng() < 0.80 ? rng() < 0.65 : undefined,
    };
    const req = {
      cpus: weird(1, 32),
      memGb: weird(1, 64, 0.5),
      swapGb: weird(0, 32),
      shmMb: weird(0, 8192),
      allowUnsafeLimits: rng() < 0.85 ? rng() < 0.30 : pick(["true", 1, undefined]),
      sidecarMemReserveGb: rng() < 0.25 ? weird(0, 32, 0.5) : undefined,
    };
    const where = `R3 seed=${R3_SEED} iter=${i} caps=${repro(caps)} req=${repro(req)}`;
    const c = computeCeilings(caps, req);
    const a = clampCompute(req, caps);
    const unsafe = req.allowUnsafeLimits === true;
    const cpuCeil = unsafe ? c.maxCpus : c.safeCpus;
    const memCeil = unsafe ? c.maxMemGb : c.safeMemGb;

    for (const v of Object.values(c)) ok(Number.isFinite(v), `ceilings finite :: ${where}`);
    ok(c.safeCpus >= 1 && c.safeCpus <= c.maxCpus, `safeCpus ordering :: ${where}`);
    ok(c.safeMemGb >= 2 && c.safeMemGb <= c.maxMemGb, `safeMem ordering :: ${where}`);
    for (const k of ["cpus", "memGb", "swapGb", "shmMb"]) ok(Number.isFinite(a[k]), `${k} finite :: ${where}`);
    ok(a.cpus > 0 && a.cpus >= Math.min(1, cpuCeil) && a.cpus <= cpuCeil, `cpus within [minCeil..ceil] :: ${where}`);
    ok(a.memGb >= 2 && a.memGb <= memCeil, `memGb >=2 and <=ceil :: ${where}`);
    ok(a.swapGb >= 0 && a.swapGb <= a.memGb, `swapGb <= applied mem :: ${where}`);
    ok(caps.swapLimit !== false || a.swapGb === 0, `swap disabled honored :: ${where}`);
    const halfMb = Math.floor(a.memGb * 1024 * 0.5);
    ok(a.shmMb > 0 && a.shmMb >= 64 && a.shmMb <= 4096 && a.shmMb <= halfMb, `shmMb bounds :: ${where}`);
    ok(Array.isArray(a.notes) && a.notes.every((n) => typeof n === "string"), `notes strings :: ${where}`);

    // Thermal: 200-step random throttle sequence (same invariant as sprint-19)
    const minCpus = pick([1, 1, 2, 3]);
    const gov = new ThermalGovernor({ minCpus });
    const baseCpus = ri(1, 64);
    for (let s = 0; s < 200; s++) {
      const out = gov.sample(rng() < 0.45, baseCpus);
      checks++;
      if (!(gov.factor >= 0.25 && gov.factor <= 1)) assert.fail(`thermal factor in [0.25,1] step=${s} :: ${where}`);
      if (out !== null && out !== undefined) {
        checks++;
        if (!(out.cpus >= minCpus)) assert.fail(`thermal cpus >= minCpus step=${s} :: ${where}`);
      }
    }
  }

  const elapsedMs = performance.now() - started;
  ok(checks > 0, "R3 ran at least one check");
  assert.ok(elapsedMs < 5000, `R3 must complete in <5s, took ${elapsedMs.toFixed(1)}ms`);
  if (t && typeof t.diagnostic === "function") {
    t.diagnostic(`R3 mini-fuzz seed=${R3_SEED} iters=${R3_ITERS} checks=${checks} elapsed_ms=${elapsedMs.toFixed(1)}`);
  }
});
