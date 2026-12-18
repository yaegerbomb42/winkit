// Unit tests for vm/fast-tools.cjs. The display/exec/filesystem layer is fully
// mocked, so these run headless and deterministically (no X11, sockets, child
// processes or real files).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createFastTools, truncateOutput, hammingHex, normalizeRegion, LIMITS } = require("../vm/fast-tools.cjs");

/* ── fixtures ── */

function fakeClock(start = 0) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => { t += ms; },
    advance: (ms) => { t += ms; },
  };
}

// Act mock: records every batch payload and returns daemon-shaped outcomes.
function fakeAct({ clock = null, advance = 0, failAt = -1, interruptedAt = -1 } = {}) {
  const calls = [];
  let n = 0;
  const fn = async (actions) => {
    calls.push(actions.map((a) => ({ ...a })));
    if (clock && advance) clock.advance(advance);
    const call = n++;
    if (call === failAt) {
      const e = new Error("daemon exploded");
      e.code = "bad_request";
      throw e;
    }
    const outcomes = actions.map((a, i) => ({ index: i, action: a.action, executed: true }));
    if (call === interruptedAt) {
      outcomes[0] = { index: 0, action: actions[0].action, executed: false, code: "HUMAN_CONTROL" };
      for (let i = 1; i < outcomes.length; i++) outcomes[i] = { index: i, action: actions[i].action, executed: false, code: "HUMAN_CONTROL" };
      return { outcomes, interrupted: "human_control", full_diff_pct: 0, dhash: "x", executed: [] };
    }
    return { outcomes, interrupted: null, full_diff_pct: 3.5, dhash: "abc", width: 100, height: 50, executed: actions.map((a) => a.action) };
  };
  fn.calls = calls;
  return fn;
}

function sequencedCapture(frames, calls = []) {
  let i = 0;
  return async (opts) => {
    calls.push(opts);
    const frame = frames[Math.min(i, frames.length - 1)];
    i++;
    return typeof frame === "function" ? frame(opts) : { ...frame };
  };
}

function memFs(files = {}) {
  const store = new Map(Object.entries(files));
  const calls = [];
  return {
    store,
    calls,
    async readFile(p, enc) {
      if (!store.has(p)) { const e = new Error("ENOENT: no such file " + p); e.code = "ENOENT"; throw e; }
      const v = store.get(p);
      return enc ? String(v) : Buffer.from(String(v));
    },
    async writeFile(p, data) { calls.push(["writeFile", p]); store.set(p, String(data)); },
    async rename(a, b) {
      calls.push(["rename", a, b]);
      if (!store.has(a)) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
      store.set(b, store.get(a));
      store.delete(a);
    },
    async unlink(p) { calls.push(["unlink", p]); store.delete(p); },
    async stat() { return { mode: 0o640 }; },
  };
}

/* ── pure helpers ── */

test("truncateOutput: short text is untouched, long text keeps head+tail and the original byte count", () => {
  const short = truncateOutput("hello", 64);
  assert.deepEqual(short, { text: "hello", bytes: 5, truncated: false });

  const long = truncateOutput("a".repeat(500), 64);
  assert.equal(long.truncated, true);
  assert.equal(long.bytes, 500);
  assert.ok(Buffer.byteLength(long.text, "utf8") <= 64);
  assert.match(long.text, /\[truncated\]/);
  assert.ok(long.text.startsWith("a"));
  assert.ok(long.text.endsWith("a"));
});

test("truncateOutput: never splits a multi-byte character", () => {
  const text = "é".repeat(100); // 200 UTF-8 bytes
  const out = truncateOutput(text, 65);
  assert.equal(out.bytes, 200);
  assert.equal(out.truncated, true);
  assert.ok(!out.text.includes("\uFFFD"), "no replacement characters");
  assert.ok(Buffer.byteLength(out.text, "utf8") <= 65);
});

test("hammingHex: counts differing bits per hex nibble", () => {
  assert.equal(hammingHex("0000000000000000", "ffffffffffffffff"), 64);
  assert.equal(hammingHex("0000", "0001"), 1);
  assert.equal(hammingHex("0000", "0003"), 2);
  assert.equal(hammingHex("abc", "abc"), 0);
  assert.equal(hammingHex("", "ffff"), 0, "unequal lengths compare the common prefix");
});

test("normalizeRegion: defaults, clamping and validation", () => {
  assert.equal(normalizeRegion(null), null);
  assert.deepEqual(normalizeRegion({ x: 10, y: 20, w: 100, h: 50 }), { x: 10, y: 20, w: 100, h: 50 });
  assert.deepEqual(normalizeRegion({ w: 100, h: 100 }), { x: 0, y: 0, w: 100, h: 100 });
  assert.deepEqual(normalizeRegion({ x: 990, y: 980, w: 500, h: 500 }), { x: 990, y: 980, w: 10, h: 20 });
  assert.throws(() => normalizeRegion({ x: 0, y: 0, h: 10 }), (e) => e.code === "bad_request");
  assert.throws(() => normalizeRegion("nope"), (e) => e.code === "bad_request");
});

/* ── batch_actions ── */

test("batchActions: coalesces consecutive display actions into one daemon batch and times each phase", async () => {
  const clock = fakeClock();
  const act = fakeAct({ clock, advance: 5 });
  const captures = [];
  const capture = sequencedCapture([{ hash: "h-end", dhash: "d", width: 100, height: 50 }], captures);
  const fast = createFastTools({ clock, act, capture });

  const res = await fast.batchActions({
    actions: [
      { action: "click", x: 1, y: 2 },
      { action: "type", text: "hi" },
      { action: "sleep_ms", ms: 40 },
      { action: "key", text: "Enter" },
      { action: "capture_end", region: { x: 10, y: 10, w: 50, h: 50 } },
    ],
  });

  assert.equal(act.calls.length, 2, "two display runs");
  assert.deepEqual(act.calls[0].map((a) => a.action), ["click", "type"]);
  assert.deepEqual(act.calls[1].map((a) => a.action), ["key"]);
  assert.equal(res.ok, true);
  assert.equal(res.aborted, false);
  assert.equal(res.sleeps_ms, 40);
  assert.equal(res.total_ms, 50, "5ms run + 40ms sleep + 5ms run");
  assert.equal(res.steps.length, 5);
  assert.equal(res.steps[2].ms, 40, "sleep is measured exactly");
  assert.equal(res.steps[0].batch_ms, 5);
  assert.equal(res.steps[1].batch_ms, 5);
  assert.equal(res.steps[3].ms, 5, "single-action run reports its own ms");
  assert.equal(res.runs.length, 2);
  assert.equal(res.runs[0].diff_pct, 3.5);
  assert.equal(res.runs[0].dhash, "abc");
  assert.equal(res.capture.hash, "h-end");
  assert.deepEqual(captures[0].region, { x: 10, y: 10, w: 50, h: 50 });
});

test("batchActions: long runs are chunked at the daemon's 8-action batch limit", async () => {
  const act = fakeAct();
  const fast = createFastTools({ act, clock: fakeClock() });
  const actions = Array.from({ length: 10 }, (_, i) => ({ action: "click", x: i, y: i }));
  const res = await fast.batchActions({ actions });
  assert.deepEqual(act.calls.map((c) => c.length), [8, 2]);
  assert.equal(res.steps.length, 10);
  assert.equal(res.ok, true);
});

test("batchActions: abort_on_error (default) stops at the first failed batch and marks the rest skipped", async () => {
  const act = fakeAct({ failAt: 0 });
  const fast = createFastTools({ act, clock: fakeClock() });
  const res = await fast.batchActions({
    actions: [
      { action: "click", x: 1, y: 1 },
      { action: "click", x: 2, y: 2 },
      { action: "sleep_ms", ms: 10 },
      { action: "key", text: "a" },
    ],
  });
  assert.equal(res.aborted, true);
  assert.equal(res.abort_index, 0);
  assert.equal(res.ok, false);
  assert.equal(res.steps[0].ok, false);
  assert.equal(res.steps[0].code, "bad_request");
  assert.equal(res.steps[1].ok, false);
  assert.equal(res.steps[2].skipped, true);
  assert.equal(res.steps[2].code, "SKIPPED");
  assert.equal(res.steps[3].skipped, true);
  assert.equal(res.sleeps_ms, 0, "skipped sleeps were never slept");
});

test("batchActions: abort_on_error=false runs each action independently and keeps going", async () => {
  const act = fakeAct({ failAt: 1 });
  const fast = createFastTools({ act, clock: fakeClock() });
  const res = await fast.batchActions({
    abort_on_error: false,
    actions: [
      { action: "click", x: 1, y: 1 },
      { action: "move", x: 2, y: 2 },
      { action: "type", text: "ok" },
    ],
  });
  assert.equal(act.calls.length, 3, "one daemon call per action in best-effort mode");
  assert.equal(res.aborted, false);
  assert.equal(res.ok, false);
  assert.equal(res.steps[0].ok, true);
  assert.equal(res.steps[1].ok, false);
  assert.equal(res.steps[1].code, "bad_request");
  assert.equal(res.steps[2].ok, true);
});

test("batchActions: human takeover always stops the batch, even in best-effort mode", async () => {
  const act = fakeAct({ interruptedAt: 0 });
  const fast = createFastTools({ act, clock: fakeClock() });
  const res = await fast.batchActions({
    abort_on_error: false,
    actions: [{ action: "click", x: 1, y: 1 }, { action: "key", text: "a" }],
  });
  assert.equal(res.aborted, true);
  assert.equal(res.steps[0].ok, false);
  assert.equal(res.steps[0].code, "HUMAN_CONTROL");
  assert.equal(res.steps[1].skipped, true);
});

test("batchActions: bounds steps and total sleep, rejects unknown actions", async () => {
  const fast = createFastTools({ act: fakeAct(), clock: fakeClock() });
  await assert.rejects(
    () => fast.batchActions({ actions: [{ action: "sleep_ms", ms: 6000 }, { action: "sleep_ms", ms: 6000 }] }),
    (e) => e.code === "bad_request" && /exceeds/.test(e.message),
  );
  await assert.rejects(
    () => fast.batchActions({ actions: Array.from({ length: LIMITS.MAX_BATCH_STEPS + 1 }, () => ({ action: "click" })) }),
    (e) => e.code === "bad_request",
  );
  await assert.rejects(
    () => fast.batchActions({ actions: [{ action: "fly" }] }),
    (e) => e.code === "bad_request" && /unsupported action/.test(e.message),
  );
  await assert.rejects(() => fast.batchActions({ actions: [] }), (e) => e.code === "bad_request");
});

test("batchActions: wait is a bounded sleep alias and capture_end can carry an image", async () => {
  const clock = fakeClock();
  const image = { data: "AAA", mimeType: "image/webp" };
  const capture = async () => ({ hash: "h", dhash: "d", width: 10, height: 10, image });
  const fast = createFastTools({ act: fakeAct(), clock, capture });
  const res = await fast.batchActions({
    actions: [
      { action: "wait", ms: 25 },
      { action: "capture_end", include_image: true },
    ],
  });
  assert.equal(res.sleeps_ms, 25);
  assert.equal(res.steps[0].action, "sleep_ms");
  assert.equal(res.steps[0].ms, 25);
  assert.deepEqual(res.capture.image, image);
});

test("batchActions: a capture_end failure aborts when requested and continues otherwise", async () => {
  const boom = async () => { const e = new Error("no display"); e.code = "capture_failed"; throw e; };
  const strict = createFastTools({ act: fakeAct(), clock: fakeClock(), capture: boom });
  const strictRes = await strict.batchActions({ actions: [{ action: "capture_end" }, { action: "click" }] });
  assert.equal(strictRes.aborted, true);
  assert.equal(strictRes.steps[1].skipped, true);

  const lenient = createFastTools({ act: fakeAct(), clock: fakeClock(), capture: boom });
  const lenientRes = await lenient.batchActions({ abort_on_error: false, actions: [{ action: "capture_end" }, { action: "click" }] });
  assert.equal(lenientRes.aborted, false);
  assert.equal(lenientRes.steps[0].ok, false);
  assert.equal(lenientRes.steps[1].ok, true);
});

/* ── screenshot_region ── */

test("screenshotRegion: forwards the normalized region and returns image + hash", async () => {
  const calls = [];
  const capture = sequencedCapture([{ hash: "h1", dhash: "d1", width: 1280, height: 800, image: { data: "IMG", mimeType: "image/webp" } }], calls);
  const fast = createFastTools({ capture, clock: fakeClock() });
  const res = await fast.screenshotRegion({ region: { x: 100, y: 200, w: 300, h: 400 }, quality: 70 });
  assert.deepEqual(calls[0].region, { x: 100, y: 200, w: 300, h: 400 });
  assert.equal(calls[0].quality, 70);
  assert.equal(calls[0].includeImage, true);
  assert.deepEqual(res.image, { data: "IMG", mimeType: "image/webp" });
  assert.equal(res.hash, "h1");
  assert.equal(res.width, 1280);
});

test("screenshotRegion: include_image=false omits the payload, invalid region rejects", async () => {
  const capture = async () => ({ hash: "h", dhash: "d", width: 1, height: 1, image: { data: "IMG", mimeType: "image/png" } });
  const fast = createFastTools({ capture, clock: fakeClock() });
  const res = await fast.screenshotRegion({ include_image: false });
  assert.equal(res.image, undefined);
  assert.equal(res.image_omitted, true);
  await assert.rejects(() => fast.screenshotRegion({ region: { w: -1, h: 10 } }), (e) => e.code === "bad_request");
});

/* ── wait_for_change ── */

test("waitForChange: unchanged screen times out with elapsed ms and poll count", async () => {
  const clock = fakeClock();
  const capture = sequencedCapture([{ hash: "same", dhash: "0000000000000000" }]);
  const fast = createFastTools({ capture, clock });
  const res = await fast.waitForChange({ timeout_ms: 300, interval_ms: 100 });
  assert.equal(res.changed, false);
  assert.equal(res.timed_out, true);
  assert.equal(res.elapsed_ms, 300);
  assert.equal(res.polls, 3);
  assert.equal(res.before, "same");
  assert.equal(res.after, "same");
});

test("waitForChange: returns as soon as the hash changes", async () => {
  const clock = fakeClock();
  const capture = sequencedCapture([
    { hash: "h0" }, { hash: "h0" }, { hash: "h0" }, { hash: "h1" },
  ]);
  const fast = createFastTools({ capture, clock });
  const res = await fast.waitForChange({ timeout_ms: 1000, interval_ms: 100 });
  assert.equal(res.changed, true);
  assert.equal(res.timed_out, false);
  assert.equal(res.elapsed_ms, 300);
  assert.equal(res.polls, 3);
  assert.equal(res.before, "h0");
  assert.equal(res.after, "h1");
});

test("waitForChange: min_distance uses perceptual dhash distance, not exact hashes", async () => {
  const clock = fakeClock();
  const capture = sequencedCapture([
    { hash: "constant", dhash: "0000000000000000" },
    { hash: "constant", dhash: "0000000000000003" }, // 2 bits differ
  ]);
  const fast = createFastTools({ capture, clock });
  const changed = await fast.waitForChange({ timeout_ms: 1000, interval_ms: 100, min_distance: 2 });
  assert.equal(changed.changed, true);
  assert.equal(changed.dhash, "0000000000000003");

  const clock2 = fakeClock();
  const capture2 = sequencedCapture([
    { hash: "constant", dhash: "0000000000000000" },
    { hash: "constant", dhash: "0000000000000003" },
  ]);
  const fast2 = createFastTools({ capture: capture2, clock: clock2 });
  const quiet = await fast2.waitForChange({ timeout_ms: 200, interval_ms: 100, min_distance: 3 });
  assert.equal(quiet.changed, false);
  assert.equal(quiet.timed_out, true);
});

test("waitForChange: baseline_hash skips the initial capture; region is forwarded", async () => {
  const clock = fakeClock();
  const calls = [];
  const capture = sequencedCapture([{ hash: "h-new" }], calls);
  const fast = createFastTools({ capture, clock });
  const res = await fast.waitForChange({ baseline_hash: "h-old", timeout_ms: 500, interval_ms: 100, region: { x: 1, y: 2, w: 30, h: 40 } });
  assert.equal(res.changed, true);
  assert.equal(res.before, "h-old");
  assert.equal(calls.length, 1, "no baseline capture");
  assert.deepEqual(calls[0].region, { x: 1, y: 2, w: 30, h: 40 });
  assert.equal(calls[0].includeImage, false);
});

/* ── run_fast_shell ── */

test("runFastShell: success, non-zero exit and timeout are reported honestly", async () => {
  const specs = [];
  const exec = async (spec) => {
    specs.push(spec);
    if (spec.command === "fail") return { code: 2, signal: null, stdout: "out", stderr: "err", timed_out: false };
    if (spec.command === "hang") return { code: null, signal: "SIGKILL", stdout: "", stderr: "", timed_out: true };
    return { code: 0, signal: null, stdout: "hello\n", stderr: "", timed_out: false };
  };
  const fast = createFastTools({ exec, clock: fakeClock() });

  const ok = await fast.runFastShell({ command: "echo", args: ["hi"], cwd: "/tmp", stdin: "in" });
  assert.equal(ok.ok, true);
  assert.equal(ok.exit_code, 0);
  assert.equal(ok.stdout_bytes, 6);
  assert.deepEqual(specs[0].args, ["hi"]);
  assert.equal(specs[0].cwd, "/tmp");
  assert.equal(specs[0].stdin, "in");

  const failed = await fast.runFastShell({ command: "fail" });
  assert.equal(failed.ok, false);
  assert.equal(failed.exit_code, 2);
  assert.equal(failed.stderr, "err");

  const hung = await fast.runFastShell({ command: "hang", timeout_ms: 50 });
  assert.equal(hung.ok, false);
  assert.equal(hung.timed_out, true);
  assert.equal(hung.signal, "SIGKILL");
});

test("runFastShell: output is truncated with original byte counts; multibyte stays intact", async () => {
  const exec = async () => ({ code: 0, signal: null, stdout: "a".repeat(500) + "é".repeat(100), stderr: "e".repeat(500), timed_out: false });
  const fast = createFastTools({ exec, clock: fakeClock() });
  const res = await fast.runFastShell({ command: "x", max_output_bytes: 128 });
  assert.equal(res.stdout_bytes, 700);
  assert.equal(res.stdout_truncated, true);
  assert.ok(Buffer.byteLength(res.stdout, "utf8") <= 128);
  assert.ok(!res.stdout.includes("\uFFFD"));
  assert.equal(res.stderr_bytes, 500);
  assert.equal(res.stderr_truncated, true);
});

test("runFastShell: bounds the timeout, rejects empty commands and surfaces exec errors", async () => {
  const specs = [];
  const exec = async (spec) => { specs.push(spec); return { code: 0, stdout: "", stderr: "", timed_out: false }; };
  const fast = createFastTools({ exec, clock: fakeClock() });
  await fast.runFastShell({ command: "x", timeout_ms: 10 ** 9 });
  assert.equal(specs[0].timeout_ms, LIMITS.MAX_SHELL_TIMEOUT_MS);
  await assert.rejects(() => fast.runFastShell({}), (e) => e.code === "bad_request");

  const broken = createFastTools({ exec: async () => { const e = new Error("spawn failed"); e.code = "ENOENT"; throw e; }, clock: fakeClock() });
  const res = await broken.runFastShell({ command: "missing" });
  assert.equal(res.ok, false);
  assert.equal(res.code, "ENOENT");
});

/* ── patch_file_fast ── */

test("patchFileFast: exact single replace writes a temp file and renames atomically", async () => {
  const fs = memFs({ "/tmp/a.txt": "hello world" });
  const fast = createFastTools({ fs, clock: fakeClock() });
  const res = await fast.patchFileFast({ path: "/tmp/a.txt", search: "world", replace: "there" });
  assert.equal(res.ok, true);
  assert.equal(res.occurrences, 1);
  assert.equal(res.replacements, 1);
  assert.equal(fs.store.get("/tmp/a.txt"), "hello there");
  const renamed = fs.calls.find((c) => c[0] === "rename");
  assert.ok(renamed, "renamed into place");
  assert.equal(renamed[2], "/tmp/a.txt");
  assert.ok(!fs.store.has(renamed[1]), "temp file no longer exists");
});

test("patchFileFast: occurrence checks reject missing and ambiguous matches", async () => {
  const fs = memFs({ "/tmp/a.txt": "x x" });
  const fast = createFastTools({ fs, clock: fakeClock() });
  await assert.rejects(
    () => fast.patchFileFast({ path: "/tmp/a.txt", search: "nope", replace: "y" }),
    (e) => e.code === "SEARCH_NOT_FOUND",
  );
  await assert.rejects(
    () => fast.patchFileFast({ path: "/tmp/a.txt", search: "x", replace: "y" }),
    (e) => e.code === "MULTIPLE_MATCHES" && e.occurrences === 2,
  );
  await assert.rejects(
    () => fast.patchFileFast({ path: "/tmp/a.txt", search: "x", replace: "y", count: 3 }),
    (e) => e.code === "OCCURRENCE_MISMATCH",
  );
});

test("patchFileFast: all:true and count both replace every validated match", async () => {
  const fs = memFs({ "/tmp/a.txt": "x x x" });
  const fast = createFastTools({ fs, clock: fakeClock() });
  const all = await fast.patchFileFast({ path: "/tmp/a.txt", search: "x", replace: "y", all: true });
  assert.equal(all.replacements, 3);
  assert.equal(fs.store.get("/tmp/a.txt"), "y y y");

  fs.store.set("/tmp/b.txt", "x x");
  const counted = await fast.patchFileFast({ path: "/tmp/b.txt", search: "x", replace: "z", count: 2 });
  assert.equal(counted.replacements, 2);
  assert.equal(fs.store.get("/tmp/b.txt"), "z z");
});

test("patchFileFast: replacement is literal ($ patterns are not interpreted)", async () => {
  const fs = memFs({ "/tmp/a.txt": "price" });
  const fast = createFastTools({ fs, clock: fakeClock() });
  await fast.patchFileFast({ path: "/tmp/a.txt", search: "price", replace: "$& $1 $$" });
  assert.equal(fs.store.get("/tmp/a.txt"), "$& $1 $$");
});

test("patchFileFast: a failed write cleans up the temp file and reports WRITE_FAILED", async () => {
  const base = memFs({ "/tmp/a.txt": "hello" });
  const fs = { ...base, writeFile: async () => { const e = new Error("disk full"); e.code = "ENOSPC"; throw e; } };
  const fast = createFastTools({ fs, clock: fakeClock() });
  await assert.rejects(
    () => fast.patchFileFast({ path: "/tmp/a.txt", search: "hello", replace: "bye" }),
    (e) => e.code === "WRITE_FAILED",
  );
  assert.ok(base.calls.some((c) => c[0] === "unlink"), "temp file removed");
  assert.equal(base.store.get("/tmp/a.txt"), "hello", "original untouched");
});

test("patchFileFast: read failures and oversized files are rejected", async () => {
  const fs = memFs({});
  const fast = createFastTools({ fs, clock: fakeClock() });
  await assert.rejects(
    () => fast.patchFileFast({ path: "/tmp/missing.txt", search: "x", replace: "y" }),
    (e) => e.code === "ENOENT",
  );
  fs.store.set("/tmp/big.txt", "x".repeat(LIMITS.MAX_PATCH_BYTES + 1));
  await assert.rejects(
    () => fast.patchFileFast({ path: "/tmp/big.txt", search: "x", replace: "y" }),
    (e) => e.code === "too_large",
  );
  await assert.rejects(() => fast.patchFileFast({ path: "/tmp/a.txt", search: "" }), (e) => e.code === "bad_request");
});

/* ── dependency injection contract ── */

test("createFastTools: every tool is present and missing dependencies fail with code unavailable", async () => {
  const fast = createFastTools({ clock: fakeClock() });
  for (const name of ["batchActions", "screenshotRegion", "waitForChange", "runFastShell", "patchFileFast"]) {
    assert.equal(typeof fast[name], "function", name);
  }
  const unavailable = (e) => e.code === "unavailable";
  await assert.rejects(() => fast.batchActions({ actions: [{ action: "click" }] }), unavailable);
  await assert.rejects(() => fast.screenshotRegion({}), unavailable);
  await assert.rejects(() => fast.waitForChange({ timeout_ms: 50 }), unavailable);
  await assert.rejects(() => fast.runFastShell({ command: "ls" }), unavailable);
  await assert.rejects(() => fast.patchFileFast({ path: "/tmp/a", search: "a" }), unavailable);
  assert.ok(Object.isFrozen(fast.limits));
});
