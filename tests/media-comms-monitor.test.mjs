import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createToolRegistry } from "../daemon/tools/index.mjs";
import {
  createMediaLibrary, runMediaPipeline, routeMediaProvider, chunkPlan, transcriptCoverage,
} from "../daemon/tools/media.mjs";
import { createCommsHub } from "../daemon/tools/comms.mjs";
import { createCalendar, zonedLocalToUtcMs, formatInZone } from "../daemon/tools/calendar.mjs";
import {
  createMonitorDaemon, diffSnapshots, snapshotPrice, snapshotNews, snapshotSite,
} from "../daemon/tools/monitor.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "winkit-mcm-"));

test("media pipeline: generate → edit → library provenance chain", () => {
  const lib = createMediaLibrary({ root: tmp() });
  const out = runMediaPipeline(lib, { prompt: "sunset over lake", overlay: "v2", speak: true });
  assert.equal(out.generated.kind, "image");
  assert.equal(out.edited.provenance.parentIds[0], out.generated.id);
  assert.ok(out.edited.provenance.sha256);
  assert.equal(out.tts.kind, "tts");
  assert.ok(out.tts.durationMs >= 200);
  const listed = lib.list();
  assert.equal(listed.length, 3);
  assert.ok(listed.every((i) => i.provenance?.sha256 && i.provenance.provider === "local"));
  const route = routeMediaProvider("generate");
  assert.equal(route.id, "local");
  assert.equal(route.free, true);
  assert.throws(() => routeMediaProvider("generate", { prefer: "openai", configured: ["openai"] }), /unavailable/);
});

test("media transcribe: chunks cover duration; missing transcript refuses", () => {
  const lib = createMediaLibrary({ root: tmp() });
  const chunks = chunkPlan(32_000, 15_000);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[2].endMs, 32_000);
  const item = lib.transcribe({ durationMs: 32_000, chunkMs: 15_000, transcript: "one two three four five six" });
  assert.equal(item.coverage.coverage, 1);
  assert.equal(transcriptCoverage(item.segments, 32_000).coverage, 1);
  assert.throws(() => lib.transcribe({ durationMs: 1000 }), /refusing to invent/);
});

test("comms approval: send without approval never hits transport", async () => {
  const calls = [];
  const hub = createCommsHub({ transport: async (p) => { calls.push(p); return { id: "m1" }; } });
  hub.upsertContact({ name: "Ada", email: "ada@example.com" });
  const draft = hub.draftEmail({ to: "ada@example.com", subject: "hi", body: "hello" });
  await assert.rejects(() => hub.sendEmail({ draftId: draft.id, idempotencyKey: "k1" }), /approval/);
  assert.equal(calls.length, 0);
  const sent = await hub.sendEmail({ draftId: draft.id, idempotencyKey: "k1", approval: true });
  assert.equal(sent.sent, true);
  assert.equal(sent.receipt.id, "m1");
  assert.equal(calls.length, 1);
});

test("duplicate send: same idempotency key is exactly-once", async () => {
  const calls = [];
  const hub = createCommsHub({ transport: async (p) => { calls.push(p); return { id: "msg-" + calls.length }; } });
  const a = await hub.sendMessage({ to: "bob", body: "ping", threadId: "t1", idempotencyKey: "once", approval: true });
  const b = await hub.sendMessage({ to: "bob", body: "ping", threadId: "t1", idempotencyKey: "once", approval: true });
  assert.equal(a.sent, true);
  assert.equal(b.duplicate, true);
  assert.equal(b.receipt.id, a.receipt.id);
  assert.equal(calls.length, 1);
  assert.equal(hub.readThread("t1").length, 1);
});

test("timezone: Chicago wall time converts and free slots report both zones", () => {
  // 2026-12-19 is CST (UTC-6): 09:00 Chicago = 15:00 UTC.
  const utc = zonedLocalToUtcMs("2026-12-19 09:00", "America/Chicago");
  assert.equal(new Date(utc).toISOString(), "2026-12-19T15:00:00.000Z");
  assert.equal(formatInZone(utc, "UTC"), "2026-12-19 15:00");
  assert.equal(formatInZone(utc, "America/Chicago"), "2026-12-19 09:00");
  // Spring-forward gap 2026-03-08 02:30 America/Chicago does not exist.
  assert.throws(() => zonedLocalToUtcMs("2026-03-08 02:30", "America/Chicago"), /DST gap/);
  const cal = createCalendar();
  cal.create({ title: "busy", timeZone: "America/Chicago", startLocal: "2026-12-19 09:00", endLocal: "2026-12-19 10:00" });
  const fromUtc = zonedLocalToUtcMs("2026-12-19 08:00", "America/Chicago");
  const toUtc = zonedLocalToUtcMs("2026-12-19 11:00", "America/Chicago");
  const slots = cal.findFreeTimes({ fromUtc, toUtc, durationMs: 30 * 60_000, zones: ["America/Chicago", "UTC"] });
  assert.ok(slots.length >= 1);
  assert.ok(slots.every((s) => s.endUtc <= zonedLocalToUtcMs("2026-12-19 09:00", "America/Chicago")
    || s.startUtc >= zonedLocalToUtcMs("2026-12-19 10:00", "America/Chicago")));
  assert.ok(slots[0].local["America/Chicago"]);
  assert.ok(slots[0].local.UTC);
});

test("scheduled send waits for zoned due time then fires once", async () => {
  const calls = [];
  let now = zonedLocalToUtcMs("2026-12-19 08:00", "America/Chicago");
  const hub = createCommsHub({
    now: () => now,
    transport: async () => { calls.push(now); return { id: "sch-1" }; },
  });
  hub.scheduleSend({
    kind: "email", local: "2026-12-19 09:00", timeZone: "America/Chicago",
    idempotencyKey: "due-1",
    payload: { to: "ada@example.com", subject: "later", body: "go", approval: true, idempotencyKey: "due-1" },
  });
  assert.deepEqual(await hub.tick(now), []);
  now = zonedLocalToUtcMs("2026-12-19 09:00", "America/Chicago");
  const fired = await hub.tick(now);
  assert.equal(fired.length, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(await hub.tick(now + 60_000), []);
  assert.equal(calls.length, 1);
});

test("monitor change detection: baseline silent, material diff alerts, kill switch holds deadlines", async () => {
  let price = 10;
  let site = "hello world";
  let headlines = ["alpha"];
  let now = 1_000_000;
  const mon = createMonitorDaemon({
    now: () => now,
    fetchPrice: async () => ({ price }),
    fetchNews: async () => ({ headlines }),
    fetchSite: async () => ({ text: site, contentType: "text/plain" }),
  });
  const pw = mon.addWatcher({ kind: "price", target: "ACME", intervalMs: 1, priceAbs: 1 });
  mon.addWatcher({ kind: "news", target: "wire", intervalMs: 1 });
  mon.addWatcher({ kind: "site", target: "https://example.com/status", intervalMs: 1 });
  assert.throws(() => mon.addWatcher({ kind: "site", target: "http://127.0.0.1/" }), /refused/);

  let tick = await mon.tick(now);
  assert.equal(tick.alerts.length, 0, "first snapshot is baseline");
  price = 10.2;
  now += 10;
  tick = await mon.tick(now);
  assert.equal(tick.alerts.length, 0, "sub-threshold price move is not material");
  price = 12;
  headlines = ["alpha", "beta"];
  site = "hello world changed";
  now += 10;
  tick = await mon.tick(now);
  assert.equal(tick.alerts.length, 3);
  const priceAlert = tick.alerts.find((a) => a.kind === "price");
  assert.equal(priceAlert.diff.evidence.delta, 1.8);
  const newsAlert = tick.alerts.find((a) => a.kind === "news");
  assert.deepEqual(newsAlert.diff.evidence.added, ["beta"]);
  const siteAlert = tick.alerts.find((a) => a.kind === "site");
  assert.notEqual(siteAlert.diff.evidence.prevHash, siteAlert.diff.evidence.nextHash);

  const same = diffSnapshots(snapshotPrice({ price: 5 }), snapshotPrice({ price: 5 }));
  assert.equal(same.material, false);
  assert.equal(diffSnapshots(snapshotNews({ headlines: ["a"] }), snapshotNews({ headlines: ["a"] })).material, false);
  assert.equal(diffSnapshots(snapshotSite({ text: "x" }), snapshotSite({ text: "x" })).material, false);

  mon.addDeadline({ id: "d1", dueAt: now + 5, payload: { run: "report" } });
  mon.kill();
  now += 10;
  tick = await mon.tick(now);
  assert.equal(tick.killed, true);
  assert.equal(mon.listRuns().length, 0);
  mon.resume();
  tick = await mon.tick(now);
  assert.equal(tick.runs.length, 1);
  assert.equal(tick.runs[0].deadlineId, "d1");
  tick = await mon.tick(now + 1);
  assert.equal(tick.runs.length, 0, "deadline daemon runs exactly once");
  assert.equal(pw.id.startsWith("wat-"), true);
});

test("registry: implemented media/comms tools invoke; remaining planned still refuse", async () => {
  const root = tmp();
  const calls = [];
  const hub = createCommsHub({ transport: async () => { calls.push(1); return { id: "r1" }; } });
  const reg = createToolRegistry({ root, commsHub: hub });
  const img = await reg.invoke("media.image", { action: "generate", prompt: "icon" }, { granted: ["fs:write"] });
  assert.equal(img.outcome, "ok");
  assert.ok(img.result.provenance.sha256);
  const denied = await reg.invoke("comms.email", {
    action: "send", to: "ada@example.com", subject: "x", body: "y", idempotencyKey: "reg-1", approval: true,
  }, { granted: ["credentials", "external-send"], approval: false });
  assert.equal(denied.outcome, "denied");
  const sent = await reg.invoke("comms.email", {
    action: "send", to: "ada@example.com", subject: "x", body: "y", idempotencyKey: "reg-1", approval: true,
  }, { granted: ["credentials", "external-send"], approval: true });
  assert.equal(sent.outcome, "ok");
  const planned = reg.list({ status: "planned" })[0] || { id: "test.planned_probe", permissions: ["fs:read"] };
  if (!reg.get(planned.id)) reg.register({
    id: planned.id, category: "media", description: "Synthetic planned probe: must refuse honestly.",
    permissions: ["fs:read"], status: "planned", version: "1.0.0",
    input: { type: "object", properties: {} }, output: { type: "object" },
    costCredits: 0, latencyP50Ms: 1, latencyP95Ms: 1, reliability: 0.5, verification: "refusal only",
  });
  const env = await reg.invoke(planned.id, {}, { granted: planned.permissions });
  assert.match(env.error, /planned/);
});
