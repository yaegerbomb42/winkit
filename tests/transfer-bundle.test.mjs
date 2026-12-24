import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const b = await import("../src/lib/transferBundle.ts");
const { emptyProcedureLibrary } = await import("../src/lib/procedures.ts");

const SECRET_SETTINGS = {
  provider: "openrouter",
  apiKey: "sk-live-secret",
  savedKeys: { openai: "sk-saved-secret" },
  baseUrl: "https://api.example.com/v1",
  model: "some/model",
  maxTokens: 8192,
  daemonUrl: "http://127.0.0.1:7777",
  daemonToken: "pairing-secret",
  cpus: 8,
  memGb: 16,
  diskGb: 40,
  vmPreset: "heavy",
  computeAuto: false,
  swapGb: 2,
  shmMb: null,
  gpuMode: "auto",
  gpuDeviceIds: [],
  gpuStrict: false,
  computeBackend: "docker",
  hostSidecarUrl: "http://10.0.0.2:9999",
  sidecarMemReserveGb: 0,
  thermalPolicy: "auto",
  allowUnsafeLimits: false,
  workspaceId: "default",
  browserUseKey: "browser-secret",
  connectors: { github: "ghp_secret" },
  mcpEnabled: ["filesystem"],
  mcpCustom: '{"env":{"TOKEN":"mcp-secret"}}',
  uiMode: "full",
  runNotifications: true,
  vmPersistence: "persistent",
  maxContextTokens: 128000,
};

const memory = (over = {}) => ({
  id: "mem_1",
  bucket: "project_facts",
  text: "The deploy script lives in ops/scripts.",
  fingerprint: "stale-fingerprint",
  source: "manual",
  sessionId: null,
  paths: ["ops/scripts"],
  keywords: ["deploy"],
  pinned: true,
  hits: 3,
  supersededAt: null,
  supersededBy: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  ...over,
});

test("export is allowlist-only: no secret or device field ever enters the bundle", () => {
  const bundle = b.buildTransferBundle({
    settings: SECRET_SETTINGS,
    memories: [memory()],
    procedures: emptyProcedureLibrary(),
    capturedProcedures: [],
    exportedAt: "2026-12-18T00:00:00.000Z",
  });
  const json = JSON.stringify(bundle);
  for (const secret of ["sk-live-secret", "sk-saved-secret", "pairing-secret", "browser-secret", "ghp_secret", "mcp-secret", "10.0.0.2"]) {
    assert.ok(!json.includes(secret), `bundle leaked ${secret}`);
  }
  for (const key of ["apiKey", "savedKeys", "daemonToken", "daemonUrl", "browserUseKey", "connectors", "mcpCustom", "hostSidecarUrl", "workspaceId"]) {
    assert.ok(!(key in bundle.settings), `settings carried ${key}`);
  }
  assert.equal(bundle.settings.provider, "openrouter");
  assert.equal(bundle.settings.model, "some/model");
  assert.deepEqual(bundle.settings.mcpEnabled, ["filesystem"]);
  assert.equal(bundle.format, "winkit.transfer-bundle");
});

test("round trip: build → stringify → parse preserves sections", () => {
  const bundle = b.buildTransferBundle({
    settings: SECRET_SETTINGS,
    memories: [memory(), memory({ id: "mem_2", text: "Prefer dark UI.", bucket: "behavior_rules", supersededAt: "2026-12-03T00:00:00.000Z" })],
    procedures: emptyProcedureLibrary(),
    capturedProcedures: [{ id: "captured-x", title: "X", description: "", objective: "do x", fields: [], steps: ["a", "b"], sourceRunId: null, createdAt: "2026-12-01T00:00:00.000Z" }],
    exportedAt: "2026-12-18T00:00:00.000Z",
  });
  const parsed = b.parseTransferBundle(JSON.stringify(bundle));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.warnings, []);
  const summary = b.bundleSummary(parsed.bundle);
  assert.equal(summary.memories, 2);
  assert.equal(summary.activeMemories, 1);
  assert.equal(summary.capturedProcedures, 1);
  assert.ok(summary.settingsFields > 10);
  // Fingerprint is recomputed, never trusted from the file.
  assert.notEqual(parsed.bundle.memories[0].fingerprint, "stale-fingerprint");
});

test("import drops smuggled secret settings keys and reports them", () => {
  const parsed = b.parseTransferBundle({
    format: "winkit.transfer-bundle",
    version: 1,
    exportedAt: "2026-12-18T00:00:00.000Z",
    settings: { model: "m", apiKey: "sk-smuggled", daemonToken: "tok", provider: "not-a-provider", cpus: "lots", baseUrl: "https://user:pass@host/v1" },
    memories: [],
    procedures: { version: 1, procedures: [] },
    capturedProcedures: [],
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.bundle.settings, { model: "m" });
  assert.ok(parsed.warnings.some((w) => w.includes("apiKey")));
  assert.ok(!JSON.stringify(parsed.bundle).includes("sk-smuggled"));
});

test("wrong format, wrong version and bad JSON are fatal; bad sections degrade", () => {
  assert.equal(b.parseTransferBundle("not json").ok, false);
  assert.equal(b.parseTransferBundle({ format: "other", version: 1 }).ok, false);
  assert.equal(b.parseTransferBundle({ format: "winkit.transfer-bundle", version: 99 }).ok, false);
  const parsed = b.parseTransferBundle({
    format: "winkit.transfer-bundle",
    version: 1,
    settings: "nope",
    memories: [{ bucket: "nope", text: "x" }, memory()],
    procedures: { procedures: [{ garbage: true }] },
    capturedProcedures: [{ id: "not-captured" }],
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.bundle.memories.length, 1);
  assert.equal(parsed.bundle.capturedProcedures.length, 0);
  assert.ok(parsed.warnings.length >= 2);
});

test("memory candidates: retired and in-bundle duplicates are skipped, source is import", () => {
  const { candidates, retiredSkipped, duplicatesSkipped } = b.bundleMemoryCandidates([
    b.sanitizeBundleMemory(memory()),
    b.sanitizeBundleMemory(memory({ id: "mem_dup" })),
    b.sanitizeBundleMemory(memory({ id: "mem_old", text: "Old fact.", supersededAt: "2026-12-03T00:00:00.000Z" })),
  ]);
  assert.equal(candidates.length, 1);
  assert.equal(retiredSkipped, 1);
  assert.equal(duplicatesSkipped, 1);
  assert.equal(candidates[0].source, "import");
  assert.equal(candidates[0].pinned, true);
});

test("procedure merge: newer wins, ties keep local, imported stay candidates", async () => {
  const { captureProcedure } = await import("../src/lib/procedures.ts");
  const proc = (id, updatedAt) => ({
    ...captureProcedure({
      title: `Proc ${id}`,
      entries: [
        { id: 1, kind: "computer", tag: "computer", text: "left_click 640, 420", detail: '"Export" button', at: 1000 },
        { id: 2, kind: "computer", tag: "computer", text: "screenshot", at: 2000 },
      ],
      sourceRunId: "run-1",
      capturedAt: "2026-12-01T00:00:00.000Z",
    }),
    id,
    status: "ready",
    updatedAt,
  });
  // Import path forces candidate + review flags even when file says ready.
  const parsed = b.parseTransferBundle({
    format: "winkit.transfer-bundle",
    version: 1,
    settings: {},
    memories: [],
    procedures: { version: 1, procedures: [proc("p1", "2026-12-10T00:00:00.000Z"), proc("p2", "2026-12-10T00:00:00.000Z")] },
    capturedProcedures: [],
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.bundle.procedures.procedures.length, 2);
  for (const p of parsed.bundle.procedures.procedures) {
    assert.equal(p.status, "candidate");
    assert.ok(p.steps.every((s) => s.needsReview));
  }
  const local = { version: 1, procedures: [proc("p1", "2026-12-10T00:00:00.000Z")], updatedAt: "2026-12-10T00:00:00.000Z" };
  const merged = b.mergeProcedureLibraries(local, parsed.bundle.procedures, "2026-12-18T00:00:00.000Z");
  assert.equal(merged.added, 1);
  assert.equal(merged.keptLocal, 1);
  assert.equal(merged.library.procedures.find((p) => p.id === "p2").status, "candidate");
});

test("captured merge keeps local on id collision", () => {
  const cap = (id, title) => ({ id, title, description: "", objective: "", fields: [], steps: ["a"], sourceRunId: null, createdAt: "2026-12-01T00:00:00.000Z" });
  const { merged, added, keptLocal } = b.mergeCapturedProcedures([cap("captured-a", "Local")], [cap("captured-a", "Incoming"), cap("captured-b", "New")]);
  assert.equal(added, 1);
  assert.equal(keptLocal, 1);
  assert.equal(merged.find((p) => p.id === "captured-a").title, "Local");
});

test("filename carries the export date", () => {
  assert.equal(b.transferBundleFilename("2026-12-18T19:00:00.000Z"), "winkit-transfer-2026-12-18.json");
});

test("bundle settings never carry baseUrl secrets, unsafe opt-in, or absurd limits", () => {
  // Query/fragment secrets and whitespace-obfuscated credentials must not
  // travel in an exported bundle or land from an imported one; non-http(s)
  // schemes are not provider endpoints.
  for (const baseUrl of [
    "https://api.example.com/v1?api_key=sk-query-secret",
    "https://api.example.com/v1#token=sk-fragment-secret",
    " https://user:pass@api.example.com/v1",
    "https://user:pass\t@api.example.com/v1",
    "javascript:alert(1)",
    "file:///etc/passwd",
  ]) {
    const { settings, dropped } = b.pickTransferableSettings({ baseUrl });
    assert.equal(settings.baseUrl, undefined, baseUrl);
    assert.ok(dropped.includes("baseUrl"), baseUrl);
  }
  assert.equal(
    b.pickTransferableSettings({ baseUrl: "https://api.example.com/v1" }).settings.baseUrl,
    "https://api.example.com/v1",
  );
  // allowUnsafeLimits raises daemon compute ceilings to host max; a bundle
  // must not silently opt the importing machine into it.
  const unsafe = b.pickTransferableSettings({ allowUnsafeLimits: true });
  assert.equal(unsafe.settings.allowUnsafeLimits, undefined);
  assert.ok(unsafe.dropped.includes("allowUnsafeLimits"));
  assert.equal(b.pickTransferableSettings({ allowUnsafeLimits: false }).settings.allowUnsafeLimits, false);
  // Absurd numeric limits are dropped (and reported), sane ones kept.
  const huge = b.pickTransferableSettings({
    cpus: 100000, memGb: 100000, diskGb: 1000000, swapGb: 100000,
    sidecarMemReserveGb: 100000, maxTokens: 1e12, maxContextTokens: 1e12, shmMb: 1e12,
  });
  assert.deepEqual(huge.settings, {});
  assert.equal(huge.dropped.length, 8);
  const sane = b.pickTransferableSettings({ cpus: 8, memGb: 16, maxTokens: 16384, maxContextTokens: 128000, shmMb: null });
  assert.deepEqual(sane.settings, { cpus: 8, memGb: 16, maxTokens: 16384, maxContextTokens: 128000, shmMb: null });
});
