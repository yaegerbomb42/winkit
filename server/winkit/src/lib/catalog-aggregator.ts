/**
 * Catalog aggregation (docs/notes/02).
 * Priority: static seed -> official MCP Registry -> GitHub reference metadata -> package digests (at install).
 * getAggregatedCatalog() is cached with 'use cache' and tagged "winkit-catalog".
 */
import { seedCatalogEntries } from "./catalog-seed-adapter";
import { CatalogEntrySchema, normalizeSearch, sortCatalogEntries, type CatalogEntry, type CatalogSnapshot, type TrustTier } from "./catalog-schema";
import { checkRemoteUrl, sha256Hex } from "./catalog-security";

export const CATALOG_TAG = "winkit-catalog";
const REGISTRY = "https://registry.modelcontextprotocol.io/v0.1/servers";
/** Registry page size; 100 is the upstream maximum. */
const PAGE_LIMIT = 100;
/** 50 pages × 100 entries = 5,000 servers before the ceiling kicks in. */
const DEFAULT_MAX_PAGES = 50;
const HARD_MAX_PAGES = 500;
/** Upstream body ceilings, enforced while streaming (never buffer-then-check). A 100-entry
 * registry page is far below 4 MiB in practice; the GitHub reference README is ~100 KB. */
const MAX_REGISTRY_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_GITHUB_README_BYTES = 2 * 1024 * 1024;

/** Best-effort stream cancel; failure never changes the oversized verdict. */
async function cancelQuietly(cancel: () => Promise<void>): Promise<boolean> {
  try {
    await cancel();
    return true;
  } catch {
    return false;
  }
}

/** Read a response body with a hard byte ceiling; cancels the stream past the cap. */
async function readCappedText(r: Response, maxBytes: number, label: string): Promise<string> {
  const declared = Number(r.headers?.get?.("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await cancelQuietly(() => r.body!.cancel());
    throw new Error(`${label} body exceeds ${maxBytes} bytes (declared ${declared})`);
  }
  if (!r.body?.getReader) {
    const text = await r.text();
    if (text.length > maxBytes) throw new Error(`${label} body exceeds ${maxBytes} bytes`);
    return text;
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await cancelQuietly(() => reader.cancel());
      throw new Error(`${label} body exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

/** Page ceiling for a full registry sync. Read per call so tests/config can change it. */
export function maxRegistryPages(): number {
  const configured = Number(process.env.WINKIT_CATALOG_MAX_PAGES ?? "");
  const pages = Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : DEFAULT_MAX_PAGES;
  return Math.min(Math.max(pages, 1), HARD_MAX_PAGES);
}

type SourceStatus = CatalogSnapshot["sources"][number];

type RegistryServer = {
  server?: {
    name?: string;
    title?: string;
    description?: string;
    version?: string;
    websiteUrl?: string;
    repository?: { url?: string; source?: string };
    packages?: {
      registryType?: string;
      identifier?: string;
      version?: string;
      runtimeHint?: string;
      transport?: { type?: string };
      environmentVariables?: { name?: string; description?: string; isRequired?: boolean; isSecret?: boolean }[];
      packageArguments?: { value?: string; type?: string }[];
    }[];
    remotes?: { type?: string; url?: string; headers?: { name?: string; isRequired?: boolean; isSecret?: boolean }[] }[];
  };
  _meta?: Record<string, { status?: string; isLatest?: boolean; updatedAt?: string }>;
};

const REGISTRY_TYPES: Record<string, "npm" | "pypi" | "oci" | "nuget" | "mcpb"> = { npm: "npm", pypi: "pypi", oci: "oci", nuget: "nuget", mcpb: "mcpb" };

const OFFICIAL_NAMESPACES = new Set(["io.github.modelcontextprotocol", "com.microsoft", "io.github.github"]);
// GitHub username shape: alphanumeric or single hyphens, never leading/trailing.
const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const SERVER_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function trustForRegistryName(name: string, status?: string): TrustTier {
  if (status === "deleted") return "blocked";
  // Validate the namespace shape, not just its prefix: an empty owner
  // (io.github./tool), empty/extra server segment, or dotted pseudo-owner
  // (io.github.modelcontextprotocol.evil/tool) is not an authenticated
  // namespace and must fail closed to community.
  const parts = name.split("/");
  if (parts.length !== 2 || !SERVER_SEGMENT.test(parts[1])) return "community";
  const namespace = parts[0];
  if (OFFICIAL_NAMESPACES.has(namespace)) return "official";
  if (namespace.startsWith("io.github.") && GITHUB_OWNER.test(namespace.slice("io.github.".length))) return "verified";
  return "community";
}

export function registryServerToEntry(item: RegistryServer): CatalogEntry | null {
  const s = item.server;
  if (!s?.name) return null;
  const meta = item._meta?.["io.modelcontextprotocol.registry/official"];
  if (meta && meta.isLatest === false) return null;
  const packages = (s.packages ?? [])
    .filter((p) => p.identifier && p.registryType && REGISTRY_TYPES[p.registryType])
    .map((p) => ({
      registry: REGISTRY_TYPES[p.registryType as string],
      identifier: String(p.identifier),
      version: p.version,
      runtimeHint: p.runtimeHint,
      args: (p.packageArguments ?? []).filter((a) => a.type === "positional" && a.value && a.value !== "-y").map((a) => String(a.value)),
    }));
  const remotes = (s.remotes ?? [])
    .filter((r) => r.url && checkRemoteUrl(r.url).ok)
    .map((r) => ({
      transport: r.type === "sse" ? ("sse" as const) : ("streamable-http" as const),
      url: String(r.url),
      headers: (r.headers ?? []).filter((h) => h.name).map((h) => ({ name: String(h.name).replace(/[^A-Za-z0-9_]/g, "_"), required: !!h.isRequired, secret: !!h.isSecret })),
    }));
  if (!packages.length && !remotes.length) return null;
  const envSource = (s.packages ?? []).flatMap((p) => p.environmentVariables ?? []);
  const env = envSource
    .filter((e) => e.name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.name))
    .map((e) => ({ name: String(e.name), description: e.description?.slice(0, 500), required: !!e.isRequired, secret: !!e.isSecret }));
  const transport = packages.length ? "stdio" : remotes[0].transport;
  const status = meta?.status;
  const repo = s.repository?.url && /^https:\/\//.test(s.repository.url) ? s.repository.url : undefined;
  const homepage = s.websiteUrl && /^https:\/\//.test(s.websiteUrl) ? s.websiteUrl : undefined;
  const parsed = CatalogEntrySchema.safeParse({
    id: "mcp:" + s.name,
    name: s.name,
    kind: "mcp",
    title: s.title || s.name.split("/").pop() || s.name,
    description: (s.description ?? "").slice(0, 2000),
    category: "MCP Registry",
    trust: trustForRegistryName(s.name, status),
    source: "mcp-registry",
    transport,
    packages,
    remotes,
    env,
    repository: repo,
    homepage,
    version: s.version,
    deprecated: status === "deprecated",
    allowedHosts: remotes.map((r) => new URL(r.url).hostname),
    updatedAt: meta?.updatedAt,
    search: normalizeSearch(s.name, s.title, s.description, ...packages.map((p) => p.identifier)),
  });
  return parsed.success ? parsed.data : null;
}

/** Validate a registry page shape. A malformed page is not a complete empty
 * sync: throwing here stamps the source error/partial, never ok/fresh. */
function registryPageServers(j: unknown): RegistryServer[] {
  const servers = (j as { servers?: unknown } | null)?.servers;
  if (!Array.isArray(servers)) throw new Error("registry page malformed shape: servers is not an array");
  return servers as RegistryServer[];
}

function registryNextCursor(j: unknown): unknown {
  return (j as { metadata?: { nextCursor?: unknown } } | null)?.metadata?.nextCursor;
}

async function fetchRegistry(fetchImpl: typeof fetch): Promise<{ entries: CatalogEntry[]; status: SourceStatus }> {
  const byName = new Map<string, CatalogEntry>();
  const maxPages = maxRegistryPages();
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  let error: string | undefined;
  // Set when pagination stops before the registry is exhausted (ceiling or a
  // repeating cursor): the snapshot is partial and must never read as fresh/ok.
  let incomplete: string | undefined;
  try {
    for (let page = 0; page < maxPages; page++) {
      // `version=latest` keeps one publication per server; we still dedupe by name below
      // because older registry deployments ignore the parameter and return every version.
      const params = new URLSearchParams({ limit: String(PAGE_LIMIT), version: "latest" });
      if (cursor) params.set("cursor", cursor);
      const r = await fetchImpl(REGISTRY + "?" + params.toString(), { signal: AbortSignal.timeout(12_000), headers: { accept: "application/json" } });
      if (!r.ok) throw new Error("registry HTTP " + r.status);
      const j: unknown = JSON.parse(await readCappedText(r, MAX_REGISTRY_PAGE_BYTES, "registry page"));
      for (const item of registryPageServers(j)) {
        const e = registryServerToEntry(item);
        if (!e) continue;
        const existing = byName.get(e.name);
        if (!existing || isNewerRegistryEntry(e, existing)) byName.set(e.name, e);
      }
      const nextCursor = registryNextCursor(j);
      if (nextCursor !== undefined && nextCursor !== null && nextCursor !== "" && typeof nextCursor !== "string") {
        throw new Error("registry page malformed shape: nextCursor is not a string; sync is partial");
      }
      cursor = typeof nextCursor === "string" && nextCursor ? nextCursor : undefined;
      // A repeating cursor would re-fetch the same page until the page ceiling;
      // keep what we have instead of burning the whole sync budget on duplicates.
      if (cursor && seenCursors.has(cursor)) {
        incomplete = "registry pagination stopped on a repeated cursor; sync is partial";
        break;
      }
      if (!cursor) break;
      seenCursors.add(cursor);
    }
    if (cursor && !incomplete) incomplete = `registry sync truncated at the ${maxPages}-page ceiling with more pages pending; sync is partial`;
  } catch (e) {
    error = (e as Error).message;
  }
  // Partial results are still useful: keep whatever was fetched before a timeout/error,
  // but stamp them partial — never "ok", which the route/cache would serve as fresh.
  const entries = [...byName.values()];
  const problem = error ?? incomplete;
  return {
    entries,
    status: problem
      ? { name: "mcp-registry", status: entries.length ? "partial" : "error", count: entries.length, error: problem }
      : { name: "mcp-registry", status: "ok", count: entries.length },
  };
}

function versionScore(version?: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** True when `candidate` is the newer publication of the same registry server name. */
export function isNewerRegistryEntry(candidate: CatalogEntry, current: CatalogEntry): boolean {
  const a = versionScore(candidate.version);
  const b = versionScore(current.version);
  if (a && b) {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  } else if (a) return true;
  else if (b) return false;
  return (candidate.updatedAt ?? "") > (current.updatedAt ?? "");
}

/**
 * Live server-side search pass-through: asks the registry for `search=<query>` so servers
 * outside the cached page slice are still discoverable. Never throws; offline/timeouts
 * degrade to an empty result set.
 */
// Unauthenticated catalog search must not amplify into upstream fetches:
// identical queries coalesce in flight and cache briefly (bounded), so a
// burst of GETs costs one registry request, not N. Per-process only;
// multi-instance still bounds each instance. Errors cache for less time so
// recovery is prompt but an outage is not hammered.
const SEARCH_CACHE_TTL_MS = 60_000;
const SEARCH_ERROR_TTL_MS = 10_000;
const SEARCH_CACHE_MAX = 256;
const searchCache = new Map<string, { at: number; ttl: number; result: { entries: CatalogEntry[]; status: SourceStatus } }>();
const searchInFlight = new Map<string, Promise<{ entries: CatalogEntry[]; status: SourceStatus }>>();

export async function searchRegistry(query: string, fetchImpl: typeof fetch = fetch, opts: { offline?: boolean; cache?: boolean } = {}): Promise<{ entries: CatalogEntry[]; status: SourceStatus }> {
  const q = query.trim();
  if (!q) return { entries: [], status: { name: "mcp-registry-search", status: "skipped", count: 0 } };
  if (opts.offline || process.env.WINKIT_CATALOG_OFFLINE === "1") return { entries: [], status: { name: "mcp-registry-search", status: "skipped", count: 0, error: "offline mode" } };
  // Cache only the real upstream path (or explicit opt-in): injected fakes
  // in tests must never serve each other's results.
  const useCache = opts.cache ?? fetchImpl === fetch;
  if (!useCache) return searchRegistryUncached(q, fetchImpl);
  const key = q.toLowerCase();
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.result;
  const pending = searchInFlight.get(key);
  if (pending) return pending;
  const run = searchRegistryUncached(q, fetchImpl).then((result) => {
    if (searchCache.size >= SEARCH_CACHE_MAX) searchCache.delete(searchCache.keys().next().value as string);
    searchCache.set(key, { at: Date.now(), ttl: result.status.status === "error" ? SEARCH_ERROR_TTL_MS : SEARCH_CACHE_TTL_MS, result });
    return result;
  }).finally(() => { searchInFlight.delete(key); });
  searchInFlight.set(key, run);
  return run;
}

async function searchRegistryUncached(q: string, fetchImpl: typeof fetch): Promise<{ entries: CatalogEntry[]; status: SourceStatus }> {
  try {
    const params = new URLSearchParams({ limit: String(PAGE_LIMIT), version: "latest", search: q });
    const r = await fetchImpl(REGISTRY + "?" + params.toString(), { signal: AbortSignal.timeout(8_000), headers: { accept: "application/json" } });
    if (!r.ok) throw new Error("registry search HTTP " + r.status);
    const j: unknown = JSON.parse(await readCappedText(r, MAX_REGISTRY_PAGE_BYTES, "registry search"));
    const byName = new Map<string, CatalogEntry>();
    for (const item of registryPageServers(j)) {
      const e = registryServerToEntry(item);
      if (!e) continue;
      const existing = byName.get(e.name);
      if (!existing || isNewerRegistryEntry(e, existing)) byName.set(e.name, e);
    }
    const entries = [...byName.values()];
    // Search fetches a single page: a pending cursor means the result set is
    // truncated — serve the entries, stamped partial, never ok/fresh.
    const nextCursor = registryNextCursor(j);
    if (nextCursor !== undefined && nextCursor !== null && nextCursor !== "") {
      const problem =
        typeof nextCursor === "string"
          ? `registry search truncated at the ${PAGE_LIMIT}-entry page with more pages pending; result is partial`
          : "registry search page malformed shape: nextCursor is not a string; result is partial";
      return { entries, status: { name: "mcp-registry-search", status: entries.length ? "partial" : "error", count: entries.length, error: problem } };
    }
    return { entries, status: { name: "mcp-registry-search", status: "ok", count: entries.length } };
  } catch (e) {
    return { entries: [], status: { name: "mcp-registry-search", status: "error", count: 0, error: (e as Error).message } };
  }
}

/** Union of the cached index and a live search, cached entries (and their trust) winning. */
export function mergeSearchResults(base: CatalogEntry[], extra: CatalogEntry[]): CatalogEntry[] {
  const names = new Set(base.map((e) => e.name));
  const ids = new Set(base.map((e) => e.id));
  const out = [...base];
  for (const e of extra) {
    if (names.has(e.name) || ids.has(e.id)) continue;
    names.add(e.name);
    ids.add(e.id);
    out.push(e);
  }
  return out;
}

type GithubRef = { name?: string; url?: string; description?: string };

/** GitHub reference-server list, fetched for source-status transparency only; best effort.
 * It confers no trust (see mergeCatalog) — last-segment matching is spoofable. */
async function fetchGithubReference(fetchImpl: typeof fetch): Promise<{ names: Set<string>; status: SourceStatus }> {
  try {
    const r = await fetchImpl("https://raw.githubusercontent.com/modelcontextprotocol/servers/main/README.md", { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error("github HTTP " + r.status);
    const text = await readCappedText(r, MAX_GITHUB_README_BYTES, "github reference");
    const names = new Set<string>();
    // The reference README links servers relatively, e.g. "](src/filesystem)".
    for (const m of text.matchAll(/\]\((?:https:\/\/github\.com\/modelcontextprotocol\/servers\/(?:tree|blob)\/[^\s)]*?\/)?(?:\.\/)?src\/([a-z0-9-]+)\/?\)/gi)) names.add(m[1].toLowerCase());
    return { names, status: { name: "github", status: "ok", count: names.size } };
  } catch (e) {
    return { names: new Set(), status: { name: "github", status: "skipped", count: 0, error: (e as Error).message } };
  }
}

/**
 * Merge seed + registry entries. Trust comes only from the authenticated registry
 * namespace (trustForRegistryName): the GitHub reference-server list must never
 * upgrade an entry, because matching its last name segment (com.evil/filesystem)
 * or pointing the publisher-declared repository field at the official repo is
 * spoofable, and "verified" bypasses the approveCommunity install gate. Official
 * reference servers already arrive as io.github.modelcontextprotocol/* = official.
 */
export function mergeCatalog(seed: CatalogEntry[], registry: CatalogEntry[]): CatalogEntry[] {
  const byName = new Map<string, CatalogEntry>();
  const out: CatalogEntry[] = [];
  for (const s of seed) {
    out.push(s);
    if (s.kind === "mcp") byName.set(s.name, s);
  }
  for (const r of registry) {
    const existing = byName.get(r.name);
    if (existing) {
      // Enrich the seed entry with registry metadata but keep builtin trust.
      const idx = out.indexOf(existing);
      out[idx] = {
        ...existing,
        description: existing.description || r.description,
        repository: existing.repository ?? r.repository,
        version: r.version ?? existing.version,
        packages: existing.packages.map((p) => {
          const match = r.packages.find((q) => q.identifier === p.identifier);
          return match ? { ...p, version: p.version ?? match.version } : p;
        }),
        updatedAt: r.updatedAt ?? existing.updatedAt,
      };
      continue;
    }
    byName.set(r.name, r);
    out.push(r);
  }
  return out;
}

export function computeEtag(entries: CatalogEntry[]): string {
  const stable = entries.map((e) => ({ ...e, updatedAt: e.updatedAt }));
  return 'W/"' + sha256Hex(JSON.stringify(stable)).slice(0, 16) + '"';
}

export function seedOnlySnapshot(reason?: string): CatalogSnapshot {
  const entries = sortCatalogEntries(seedCatalogEntries());
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    etag: computeEtag(entries),
    sources: [
      { name: "seed", status: "ok", count: entries.length },
      { name: "mcp-registry", status: "fallback", count: 0, error: reason },
    ],
    entries,
  };
}

/** Pure aggregation used by the cached wrapper and by tests (injectable fetch). */
export async function aggregateCatalog(fetchImpl: typeof fetch = fetch, opts: { offline?: boolean } = {}): Promise<CatalogSnapshot> {
  const seed = seedCatalogEntries();
  if (opts.offline || process.env.WINKIT_CATALOG_OFFLINE === "1") return seedOnlySnapshot("offline mode");
  const [registry, github] = await Promise.all([fetchRegistry(fetchImpl), fetchGithubReference(fetchImpl)]);
  const entries = sortCatalogEntries(mergeCatalog(seed, registry.entries));
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    etag: computeEtag(entries),
    sources: [{ name: "seed", status: "ok", count: seed.length }, registry.status, github.status],
    entries,
  };
}
