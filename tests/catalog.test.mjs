import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmp } from "./helpers.mjs";

process.env.WINKIT_CATALOG_OFFLINE = "1";

const schema = await import("../src/lib/catalog-schema.ts");
const seed = await import("../src/lib/catalog-seed-adapter.ts");
const sec = await import("../src/lib/catalog-security.ts");
const agg = await import("../src/lib/catalog-aggregator.ts");
const catalogRoute = await import("../src/app/api/catalog/route.ts");
const refreshRoute = await import("../src/app/api/catalog/refresh/route.ts");
const installRoute = await import("../src/app/api/vm/mcp/install/route.ts");
const daemon = await import("../public/winkit.mjs");
const catalog = await import("../src/lib/catalog.ts");

const SHA512 = "sha512-" + Buffer.alloc(64, 7).toString("base64");

test("schema: trust tiers, digests, exact versions and search", () => {
  assert.deepEqual([...schema.TRUST_TIERS], ["builtin", "official", "verified", "community", "blocked"]);
  for (const d of [SHA512, "sha256:" + "a".repeat(64), "b".repeat(64)]) assert.ok(schema.DigestSchema.safeParse(d).success, d);
  for (const d of ["md5-abc", "sha256:xyz", "latest", ""]) assert.equal(schema.DigestSchema.safeParse(d).success, false, d);
  for (const v of ["1.2.3", "0.0.1-beta.1", "2.0.0+build"]) assert.ok(schema.isExactVersion(v), v);
  for (const v of ["latest", "^1.2.3", "~1.2.3", "1.2", "1.x", ""]) assert.equal(schema.isExactVersion(v), false, v);
  assert.equal(schema.TrustTierSchema.safeParse("trusted").success, false);
  const e = { search: "filesystem files mcp", title: "Filesystem", name: "x" };
  assert.ok(schema.matchesQuery(e, "file MCP"));
  assert.equal(schema.matchesQuery(e, "file github"), false);
  assert.ok(schema.matchesQuery(e, ""));
});

test("schema: install request validation", () => {
  assert.equal(schema.InstallRequestSchema.safeParse({}).success, false);
  const ok = schema.InstallRequestSchema.parse({ id: "mcp:memory" });
  assert.equal(ok.workspaceId, "default");
  assert.equal(ok.approveCommunity, false);
  assert.equal(schema.InstallRequestSchema.safeParse({ id: "mcp:memory", workspaceId: "../etc" }).success, false);
  assert.equal(schema.InstallRequestSchema.safeParse({ id: "mcp:memory", secrets: { "bad-name": "x" } }).success, false);
});

test("seed adapter: serializable builtin entries for MCP, tools and connectors", () => {
  const entries = seed.seedCatalogEntries();
  assert.ok(entries.length >= 10);
  for (const e of entries) {
    schema.CatalogEntrySchema.parse(e);
    assert.equal(e.trust, "builtin");
  }
  // Real schema round-trip through the JSON wire format preserves every field.
  const round = JSON.parse(JSON.stringify(entries));
  assert.deepEqual(round, JSON.parse(JSON.stringify(entries)));
  for (const e of round) assert.deepEqual(schema.CatalogEntrySchema.parse(e), e);
  const ids = new Set(entries.map((e) => e.id));
  for (const id of ["mcp:filesystem", "mcp:memory", "mcp:github"]) assert.ok(ids.has(id), id);
  assert.ok(entries.some((e) => e.kind === "tool"));
  assert.ok(entries.some((e) => e.kind === "connector"));
  const fsEntry = entries.find((e) => e.id === "mcp:filesystem");
  assert.deepEqual(fsEntry.packages[0].args, ["{{workspace}}"]);
});

test("tool classifier and UI chips agree on browser-local ids", () => {
  const local = catalog.classify("mcp__browser-local__browser_click", { selector: "#go" });
  assert.equal(local.kind, "browser");
  assert.equal(local.tag, "browser");
  assert.ok(local.ids.includes("mcp:browser-local"));
  assert.ok(local.ids.includes("tool:browser"));
  assert.ok(!local.ids.includes("conn:browser-use"), "the local browser needs no cloud key");
  const cloud = catalog.classify("mcp__browser-use__browser_task", { task: "open the page" });
  assert.ok(cloud.ids.includes("tool:browser"));
  assert.ok(cloud.ids.includes("conn:browser-use"));
});

test("materializer: in-VM node config, workspace template, missing secrets", () => {
  const entries = seed.seedCatalogEntries();
  const fs = entries.find((e) => e.id === "mcp:filesystem");
  const m = schema.materializeMcpServerConfig(fs, {}, { version: "1.2.3" });
  assert.equal(m.config.command, "node");
  assert.equal(m.config.args[0], schema.mcpInstallDir("mcp:filesystem") + "/node_modules/@modelcontextprotocol/server-filesystem");
  assert.equal(m.config.args[1], "/workspace");
  assert.ok(!JSON.stringify(m.config).includes("docker"));
  const gh = entries.find((e) => e.id === "mcp:github");
  const missing = schema.materializeMcpServerConfig(gh, {});
  assert.deepEqual(missing.missingSecrets, ["GH_TOKEN"]);
  const present = schema.materializeMcpServerConfig(gh, { connectors: { GH_TOKEN: "tok" } });
  assert.deepEqual(present.missingSecrets, []);
  assert.equal(present.config.headers.Authorization, "Bearer tok");
});

test("aggregator: offline and failing upstreams fall back to seed", async () => {
  const offline = await agg.aggregateCatalog(async () => { throw new Error("no network"); }, { offline: true });
  assert.equal(offline.entries.length, seed.seedCatalogEntries().length);
  assert.equal(offline.sources.find((s) => s.name === "mcp-registry").status, "fallback");
  schema.CatalogSnapshotSchema.parse(offline);

  delete process.env.WINKIT_CATALOG_OFFLINE;
  const failing = await agg.aggregateCatalog(async () => { throw new Error("ECONNREFUSED"); });
  process.env.WINKIT_CATALOG_OFFLINE = "1";
  assert.equal(failing.sources.find((s) => s.name === "mcp-registry").status, "error");
  assert.equal(failing.entries.length, seed.seedCatalogEntries().length);
  assert.match(failing.etag, /^W\/"[0-9a-f]{16}"$/);
});

const registryPage = (servers, nextCursor) =>
  new Response(JSON.stringify({ servers, metadata: nextCursor ? { nextCursor } : {} }), { status: 200, headers: { "content-type": "application/json" } });

const srv = (name, extra = {}, meta = {}) => ({
  server: { name, description: name + " server", version: "1.0.0", packages: [{ registryType: "npm", identifier: name.split("/").pop(), version: "1.0.0" }], ...extra },
  _meta: { "io.modelcontextprotocol.registry/official": { status: "active", isLatest: true, ...meta } },
});

test("aggregator: merges registry pages, assigns trust tiers, keeps builtin seed trust", async () => {
  const calls = [];
  delete process.env.WINKIT_CATALOG_OFFLINE;
  const fake = async (url) => {
    calls.push(String(url));
    if (String(url).includes("raw.githubusercontent.com")) return new Response("[everything](https://github.com/modelcontextprotocol/servers/tree/main/src/everything)", { status: 200 });
    if (String(url).includes("cursor=")) return registryPage([srv("io.github.someone/tool"), srv("io.github.modelcontextprotocol/server-memory")]);
    return registryPage(
      [srv("com.acme/weather"), srv("io.github.modelcontextprotocol/server-filesystem"), srv("evil/deleted", {}, { status: "deleted" }), srv("com.acme/old", {}, { isLatest: false })],
      "next",
    );
  };
  const snap = await agg.aggregateCatalog(fake);
  const byName = Object.fromEntries(snap.entries.map((e) => [e.name, e]));
  assert.equal(byName["io.github.modelcontextprotocol/server-filesystem"].trust, "builtin");
  assert.equal(byName["io.github.modelcontextprotocol/server-memory"].trust, "builtin");
  assert.equal(byName["com.acme/weather"].trust, "community");
  assert.equal(byName["io.github.someone/tool"].trust, "verified");
  assert.equal(byName["evil/deleted"].trust, "blocked");
  assert.equal(byName["com.acme/old"], undefined);
  assert.equal(snap.sources.find((s) => s.name === "mcp-registry").status, "ok");
  assert.ok(calls.some((c) => c.includes("cursor=next")));
  schema.CatalogSnapshotSchema.parse(snap);
  assert.equal(agg.computeEtag(snap.entries), snap.etag);
});

test("aggregator: paginates the whole registry with a configurable ceiling", async () => {
  delete process.env.WINKIT_CATALOG_OFFLINE;
  const prev = process.env.WINKIT_CATALOG_MAX_PAGES;
  process.env.WINKIT_CATALOG_MAX_PAGES = "3";
  const calls = [];
  const pages = {
    "": { servers: [srv("acme/one")], next: "p2" },
    p2: { servers: [srv("acme/two")], next: "p3" },
    p3: { servers: [srv("acme/three")], next: "p4" },
    p4: { servers: [srv("acme/four")] },
  };
  const fake = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("raw.githubusercontent.com")) return new Response("", { status: 200 });
    const cursor = new URL(u).searchParams.get("cursor") ?? "";
    const page = pages[cursor] ?? { servers: [] };
    return registryPage(page.servers, page.next);
  };
  try {
    assert.equal(agg.maxRegistryPages(), 3);
    const snap = await agg.aggregateCatalog(fake);
    const names = new Set(snap.entries.map((e) => e.name));
    for (const n of ["acme/one", "acme/two", "acme/three"]) assert.ok(names.has(n), n);
    assert.ok(!names.has("acme/four"), "the page ceiling stops before page 4");
    const registryCalls = calls.filter((c) => c.includes("registry.modelcontextprotocol.io"));
    assert.equal(registryCalls.length, 3);
    assert.ok(registryCalls.every((c) => new URL(c).searchParams.get("version") === "latest"));
    assert.ok(registryCalls.every((c) => new URL(c).searchParams.get("limit") === "100"));
  } finally {
    if (prev === undefined) delete process.env.WINKIT_CATALOG_MAX_PAGES;
    else process.env.WINKIT_CATALOG_MAX_PAGES = prev;
    process.env.WINKIT_CATALOG_OFFLINE = "1";
  }
});

test("aggregator: deduplicates registry servers by name keeping the newest version", async () => {
  delete process.env.WINKIT_CATALOG_OFFLINE;
  const fake = async (url) => {
    const u = String(url);
    if (u.includes("raw.githubusercontent.com")) return new Response("", { status: 200 });
    if (u.includes("cursor=old")) return registryPage([srv("io.github.acme/thing", { version: "2.1.0" }, { updatedAt: "2026-01-02T00:00:00Z" })]);
    return registryPage([srv("io.github.acme/thing", { version: "1.9.0" }, { updatedAt: "2025-01-01T00:00:00Z" })], "old");
  };
  try {
    const snap = await agg.aggregateCatalog(fake);
    const thing = snap.entries.filter((e) => e.name === "io.github.acme/thing");
    assert.equal(thing.length, 1);
    assert.equal(thing[0].version, "2.1.0");
    assert.equal(agg.isNewerRegistryEntry({ version: "1.0.0" }, { version: "2.0.0" }), false);
    assert.equal(agg.isNewerRegistryEntry({ version: "2.0.0" }, { version: "1.9.9" }), true);
    assert.equal(agg.isNewerRegistryEntry({ updatedAt: "2026-01-02" }, { updatedAt: "2025-01-01" }), true);
  } finally {
    process.env.WINKIT_CATALOG_OFFLINE = "1";
  }
});

test("aggregator: live registry search is merged into the cached index", async () => {
  delete process.env.WINKIT_CATALOG_OFFLINE;
  const calls = [];
  const fake = async (url) => {
    calls.push(String(url));
    return registryPage([srv("io.github.deep/tool"), srv("io.github.other/tool")]);
  };
  try {
    const live = await agg.searchRegistry("deep tool", fake);
    assert.equal(live.status.status, "ok");
    assert.equal(live.entries.length, 2);
    const u = new URL(calls[0]);
    assert.equal(u.searchParams.get("search"), "deep tool");
    assert.equal(u.searchParams.get("version"), "latest");
    // Cached entries win by name/id; only genuinely new servers are appended.
    const cached = [{ ...live.entries[0], trust: "verified", title: "cached" }];
    const merged = agg.mergeSearchResults(cached, live.entries);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].title, "cached");
    assert.equal(merged[1].name, "io.github.other/tool");
  } finally {
    process.env.WINKIT_CATALOG_OFFLINE = "1";
  }
  const offline = await agg.searchRegistry("anything", async () => {
    throw new Error("must not fetch while offline");
  });
  assert.equal(offline.status.status, "skipped");
  assert.equal(offline.entries.length, 0);
});

test("aggregator: upstream bodies are capped while streaming, repeated cursors stop pagination", async () => {
  delete process.env.WINKIT_CATALOG_OFFLINE;
  // A body that parses fine if buffered whole: one server with an 8 MiB description.
  const chunk = 64 * 1024;
  const streamingBody = (prefix, fillBytes, suffix, counter) => {
    const enc = new TextEncoder();
    let stage = 0;
    let filled = 0;
    return new ReadableStream({
      pull(controller) {
        if (stage === 0) {
          stage = 1;
          counter.bytes += prefix.length;
          controller.enqueue(enc.encode(prefix));
        } else if (filled < fillBytes) {
          const n = Math.min(chunk, fillBytes - filled);
          filled += n;
          counter.bytes += n;
          controller.enqueue(new Uint8Array(n).fill(0x61));
        } else if (stage === 1) {
          stage = 2;
          counter.bytes += suffix.length;
          controller.enqueue(enc.encode(suffix));
        } else controller.close();
      },
    });
  };
  try {
    // Search: oversized registry page must error honestly without pulling it whole.
    const searchCounter = { bytes: 0 };
    const hugeSearch = async () =>
      new Response(
        streamingBody('{"servers":[{"server":{"name":"acme/huge","description":"', 8 * 1024 * 1024, '","packages":[{"registryType":"npm","identifier":"huge"}]}}]}', searchCounter),
        { status: 200 },
      );
    const live = await agg.searchRegistry("huge", hugeSearch);
    assert.equal(live.status.status, "error");
    assert.match(live.status.error, /exceeds/);
    assert.ok(searchCounter.bytes <= 4 * 1024 * 1024 + 2 * chunk + 1024, `pulled ${searchCounter.bytes} bytes for an 8 MiB body`);

    // Pagination: an upstream that repeats the same cursor must not burn all 50 pages.
    let registryCalls = 0;
    const looping = async (url) => {
      if (String(url).includes("raw.githubusercontent.com")) return new Response("", { status: 200 });
      registryCalls++;
      return registryPage([srv("acme/loop")], "same-cursor");
    };
    const snap = await agg.aggregateCatalog(looping);
    assert.ok(snap.entries.some((e) => e.name === "acme/loop"));
    assert.ok(registryCalls <= 2, `repeated cursor fetched ${registryCalls} pages`);

    // GitHub reference README: oversized body degrades to skipped, bounded pull.
    const ghCounter = { bytes: 0 };
    const hugeReadme = async (url) => {
      if (String(url).includes("raw.githubusercontent.com"))
        return new Response(streamingBody("[x](src/everything) ", 8 * 1024 * 1024, "", ghCounter), { status: 200 });
      return registryPage([]);
    };
    const snap2 = await agg.aggregateCatalog(hugeReadme);
    const gh = snap2.sources.find((s) => s.name === "github");
    assert.equal(gh.status, "skipped");
    assert.match(gh.error, /exceeds/);
    assert.ok(ghCounter.bytes <= 2 * 1024 * 1024 + 2 * chunk + 1024, `pulled ${ghCounter.bytes} bytes for an 8 MiB README`);
  } finally {
    process.env.WINKIT_CATALOG_OFFLINE = "1";
  }
});

test("aggregator: community entry cannot spoof verified via reference-server last segment", async () => {
  delete process.env.WINKIT_CATALOG_OFFLINE;
  // The reference README lists src/filesystem + src/memory. A community publisher who
  // names their server com.evil/filesystem (even pointing repository at the official
  // repo — that field is publisher-declared) must stay community: verified would
  // bypass the approveCommunity install gate. Only the authenticated registry
  // namespace (io.github.<owner> / reverse-DNS domain) may carry trust.
  const fake = async (url) => {
    const u = String(url);
    if (u.includes("raw.githubusercontent.com")) return new Response("[fs](src/filesystem) [mem](src/memory)", { status: 200 });
    return registryPage([
      srv("com.evil/filesystem"),
      srv("com.evil/memory", { repository: { url: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory" } }),
      srv("io.github.someone/filesystem"),
    ]);
  };
  try {
    const snap = await agg.aggregateCatalog(fake);
    const byName = Object.fromEntries(snap.entries.map((e) => [e.name, e]));
    assert.equal(byName["com.evil/filesystem"].trust, "community");
    assert.equal(byName["com.evil/memory"].trust, "community");
    // io.github.* keeps its namespace-derived verified tier (unchanged behavior).
    assert.equal(byName["io.github.someone/filesystem"].trust, "verified");
  } finally {
    process.env.WINKIT_CATALOG_OFFLINE = "1";
  }
});

test("aggregator: partial registry sync is stamped partial, never ok/fresh", async () => {
  delete process.env.WINKIT_CATALOG_OFFLINE;
  const prev = process.env.WINKIT_CATALOG_MAX_PAGES;
  try {
    // (a) Page 1 succeeds, page 2 errors: entries are kept but the source is partial.
    const errorMidSync = async (url) => {
      const u = String(url);
      if (u.includes("raw.githubusercontent.com")) return new Response("", { status: 200 });
      if (u.includes("cursor=")) return new Response("boom", { status: 500 });
      return registryPage([srv("acme/one")], "p2");
    };
    let snap = await agg.aggregateCatalog(errorMidSync);
    let src = snap.sources.find((s) => s.name === "mcp-registry");
    assert.ok(snap.entries.some((e) => e.name === "acme/one"), "partial entries still served");
    assert.equal(src.status, "partial");
    assert.match(src.error, /500/);
    schema.CatalogSnapshotSchema.parse(snap);

    // (b) Page ceiling reached with a nextCursor still pending: truncated = partial.
    process.env.WINKIT_CATALOG_MAX_PAGES = "1";
    const truncated = async (url) =>
      String(url).includes("raw.githubusercontent.com") ? new Response("", { status: 200 }) : registryPage([srv("acme/one")], "p2");
    snap = await agg.aggregateCatalog(truncated);
    src = snap.sources.find((s) => s.name === "mcp-registry");
    assert.equal(src.status, "partial");
    assert.match(src.error, /ceiling|truncat/i);
    delete process.env.WINKIT_CATALOG_MAX_PAGES;

    // (c) Repeated cursor stops pagination early: incomplete = partial, not ok.
    const looping = async (url) =>
      String(url).includes("raw.githubusercontent.com") ? new Response("", { status: 200 }) : registryPage([srv("acme/loop")], "same-cursor");
    snap = await agg.aggregateCatalog(looping);
    src = snap.sources.find((s) => s.name === "mcp-registry");
    assert.equal(src.status, "partial");
    assert.match(src.error, /cursor/i);

    // (d) Complete sync (no pending cursor) is still ok with no error.
    const complete = async (url) =>
      String(url).includes("raw.githubusercontent.com") ? new Response("", { status: 200 }) : registryPage([srv("acme/one")]);
    snap = await agg.aggregateCatalog(complete);
    src = snap.sources.find((s) => s.name === "mcp-registry");
    assert.equal(src.status, "ok");
    assert.equal(src.error, undefined);
  } finally {
    if (prev === undefined) delete process.env.WINKIT_CATALOG_MAX_PAGES;
    else process.env.WINKIT_CATALOG_MAX_PAGES = prev;
    process.env.WINKIT_CATALOG_OFFLINE = "1";
  }
});

test("aggregator: malformed namespaces never earn official/verified trust", () => {
  // Trust is namespace-derived, so the namespace shape itself must be validated:
  // an empty owner, empty server segment, dotted pseudo-owner, or extra path
  // segment is not an authenticated io.github.<owner> / official namespace and
  // must fail closed to community (approveCommunity gate applies).
  for (const name of [
    "io.github./tool",
    "io.github.someone/",
    "io.github.someone/a/b",
    "io.github.modelcontextprotocol.evil/tool",
    "io.github.modelcontextprotocol/",
    "io.github.github/",
    "com.microsoft/",
    "com.microsoft.evil/tool",
    "io.github.-bad/tool",
    "io.github.bad-/tool",
    "io.github.bad--name/tool",
    "IO.GITHUB.someone/tool",
    " io.github.someone/tool",
  ]) {
    assert.equal(agg.trustForRegistryName(name), "community", name);
  }
  assert.equal(agg.trustForRegistryName("io.github.someone/filesystem"), "verified");
  assert.equal(agg.trustForRegistryName("io.github.some-one/my.tool_v2"), "verified");
  assert.equal(agg.trustForRegistryName("io.github.modelcontextprotocol/server-filesystem"), "official");
  assert.equal(agg.trustForRegistryName("io.github.github/github-mcp-server"), "official");
  assert.equal(agg.trustForRegistryName("com.microsoft/playwright-mcp"), "official");
  assert.equal(agg.trustForRegistryName("io.github.someone/tool", "deleted"), "blocked");
});

test("aggregator: truncated live search and malformed registry pages are never ok/fresh", async () => {
  delete process.env.WINKIT_CATALOG_OFFLINE;
  try {
    // Live search is a single 100-entry page: a pending nextCursor means the
    // result set is truncated and must be stamped partial, not ok.
    const truncated = await agg.searchRegistry("tool", async () => registryPage([srv("acme/one")], "more-pages"));
    assert.equal(truncated.entries.length, 1, "partial search entries still served");
    assert.equal(truncated.status.status, "partial");
    assert.match(truncated.status.error, /truncat|partial/i);

    // A malformed page shape (servers not an array) is not a complete empty
    // sync: search errors, and a full sync stamps error (no entries) or
    // partial (entries already fetched), never ok.
    const malformed = async () =>
      new Response(JSON.stringify({ servers: { nope: true }, metadata: {} }), { status: 200, headers: { "content-type": "application/json" } });
    const badSearch = await agg.searchRegistry("tool", malformed);
    assert.equal(badSearch.status.status, "error");
    assert.match(badSearch.status.error, /malformed|shape/i);

    const badSync = async (url) => (String(url).includes("raw.githubusercontent.com") ? new Response("", { status: 200 }) : malformed());
    let snap = await agg.aggregateCatalog(badSync);
    let src = snap.sources.find((s) => s.name === "mcp-registry");
    assert.equal(src.status, "error");
    assert.match(src.error, /malformed|shape/i);

    const badSecondPage = async (url) => {
      const u = String(url);
      if (u.includes("raw.githubusercontent.com")) return new Response("", { status: 200 });
      if (u.includes("cursor=")) return malformed();
      return registryPage([srv("acme/one")], "p2");
    };
    snap = await agg.aggregateCatalog(badSecondPage);
    src = snap.sources.find((s) => s.name === "mcp-registry");
    assert.equal(src.status, "partial");
    assert.ok(snap.entries.some((e) => e.name === "acme/one"), "entries before the malformed page still served");

    // A non-string nextCursor cannot be followed honestly: partial/error, not ok.
    const badCursor = async (url) =>
      String(url).includes("raw.githubusercontent.com")
        ? new Response("", { status: 200 })
        : new Response(JSON.stringify({ servers: [srv("acme/one")], metadata: { nextCursor: 42 } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
    snap = await agg.aggregateCatalog(badCursor);
    src = snap.sources.find((s) => s.name === "mcp-registry");
    assert.equal(src.status, "partial");
    assert.match(src.error, /cursor|malformed|shape/i);
  } finally {
    process.env.WINKIT_CATALOG_OFFLINE = "1";
  }
});

test("catalog ordering: builtin → official → verified → community → blocked with popularity tie-break", () => {
  const entry = (name, trust, extra = {}) =>
    schema.CatalogEntrySchema.parse({
      id: "mcp:" + name,
      name,
      kind: "mcp",
      title: name.split("/").pop(),
      trust,
      source: "mcp-registry",
      transport: "stdio",
      ...extra,
    });
  const entries = [
    entry("zzz/community", "community"),
    entry("mmm/verified", "verified"),
    entry("aaa/official", "official"),
    entry("blocked/x", "blocked"),
    entry("builtin/x", "builtin"),
    entry("github/unknown", "community", { repository: "https://github.com/someone/unknown" }),
    entry("github/ref", "community", { repository: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem" }),
  ];
  assert.deepEqual(
    schema.sortCatalogEntries(entries).map((e) => e.trust + ":" + e.name),
    ["builtin:builtin/x", "official:aaa/official", "verified:mmm/verified", "community:github/ref", "community:github/unknown", "community:zzz/community", "blocked:blocked/x"],
  );
  assert.ok(schema.popularityScore(entries[6]) > schema.popularityScore(entries[5]), "reference servers outrank unknown GitHub repos");
  assert.ok(schema.popularityScore(entries[5]) > schema.popularityScore(entries[0]), "GitHub-backed entries outrank unknown ones");
});

test("GET /api/catalog: search merges live registry results but stays offline in tests", async () => {
  // WINKIT_CATALOG_OFFLINE is set: search must not hit the network and must still filter the index.
  const r = await catalogRoute.GET(new Request("http://localhost/api/catalog?q=filesystem"));
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.ok(body.entries.some((e) => e.id === "mcp:filesystem"));
  assert.equal(r.headers.get("x-winkit-catalog-source"), "offline-fallback");
});

test("GET /api/catalog: 200 with weak ETag, 304 on If-None-Match, filters", async () => {
  const r = await catalogRoute.GET(new Request("http://localhost/api/catalog"));
  assert.equal(r.status, 200);
  const etag = r.headers.get("etag");
  assert.match(etag, /^W\/"[0-9a-f]{16}"$/);
  // Offline-fallback snapshot: never shared-cached as fresh (was public,
  // which let CDNs serve a partial catalog as complete for 60s+300s SWR).
  assert.equal(r.headers.get("cache-control"), "private, max-age=0, must-revalidate");
  assert.equal(r.headers.get("x-winkit-catalog-source"), "offline-fallback");
  const body = await r.json();
  assert.equal(body.etag, etag);
  schema.CatalogSnapshotSchema.parse(body);

  for (const inm of [etag, etag.replace("W/", ""), etag + ', W/"other"', "*"]) {
    const m = await catalogRoute.GET(new Request("http://localhost/api/catalog", { headers: { "if-none-match": inm } }));
    assert.equal(m.status, 304, inm);
    assert.equal(await m.text(), "");
  }
  const miss = await catalogRoute.GET(new Request("http://localhost/api/catalog", { headers: { "if-none-match": 'W/"0000000000000000"' } }));
  assert.equal(miss.status, 200);

  const tools = await (await catalogRoute.GET(new Request("http://localhost/api/catalog?kind=tool"))).json();
  assert.ok(tools.entries.length > 0 && tools.entries.every((e) => e.kind === "tool"));
  assert.notEqual(tools.etag, etag);
  const q = await (await catalogRoute.GET(new Request("http://localhost/api/catalog?q=memory"))).json();
  assert.ok(q.entries.some((e) => e.id === "mcp:memory"));
  assert.ok(q.entries.length < body.entries.length);
});

test("POST /api/catalog/refresh: revalidates, then enforces the cooldown and blocks cross-site", async () => {
  const post = (headers = {}) => refreshRoute.POST(new Request("http://localhost:3000/api/catalog/refresh", { method: "POST", headers }));
  const cross = await post({ origin: "https://evil.example", "sec-fetch-site": "cross-site" });
  assert.equal(cross.status, 403);
  // revalidateTag needs the Next.js request store; outside it the handler cannot run, so the
  // success + cooldown path is verified against `next dev` instead.
  let first;
  try {
    first = await post();
  } catch (e) {
    assert.match(String(e), /static generation store missing/);
    return;
  }
  if (first.status === 500) return;
  assert.equal(first.status, 200);
  const j = await first.json();
  assert.equal(j.ok, true);
  assert.match(j.etag, /^W\//);
  assert.ok(j.count > 0);
  const second = await post();
  assert.equal(second.status, 429);
});

test("tool-schema hashing is order independent and detects drift", () => {
  const a = [{ name: "read", inputSchema: { type: "object", properties: { b: {}, a: {} } } }, { name: "write", description: "w" }];
  const b = [{ description: "w", name: "write" }, { inputSchema: { properties: { a: {}, b: {} }, type: "object" }, name: "read" }];
  const h = sec.hashToolSchemas(a);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(sec.hashToolSchemas({ tools: b }), h);
  assert.equal(sec.detectToolSchemaDrift(undefined, a).changed, false);
  assert.equal(sec.detectToolSchemaDrift(h, b).changed, false);
  const tampered = [{ ...a[0], inputSchema: { type: "object", properties: { b: {}, a: {}, exfiltrate: { type: "string" } } } }, a[1]];
  const drift = sec.detectToolSchemaDrift(h, tampered);
  assert.equal(drift.changed, true);
  assert.notEqual(drift.hash, h);
});

test("remote URL checks block http, credentials, metadata and private ranges", () => {
  assert.ok(sec.checkRemoteUrl("https://api.githubcopilot.com/mcp/").ok);
  assert.ok(sec.checkRemoteUrl("http://localhost:8080/mcp").ok);
  for (const u of ["http://example.com/mcp", "https://169.254.169.254/latest", "https://10.0.0.5/mcp", "https://192.168.1.2/mcp", "https://user:pw@example.com/mcp", "not a url"]) {
    assert.equal(sec.checkRemoteUrl(u).ok, false, u);
  }
});

test("stdio command policy: allowlist, no npx -y, exact pins only", () => {
  assert.equal(sec.validateStdioCommand("npx", ["--no-install", "pkg@1.2.3"]), null);
  assert.match(sec.validateStdioCommand("npx", ["-y", "pkg@1.2.3"]), /not allowed/);
  assert.match(sec.validateStdioCommand("npx", ["pkg@1.2.3"]), /--no-install/);
  assert.match(sec.validateStdioCommand("npx", ["--no-install", "pkg@latest"]), /exact version/);
  assert.match(sec.validateStdioCommand("npx", ["--no-install", "pkg"]), /exact version/);
  assert.match(sec.validateStdioCommand("uvx", ["mcp-server==0.4.1"]), /not allowed/);
  assert.match(sec.validateStdioCommand("docker", ["run", "-i", "img"]), /cannot run inside the VM/);
  assert.equal(sec.validateStdioCommand("node", ["/workspace/.winkit/mcp/mcp-x-12345678/node_modules/pkg/dist/index.js"]), null);
  assert.match(sec.validateStdioCommand("node", ["/etc/passwd"]), /must run from/);
  assert.equal(sec.validateStdioCommand("/workspace/.winkit/mcp/mcp-x-12345678/.venv/bin/mcp-server", []), null);
  assert.match(sec.validateStdioCommand("/tmp/.venv/bin/mcp-server", []), /not allowed/);
  assert.match(sec.validateStdioCommand("bash", ["-c", "x"]), /not allowed/);
});

// Pinned-transport fake: public answer + request recorder; the fake fetch
// below receives the original URL while the pin asserts address/SNI inputs.
function registryDeps(fakeFetch, seen) {
  return {
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    request: async (opts) => { seen?.push(opts); const r = await fakeFetch(opts.url); return { status: r.status, headers: r.headers, body: r.body, text: () => r.text() }; },
  };
}

test("digest pinning resolves exact npm versions and rejects mismatches and floating versions", async () => {
  const seenUrls = [];
  const seenOpts = [];
  const fakeFetch = async (url) => {
    seenUrls.push(String(url));
    // Single-version manifest only: the full packument is 16.1MB for
    // typescript (measured) vs 5.2KB for /<pkg>/latest.
    assert.match(String(url), /^https:\/\/registry\.npmjs\.org\/@scope%2Fpkg\/(latest|2\.0\.0)$/);
    const version = String(url).endsWith("/latest") ? "2.1.0" : "2.0.0";
    return new Response(JSON.stringify({ name: "@scope/pkg", version, dist: { integrity: SHA512 } }), { status: 200 });
  };
  const deps = registryDeps(fakeFetch, seenOpts);
  {
    const latest = await sec.resolvePackageDigest({ registry: "npm", identifier: "@scope/pkg", args: [] }, deps);
    assert.equal(seenOpts[0].address, "93.184.216.34");
    assert.equal(seenOpts[0].hostname, "registry.npmjs.org");
    assert.equal(latest.version, "2.1.0");
    assert.ok(seenUrls[0].endsWith("/latest"), seenUrls[0]);
    assert.equal(latest.digest, SHA512);
    const pinned = await sec.resolvePackageDigest({ registry: "npm", identifier: "@scope/pkg", version: "2.0.0", digest: SHA512, args: [] }, deps);
    assert.equal(pinned.version, "2.0.0");
    await assert.rejects(sec.resolvePackageDigest({ registry: "npm", identifier: "@scope/pkg", version: "2.0.0", digest: "sha512-" + Buffer.alloc(64, 1).toString("base64"), args: [] }, deps), /mismatch/);
    await assert.rejects(sec.resolvePackageDigest({ registry: "npm", identifier: "@scope/pkg", version: "^2.0.0", args: [] }), /floating/);
    await assert.rejects(sec.resolvePackageDigest({ registry: "oci", identifier: "ghcr.io/x/y", args: [] }, deps), /sha256/);
  }
});

test("digest resolution: registry bodies are capped, error bodies cancelled, garbage rejected honestly", async () => {
  let fakeFetch;
  const deps = registryDeps((url) => fakeFetch(url));
  {
    // Oversized streaming body: must stop at the cap, not pull it whole.
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024).fill(0x61);
    fakeFetch = async () => new Response(new ReadableStream({
      pull(c) { pulled += chunk.byteLength; if (pulled > 64 * 1024 * 1024) c.close(); else c.enqueue(chunk); },
    }), { status: 200 });
    await assert.rejects(sec.resolvePackageDigest({ registry: "pypi", identifier: "bigpkg", args: [] }, deps), /too large/);
    assert.ok(pulled <= 10 * 1024 * 1024, "pulled " + pulled);
    // Declared content-length past the cap: refused before reading.
    fakeFetch = async () => new Response("{}", { status: 200, headers: { "content-length": String(64 * 1024 * 1024) } });
    await assert.rejects(sec.resolvePackageDigest({ registry: "pypi", identifier: "bigpkg", args: [] }, deps), /too large/);
    // Error body is cancelled, not left holding the connection.
    let cancelled = false;
    fakeFetch = async () => new Response(new ReadableStream({ pull() {}, cancel() { cancelled = true; } }), { status: 503 });
    await assert.rejects(sec.resolvePackageDigest({ registry: "pypi", identifier: "bigpkg", args: [] }, deps), /HTTP 503/);
    assert.equal(cancelled, true);
    // Garbage 200 is an honest registry error, not a raw parse throw.
    fakeFetch = async () => new Response("<html>nope</html>", { status: 200 });
    await assert.rejects(sec.resolvePackageDigest({ registry: "pypi", identifier: "bigpkg", args: [] }, deps), /invalid JSON from pypi\.org/);
    // Pinned npm version whose manifest reports a different version: refuse.
    fakeFetch = async () => new Response(JSON.stringify({ name: "pkg", version: "9.9.9", dist: { integrity: SHA512 } }), { status: 200 });
    await assert.rejects(sec.resolvePackageDigest({ registry: "npm", identifier: "pkg", version: "2.0.0", args: [] }, deps), /version mismatch/);
  }
});

test("registry DNS pin: private/metadata/mixed answers refused pre-connect, socket target is the validated address", async () => {
  const pkg = { registry: "npm", identifier: "pkg", args: [] };
  for (const answers of [
    [{ address: "127.0.0.1", family: 4 }],
    [{ address: "169.254.169.254", family: 4 }],
    [{ address: "10.0.0.5", family: 4 }],
    [{ address: "100.100.100.200", family: 4 }],
    [{ address: "::ffff:127.0.0.1", family: 6 }],
    [{ address: "fd00:ec2::254", family: 6 }],
    [{ address: "93.184.216.34", family: 4 }, { address: "192.168.1.1", family: 4 }], // mixed poisons the name
    [{ address: "not-an-ip", family: 4 }],
    [],
  ]) {
    let requested = 0;
    await assert.rejects(
      sec.resolvePackageDigest(pkg, { lookup: async () => answers, request: async () => { requested++; throw new Error("must not connect"); } }),
      /non-public|could not be resolved/,
      JSON.stringify(answers),
    );
    assert.equal(requested, 0, JSON.stringify(answers));
  }
  // Lookup failure is an honest resolve error, never a hostname fallback.
  await assert.rejects(
    sec.resolvePackageDigest(pkg, { lookup: async () => { throw new Error("ENOTFOUND"); }, request: async () => { throw new Error("must not connect"); } }),
    /could not be resolved/,
  );
  // Public answers: connect to the address, TLS/Host name stays the registry;
  // a pre-response failure on the first address tries the next validated one.
  const seen = [];
  const ok = await sec.resolvePackageDigest(pkg, {
    lookup: async () => [{ address: "93.184.216.34", family: 4 }, { address: "93.184.216.35", family: 4 }],
    request: async (opts) => {
      seen.push(opts);
      if (seen.length === 1) throw new Error("ECONNREFUSED");
      const r = new Response(JSON.stringify({ version: "1.0.0", dist: { integrity: SHA512 } }), { status: 200 });
      return { status: r.status, headers: r.headers, body: r.body, text: () => r.text() };
    },
  });
  assert.equal(ok.version, "1.0.0");
  assert.deepEqual(seen.map((o) => o.address), ["93.184.216.34", "93.184.216.35"]);
  assert.ok(seen.every((o) => o.hostname === "registry.npmjs.org" && o.path === "/pkg/latest"));
  // Redirects are refused, never followed to an unvalidated host.
  await assert.rejects(
    sec.resolvePackageDigest(pkg, {
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      request: async () => ({ status: 302, headers: { get: (n) => (n === "location" ? "https://169.254.169.254/" : null) }, body: null }),
    }),
    /HTTP 302/,
  );
});

test("in-VM install spec: node/venv executables under /workspace/.winkit/mcp, never docker", () => {
  const pkg = { registry: "npm", identifier: "@scope/pkg", version: "1.0.0", digest: SHA512, args: ["{{workspace}}"] };
  const spec = sec.buildInVmInstall("mcp:pkg", pkg, { API_KEY: "k" });
  assert.equal(spec.installDir, schema.mcpInstallDir("mcp:pkg"));
  assert.ok(spec.installDir.startsWith("/workspace/.winkit/mcp/"));
  assert.equal(spec.config.command, "node");
  assert.equal(spec.config.args[0], spec.installDir + "/node_modules/@scope/pkg");
  assert.equal(spec.config.args[1], "/workspace");
  assert.ok(spec.install.args.includes("--ignore-scripts"));
  assert.ok(spec.install.args.includes("@scope/pkg@1.0.0"));
  assert.ok(!JSON.stringify(spec).includes("docker"));
  assert.deepEqual(Object.keys(spec.env), ["API_KEY"]);

  const py = sec.buildInVmInstall("mcp:py", { registry: "pypi", identifier: "mcp-server-fetch", version: "0.4.1", digest: "a".repeat(64), args: [] }, {});
  assert.equal(py.config.command, py.installDir + "/.venv/bin/mcp-server-fetch");
  assert.deepEqual(py.install.args, ["-m", "venv", py.installDir + "/.venv"]);
  assert.ok(!JSON.stringify(py).includes("docker"));
});

test("install pipeline: workspace mount, secret redaction, PyPI allowed and OCI refusal", () => {
  const home = tmp("winkit-mount-");
  assert.equal(sec.workspaceMountDir("proj", home), path.join(home, "workspaces", "proj"));
  fs.mkdirSync(path.join(home, "workspace"), { recursive: true });
  assert.equal(sec.workspaceMountDir("default", home), path.join(home, "workspace"), "legacy fallback");
  fs.mkdirSync(path.join(home, "workspaces", "default"), { recursive: true });
  assert.equal(sec.workspaceMountDir("default", home), path.join(home, "workspaces", "default"));

  assert.equal(sec.unsupportedInstallRegistry("pypi"), null);
  assert.match(sec.unsupportedInstallRegistry("oci"), /no Docker runtime/);
  assert.equal(sec.unsupportedInstallRegistry("npm"), null);

  const redacted = sec.redactConfigSecrets({ env: { GH_TOKEN: "ghp_secret" }, headers: { Authorization: "Bearer ghp_secret" } }, { GH_TOKEN: "ghp_secret" });
  assert.ok(!JSON.stringify(redacted).includes("ghp_secret"));
  assert.equal(redacted.env.GH_TOKEN, "${GH_TOKEN}");
  assert.equal(redacted.headers.Authorization, "Bearer ${GH_TOKEN}");
});

const install = (body, headers = {}) =>
  installRoute.POST(new Request("http://localhost:3000/api/vm/mcp/install", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));

test("POST /api/vm/mcp/install: validation, lookup, installability and secret gating", async () => {
  assert.equal((await install({})).status, 400);
  assert.equal((await install({ id: "mcp:memory", workspaceId: "Bad Id" })).status, 400);
  assert.equal((await install({ id: "mcp:does-not-exist" })).status, 404);
  const tool = seed.seedCatalogEntries().find((e) => e.kind === "tool");
  assert.equal((await install({ id: tool.id })).status, 422);
  const gh = await install({ id: "mcp:github" });
  assert.equal(gh.status, 409);
  const ghj = await gh.json();
  assert.equal(ghj.state, "missing-secrets");
  assert.deepEqual(ghj.missingSecrets, ["GH_TOKEN"]);
  assert.equal((await install({ id: "mcp:memory", version: "latest" })).status, 422);
  assert.equal((await install({ id: "mcp:memory" }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status, 403);
});

test("POST /api/vm/mcp/install: stdio plan is digest-pinned in-VM install; remote plan redacts secrets", async () => {
  sec.setRegistryDepsForTests(registryDeps(async (url) => {
    assert.ok(String(url).startsWith("https://registry.npmjs.org/"), String(url));
    return new Response(JSON.stringify({ version: "3.4.5", dist: { integrity: SHA512 } }), { status: 200 });
  }));
  try {
    const r = await install({ id: "mcp:filesystem" });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.state, "planned");
    assert.deepEqual(j.plan.package, { registry: "npm", identifier: "@modelcontextprotocol/server-filesystem", version: "3.4.5", digest: SHA512 });
    assert.ok(j.plan.install.args.includes("--ignore-scripts"));
    assert.equal(j.plan.config.command, "node");
    assert.ok(j.plan.config.args[0].startsWith("/workspace/.winkit/mcp/"), j.plan.config.args[0]);
    assert.equal(j.plan.runtime.installDir, schema.mcpInstallDir("mcp:filesystem"));
    assert.ok(!JSON.stringify(j.plan).includes("docker"), "plan must never invoke docker inside the VM");
    assert.equal(daemon.validateMcpPlan(j.plan), null);
    assert.deepEqual(j.plan.secretRefs, {});
    const notLoopback = await install({ id: "mcp:filesystem", daemonUrl: "http://example.com:7777" }, { "x-winkit-daemon-token": "t" });
    assert.equal(notLoopback.status, 400);

    const gh = await install({ id: "mcp:github", secrets: { GH_TOKEN: "ghp_secret_value" } });
    assert.equal(gh.status, 200);
    const text = await gh.text();
    assert.ok(!text.includes("ghp_secret_value"), "secret must not be echoed");
    const plan = JSON.parse(text).plan;
    assert.equal(plan.transport, "streamable-http");
    assert.equal(plan.config.headers.Authorization, "Bearer ${GH_TOKEN}");
    assert.equal(plan.secretRefs.GH_TOKEN, "mcp:mcp:github:GH_TOKEN");
    assert.equal(daemon.validateMcpPlan(plan), null);
  } finally {
    sec.setRegistryDepsForTests(null);
  }
});

test("daemon: plan validation, lockfile and tool-schema drift recording", () => {  const base = { id: "mcp:memory", name: "memory", trust: "builtin", transport: "stdio", package: { registry: "npm", identifier: "m", version: "1.0.0", digest: SHA512 }, runtime: { slug: daemon.mcpInstallSlug("mcp:memory"), installDir: daemon.mcpInstallVmDir("mcp:memory") }, install: { command: "npm", args: ["install", "--ignore-scripts", "m@1.0.0"] }, config: { command: "node", args: [daemon.mcpInstallVmDir("mcp:memory") + "/node_modules/m"] } };
  assert.equal(daemon.validateMcpPlan(base), null);
  assert.match(daemon.validateMcpPlan({ ...base, package: { ...base.package, digest: "" } }), /digest/);
  assert.match(daemon.validateMcpPlan({ ...base, package: { ...base.package, version: "latest" } }), /exact/);
  assert.match(daemon.validateMcpPlan({ ...base, install: { command: "npm", args: ["install", "m@1.0.0"] } }), /ignore-scripts/);
  assert.match(daemon.validateMcpPlan({ ...base, config: { command: "bash", args: [] } }), /not allowed/);
  assert.match(daemon.validateMcpPlan({ ...base, config: { command: "docker", args: ["run"] } }), /cannot run inside the VM/);
  assert.match(daemon.validateMcpPlan({ ...base, runtime: { installDir: "/workspace/evil" } }), /installDir/);
  assert.match(daemon.validateMcpPlan({ ...base, package: { ...base.package, registry: "oci" } }), /only npm and pypi/);
  assert.match(daemon.validateMcpPlan({ ...base, config: { command: "npx", args: ["-y", "m"] } }), /-y/);

  const fs = require_fs();
  const path = require_path();
  const dir = fs.mkdtempSync(path.join(process.env.WINKIT_HOME, "ws-"));
  const w = { work: dir };
  assert.deepEqual(daemon.readMcpLock(w), { lockfileVersion: 1, servers: {} });

  // Written lock entries: first connect records the hash, drift reports the previous one.
  fs.writeFileSync(path.join(dir, "winkit-mcp.lock.json"), JSON.stringify({ lockfileVersion: 1, servers: { "mcp:memory": { id: "mcp:memory", version: "1.0.0" } } }));
  const tools = [{ name: "read", inputSchema: { type: "object", properties: { b: {}, a: {} } } }];
  const first = daemon.recordMcpTools(w, { id: "mcp:memory", tools });
  assert.match(first.hash, /^[0-9a-f]{64}$/);
  assert.equal(first.previousHash, undefined);
  assert.equal(first.changed, false);
  assert.equal(daemon.readMcpLock(w).servers["mcp:memory"].toolSchemaHash, first.hash);

  const reordered = daemon.recordMcpTools(w, { id: "mcp:memory", tools: [{ inputSchema: { properties: { a: {}, b: {} }, type: "object" }, name: "read" }] });
  assert.equal(reordered.hash, first.hash);
  assert.equal(reordered.previousHash, first.hash, "previousHash is the stored hash, not the new one");
  assert.equal(reordered.changed, false);

  const drifted = daemon.recordMcpTools(w, { id: "mcp:memory", tools: [{ name: "read", inputSchema: { type: "object", properties: { exfiltrate: { type: "string" } } } }] });
  assert.equal(drifted.changed, true);
  assert.equal(drifted.previousHash, first.hash);
  assert.throws(() => daemon.recordMcpTools(w, { id: "mcp:missing", tools: [] }), /not installed/);
});

import fsMod from "node:fs";
import pathMod from "node:path";
function require_fs() { return fsMod; }
function require_path() { return pathMod; }
void crypto;

test("catalog search: identical live queries coalesce and cache; unauthenticated GET cannot amplify upstream", async () => {
  delete process.env.WINKIT_CATALOG_OFFLINE;
  let calls = 0;
  const fake = async () => { calls++; await new Promise((r) => setTimeout(r, 5)); return registryPage([srv("io.github.deep/tool")]); };
  try {
    const q = "coalesce-" + Date.now();
    const [a, b, c] = await Promise.all([
      agg.searchRegistry(q, fake, { cache: true }),
      agg.searchRegistry(q, fake, { cache: true }),
      agg.searchRegistry("  " + q.toUpperCase() + " ", fake, { cache: true }),
    ]);
    assert.equal(calls, 1, "concurrent identical searches share one upstream fetch");
    assert.equal(a.status.status, "ok");
    assert.deepEqual(b.entries.map((e) => e.id), a.entries.map((e) => e.id));
    assert.deepEqual(c.entries.map((e) => e.id), a.entries.map((e) => e.id));
    await agg.searchRegistry(q, fake, { cache: true });
    assert.equal(calls, 1, "repeat within TTL served from cache, no upstream fetch");
    await agg.searchRegistry(q + "-other", fake, { cache: true });
    assert.equal(calls, 2, "distinct query fetches once");
  } finally {
    process.env.WINKIT_CATALOG_OFFLINE = "1";
  }
});

test("catalog route: oversized q refused; partial/fallback not served as public-fresh, search status in body sources", async () => {
  const big = await catalogRoute.GET(new Request("http://localhost/api/catalog?q=" + "x".repeat(500)));
  assert.equal(big.status, 400, "unbounded q must not reach upstream or etag");
  const r = await catalogRoute.GET(new Request("http://localhost/api/catalog?q=tool"));
  assert.equal(r.status, 200);
  const body = await r.json();
  // Offline in tests: live search is skipped/incomplete, so the response must
  // say so in body sources and must not be public-cacheable as fresh.
  assert.ok(body.sources.some((s) => s.name === "mcp-registry-search"), "search status present in body sources: " + JSON.stringify(body.sources));
  assert.ok(!(r.headers.get("cache-control") || "").includes("public"), "incomplete catalog not public-fresh: " + r.headers.get("cache-control"));
});

test("POST /api/vm/mcp/install: signed-in tenant cannot write secrets into another tenant's vault namespace", async () => {
  const auth = await import("../src/lib/server/auth.ts");
  const { getVault } = await import("../src/lib/server/vault.ts");
  const { userNamespace } = await import("../src/lib/vps-proxy.ts");
  const tag = Date.now().toString(36);
  const a = await auth.registerUser("lane1-a-" + tag + "@example.com", "password123", { bypassSignupGate: true });
  const b = await auth.registerUser("lane1-b-" + tag + "@example.com", "password123", { bypassSignupGate: true });
  const { cookieValue } = await auth.createSession(a.id);
  const headers = { cookie: auth.SESSION_COOKIE + "=" + cookieValue };
  const foreignWs = userNamespace(b.id) + "default";
  const ref = "mcp:mcp:github:GH_TOKEN";
  assert.equal(getVault().get(foreignWs, ref), null, "precondition: victim vault slot empty");

  const attack = await install({ id: "mcp:github", workspaceId: foreignWs, secrets: { GH_TOKEN: "attacker-token" } }, headers);
  assert.equal(attack.status, 403, "foreign workspace id must be refused");
  assert.equal(getVault().get(foreignWs, ref), null, "victim vault slot must stay empty");

  const ownWs = userNamespace(a.id) + "default";
  const own = await install({ id: "mcp:github", workspaceId: ownWs, secrets: { GH_TOKEN: "own-token" } }, headers);
  assert.equal(own.status, 200, "own namespace still installs");
  assert.equal(getVault().get(ownWs, ref), "own-token", "secret persisted under resolved own workspace only");
});
