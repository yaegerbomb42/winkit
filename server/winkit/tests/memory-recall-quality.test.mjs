import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

const memory = await import("../src/lib/memory.ts");

const NOW = Date.parse("2026-12-18T12:00:00Z");
const day = 86_400_000;
let n = 0;
const M = (text, opts = {}) => ({
  id: opts.id ?? "m" + ++n,
  bucket: opts.bucket ?? "project_facts",
  text,
  fingerprint: memory.memoryFingerprint(text),
  source: opts.source ?? "auto:run",
  sessionId: null,
  paths: memory.memoryPaths(text),
  keywords: memory.memoryKeywords(text),
  pinned: !!opts.pinned,
  hits: opts.hits ?? 0,
  evidenceClass: opts.evidenceClass,
  createdAt: new Date(NOW - (opts.ageDays ?? 5) * day).toISOString(),
  updatedAt: new Date(NOW - (opts.ageDays ?? 5) * day).toISOString(),
});

test("stemmer folds inflections without merging distinct terms", () => {
  assert.equal(memory.memoryStem("deploying"), memory.memoryStem("deployed"));
  assert.equal(memory.memoryStem("providers"), memory.memoryStem("provider"));
  assert.equal(memory.memoryStem("tests"), memory.memoryStem("testing"));
  assert.notEqual(memory.memoryStem("deploy"), memory.memoryStem("destroy"));
});

test("evidence weight: declared > observed > inferred, inferred decays, pinned exempt", () => {
  const base = { source: "auto:run", updatedAt: new Date(NOW).toISOString() };
  assert.ok(memory.memoryEvidenceWeight({ ...base, evidenceClass: "declared" }, NOW) > memory.memoryEvidenceWeight({ ...base, evidenceClass: "observed" }, NOW));
  assert.ok(memory.memoryEvidenceWeight({ ...base, evidenceClass: "observed" }, NOW) > memory.memoryEvidenceWeight({ ...base, evidenceClass: "inferred" }, NOW));
  const stale = memory.memoryEvidenceWeight({ ...base, evidenceClass: "inferred", updatedAt: new Date(NOW - 200 * day).toISOString() }, NOW);
  assert.ok(stale < 0.5, `stale inferred decays (got ${stale})`);
  assert.equal(memory.memoryEvidenceWeight({ ...base, evidenceClass: "inferred", pinned: true, updatedAt: new Date(NOW - 400 * day).toISOString() }, NOW), 1);
});

test("recall: stemmed query finds inflected memory; stale inferred ranks below declared", () => {
  const memories = [
    M("Deploy target is the Oracle VPS via ops/scripts/vps.mjs only", { id: "declared", evidenceClass: "declared", source: "manual", ageDays: 20 }),
    M("Deploying to production probably uses Vercel previews", { id: "stale-inferred", evidenceClass: "inferred", ageDays: 150 }),
    M("The color palette uses teal accents", { id: "noise" }),
  ];
  const top = memory.retrieveMemories(memories, { text: "deploying the app to production", now: NOW }, { topK: 4, minScore: 1 });
  assert.ok(top.some((m) => m.id === "declared"), "stemmed 'deploying' finds 'Deploy target'");
  assert.equal(top[0].id, "declared", "declared fact outranks stale inferred guess");
  assert.ok(top[0].scoreParts.evidence > 1 && top[0].scoreParts.relevance > 0, "score breakdown exposed");
});

test("recall quality fixture: precision@4 and recall@4 stay above measured floor", () => {
  // Labeled fixture (25 memories, 12 queries). Pre-upgrade baseline measured
  // 2026-12-18: precision@4=0.389, recall@4=0.750. Post-upgrade: 0.444/0.875.
  // Floors sit below post-upgrade numbers so the test guards regressions,
  // not noise. Pinned rule always injects by design and counts against
  // precision here, which is why absolute precision looks low.
  const memories = [
    M("Deploy target is the Oracle VPS via ops/scripts/vps.mjs only", { id: "deploy-declared", evidenceClass: "declared", source: "manual", ageDays: 20 }),
    M("Deploying to production probably uses Vercel previews for branches", { id: "deploy-inferred-stale", evidenceClass: "inferred", ageDays: 120 }),
    M("Deployment pipeline runs tests before merging to main", { id: "deploy-pipeline", evidenceClass: "observed", ageDays: 10 }),
    M("The database is Postgres with drizzle migrations in src/lib/db.ts", { id: "db", evidenceClass: "declared", source: "manual" }),
    M("Database backups run weekly on Sunday at 04:17", { id: "db-backup", evidenceClass: "observed" }),
    M("Auth sessions use cookies; login route is src/app/api/auth/login/route.ts", { id: "auth", evidenceClass: "observed" }),
    M("Authentication tokens might expire after 30 days or so", { id: "auth-inferred", evidenceClass: "inferred", ageDays: 90 }),
    M("Never commit secrets or .env files to the repo", { id: "secrets-rule", bucket: "behavior_rules", evidenceClass: "declared", source: "manual", pinned: true }),
    M("API keys live in the vault and are masked beyond last4", { id: "vault", evidenceClass: "observed" }),
    M("The agent prefers terse replies with scoreboard counts", { id: "terse", bucket: "user_profile", evidenceClass: "declared", source: "manual" }),
    M("User likes long detailed explanations with lots of background", { id: "verbose-inferred", bucket: "user_profile", evidenceClass: "inferred", ageDays: 150 }),
    M("Tests run with node --test and the ts loader in tests/register-ts-loader.mjs", { id: "tests", evidenceClass: "observed" }),
    M("Testing the UI manually in Chrome is preferred over unit tests", { id: "tests-inferred", evidenceClass: "inferred", ageDays: 60 }),
    M("The VM presets are Light Recommended and Heavy with disk quota guard", { id: "vm-presets", evidenceClass: "observed" }),
    M("Checkpoints are shadow-git snapshots; rollback restores workspace state", { id: "checkpoints", evidenceClass: "observed" }),
    M("Forking a session at a step creates a child with parent lineage", { id: "fork", evidenceClass: "observed" }),
    M("MCP servers install in-VM under .winkit/mcp with integrity verification", { id: "mcp", evidenceClass: "observed" }),
    M("Provider catalog includes Anthropic OpenAI Gemini OpenRouter and Ollama", { id: "providers", evidenceClass: "observed" }),
    M("Routing splits pro and grunt models to save tokens", { id: "routing", evidenceClass: "observed" }),
    M("The preview bridge proxies dev server ports with HMR websocket pass-through", { id: "preview", evidenceClass: "observed" }),
    M("Autonomous mode runs bounded cycles with daily token caps", { id: "autonomous", evidenceClass: "observed" }),
    M("StickShot arena server is authoritative with bots filling to eight", { id: "stickshot", evidenceClass: "observed" }),
    M("The hub page lists pods at apps slug paths", { id: "hub", evidenceClass: "inferred", ageDays: 30 }),
    M("Build uses Next.js with Turbopack in development", { id: "build", evidenceClass: "observed" }),
    M("Linting and typechecking gate every merge to main", { id: "gates", evidenceClass: "declared", source: "manual" }),
  ];
  const queries = [
    { q: "how do we deploy to production", rel: ["deploy-declared", "deploy-pipeline"] },
    { q: "deploying the app", rel: ["deploy-declared", "deploy-pipeline"] },
    { q: "database migrations and backups", rel: ["db", "db-backup"] },
    { q: "login session cookie auth", rel: ["auth"] },
    { q: "how should replies be formatted for the user", rel: ["terse"] },
    { q: "running the test suite", rel: ["tests"] },
    { q: "secrets and api keys handling", rel: ["secrets-rule", "vault"] },
    { q: "checkpoint rollback restore", rel: ["checkpoints", "fork"] },
    { q: "installing mcp servers", rel: ["mcp"] },
    { q: "which model providers are supported", rel: ["providers", "routing"] },
    { q: "vm cpu ram disk presets", rel: ["vm-presets"] },
    { q: "preview hmr dev server port", rel: ["preview"] },
  ];
  let pSum = 0;
  let rSum = 0;
  for (const { q, rel } of queries) {
    const ids = memory.retrieveMemories(memories, { text: q, now: NOW }, { topK: 4, minScore: 1 }).map((m) => m.id);
    const hits = ids.filter((id) => rel.includes(id)).length;
    pSum += ids.length ? hits / ids.length : 0;
    rSum += hits / rel.length;
  }
  const precision = pSum / queries.length;
  const recall = rSum / queries.length;
  assert.ok(precision >= 0.42, `precision@4 ${precision.toFixed(3)} >= 0.42 (baseline 0.389)`);
  assert.ok(recall >= 0.85, `recall@4 ${recall.toFixed(3)} >= 0.85 (baseline 0.750)`);
});
