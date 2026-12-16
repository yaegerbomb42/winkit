// Sprint 19 - INVARIANT FUZZER (BUILDER-19) - seeded property fuzzer, import-only.
//
// Targets the pure policy functions of ../public/winkit.mjs (no daemon subprocess):
//   hostCpuReserve (594), computeCeilings (604), shmForMem (620), clampCompute (628),
//   planGpu (728), fallbackToCpu (773), ThermalGovernor (783).
//
// Run:  node scripts/fuzz.mjs [--seed N] [--iters N] [--json]
//   --seed   mulberry32 seed            (default 42)
//   --iters  main-loop iterations       (default 5000); each iteration also runs one
//            fixed 200-step ThermalGovernor sequence.
//   --json   emit only a JSON summary (incl. capped failure repro log) on stdout.
//
// Reproducibility: no Math.random / Date.now anywhere. The same --seed always replays
// the same generation stream, so `--seed S` + an iteration number from a failure log
// exactly regenerates that input. Non-finite numbers (NaN/Infinity) and undefined are
// encoded in repro JSON as {"$number":"NaN"|"Infinity"|"-Infinity"|"-0"} / {"$undefined":true}
// instead of being silently mangled to null by JSON.stringify.
//
// Adding an invariant: generate inputs in the per-iteration block, then call
//   check("<invariant name>", <boolean>, ctxBase)
// (or guarded(...) for a call that must not throw). check() counts the assertion,
// records {invariant, repro} on failure (first 25 kept in the log, all counted),
// and the process exits non-zero if any failure was recorded. See sprint/19-fuzz.md.

import { computeCeilings, clampCompute, shmForMem, hostCpuReserve, planGpu, fallbackToCpu, ThermalGovernor } from "../public/winkit.mjs";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const IS_MAIN = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();

/* ── CLI ──────────────────────────────────────────────────────────────────── */
function usage() {
  console.error("Usage: node scripts/fuzz.mjs [--seed N] [--iters N] [--json]");
}
function parseArgs(argv) {
  let seed = 42, iters = 5000, json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = (name) => (a.startsWith(name + "=") ? a.slice(name.length + 1) : null);
    let v;
    if ((v = eq("--seed")) !== null || a === "--seed") { if (v === null) v = argv[++i]; seed = Number(v); }
    else if ((v = eq("--iters")) !== null || a === "--iters") { if (v === null) v = argv[++i]; iters = Number(v); }
    else if (a === "--json") json = true;
    else if (a === "--help" || a === "-h") { usage(); process.exit(0); }
    else { console.error(`unknown argument: ${a}`); usage(); process.exit(2); }
  }
  if (!Number.isFinite(seed)) { console.error("invalid --seed"); usage(); process.exit(2); }
  if (!Number.isInteger(iters) || iters < 1 || iters > 1_000_000) { console.error("invalid --iters (need integer 1..1000000)"); usage(); process.exit(2); }
  return { seed: Math.floor(seed) >>> 0, iters, json };
}
if (IS_MAIN) {
  const { seed, iters, json: jsonMode } = parseArgs(process.argv.slice(2));

  /* ── PRNG: mulberry32 (inline, seeded) ────────────────────────────────────── */
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rng = mulberry32(seed);
  const int = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];

  /* ── Failure bookkeeping ──────────────────────────────────────────────────── */
  const MAX_LOG = 25;
  const THERMAL_STEPS = 200;
  let checks = 0;
  let failures = 0;
  const failureLog = [];
  const failByInvariant = new Map();

  function encode(v) {
    if (v === undefined) return { $undefined: true };
    if (typeof v === "number" && !Number.isFinite(v)) return { $number: String(v) };
    if (typeof v === "number" && Object.is(v, -0)) return { $number: "-0" };
    if (Array.isArray(v)) return v.map(encode);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, encode(val)]));
    return v;
  }
  function recordFailure(invariant, ctx) {
    failures++;
    failByInvariant.set(invariant, (failByInvariant.get(invariant) || 0) + 1);
    if (failureLog.length < MAX_LOG) failureLog.push({ invariant, repro: encode(ctx) });
  }
  function check(invariant, cond, ctx) {
    checks++;
    if (!cond) recordFailure(invariant, ctx);
  }
  // Runs fn(); the call itself counts as one check ("<label>" must not throw).
  function guarded(label, ctx, fn) {
    try { const value = fn(); checks++; return { ok: true, value }; }
    catch (err) { checks++; recordFailure(label, { ...ctx, error: String((err && err.stack) || err) }); return { ok: false, value: undefined }; }
  }

  /* ── Generators ───────────────────────────────────────────────────────────── */
  // Request numeric field: mostly in-domain, plus NaN / negative / 0 / huge /
  // Infinity / stringy values that clampCompute is required to survive.
  function weirdNumber(lo, hi, step = 1) {
    const r = rng();
    if (r < 0.50) {
      if (step === 1) return int(lo, hi);
      return (int(Math.ceil(lo / step), Math.floor(hi / step)) * step);
    }
    if (r < 0.58) return NaN;
    if (r < 0.66) return -int(1, Math.max(1, hi));
    if (r < 0.73) return 0;
    if (r < 0.81) return pick([1e6, 1e9, 2 ** 31, Number.MAX_SAFE_INTEGER]);
    if (r < 0.87) return pick([Infinity, -Infinity]);
    return pick([String(int(lo, hi)), "abc", "", " 12 ", "1e3", "0x10", "-5", "2.5"]);
  }

  // caps shape per winkit.mjs:601 {hostCores, hostMemGb, engineNcpu, engineMemGb, vmBacked, swapLimit, platform, sidecarReserveGb(in req)}
  function genCaps() {
    const caps = {};
    caps.hostCores = rng() < 0.90 ? int(1, 64) : pick([0, -1, NaN, "16", "abc", 1024, 1.5]);
    caps.hostMemGb = rng() < 0.90 ? (rng() < 0.30 ? int(2, 512) / 2 : int(1, 256)) : pick([0, -2, NaN, "32", 1024]);
    caps.vmBacked = rng() < 0.40;
    caps.swapLimit = rng() < 0.80 ? rng() < 0.65 : undefined;
    caps.engineNcpu = rng() < 0.75 ? int(1, 64) : (rng() < 0.50 ? undefined : pick([0, NaN, -3, "8", 1024]));
    caps.engineMemGb = rng() < 0.75 ? (rng() < 0.30 ? int(2, 512) / 2 : int(1, 256)) : (rng() < 0.50 ? undefined : pick([0, NaN, -1, "64", 4096]));
    caps.platform = pick(["linux", "darwin", "win32"]);
    return caps;
  }

  function genReq() {
    const req = {
      cpus: weirdNumber(1, 32),
      memGb: weirdNumber(1, 64, 0.5),
      swapGb: weirdNumber(0, 32),
      shmMb: weirdNumber(0, 8192),
      allowUnsafeLimits: rng() < 0.85 ? rng() < 0.30 : pick(["true", 1, undefined]),
    };
    req.sidecarMemReserveGb = rng() < 0.25 ? weirdNumber(0, 32, 0.5) : undefined;
    return req;
  }

  // hw shape per winkit.mjs:724 {platform, wsl, nvidia, dri, kfd, renderGids, dxg, wslLib, sidecarUrl}
  function genHw() {
    const hw = { platform: undefined, wsl: false, nvidia: false, dri: null, kfd: false, renderGids: [], dxg: false, wslLib: false, sidecarUrl: undefined };
    const r = rng();
    if (r < 0.34) {                       // darwin: only a Metal sidecar can satisfy GPU
      hw.platform = "darwin";
      hw.sidecarUrl = rng() < 0.45 ? pick(["http://localhost:17890", "https://gpu.example:9000", ""]) : undefined;
    } else if (r < 0.67) {                // WSL: represented as linux+wsl=true (see detectWsl:718)
      hw.platform = rng() < 0.85 ? "linux" : "wsl";
      hw.wsl = true;
      hw.nvidia = rng() < 0.50;
      hw.dxg = rng() < 0.50;
      hw.wslLib = rng() < 0.50;
    } else if (r < 0.95) {                // native linux
      hw.platform = "linux";
      hw.nvidia = rng() < 0.45;
      hw.dri = rng() < 0.50 ? "/dev/dri/renderD128" : null;
      hw.kfd = rng() < 0.40;
      hw.renderGids = hw.dri ? Array.from({ length: int(0, 3) }, () => pick([44, 109, 993])) : [];
    } else {                              // other platforms: flags present but unreachable
      hw.platform = pick(["win32", "freebsd", undefined]);
      hw.nvidia = rng() < 0.30;
      hw.dri = rng() < 0.30 ? "/dev/dri/renderD128" : null;
    }
    return hw;
  }

  function genGpuReq() {
    return {
      gpuMode: rng() < 0.95
        ? pick(["auto", "off", "cpu", "nvidia", "dri", "amd", "intel", "sidecar"])
        : "bogus-mode",
      gpuStrict: rng() < 0.50,
      gpuDeviceIds: rng() < 0.70
        ? Array.from({ length: int(0, 3) }, () => pick(["0", "GPU-abc123", "1:2", "bad;id", "../x", "", 7]))
        : undefined,
      hostSidecarUrl: rng() < 0.35 ? pick(["http://localhost:17890", "https://gpu.example:9000", ""]) : undefined,
    };
  }

  // Semantic strict-miss oracle (independent of planGpu's branch order):
  // gpuStrict only has meaning for an explicit non-auto, non-off/cpu mode
  // (planGpu:765 requires mode !== "auto"); a miss = requested backend unavailable.
  function isStrictMiss(hw, greq) {
    const mode = greq.gpuMode || "auto";
    if (!greq.gpuStrict) return false;
    if (mode === "auto" || mode === "off" || mode === "cpu") return false;
    const url = greq.hostSidecarUrl || hw.sidecarUrl;
    if (hw.platform === "darwin") return !(mode === "sidecar" && url);
    if (hw.wsl) {
      if (mode === "nvidia") return !hw.nvidia;
      if (mode === "dri" || mode === "amd" || mode === "intel") return !hw.dxg;
      return true;
    }
    if (hw.platform === "linux") {
      if (mode === "nvidia") return !hw.nvidia;
      if (mode === "dri" || mode === "amd" || mode === "intel") return !hw.dri;
      return true;
    }
    return true;
  }

  function genThermal() {
    const sequence = Array.from({ length: THERMAL_STEPS }, () => {
      const r = rng();
      if (r < 0.42) return true;
      if (r < 0.92) return false;
      return pick([null, undefined]);
    });
    const r = rng();
    const baseCpus = r < 0.75 ? int(2, 128) / 2
      : r < 0.82 ? 0
      : r < 0.88 ? -int(1, 8)
      : r < 0.94 ? 1024
      : pick(["16", "8", "2.5"]);
    return { minCpus: pick([1, 1, 1, 2, 3, 4, 8]), baseCpus, sequence };
  }

  const KNOWN_BACKENDS = new Set(["cpu", "metal-sidecar", "wsl-nvidia", "wsl-d3d12", "nvidia", "dri", "error"]);

  /* ── Main loop ────────────────────────────────────────────────────────────── */
  for (let i = 0; i < iters; i++) {
    const caps = genCaps();
    const req = genReq();
    const hw = genHw();
    const gpuReq = genGpuReq();
    const thermal = genThermal(); // generated upfront: RNG consumption per iteration is fixed
    const ctxBase = { seed, iteration: i, caps, req, hw, gpuReq, thermal: { minCpus: thermal.minCpus, baseCpus: thermal.baseCpus } };

    // hostCpuReserve domain: finite cores >= 1 (computeCeilings always sanitizes to >=1 first)
    const reserveRes = guarded("hostCpuReserve does not throw", ctxBase, () => hostCpuReserve(caps.hostCores));
    if (reserveRes.ok) {
      const cnum = Number(caps.hostCores);
      if (Number.isFinite(cnum) && cnum >= 1) {
        check("hostCpuReserve within [1,cores] for finite cores>=1",
          Number.isFinite(reserveRes.value) && reserveRes.value >= 1 && reserveRes.value <= cnum, ctxBase);
      }
    }

    // computeCeilings sanity
    const ceilRes = guarded("computeCeilings does not throw", ctxBase, () => computeCeilings(caps, req));
    if (ceilRes.ok) {
      const c = ceilRes.value;
      check("ceilings.safeCpus >= 1", c.safeCpus >= 1, ctxBase);
      check("ceilings.safeCpus <= ceilings.maxCpus", c.safeCpus <= c.maxCpus, ctxBase);
      check("ceilings.safeMemGb >= 2", c.safeMemGb >= 2, ctxBase);
      check("ceilings.safeMemGb <= ceilings.maxMemGb", c.safeMemGb <= c.maxMemGb, ctxBase);
      check("ceilings reserves sane (cpuReserve>=1, ramReserve>=4, engineOverhead in {0.5,1})",
        c.cpuReserve >= 1 && c.ramReserve >= 4 && (c.engineOverhead === 0.5 || c.engineOverhead === 1), ctxBase);
    }

    // clampCompute invariants
    const clampRes = guarded("clampCompute does not throw", ctxBase, () => clampCompute(req, caps));
    if (clampRes.ok && ceilRes.ok) {
      const a = clampRes.value;
      const c = ceilRes.value;
      const unsafe = req.allowUnsafeLimits === true;
      const cpuCeil = unsafe ? c.maxCpus : c.safeCpus;
      const memCeil = unsafe ? c.maxMemGb : c.safeMemGb;
      // clampCompute internally recomputes ceilings from the same inputs; they must agree.
      // Object.is (SameValue) so NaN ceilings compare equal here; NaN itself is
      // caught separately by the safeCpus/cpus invariants below.
      check("clampCompute ceilings consistent with computeCeilings",
        Object.is(a.ceilings.safeCpus, c.safeCpus) && Object.is(a.ceilings.maxCpus, c.maxCpus) &&
        Object.is(a.ceilings.safeMemGb, c.safeMemGb) && Object.is(a.ceilings.maxMemGb, c.maxMemGb), ctxBase);
      check("clamped cpus > 0", a.cpus > 0, ctxBase);
      check("clamped cpus within [minCeil..ceil]", a.cpus >= Math.min(1, cpuCeil) && a.cpus <= cpuCeil, ctxBase);
      check("clamped memGb >= 2", a.memGb >= 2, ctxBase);
      check("clamped memGb <= ceiling", a.memGb <= memCeil, ctxBase);
      check("swapGb >= 0 and swapGb <= applied memGb", a.swapGb >= 0 && a.swapGb <= a.memGb, ctxBase);
      check("swapGb == 0 when caps.swapLimit === false", caps.swapLimit !== false || a.swapGb === 0, ctxBase);
      const halfMb = Math.floor(a.memGb * 1024 * 0.5);
      check("shmMb > 0", a.shmMb > 0, ctxBase);
      check("shmMb within [64..4096]", a.shmMb >= 64 && a.shmMb <= 4096, ctxBase);
      check("shmMb <= mem-derived bound floor(memGb*1024*0.5)", a.shmMb <= halfMb, ctxBase);
      const shmRes = guarded("shmForMem does not throw", ctxBase, () => shmForMem(a.memGb, req.shmMb));
      if (shmRes.ok) check("shmMb === shmForMem(appliedMemGb, req.shmMb)", a.shmMb === shmRes.value, ctxBase);
      check("notes array present", Array.isArray(a.notes), ctxBase);
      check("notes entries are strings", Array.isArray(a.notes) && a.notes.every((n) => typeof n === "string"), ctxBase);
    }

    // planGpu invariants
    const gpuRes = guarded("planGpu never throws", ctxBase, () => planGpu(hw, gpuReq));
    if (gpuRes.ok) {
      const g = gpuRes.value;
      check("planGpu backend in known set", !!g && KNOWN_BACKENDS.has(g.backend), ctxBase);
      check("planGpu result shape (args array, env object)",
        !!g && Array.isArray(g.args) && !!g.env && typeof g.env === "object" && !Array.isArray(g.env), ctxBase);
      check("strict-mode miss returns backend 'error'",
        !isStrictMiss(hw, gpuReq) || (g && g.backend === "error"), ctxBase);
    }

    // fallbackToCpu invariants (input: the plan above, or a synthetic GPU plan if it threw)
    const fbInput = gpuRes.ok ? gpuRes.value : { backend: "nvidia", args: ["--gpus", "all"], env: {} };
    const fbRes = guarded("fallbackToCpu does not throw", ctxBase, () => fallbackToCpu(fbInput, "fuzz fallback"));
    if (fbRes.ok) {
      const fb = fbRes.value;
      check("fallbackToCpu yields cpu backend", !!fb && !!fb.gpu && fb.gpu.backend === "cpu", ctxBase);
      check("fallbackToCpu sets LIBGL_ALWAYS_SOFTWARE=1",
        !!fb && !!fb.gpu && !!fb.gpu.env && fb.gpu.env.LIBGL_ALWAYS_SOFTWARE === "1", ctxBase);
      check("fallbackToCpu records requested backend",
        !!fb && !!fb.gpuFallback && fb.gpuFallback.backend === "cpu" &&
        fb.gpuFallback.requested === ((fbInput && fbInput.backend) || "unknown"), ctxBase);
    }

    // ThermalGovernor: 200-step random throttle sequence every iteration
    const gov = new ThermalGovernor({ minCpus: thermal.minCpus });
    for (let s = 0; s < thermal.sequence.length; s++) {
      let out;
      try { out = gov.sample(thermal.sequence[s], thermal.baseCpus); }
      catch (err) {
        checks++;
        recordFailure("ThermalGovernor.sample never throws", { ...ctxBase, thermal: { ...thermal, step: s }, error: String((err && err.stack) || err) });
        continue;
      }
      checks++;
      if (!(gov.factor >= 0.25 && gov.factor <= 1)) {
        recordFailure("thermal factor within [0.25,1]", { ...ctxBase, thermal: { ...thermal, step: s, factorAfter: gov.factor, output: out } });
      }
      if (out !== null && out !== undefined) {
        checks++;
        if (!(out.cpus >= thermal.minCpus)) {
          recordFailure("thermal cpus >= minCpus", { ...ctxBase, thermal: { ...thermal, step: s, factorAfter: gov.factor, output: out } });
        }
        checks++;
        if (!(out.factor >= 0.25 && out.factor <= 1 && (out.direction === "down" || out.direction === "up"))) {
          recordFailure("thermal step result sane (factor range + direction)", { ...ctxBase, thermal: { ...thermal, step: s, factorAfter: gov.factor, output: out } });
        }
      }
    }
  }

  /* ── Summary ──────────────────────────────────────────────────────────────── */
  const ok = failures === 0;
  const summary = {
    seed, iters, thermalStepsPerIter: THERMAL_STEPS,
    checks, failures, ok,
    failuresByInvariant: Object.fromEntries(failByInvariant),
    failureLogTruncated: failures > failureLog.length,
    failureLog,
  };
  if (jsonMode) {
    console.log(JSON.stringify(summary));
  } else {
    for (const f of failureLog) console.error(`FAIL ${f.invariant} repro=${JSON.stringify(f.repro)}`);
    if (summary.failureLogTruncated) console.error(`FAIL ... and ${failures - failureLog.length} more (log capped at ${MAX_LOG}; rerun --json for counts)`);
    console.log(`SUMMARY seed=${seed} iters=${iters} thermalStepsPerIter=${THERMAL_STEPS} checks=${checks} failures=${failures}`);
    for (const [name, n] of failByInvariant) console.log(`FAILURES_BY_INVARIANT ${JSON.stringify(name)}=${n}`);
  }
  process.exit(ok ? 0 : 1);

}
