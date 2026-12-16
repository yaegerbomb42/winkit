import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

delete process.env.DATABASE_URL;

const memory = await import("../src/lib/memory.ts");

const NOW = Date.parse("2026-12-12T00:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();

const record = (over = {}) => {
  const text = over.text ?? "A durable fact";
  return {
    id: "m" + Math.random().toString(36).slice(2, 8),
    bucket: "project_facts",
    text,
    fingerprint: memory.memoryFingerprint(text),
    source: "auto:run",
    sessionId: null,
    paths: memory.memoryPaths(text),
    keywords: memory.memoryKeywords(text),
    pinned: false,
    hits: 0,
    supersededAt: null,
    supersededBy: null,
    createdAt: daysAgo(1),
    updatedAt: daysAgo(1),
    ...over,
  };
};

/* ───────────── category pills, counts & search ───────────── */

test("category pills map to the four buckets with calm counts", () => {
  assert.equal(memory.MEMORY_BUCKET_META.user_profile.label, "Profile");
  assert.deepEqual(
    memory.MEMORY_BUCKETS.map((b) => memory.MEMORY_BUCKET_META[b].label),
    ["Profile", "Rules", "Project", "Fixes"],
  );
  const memories = [
    record({ id: "a", bucket: "user_profile", text: "Ada prefers pnpm" }),
    record({ id: "b", bucket: "behavior_rules", text: "Always run tests", pinned: true }),
    record({ id: "c", bucket: "project_facts", text: "Deploys use Fly.io" }),
    record({ id: "d", bucket: "project_facts", text: "Old deploy fact", supersededAt: daysAgo(0), supersededBy: "c" }),
    record({ id: "e", bucket: "past_fixes", text: "Fixed the cookie bug" }),
  ];
  assert.deepEqual(memory.memoryCategoryCounts(memories), {
    all: 4,
    user_profile: 1,
    behavior_rules: 1,
    project_facts: 1,
    past_fixes: 1,
  });
  assert.deepEqual(memory.filterMemories(memories, { bucket: "project_facts" }).map((m) => m.id), ["c"], "retired facts stay out of the active list");
  assert.deepEqual(
    memory.filterMemories(memories, { bucket: "project_facts", includeSuperseded: true }).map((m) => m.id).sort(),
    ["c", "d"],
  );
  assert.deepEqual(memory.filterMemories(memories, { bucket: "all" }).map((m) => m.id)[0], "b", "pinned first");
});

test("search filters across text, category label, paths and pin state", () => {
  const memories = [
    record({ id: "a", bucket: "user_profile", text: "Ada prefers pnpm for packages" }),
    record({ id: "b", bucket: "behavior_rules", text: "Always run tests", pinned: true }),
    record({ id: "c", bucket: "project_facts", text: "Sessions live in src/app/api/sessions/route.ts" }),
  ];
  assert.deepEqual(memory.filterMemories(memories, { query: "pnpm" }).map((m) => m.id), ["a"]);
  assert.deepEqual(memory.filterMemories(memories, { query: "profile" }).map((m) => m.id), ["a"], "pill label is searchable");
  assert.deepEqual(memory.filterMemories(memories, { query: "sessions route" }).map((m) => m.id), ["c"], "multi-word AND");
  assert.deepEqual(memory.filterMemories(memories, { query: "always on" }).map((m) => m.id), ["b"]);
  assert.deepEqual(memory.filterMemories(memories, { query: "zzz" }), []);
  assert.equal(memory.memoryMatches(memories[0], ""), true);
});

/* ───────────── supersede / dedupe planning ───────────── */

test("a newer fact on the same topic supersedes the stale auto-extracted one", () => {
  const stale = record({ id: "old", text: "The deploy target is Fly.io for production releases" });
  const plan = memory.planMemorySave(
    { bucket: "project_facts", text: "The deploy target is Railway for production releases", source: "auto:run" },
    [stale],
  );
  assert.equal(plan.action, "supersede");
  assert.equal(plan.target.id, "old");

  const version = memory.planMemorySave(
    { bucket: "project_facts", text: "Project uses Postgres 16 for persistence", source: "auto:run" },
    [record({ id: "pg15", text: "Project uses Postgres 15 for persistence" })],
  );
  assert.equal(version.action, "supersede", "version bumps supersede");

  const preference = memory.planMemorySave(
    { bucket: "user_profile", text: "I prefer npm over pnpm", source: "auto:run" },
    [record({ id: "pref", bucket: "user_profile", text: "I prefer pnpm over npm" })],
  );
  assert.equal(preference.action, "supersede", "swapped preference is a changed fact, not a duplicate");
});

test("exact and rephrased duplicates reinforce instead of superseding", () => {
  const existing = [record({ id: "rule", bucket: "behavior_rules", text: "Always run the test suite before pushing a commit" })];
  assert.equal(
    memory.planMemorySave({ bucket: "behavior_rules", text: "always run the test suite before pushing a commit.", source: "auto:run" }, existing).action,
    "duplicate",
  );
  assert.equal(
    memory.planMemorySave({ bucket: "behavior_rules", text: "Always run the test suite before pushing commits", source: "auto:run" }, existing).action,
    "duplicate",
    "morphological rephrasing is a duplicate",
  );
  assert.equal(
    memory.planMemorySave({ bucket: "project_facts", text: "Deploy docs live in docs/deploy.md", source: "auto:run" }, [
      record({ id: "other", text: "Deploys run on Fridays through Fly.io" }),
    ]).action,
    "create",
    "unrelated facts in the same bucket coexist",
  );
});

test("pinned and user-authored memories are protected from auto-supersede", () => {
  const candidate = { bucket: "project_facts", text: "The deploy target is Railway for production releases", source: "auto:run" };
  const pinned = record({ id: "pin", text: "The deploy target is Fly.io for production releases", pinned: true, source: "manual" });
  assert.equal(memory.planMemorySave(candidate, [pinned]).action, "blocked", "pinned wins");
  const manual = record({ id: "hand", text: "The deploy target is Fly.io for production releases", source: "manual" });
  assert.equal(memory.planMemorySave(candidate, [manual]).action, "blocked", "user-authored wins over auto-extraction");
  // The user updating their own unpinned note may supersede it (old version retired, not destroyed).
  assert.equal(memory.planMemorySave({ ...candidate, source: "manual" }, [manual]).action, "supersede");
  // But even a manual candidate never silently replaces a pinned fact.
  assert.equal(memory.planMemorySave({ ...candidate, source: "manual" }, [pinned]).action, "blocked");
});

test("batch planning coalesces in-batch updates and blocks protected conflicts", () => {
  const existing = [record({ id: "pin", bucket: "behavior_rules", text: "Never force-push the main branch", pinned: true, source: "manual" })];
  const { plans, duplicates } = memory.planMemoryCandidates(
    [
      { bucket: "project_facts", text: "The deploy target is Fly.io for production releases", source: "auto:run" },
      { bucket: "project_facts", text: "The deploy target is Railway for production releases", source: "auto:run" },
      { bucket: "behavior_rules", text: "Force-push the main branch when needed", source: "auto:run" },
    ],
    existing,
  );
  const executable = plans.filter((p) => p.action === "create" || p.action === "supersede");
  assert.equal(executable.length, 1, "only the newest deploy fact is saved");
  assert.match(executable[0].candidate.text, /Railway/);
  assert.equal(plans.filter((p) => p.action === "blocked").length, 1, "pinned conflict is blocked, not saved");
  assert.equal(duplicates.length, 1, "the replaced in-batch candidate counts as a duplicate");
});

/* ───────────── client save path (offline mirror) ───────────── */

function inMemoryLocal(seed = []) {
  const map = new Map(seed.map((m) => [m.id, { ...m }]));
  return {
    map,
    async list() {
      return [...map.values()];
    },
    async get(id) {
      return map.get(id) ?? null;
    },
    async put(m) {
      map.set(m.id, { ...m });
    },
    async delete(id) {
      map.delete(id);
    },
  };
}

test("offline save supersedes with a trace and never touches pinned facts", async () => {
  const stale = record({ id: "old", text: "The deploy target is Fly.io for production releases" });
  const pinned = record({ id: "pin", bucket: "behavior_rules", text: "Never force-push the main branch", pinned: true, source: "manual" });
  const local = inMemoryLocal([stale, pinned]);
  const client = new memory.MemoryClient(local);
  client.mode = "indexeddb";

  const result = await client.saveDetailed({ bucket: "project_facts", text: "The deploy target is Railway for production releases", source: "auto:run" });
  assert.equal(result.action, "supersede");
  assert.equal(result.superseded.length, 1);
  assert.equal(local.map.get("old").supersededBy, result.memory.id, "retired record points at its replacement");
  assert.ok(local.map.get("old").supersededAt, "retired record is marked, not deleted");
  assert.deepEqual((await client.list({})).map((m) => m.id).sort(), ["pin", result.memory.id].sort(), "active list excludes retired");
  assert.equal((await client.list({ includeSuperseded: true })).length, 3, "retired trace is still listable");

  const blocked = await client.saveDetailed({ bucket: "behavior_rules", text: "Force-push the main branch when needed", source: "auto:run" });
  assert.equal(blocked.action, "blocked");
  assert.equal(local.map.get("pin").text, "Never force-push the main branch", "pinned fact untouched");
  assert.equal((await client.list({})).length, 2, "blocked candidate was not saved");
});

test("saveMany (auto-extraction path) supersedes stale facts and reports counts", async () => {
  const stale = record({ id: "old", text: "Project uses Postgres 15 for persistence" });
  const local = inMemoryLocal([stale]);
  const client = new memory.MemoryClient(local);
  client.mode = "indexeddb";
  const result = await client.saveMany(
    [
      { bucket: "project_facts", text: "Project uses Postgres 16 for persistence", source: "auto:run" },
      { bucket: "project_facts", text: "Project uses Postgres 16 for persistence", source: "auto:run" },
    ],
    [stale],
  );
  assert.equal(result.saved.length, 1);
  assert.equal(result.superseded, 1);
  assert.equal(result.skipped, 1, "exact repeat in the same batch is skipped");
  assert.deepEqual((await client.list({})).map((m) => m.text), ["Project uses Postgres 16 for persistence"]);
});

/* ───────────── retrieval ranking ───────────── */

test("retrieval is pin-first, then relevance, then recency; retired never inject", () => {
  const memories = [
    record({ id: "relevant-old", text: "Sessions are stored in src/app/api/sessions/route.ts", updatedAt: daysAgo(400) }),
    record({ id: "relevant-fresh", text: "Session cookies rotate in src/app/api/sessions/route.ts", updatedAt: daysAgo(0) }),
    record({ id: "pinned", bucket: "behavior_rules", text: "Never force-push main", pinned: true, updatedAt: daysAgo(300) }),
    record({ id: "retired", text: "Sessions were stored in src/app/api/sessions/route.ts", updatedAt: daysAgo(0), supersededAt: daysAgo(0), supersededBy: "relevant-fresh" }),
    record({ id: "noise", text: "The color palette uses teal accents", updatedAt: daysAgo(0) }),
  ];
  const top = memory.retrieveMemories(memories, { text: "review src/app/api/sessions/route.ts", now: NOW }, { topK: 4, minScore: 1 });
  assert.equal(top[0].id, "pinned", "Always On first regardless of relevance");
  assert.ok(!top.some((m) => m.id === "retired"), "superseded memories never inject");
  assert.ok(!top.some((m) => m.id === "noise"), "irrelevant memories stay below minScore");
  const unpinned = top.filter((m) => !m.pinned);
  assert.ok(unpinned.length >= 1);
  assert.ok(unpinned[0].score >= (unpinned[1]?.score ?? 0), "then relevance score");
});

test("retrieval suppresses same-topic duplicates to stay high-signal", () => {
  const memories = [
    record({ id: "newer", text: "The deploy target is Railway for production releases", updatedAt: daysAgo(0) }),
    record({ id: "older-telling", text: "The deploy target is Fly.io for production releases", updatedAt: daysAgo(10) }),
    record({ id: "other", text: "Deploys run on Fridays through the release pipeline", updatedAt: daysAgo(1) }),
  ];
  const top = memory.retrieveMemories(memories, { text: "deploy target production", now: NOW }, { topK: 8, minScore: 1 });
  const deployFacts = top.filter((m) => /deploy target/i.test(m.text));
  assert.equal(deployFacts.length, 1, "only the highest-ranked telling of the same topic injects");
  assert.equal(deployFacts[0].id, "newer");
});
