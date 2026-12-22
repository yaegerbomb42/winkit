import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// probe-saved quota burn: every probe is a model-list call plus up to
// maxModels one-token completions on the user's own key. Duplicate ids in
// one request, and concurrent identical requests (double-click, two tabs,
// client retry), must not multiply that spend — a burned free-tier quota
// is a 429 on the user's actual first task.
const lib = await import("../src/lib/server/probe-saved.ts");

test("dedupeProbeIds: duplicates collapse, order kept, cap applies to unique ids", () => {
  assert.deepEqual(lib.dedupeProbeIds(["a", "a", "a", "b", "a", "c"]), ["a", "b", "c"]);
  // 20 copies of one id must not crowd distinct profiles out of the cap.
  const many = [...Array(20).fill("a"), "b", "c"];
  assert.deepEqual(lib.dedupeProbeIds(many), ["a", "b", "c"]);
  const distinct = Array.from({ length: 30 }, (_, i) => "p" + i);
  assert.equal(lib.dedupeProbeIds(distinct).length, 20);
  assert.deepEqual(lib.dedupeProbeIds(["", "a", "", "b"]), ["a", "b"]);
  assert.deepEqual(lib.dedupeProbeIds([]), []);
});

test("normalizeMaxModels: NaN/Infinity/fractions never slice to zero models", () => {
  assert.equal(lib.normalizeMaxModels(undefined), 8);
  assert.equal(lib.normalizeMaxModels(Number.NaN), 8);
  assert.equal(lib.normalizeMaxModels(Number.POSITIVE_INFINITY), 8);
  assert.equal(lib.normalizeMaxModels("8"), 8);
  assert.equal(lib.normalizeMaxModels(0), 1);
  assert.equal(lib.normalizeMaxModels(-5), 1);
  assert.equal(lib.normalizeMaxModels(3.9), 3);
  assert.equal(lib.normalizeMaxModels(1000), 40);
});

test("coalesceProbe: concurrent identical probes run once, both callers get the result", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  const fn = async () => {
    calls++;
    await gate;
    return { ok: true, n: calls };
  };
  const p1 = lib.coalesceProbe("owner|p1|t0|false|8", fn);
  const p2 = lib.coalesceProbe("owner|p1|t0|false|8", fn);
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(calls, 1, "one provider probe, not two");
  assert.deepEqual(r1, r2);
});

test("coalesceProbe: different keys (rotated secret = new updatedAt, other opts) never share", async () => {
  let calls = 0;
  const fn = async () => ++calls;
  const [a, b, c] = await Promise.all([
    lib.coalesceProbe("owner|p1|t0|false|8", fn),
    lib.coalesceProbe("owner|p1|t1|false|8", fn),
    lib.coalesceProbe("owner|p1|t0|true|8", fn),
  ]);
  assert.equal(calls, 3);
  assert.deepEqual([a, b, c].sort(), [1, 2, 3]);
});

test("coalesceProbe: settled probes are evicted — a later refresh re-probes", async () => {
  let calls = 0;
  const fn = async () => ++calls;
  assert.equal(await lib.coalesceProbe("owner|p2|t0|false|8", fn), 1);
  assert.equal(await lib.coalesceProbe("owner|p2|t0|false|8", fn), 2);
});

test("coalesceProbe: rejection reaches every waiter and evicts (retry can re-probe)", async () => {
  let calls = 0;
  const fn = async () => {
    calls++;
    if (calls === 1) throw new Error("provider down");
    return "ok";
  };
  const p1 = lib.coalesceProbe("owner|p3|t0|false|8", fn);
  const p2 = lib.coalesceProbe("owner|p3|t0|false|8", fn);
  await assert.rejects(p1, /provider down/);
  await assert.rejects(p2, /provider down/);
  assert.equal(calls, 1);
  assert.equal(await lib.coalesceProbe("owner|p3|t0|false|8", fn), "ok");
});

test("route wiring: probe-saved dedupes, coalesces, and normalizes (server+apps parity)", () => {
  for (const root of ["../src", "../../../apps/winkit/src"]) {
    const route = fs.readFileSync(new URL(`${root}/app/api/providers/probe-saved/route.ts`, import.meta.url), "utf8");
    assert.match(route, /dedupeProbeIds\(/, `${root} route dedupes ids`);
    assert.match(route, /coalesceProbe\(/, `${root} route coalesces concurrent probes`);
    assert.match(route, /normalizeMaxModels\(/, `${root} route normalizes maxModels`);
    assert.match(route, /updatedAt/, `${root} coalesce key carries profile version`);
    assert.doesNotMatch(route, /catch \{\}/, `${root} route never silently swallows persist failure`);
    assert.match(route, /could not be saved/, `${root} persist failure is surfaced on the probe result`);
    const helper = fs.readFileSync(new URL(`${root}/lib/server/probe-saved.ts`, import.meta.url), "utf8");
    assert.ok(helper.length > 0);
  }
  const a = fs.readFileSync(new URL("../src/lib/server/probe-saved.ts", import.meta.url), "utf8");
  const b = fs.readFileSync(new URL("../../../apps/winkit/src/lib/server/probe-saved.ts", import.meta.url), "utf8");
  assert.equal(a, b, "probe-saved helper mirrors identical");
  const ra = fs.readFileSync(new URL("../src/app/api/providers/probe-saved/route.ts", import.meta.url), "utf8");
  const rb = fs.readFileSync(new URL("../../../apps/winkit/src/app/api/providers/probe-saved/route.ts", import.meta.url), "utf8");
  assert.equal(ra, rb, "probe-saved route mirrors identical");
});
