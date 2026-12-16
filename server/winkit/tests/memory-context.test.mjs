import "./helpers.mjs";
import test from "node:test";
import assert from "node:assert/strict";

// The route-offline test relies on a clean environment; drop any inherited URL.
delete process.env.DATABASE_URL;

const memory = await import("../src/lib/memory.ts");
const engine = await import("../src/lib/contextEngine.ts");

const NOW = Date.parse("2026-12-12T00:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();

const record = (over = {}) => {
  const text = over.text ?? "A durable fact";
  return {
    id: "m" + Math.random().toString(36).slice(2, 8),
    bucket: "project_facts",
    text,
    fingerprint: memory.memoryFingerprint(text),
    source: "manual",
    sessionId: null,
    paths: memory.memoryPaths(text),
    keywords: memory.memoryKeywords(text),
    pinned: false,
    hits: 0,
    createdAt: daysAgo(1),
    updatedAt: daysAgo(1),
    ...over,
  };
};

/* ───────────── memory: normalization, dedupe, extraction ───────────── */

test("memory fingerprints normalize whitespace, case and trailing punctuation", () => {
  assert.equal(memory.normalizeMemoryText("  Use   PNPM. "), "use pnpm");
  assert.equal(memory.memoryFingerprint("Use pnpm!"), memory.memoryFingerprint(" use   pnpm "));
  assert.notEqual(memory.memoryFingerprint("Use pnpm"), memory.memoryFingerprint("Use npm"));
  assert.equal(memory.cleanMemoryText("-  Deploy on Fridays.  "), "Deploy on Fridays.");
  assert.deepEqual(memory.memoryPaths("./src/lib/*.ts and /Users/me/app/main.ts").length, 1, "globs are not files");
  assert.deepEqual(memory.memoryPaths("see src/app/api/memory/route.ts"), ["src/app/api/memory/route.ts"]);
});

test("candidates dedupe exactly and by keyword similarity", () => {
  const existing = [{ text: "Deploys run on Fridays through Fly.io." }];
  const { kept, duplicates } = memory.dedupeMemoryCandidates(
    [
      { bucket: "project_facts", text: "deploys run on fridays through fly.io" },
      { bucket: "behavior_rules", text: "Always run the test suite before pushing a commit." },
      { bucket: "behavior_rules", text: "Always run the test suite before pushing commits." },
    ],
    existing,
    { threshold: 0.6 },
  );
  assert.equal(kept.length, 1);
  assert.equal(kept[0].bucket, "behavior_rules");
  assert.equal(duplicates.length, 2, "exact duplicate of existing + near duplicate in batch");
});

test("end-of-run extraction finds preferences, rules and fixes with paths", () => {
  const candidates = memory.extractMemoryCandidates([
    { role: "user", text: "Please always run tests before committing. My name is Ada and I prefer pnpm over npm." },
    { role: "assistant", text: "Fixed the login bug: the root cause was an expired cookie check in src/app/api/auth/login/route.ts." },
    { role: "tool", text: "```\nconst noisy = 1;\n```" },
  ]);
  const texts = candidates.map((c) => c.text);
  assert.ok(texts.some((t) => /always run tests/i.test(t)));
  assert.equal(candidates.find((c) => /always run tests/i.test(c.text)).bucket, "behavior_rules");
  assert.equal(candidates.find((c) => /my name is ada/i.test(c.text)).bucket, "user_profile");
  const fix = candidates.find((c) => /root cause/i.test(c.text));
  assert.ok(fix);
  assert.equal(fix.bucket, "past_fixes");
  assert.ok(fix.paths.includes("src/app/api/auth/login/route.ts"));
  assert.ok(!texts.some((t) => t.includes("noisy")), "code blocks are ignored");
  assert.equal(new Set(texts).size, texts.length, "batch is deduped");
});

test("retrieval ranks pinned first, then path relevance above recency, and filters by bucket", () => {
  const memories = [
    record({ id: "old-path", text: "Sessions are stored in src/app/api/sessions/route.ts", updatedAt: daysAgo(400) }),
    record({ id: "fresh-noise", text: "The color palette uses teal accents", updatedAt: daysAgo(0) }),
    record({ id: "pinned-rule", bucket: "behavior_rules", text: "Never force-push main", pinned: true, updatedAt: daysAgo(300) }),
  ];
  const top = memory.retrieveMemories(memories, { text: "review src/app/api/sessions/route.ts", now: NOW }, { topK: 2 });
  assert.equal(top[0].id, "pinned-rule", "Always On memories rank first");
  assert.equal(top[1].id, "old-path", "then a path hit outweighs pure recency");
  assert.ok(!top.some((m) => m.id === "fresh-noise"));
  const unpinned = memory.retrieveMemories(memories.filter((m) => !m.pinned), { text: "review src/app/api/sessions/route.ts", now: NOW });
  assert.deepEqual(unpinned.map((m) => m.id), ["old-path"], "fresh but irrelevant memories do not inject on recency alone");
  assert.deepEqual(memory.retrieveMemories(memories, { buckets: ["behavior_rules"] }).map((m) => m.id), ["pinned-rule"]);
  assert.equal(memory.memoryMatches(memories[0], "sessions"), true);
  assert.equal(memory.memoryMatches(memories[0], "zzz"), false);
});

/* ───────────── memory client: Postgres + IndexedDB fallback ───────────── */

function inMemoryLocal() {
  const map = new Map();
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

test("MemoryClient speaks to /api/memory and mirrors every record locally", async () => {
  const local = inMemoryLocal();
  const client = new memory.MemoryClient(local);
  const calls = [];
  const realFetch = globalThis.fetch;
  const now = new Date().toISOString();
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : null });
    if (method === "GET") return new Response(JSON.stringify({ mode: "postgres", memories: [] }), { status: 200 });
    if (method === "POST")
      return new Response(
        JSON.stringify({ mode: "postgres", memory: { id: "srv-1", bucket: "behavior_rules", text: "Always rebase", fingerprint: "fp", source: "auto:run", sessionId: null, paths: [], keywords: [], pinned: false, hits: 0, createdAt: now, updatedAt: now } }),
        { status: 201 },
      );
    if (method === "PATCH")
      return new Response(
        JSON.stringify({ mode: "postgres", memory: { id: "srv-1", bucket: "behavior_rules", text: "Always rebase on main", fingerprint: "fp2", source: "auto:run", sessionId: null, paths: [], keywords: [], pinned: true, hits: 0, createdAt: now, updatedAt: now } }),
        { status: 200 },
      );
    return new Response(JSON.stringify({ deleted: true, id: "srv-1" }), { status: 200 });
  };
  try {
    assert.deepEqual(await client.list(), []);
    assert.equal(client.mode, "postgres");
    const saved = await client.save({ bucket: "behavior_rules", text: "Always rebase", source: "auto:run" });
    assert.equal(saved.id, "srv-1");
    assert.equal(local.map.get("srv-1").text, "Always rebase", "server record is mirrored");
    const updated = await client.update("srv-1", { text: "Always rebase on main", pinned: true });
    assert.equal(updated.pinned, true);
    assert.equal(local.map.get("srv-1").pinned, true);
    assert.equal(await client.forget("srv-1"), true);
    assert.equal(local.map.has("srv-1"), false);
    assert.deepEqual(calls.map((c) => c.method), ["GET", "POST", "PATCH", "DELETE"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("MemoryClient falls back to the on-device store when the API is offline", async () => {
  const local = inMemoryLocal();
  const client = new memory.MemoryClient(local);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  try {
    assert.deepEqual(await client.list(), []);
    assert.equal(client.mode, "indexeddb");
    const saved = await client.save({ bucket: "user_profile", text: "I prefer pnpm" });
    assert.ok(saved.id.startsWith("mem_"));
    assert.deepEqual((await client.list()).map((m) => m.text), ["I prefer pnpm"]);
    const pinned = await client.pin(saved.id, true);
    assert.equal(pinned.pinned, true);
    assert.equal(await client.forget(saved.id), true);
    assert.deepEqual(await client.list(), []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the default MemoryClient degrades gracefully without IndexedDB", async () => {
  const client = new memory.MemoryClient();
  assert.deepEqual(await client.list(), []);
});

/* ───────────── memory store: Postgres CRUD with a fake pool ───────────── */

/**
 * Minimal in-memory stand-in for a pg Pool covering exactly the statements the
 * memory store issues, so ownership and fingerprint dedupe are provable
 * without a live Postgres.
 */
function fakePool() {
  const state = { memories: new Map(), queries: [] };
  const copy = (m) => ({ ...m });
  const exec = async (sql, params = []) => {
    state.queries.push({ sql, params });
    const s = String(sql).trim().toLowerCase();
    if (s.startsWith("create ") || s.startsWith("alter ")) return { rows: [], rowCount: 0 };
    if (s.startsWith("select id from memories")) {
      const hit = [...state.memories.values()].find((m) => m.owner_id === params[0] && m.fingerprint === params[1]);
      return { rows: hit ? [{ id: hit.id }] : [], rowCount: hit ? 1 : 0 };
    }
    if (s.startsWith("select * from memories")) {
      let rows = [...state.memories.values()].filter((m) => m.owner_id === params[0]);
      if (s.includes("superseded_at is null")) rows = rows.filter((m) => !m.superseded_at);
      if (s.includes("bucket = $")) {
        const i = params.findIndex((p) => memory.isMemoryBucket(p));
        if (i >= 0) rows = rows.filter((m) => m.bucket === params[i]);
      }
      if (s.includes("text ilike")) {
        const i = params.findIndex((p) => typeof p === "string" && p.startsWith("%") && p.endsWith("%"));
        if (i >= 0) {
          const needle = String(params[i]).replace(/%/g, "").toLowerCase();
          rows = rows.filter((m) => m.text.toLowerCase().includes(needle) || m.source.toLowerCase().includes(needle));
        }
      }
      rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at));
      return { rows: rows.slice(0, params[params.length - 1]).map(copy), rowCount: rows.length };
    }
    if (s.startsWith("insert into memories")) {
      const [id, owner_id, bucket, text, fingerprint, source, session_id, paths, keywords, pinned] = params;
      const existing = [...state.memories.values()].find((m) => m.owner_id === owner_id && m.fingerprint === fingerprint);
      if (existing) {
        existing.hits += 1;
        existing.pinned = existing.pinned || !!pinned;
        existing.superseded_at = null;
        existing.superseded_by = null;
        existing.updated_at = new Date().toISOString();
        return { rows: [copy(existing)], rowCount: 1 };
      }
      const now = new Date().toISOString();
      const row = { id, owner_id, bucket, text, fingerprint, source, session_id, paths: JSON.parse(paths), keywords: JSON.parse(keywords), pinned: !!pinned, hits: 0, created_at: now, updated_at: now };
      state.memories.set(id, row);
      return { rows: [copy(row)], rowCount: 1 };
    }
    if (s.startsWith("update memories")) {
      const m = state.memories.get(params[0]);
      if (!m || m.owner_id !== params[1]) return { rows: [], rowCount: 0 };
      if (s.includes("superseded_at = now()")) {
        if (m.superseded_at) return { rows: [], rowCount: 0 };
        m.superseded_at = new Date().toISOString();
        m.superseded_by = params[2];
        m.updated_at = m.superseded_at;
        return { rows: [copy(m)], rowCount: 1 };
      }
      if (s.includes("hits = hits + 1")) {
        m.hits += 1;
        m.pinned = m.pinned || !!params[2];
        m.updated_at = new Date().toISOString();
        return { rows: [copy(m)], rowCount: 1 };
      }
      const [id, owner, text, bucket, fingerprint, paths, keywords, hasPinned, pinned] = params;
      if (text != null) {
        m.text = text;
        m.fingerprint = fingerprint;
        m.paths = JSON.parse(paths);
        m.keywords = JSON.parse(keywords);
      }
      if (bucket != null) m.bucket = bucket;
      if (hasPinned) m.pinned = !!pinned;
      m.superseded_at = null;
      m.superseded_by = null;
      m.updated_at = new Date().toISOString();
      return { rows: [copy(m)], rowCount: 1 };
    }
    if (s.startsWith("delete from memories")) {
      const m = state.memories.get(params[0]);
      if (!m || m.owner_id !== params[1]) return { rows: [], rowCount: 0 };
      state.memories.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  return { state, query: exec, connect: async () => ({ query: exec, release() {} }) };
}

test("memory store upserts by fingerprint, scopes by owner and supports edit/pin/forget", async () => {
  const persistence = await import("../src/lib/server/persistence.ts");
  const store = await import("../src/app/api/memory/store.ts");
  const fake = fakePool();
  persistence.setPersistencePoolForTests(fake);

  const created = await store.createMemory("owner-1", { bucket: "behavior_rules", text: "Always run tests", source: "auto:run" });
  assert.ok(created.id.startsWith("mem_"));
  assert.equal(created.bucket, "behavior_rules");
  assert.deepEqual(created.paths, []);

  // Same normalized text from another session is reinforced, not duplicated.
  const again = await store.createMemory("owner-1", { bucket: "behavior_rules", text: "  always   run tests. " });
  assert.equal(again.id, created.id);
  assert.equal(fake.state.memories.size, 1);
  assert.equal([...fake.state.memories.values()][0].hits, 1);

  // Another owner gets their own row for the same text.
  await store.createMemory("owner-2", { bucket: "behavior_rules", text: "Always run tests" });
  assert.equal(fake.state.memories.size, 2);

  const listed = await store.listMemories("owner-1", {});
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, created.id);

  const filtered = await store.listMemories("owner-1", { q: "tests", bucket: "behavior_rules" });
  assert.equal(filtered.length, 1);
  const searchSql = fake.state.queries.filter((x) => x.sql.includes("from memories where")).pop();
  assert.match(searchSql.sql, /owner_id = \$1/);
  assert.match(searchSql.sql, /bucket = \$2/);
  assert.match(searchSql.sql, /text ilike/);
  assert.equal(searchSql.params[1], "behavior_rules");
  assert.equal(searchSql.params[2], "%tests%");

  const updated = await store.updateMemory("owner-1", created.id, { text: "Always run the full test suite", pinned: true });
  assert.equal(updated.text, "Always run the full test suite");
  assert.equal(updated.pinned, true);
  assert.equal(await store.updateMemory("owner-2", created.id, { pinned: false }), null, "owner scoping");

  assert.equal(await store.deleteMemory("owner-2", created.id), false);
  assert.equal(await store.deleteMemory("owner-1", created.id), true);
  assert.equal((await store.listMemories("owner-1", {})).length, 0);
});

test("bulk extraction reports new vs reinforced memories", async () => {
  const persistence = await import("../src/lib/server/persistence.ts");
  const store = await import("../src/app/api/memory/store.ts");
  persistence.setPersistencePoolForTests(fakePool());
  const result = await store.createMemories("owner-1", [
    { bucket: "project_facts", text: "Deploys use Fly.io" },
    { bucket: "project_facts", text: "deploys use fly.io." },
    { bucket: "nope", text: "invalid bucket" },
    { bucket: "user_profile", text: "" },
  ]);
  assert.equal(new Set(result.memories.map((m) => m.id)).size, 1, "both candidates resolve to one row");
  assert.equal(result.added, 1);
  assert.equal(result.skipped, 1);
});

test("memory routes answer 503 when Postgres is not configured", async () => {
  const route = await import("../src/app/api/memory/route.ts");
  const res = await route.GET(new Request("http://localhost/api/memory"));
  assert.equal(res.status, 503);
  assert.equal((await res.json()).mode, "offline");
  const post = await route.POST(new Request("http://localhost/api/memory", { method: "POST", body: JSON.stringify({ bucket: "project_facts", text: "x" }) }));
  assert.equal(post.status, 503);
});

/* ───────────── context engine: tiers, budget, dedupe, overflow ───────────── */

const mkTurns = (n, extra = () => ({})) =>
  Array.from({ length: n }, (_, i) => ({
    id: `t${i}`,
    role: i % 3 === 0 ? "user" : i % 3 === 1 ? "assistant" : "tool",
    text: `turn ${i} ` + "x".repeat(120),
    at: NOW - (n - i) * 1000,
    ...extra(i),
  }));

test("compiler fills all four tiers in order", () => {
  const turns = mkTurns(30, (i) => (i % 6 === 0 ? { filePath: `src/lib/file${i % 4}.ts` } : i % 3 === 2 ? { toolName: "bash" } : {}));
  const memories = [
    record({ id: "m1", bucket: "behavior_rules", text: "Always run tests before committing", pinned: true }),
    record({ id: "m2", bucket: "project_facts", text: "Deploy lies in scripts/deploy.mjs" }),
  ];
  const compiled = engine.compilePromptContext({
    budget: 3000,
    task: "Fix the deploy script scripts/deploy.mjs",
    pinnedRules: ["Never commit secrets"],
    pinnedFiles: [{ path: "src/lib/agent.ts", content: "export const x = 1;" }],
    memories,
    turns,
    summaries: ["Earlier: discussed the deploy pipeline."],
    now: NOW,
  });
  assert.equal(compiled.budget, 3000);
  assert.ok(compiled.used <= 3000);
  assert.deepEqual(compiled.tiers.map((t) => t.tier), ["protected", "retrieved", "compressed", "live"]);
  assert.equal(compiled.blocks[0].tier, "protected");
  assert.match(compiled.promptText, /Rule: Never commit secrets/);
  assert.match(compiled.promptText, /Task: Fix the deploy script/);
  assert.match(compiled.promptText, /Pinned file: src\/lib\/agent.ts/);
  assert.match(compiled.promptText, /Always run tests before committing/);
  assert.match(compiled.promptText, /Summary: Earlier/);
  assert.match(compiled.promptText, /File src\/lib\/file0\.ts \(latest\)/);
  assert.match(compiled.promptText, /turn 29/);
  assert.ok(compiled.tiers.every((t) => t.used <= t.cap));
  assert.equal(compiled.tiers.reduce((n, t) => n + t.used, 0), compiled.used);
});

test("the compiler never exceeds the budget (including degenerate budgets)", () => {
  const turns = Array.from({ length: 80 }, (_, i) => ({
    id: `t${i}`,
    role: "tool",
    text: "line " + i + " " + "y".repeat(400),
    at: NOW - (80 - i) * 1000,
    filePath: i % 3 === 0 ? `src/a/f${i % 5}.ts` : undefined,
  }));
  const memories = Array.from({ length: 12 }, (_, i) => record({ id: `m${i}`, text: `memory ${i} about src/a/f${i % 5}.ts`, updatedAt: daysAgo(i) }));
  for (const budget of [0, 1, 3, 10, 64, 500, 4096, 200_000]) {
    const c = engine.compilePromptContext({
      budget,
      task: "z".repeat(5000),
      pinnedRules: ["r".repeat(4000), "short rule"],
      pinnedFiles: [{ path: "src/huge.ts", content: "q".repeat(20_000) }],
      memories,
      turns,
      summaries: ["s".repeat(2000)],
      now: NOW,
    });
    assert.ok(c.used <= budget, `budget ${budget}: used ${c.used}`);
    assert.equal(c.tiers.reduce((n, t) => n + t.used, 0), c.used);
    assert.equal(c.blocks.reduce((n, b) => n + b.tokens, 0), c.used);
    assert.ok(c.tiers.every((t) => t.used <= t.cap), `budget ${budget}: tier caps`);
    assert.equal(c.overflow, c.requested > budget);
    if (budget > 0) assert.ok(c.blocks.length > 0, `budget ${budget}: protected content survives`);
    else assert.equal(c.blocks.length, 0);
  }

  // A caller-supplied counter (words) is honored without breaking the ceiling.
  const words = (t) => t.split(/\s+/).filter(Boolean).length;
  const c = engine.compilePromptContext({ budget: 200, task: "hello world ".repeat(100), turns, estimateTokens: words, now: NOW });
  assert.ok(c.used <= 200);
  assert.equal(c.blocks.reduce((n, b) => n + b.tokens, 0), c.used);
});

test("superseded reads of the same file path are dropped from the prompt", () => {
  const reads = [
    { id: "r1", role: "tool", text: "OLD_CONTENT one", filePath: "src/lib/x.ts" },
    { id: "r2", role: "tool", text: "OLD_CONTENT two", filePath: "src/lib/x.ts" },
    { id: "r3", role: "tool", text: "NEWEST_CONTENT", filePath: "src/lib/x.ts" },
    { id: "r4", role: "tool", text: "OTHER_FILE_CONTENT", filePath: "src/lib/y.ts" },
  ];
  const { kept, dropped } = engine.dedupeFileSnapshots(reads);
  assert.deepEqual(kept.map((t) => t.text), ["NEWEST_CONTENT", "OTHER_FILE_CONTENT"]);
  assert.equal(dropped.length, 2);
  const c = engine.compilePromptContext({ budget: 2000, turns: reads });
  assert.match(c.promptText, /NEWEST_CONTENT/);
  assert.doesNotMatch(c.promptText, /OLD_CONTENT/);
  assert.deepEqual(c.dedupedFiles, ["src/lib/x.ts"]);
});

test("live tier keeps the newest turns and drops the oldest", () => {
  const turns = Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, role: "user", text: `message ${i} ` + "w".repeat(200) }));
  const c = engine.compilePromptContext({ budget: 300, turns });
  assert.match(c.promptText, /message 49/);
  assert.doesNotMatch(c.promptText, /message 0 /);
  assert.ok(c.droppedTurns > 0);
  assert.ok(c.used <= 300);
});

test("protected content is admitted before lower tiers", () => {
  const c = engine.compilePromptContext({
    budget: 100,
    pinnedRules: ["RULE_A " + "a".repeat(200)],
    task: "TASK_B " + "b".repeat(200),
    turns: [{ id: "t1", role: "user", text: "LIVE_CONTENT " + "c".repeat(200) }],
    memories: [record({ text: "RETRIEVED_MEMORY " + "d".repeat(200) })],
    summaries: ["SUMMARY_E " + "e".repeat(200)],
    now: NOW,
  });
  assert.match(c.promptText, /RULE_A/);
  assert.ok(c.used <= 100);
  assert.equal(c.tiers.find((t) => t.tier === "live").used, 0, "protected borrows the whole budget when needed");
});

test("fitText always respects the token limit", () => {
  for (const max of [1, 5, 20]) {
    const fit = engine.fitText("hello world ".repeat(50), max);
    assert.ok(fit.tokens <= max, `max ${max}`);
    assert.equal(fit.truncated, true);
  }
  assert.equal(engine.fitText("short", 100).truncated, false);
  assert.deepEqual(engine.fitText("anything", 0), { text: "", tokens: 0, truncated: true });
});

test("agent log entries map to compiler turns", () => {
  const turns = engine.turnsFromEntries([
    { id: 1, kind: "user", text: "do the thing" },
    { id: 2, kind: "thought", text: "thinking about it" },
    { id: 3, kind: "bash", tag: "bash", text: "npm test", detail: "ok" },
    { id: 4, kind: "file", tag: "read", text: "Read src/lib/x.ts" },
    { id: 5, kind: "status", text: "" },
  ]);
  assert.deepEqual(turns.map((t) => t.role), ["user", "assistant", "tool", "tool"]);
  assert.equal(turns[2].text, "npm test\nok");
  assert.equal(turns[3].filePath, "src/lib/x.ts");
  assert.match(engine.summarizeTurns(turns, 200), /assistant: thinking about it/);
});
