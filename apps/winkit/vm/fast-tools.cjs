#!/usr/bin/env node
// Fast VM control primitives for the computer MCP shim.
//
// The GUI is the slow path: every click costs a round-trip plus a settle poll.
// These helpers let a model spend one MCP turn on many desktop actions, on a
// pixel-diff wait, or on a shell/file edit instead of a chain of blind clicks.
//
// Everything here is dependency-injected on purpose: no X11, no sockets, no
// child processes, no real filesystem. `computer-mcp.cjs` supplies the live
// implementations; unit tests supply fakes. That keeps the logic deterministic
// and headless.
//
// deps = {
//   capture: async ({region, quality, includeImage}) ->
//            {hash, dhash, width, height, image?},   // one frame of the desktop
//   act:     async (actions) -> daemon act result,     // {outcomes, interrupted, ...}
//   exec:    async ({command, args, cwd, timeout_ms, stdin, env}) ->
//            {code, signal, stdout, stderr, timed_out},
//   fs:      subset of node:fs/promises (readFile, writeFile, rename, unlink, stat),
//   clock:   {now(): number, sleep(ms): Promise<void>},
// }
"use strict";

// Hard bounds: a model cannot turn one tool call into an unbounded wait.
const MAX_BATCH_STEPS = 32;
const MAX_ACT_BATCH = 8; // mirrors the daemon's per-call action cap
const MAX_BATCH_SLEEP_MS = 10000;
const DEFAULT_SHELL_TIMEOUT_MS = 10000;
const MAX_SHELL_TIMEOUT_MS = 60000;
const DEFAULT_OUTPUT_BYTES = 8000;
const MAX_OUTPUT_BYTES = 200000;
const DEFAULT_WAIT_TIMEOUT_MS = 5000;
const MAX_WAIT_TIMEOUT_MS = 20000;
const DEFAULT_WAIT_INTERVAL_MS = 150;
const MIN_WAIT_INTERVAL_MS = 40;
const DEFAULT_REGION_QUALITY = 60;
const MAX_PATCH_BYTES = 2 * 1024 * 1024;

// Actions the daemon understands as real input/system events.
const DISPLAY_ACTIONS = new Set([
  "click", "double_click", "right_click", "middle_click", "move", "drag",
  "type", "paste", "key", "scroll", "screenshot",
]);
// `wait` is an alias for a bounded sleep so total sleep stays accountable.
const SLEEP_ACTIONS = new Set(["sleep_ms", "wait"]);
const CAPTURE_ACTION = "capture_end";

const LIMITS = Object.freeze({
  MAX_BATCH_STEPS, MAX_ACT_BATCH, MAX_BATCH_SLEEP_MS, MAX_SHELL_TIMEOUT_MS,
  MAX_OUTPUT_BYTES, MAX_WAIT_TIMEOUT_MS, MAX_PATCH_BYTES,
});

const defaultClock = {
  now: () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function toolError(message, code, extra) {
  const err = new Error(message);
  err.code = code || "fast_tools_error";
  if (extra) Object.assign(err, extra);
  return err;
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

// Integer option with a bounded range; non-finite input falls back to default.
function intOption(value, fallback, lo, hi) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(clamp(n, lo, hi));
}

// Move a byte offset to the nearest UTF-8 character boundary so truncated
// output never contains a broken multi-byte sequence.
function boundary(buf, offset, forward) {
  let i = clamp(offset, 0, buf.length);
  if (forward) {
    while (i < buf.length && (buf[i] & 0xc0) === 0x80) i++;
  } else {
    while (i > 0 && i < buf.length && (buf[i] & 0xc0) === 0x80) i--;
  }
  return i;
}

// Keep the head and the tail of long output: the start usually has context and
// the end usually has the error. Reports the original byte count, not the kept
// count, so the model knows how much it is missing.
function truncateOutput(value, maxBytes) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ""), "utf8");
  const bytes = buf.length;
  const cap = Math.max(64, Number(maxBytes) || DEFAULT_OUTPUT_BYTES);
  if (bytes <= cap) return { text: buf.toString("utf8"), bytes, truncated: false };
  const marker = "\n…[truncated]…\n";
  const markerBytes = Buffer.byteLength(marker, "utf8");
  const budget = Math.max(0, cap - markerBytes);
  const headBytes = Math.ceil(budget * 0.65);
  const tailBytes = budget - headBytes;
  const head = buf.subarray(0, boundary(buf, headBytes, false));
  const tail = buf.subarray(boundary(buf, bytes - tailBytes, true));
  return { text: head.toString("utf8") + marker + tail.toString("utf8"), bytes, truncated: true };
}

// Hamming distance between two equal-length hex strings (perceptual diff).
function hammingHex(a, b) {
  const x = String(a || "").toLowerCase();
  const y = String(b || "").toLowerCase();
  let bits = 0;
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const xor = parseInt(x[i], 16) ^ parseInt(y[i], 16);
    if (!Number.isNaN(xor)) bits += ((xor & 1) ? 1 : 0) + ((xor & 2) ? 1 : 0) + ((xor & 4) ? 1 : 0) + ((xor & 8) ? 1 : 0);
  }
  return bits;
}

function countOccurrences(text, needle) {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const idx = text.indexOf(needle, from);
    if (idx < 0) return count;
    count++;
    from = idx + needle.length;
  }
}

// Replace up to `limit` non-overlapping matches with a literal replacement
// (String.replace would interpret `$&`, `$1`, ... in the replacement).
function replaceLimited(text, needle, replacement, limit) {
  let out = "";
  let from = 0;
  let done = 0;
  while (done < limit) {
    const idx = text.indexOf(needle, from);
    if (idx < 0) break;
    out += text.slice(from, idx) + replacement;
    from = idx + needle.length;
    done++;
  }
  return out + text.slice(from);
}

// {x,y,w,h} in the same normalized 0..1000 space the daemon uses, or null for
// the whole screen. Origin is clamped into range; size must be positive and is
// clamped to the remaining space beyond the origin.
function normalizeRegion(region) {
  if (region == null) return null;
  if (typeof region !== "object" || Array.isArray(region)) {
    throw toolError("region must be an object {x,y,w,h} in 0..1000 coordinates", "bad_request");
  }
  const num = (v, name) => {
    const n = Number(v);
    if (!Number.isFinite(n)) throw toolError("region." + name + " must be a number", "bad_request");
    return n;
  };
  const x = clamp(num(region.x ?? 0, "x"), 0, 1000);
  const y = clamp(num(region.y ?? 0, "y"), 0, 1000);
  const rawW = num(region.w, "w");
  const rawH = num(region.h, "h");
  if (rawW <= 0 || rawH <= 0) throw toolError("region.w and region.h must be positive", "bad_request");
  const w = clamp(rawW, 1, 1000 - x);
  const h = clamp(rawH, 1, 1000 - y);
  return { x: Math.round(x), y: Math.round(y), w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
}

function requireDep(dep, name) {
  if (typeof dep !== "function") throw toolError(name + " is not available in this install", "unavailable");
  return dep;
}

function requireFs(fs) {
  if (!fs || typeof fs.readFile !== "function" || typeof fs.writeFile !== "function" || typeof fs.rename !== "function") {
    throw toolError("filesystem access is not available in this install", "unavailable");
  }
  return fs;
}

// Build the fast tool set. Each returned method takes plain JSON args (straight
// from an MCP tools/call) and returns a JSON-serializable result.
function createFastTools(deps = {}) {
  const clock = deps.clock || defaultClock;
  const capture = deps.capture;
  const act = deps.act;
  const exec = deps.exec;
  const fs = deps.fs;
  const elapsed = (start) => Math.round(clock.now() - start);

  function normalizeStep(raw, index) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw toolError("step " + index + ": action must be an object", "bad_request");
    }
    const name = String(raw.action || raw.kind || "").trim();
    if (!name) throw toolError("step " + index + ": action is required", "bad_request");
    if (SLEEP_ACTIONS.has(name)) {
      const fallback = name === "wait" ? 1000 : 0;
      const ms = Number(raw.ms ?? raw.amount ?? fallback);
      if (!Number.isFinite(ms) || ms < 0) throw toolError("step " + index + ": sleep ms must be a non-negative number", "bad_request");
      return { name: "sleep_ms", source: name, ms: Math.round(ms), raw };
    }
    if (name === CAPTURE_ACTION) {
      return { name: CAPTURE_ACTION, raw };
    }
    if (!DISPLAY_ACTIONS.has(name)) {
      throw toolError("step " + index + ": unsupported action " + JSON.stringify(name), "bad_request");
    }
    return { name, raw: Object.assign({}, raw, { action: name }) };
  }

  // Execute an ordered action list in one MCP turn. Consecutive display actions
  // are coalesced into a single daemon batch (the expensive part is the settle,
  // not the individual X events); sleeps and the end capture are handled here.
  // With abort_on_error:false each display action runs on its own so a failure
  // does not take its neighbours down with it.
  async function batchActions(args = {}) {
    const rawActions = args.actions;
    if (!Array.isArray(rawActions) || rawActions.length === 0) {
      throw toolError("actions must be a non-empty array", "bad_request");
    }
    if (rawActions.length > MAX_BATCH_STEPS) {
      throw toolError("at most " + MAX_BATCH_STEPS + " actions per batch", "bad_request");
    }
    const steps = rawActions.map(normalizeStep);
    const sleepTotal = steps.reduce((sum, s) => sum + (s.name === "sleep_ms" ? s.ms : 0), 0);
    if (sleepTotal > MAX_BATCH_SLEEP_MS) {
      throw toolError("total sleep " + sleepTotal + "ms exceeds " + MAX_BATCH_SLEEP_MS + "ms", "bad_request");
    }
    const abortOnError = args.abort_on_error !== false;
    const actFn = requireDep(act, "desktop act");
    if (steps.some((s) => s.name === CAPTURE_ACTION) && typeof capture !== "function") {
      throw toolError("capture is not available in this install", "unavailable");
    }

    const started = clock.now();
    const records = new Map();
    const runs = [];
    let captureResult = null;
    let aborted = false;
    let abortIndex = null;
    let sleeps = 0;

    outer: for (let i = 0; i < steps.length;) {
      const step = steps[i];
      if (step.name === "sleep_ms") {
        const t0 = clock.now();
        await clock.sleep(step.ms);
        sleeps += step.ms;
        records.set(i, { index: i, action: "sleep_ms", ok: true, ms: elapsed(t0) });
        i++;
        continue;
      }
      if (step.name === CAPTURE_ACTION) {
        const t0 = clock.now();
        const region = normalizeRegion(step.raw.region ?? step.raw.roi ?? null);
        try {
          const snap = await capture({ region, quality: intOption(step.raw.quality, 50, 1, 100), includeImage: step.raw.include_image === true });
          captureResult = {
            region, hash: snap && snap.hash != null ? snap.hash : null,
            dhash: snap && snap.dhash != null ? snap.dhash : null,
            width: snap && snap.width != null ? snap.width : null,
            height: snap && snap.height != null ? snap.height : null,
          };
          if (snap && snap.image) captureResult.image = snap.image;
          records.set(i, { index: i, action: CAPTURE_ACTION, ok: true, ms: elapsed(t0) });
        } catch (e) {
          records.set(i, { index: i, action: CAPTURE_ACTION, ok: false, code: e.code || "capture_failed", error: String(e.message || e), ms: elapsed(t0) });
          if (abortOnError) { aborted = true; abortIndex = i; break outer; }
        }
        i++;
        continue;
      }

      // Gather a run of consecutive display actions.
      const runStart = i;
      while (i < steps.length && steps[i].name !== "sleep_ms" && steps[i].name !== CAPTURE_ACTION) i++;
      const run = [];
      for (let j = runStart; j < i; j++) run.push({ index: j, step: steps[j] });
      const chunkSize = abortOnError ? MAX_ACT_BATCH : 1;

      for (let c = 0; c < run.length; c += chunkSize) {
        const chunk = run.slice(c, c + chunkSize);
        const runId = "r" + (runs.length + 1);
        const t0 = clock.now();
        let result = null;
        let failure = null;
        try {
          result = await actFn(chunk.map((item) => item.step.raw));
        } catch (e) {
          failure = e;
        }
        const ms = elapsed(t0);
        const outcomes = result && Array.isArray(result.outcomes) ? result.outcomes : [];
        const interrupted = result && result.interrupted ? String(result.interrupted) : null;
        runs.push({
          id: runId, first_step: chunk[0].index, count: chunk.length, ms,
          ok: !failure && !interrupted,
          diff_pct: result && typeof result.full_diff_pct === "number" ? result.full_diff_pct : null,
          dhash: result && result.dhash != null ? result.dhash : null,
          code: failure ? (failure.code || "ERROR") : interrupted || null,
        });

        for (let k = 0; k < chunk.length; k++) {
          const item = chunk[k];
          const outcome = outcomes[k] || null;
          let ok = true;
          let code;
          if (failure) { ok = false; code = failure.code || "ERROR"; }
          else if (interrupted) { ok = false; code = interrupted === "human_control" ? "HUMAN_CONTROL" : "INTERRUPTED"; }
          else if (outcome) { ok = outcome.executed !== false; code = ok ? undefined : (outcome.code || "FAILED"); }
          const rec = { index: item.index, action: item.step.name, ok, ms: chunk.length === 1 ? ms : null, run: runId };
          if (chunk.length > 1) rec.batch_ms = ms;
          if (code) rec.code = code;
          records.set(item.index, rec);
          if (!ok && (abortOnError || interrupted)) { aborted = true; abortIndex = item.index; break; }
        }
        // Human takeover always stops the batch, even in best-effort mode.
        if (aborted || interrupted) break outer;
      }
    }

    for (let j = 0; j < steps.length; j++) {
      if (!records.has(j)) records.set(j, { index: j, action: steps[j].name, ok: false, skipped: true, code: "SKIPPED" });
    }
    const stepResults = [...records.values()].sort((a, b) => a.index - b.index);
    const result = {
      ok: !aborted && stepResults.every((s) => s.ok),
      aborted,
      abort_index: abortIndex,
      total_ms: elapsed(started),
      sleeps_ms: sleeps,
      steps: stepResults,
      runs,
    };
    if (captureResult) result.capture = captureResult;
    return result;
  }

  // Capture one region (normalized 0..1000) and return it with a hash handy for
  // a follow-up wait_for_change. Falls back to the full screen when region is null.
  async function screenshotRegion(args = {}) {
    const captureFn = requireDep(capture, "capture");
    const region = normalizeRegion(args.region ?? args.roi ?? null);
    const quality = intOption(args.quality, DEFAULT_REGION_QUALITY, 1, 100);
    const includeImage = args.include_image !== false;
    const snap = await captureFn({ region, quality, includeImage });
    const result = {
      region,
      width: snap && snap.width != null ? snap.width : null,
      height: snap && snap.height != null ? snap.height : null,
      hash: snap && snap.hash != null ? snap.hash : null,
      dhash: snap && snap.dhash != null ? snap.dhash : null,
    };
    if (snap && snap.image && includeImage) result.image = snap.image;
    else if (snap && snap.image) result.image_omitted = true;
    return result;
  }

  // Poll a region/screen hash until it changes or the timeout elapses. This
  // replaces the blind "sleep, screenshot, retry" loop with one bounded call.
  // min_distance compares perceptual dhashes (Hamming) instead of exact hashes.
  async function waitForChange(args = {}) {
    const captureFn = requireDep(capture, "capture");
    const region = normalizeRegion(args.region ?? args.roi ?? null);
    const timeout = intOption(args.timeout_ms, DEFAULT_WAIT_TIMEOUT_MS, 1, MAX_WAIT_TIMEOUT_MS);
    const interval = intOption(args.interval_ms, DEFAULT_WAIT_INTERVAL_MS, MIN_WAIT_INTERVAL_MS, timeout);
    const minDistance = intOption(args.min_distance, 0, 0, 64);
    const quality = intOption(args.quality, 40, 1, 100);

    const started = clock.now();
    let baselineHash = args.baseline_hash != null ? String(args.baseline_hash) : null;
    let baselineDhash = null;
    if (!baselineHash) {
      const snap = await captureFn({ region, quality, includeImage: false });
      baselineHash = snap && snap.hash != null ? String(snap.hash) : String((snap && snap.dhash) || "");
      baselineDhash = snap && snap.dhash != null ? String(snap.dhash) : null;
    }
    let polls = 0;
    let lastHash = baselineHash;
    for (;;) {
      const spent = clock.now() - started;
      if (spent >= timeout) {
        return { changed: false, timed_out: true, elapsed_ms: Math.round(spent), polls, before: baselineHash, after: lastHash, region };
      }
      await clock.sleep(Math.min(interval, timeout - spent));
      const snap = await captureFn({ region, quality, includeImage: false });
      polls++;
      lastHash = snap && snap.hash != null ? String(snap.hash) : String((snap && snap.dhash) || "");
      const dhash = snap && snap.dhash != null ? String(snap.dhash) : null;
      const changed = minDistance > 0 && dhash && baselineDhash
        ? hammingHex(baselineDhash, dhash) >= minDistance
        : lastHash !== baselineHash;
      if (changed) {
        return {
          changed: true, timed_out: false, elapsed_ms: Math.round(clock.now() - started), polls,
          before: baselineHash, after: lastHash, region, dhash: dhash || null,
        };
      }
    }
  }

  // Run one bounded command (no shell interpretation: pass argv explicitly, or
  // use command:"bash", args:["-lc", "..."]). Output is truncated but the
  // original byte counts are always reported.
  async function runFastShell(args = {}) {
    const execFn = requireDep(exec, "shell exec");
    const command = String(args.command ?? args.cmd ?? "").trim();
    if (!command) throw toolError("command is required", "bad_request");
    const argv = Array.isArray(args.args) ? args.args.map(String) : [];
    const timeout = intOption(args.timeout_ms, DEFAULT_SHELL_TIMEOUT_MS, 1, MAX_SHELL_TIMEOUT_MS);
    const maxOutput = intOption(args.max_output_bytes, DEFAULT_OUTPUT_BYTES, 64, MAX_OUTPUT_BYTES);
    const started = clock.now();
    let res;
    try {
      res = await execFn({
        command, args: argv, cwd: args.cwd || undefined, timeout_ms: timeout,
        stdin: args.stdin, env: args.env && typeof args.env === "object" ? args.env : undefined,
      });
    } catch (e) {
      return { ok: false, command, args: argv, cwd: args.cwd || null, error: String(e.message || e), code: e.code || "exec_failed", duration_ms: elapsed(started) };
    }
    const stdout = truncateOutput(res && res.stdout, maxOutput);
    const stderr = truncateOutput(res && res.stderr, maxOutput);
    const exitCode = res && typeof res.code === "number" ? res.code : null;
    const timedOut = !!(res && (res.timed_out || res.timedOut));
    return {
      ok: exitCode === 0 && !timedOut,
      command,
      args: argv,
      cwd: args.cwd || null,
      exit_code: exitCode,
      signal: (res && res.signal) || null,
      timed_out: timedOut,
      duration_ms: elapsed(started),
      stdout: stdout.text,
      stdout_bytes: stdout.bytes,
      stdout_truncated: stdout.truncated,
      stderr: stderr.text,
      stderr_bytes: stderr.bytes,
      stderr_truncated: stderr.truncated,
    };
  }

  // Atomic exact-text edit: validate the match count, write a sibling temp file,
  // then rename over the original so readers never see a half-written file.
  // count is a guard (exactly N matches required); all replaces every match.
  async function patchFileFast(args = {}) {
    const io = requireFs(fs);
    const filePath = String(args.path ?? args.file ?? "").trim();
    if (!filePath) throw toolError("path is required", "bad_request");
    const search = String(args.search ?? "");
    if (!search) throw toolError("search is required", "bad_request");
    const replacement = String(args.replace ?? "");
    const all = args.all === true;
    const expected = args.count != null ? Number(args.count) : null;
    if (expected != null && (!Number.isInteger(expected) || expected < 1)) {
      throw toolError("count must be a positive integer", "bad_request");
    }

    let original;
    try {
      original = await io.readFile(filePath, "utf8");
    } catch (e) {
      throw toolError("cannot read " + filePath + ": " + (e.message || e), e.code || "READ_FAILED", { path: filePath });
    }
    original = String(original);
    if (Buffer.byteLength(original, "utf8") > MAX_PATCH_BYTES) {
      throw toolError("file exceeds " + MAX_PATCH_BYTES + " bytes", "too_large", { path: filePath });
    }
    const occurrences = countOccurrences(original, search);
    if (occurrences === 0) {
      throw toolError("search text not found in " + filePath, "SEARCH_NOT_FOUND", { path: filePath });
    }
    if (expected != null && occurrences !== expected) {
      throw toolError("expected " + expected + " occurrence(s), found " + occurrences, "OCCURRENCE_MISMATCH", { path: filePath, occurrences });
    }
    if (!all && expected == null && occurrences > 1) {
      throw toolError("search text is ambiguous (" + occurrences + " matches); pass all:true or count", "MULTIPLE_MATCHES", { path: filePath, occurrences });
    }
    const replacements = all || expected != null ? occurrences : 1;
    const updated = replaceLimited(original, search, replacement, replacements);

    let mode;
    if (typeof io.stat === "function") {
      try { mode = (await io.stat(filePath)).mode; } catch (e) { mode = undefined; }
    }
    const tmp = filePath + ".winkit-tmp-" + process.pid + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    try {
      await io.writeFile(tmp, updated, mode != null ? { encoding: "utf8", mode } : "utf8");
      await io.rename(tmp, filePath);
    } catch (e) {
      if (typeof io.unlink === "function") { try { await io.unlink(tmp); } catch (e2) { /* temp already gone */ } }
      throw toolError("atomic write failed: " + (e.message || e), "WRITE_FAILED", { path: filePath, errno: e.code || null });
    }
    return {
      ok: true,
      path: filePath,
      occurrences,
      replacements,
      bytes_before: Buffer.byteLength(original, "utf8"),
      bytes_after: Buffer.byteLength(updated, "utf8"),
    };
  }

  return { batchActions, screenshotRegion, waitForChange, runFastShell, patchFileFast, limits: LIMITS };
}

module.exports = { createFastTools, truncateOutput, hammingHex, normalizeRegion, LIMITS };
