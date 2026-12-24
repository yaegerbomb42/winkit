/**
 * Declarative catalog schemas (docs/notes/02). Serializable JSON only: no closures or RegExp,
 * so snapshots can cross the /api/catalog boundary and be cached in IndexedDB.
 */
import { z } from "zod";

export const TRUST_TIERS = ["builtin", "official", "verified", "community", "blocked"] as const;
export const TrustTierSchema = z.enum(TRUST_TIERS);
export type TrustTier = z.infer<typeof TrustTierSchema>;

export const CATALOG_KINDS = ["mcp", "tool", "connector"] as const;
export const CatalogKindSchema = z.enum(CATALOG_KINDS);
export type CatalogKind = z.infer<typeof CatalogKindSchema>;

export const TRANSPORTS = ["stdio", "streamable-http", "sse", "in-process"] as const;
export const TransportSchema = z.enum(TRANSPORTS);
export type Transport = z.infer<typeof TransportSchema>;

export const PACKAGE_REGISTRIES = ["npm", "pypi", "oci", "nuget", "mcpb"] as const;

/** npm SRI (sha512-...), PyPI sha256 hex, or OCI sha256:... digest. */
export const DigestSchema = z
  .string()
  .regex(/^(sha512-[A-Za-z0-9+/]+={0,2}|sha256:[0-9a-f]{64}|[0-9a-f]{64})$/, "invalid digest");

export const EXACT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
export const isExactVersion = (v: string | undefined | null): v is string => !!v && EXACT_SEMVER.test(v);

export const EnvVarSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  description: z.string().max(500).optional(),
  required: z.boolean().default(false),
  secret: z.boolean().default(false),
});
export type EnvVar = z.infer<typeof EnvVarSchema>;

export const PackageSchema = z.object({
  registry: z.enum(PACKAGE_REGISTRIES),
  identifier: z.string().min(1).max(300),
  version: z.string().max(100).optional(),
  digest: DigestSchema.optional(),
  runtimeHint: z.string().max(40).optional(),
  /** Positional args appended after the package (e.g. "/workspace"). */
  args: z.array(z.string().max(500)).max(32).default([]),
});
export type CatalogPackage = z.infer<typeof PackageSchema>;

export const RemoteSchema = z.object({
  transport: z.enum(["streamable-http", "sse"]),
  url: z.string().url().max(2000),
  headers: z.array(EnvVarSchema).default([]),
});

export const ToolSchemaSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(4000).optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
});

export const CatalogEntrySchema = z.object({
  /** Stable id, e.g. "mcp:filesystem", "tool:bash", "conn:github", "mcp:io.github.foo/bar". */
  id: z.string().min(1).max(300),
  /** Canonical registry name when known (server.name), otherwise the local id. */
  name: z.string().min(1).max(300),
  kind: CatalogKindSchema,
  title: z.string().min(1).max(300),
  description: z.string().max(2000).default(""),
  category: z.string().max(80).default("Other"),
  trust: TrustTierSchema,
  source: z.enum(["seed", "mcp-registry", "github"]),
  transport: TransportSchema,
  packages: z.array(PackageSchema).max(10).default([]),
  remotes: z.array(RemoteSchema).max(10).default([]),
  env: z.array(EnvVarSchema).max(64).default([]),
  repository: z.string().url().max(500).optional(),
  homepage: z.string().url().max(500).optional(),
  version: z.string().max(100).optional(),
  deprecated: z.boolean().default(false),
  /** Connector requirement id (e.g. "conn:github") for seed entries. */
  needs: z.string().max(100).optional(),
  /** Network egress allowlist for the per-server sandbox. Empty = --network=none. */
  allowedHosts: z.array(z.string().max(253)).max(32).default([]),
  /** Known tool schemas + their hash, used for rug-pull detection. */
  tools: z.array(ToolSchemaSchema).max(500).optional(),
  toolSchemaHash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** Normalized search text. */
  search: z.string().max(4000).default(""),
  updatedAt: z.string().max(40).optional(),
});
export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;

export const CatalogSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string(),
  etag: z.string(),
  sources: z.array(
    z.object({
      name: z.string(),
      // "partial": some entries fetched but the sync did not complete — served
      // honestly labeled, never as a fresh/complete snapshot.
      status: z.enum(["ok", "partial", "fallback", "error", "skipped"]),
      count: z.number().int().nonnegative(),
      error: z.string().optional(),
    }),
  ),
  entries: z.array(CatalogEntrySchema),
});
export type CatalogSnapshot = z.infer<typeof CatalogSnapshotSchema>;

export const InstallRequestSchema = z.object({
  id: z.string().min(1).max(300),
  workspaceId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,47}$/).default("default"),
  /** Exact version override; must match the catalog version when both exist. */
  version: z.string().max(100).optional(),
  /** Explicit user approval for community entries. */
  approveCommunity: z.boolean().default(false),
  /** Secrets keyed by env var name; resolved on the host, never echoed back. */
  secrets: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(4000)).default({}),
  daemonUrl: z.string().url().max(500).optional(),
});
export type InstallRequest = z.infer<typeof InstallRequestSchema>;

export function normalizeSearch(...parts: (string | undefined)[]): string {
  return parts
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}@/._-]+/gu, " ")
    .trim()
    .slice(0, 4000);
}

/** All whitespace-separated query tokens must appear in the entry's search text. */
export function matchesQuery(entry: Pick<CatalogEntry, "search" | "title" | "name">, query: string): boolean {
  const tokens = normalizeSearch(query).split(" ").filter(Boolean);
  if (!tokens.length) return true;
  const hay = entry.search || normalizeSearch(entry.title, entry.name);
  return tokens.every((t) => hay.includes(t));
}

/* ───────────── catalog ordering ───────────── */

/** Trust order shown in the browser: built-in first, blocked last. */
export const TRUST_RANK: Record<TrustTier, number> = { builtin: 0, official: 1, verified: 2, community: 3, blocked: 4 };

type RankableEntry = Pick<CatalogEntry, "trust" | "repository" | "packages" | "remotes" | "homepage">;

/**
 * Popularity/reference signal used as the tie-break inside a trust tier. The official
 * reference servers and other GitHub-backed entries rank above unknown listings, and
 * installable entries above metadata-only ones.
 */
export function popularityScore(entry: RankableEntry): number {
  let score = 0;
  const repo = entry.repository ?? "";
  if (/^https:\/\/github\.com\/modelcontextprotocol\/servers(?:[/?#]|$)/i.test(repo)) score += 6;
  else if (/^https:\/\/github\.com\//i.test(repo)) score += 3;
  if (entry.trust === "official") score += 3;
  if (entry.packages.length) score += 2;
  if (entry.remotes.length) score += 1;
  if (entry.homepage) score += 1;
  return score;
}

/** Built-in → Official → Verified → Community → Blocked, then popularity, then A–Z. */
export function compareCatalogEntries(a: CatalogEntry, b: CatalogEntry): number {
  const trust = TRUST_RANK[a.trust] - TRUST_RANK[b.trust];
  if (trust) return trust;
  const popularity = popularityScore(b) - popularityScore(a);
  if (popularity) return popularity;
  return a.title.localeCompare(b.title) || a.name.localeCompare(b.name);
}

export function sortCatalogEntries(entries: CatalogEntry[]): CatalogEntry[] {
  return [...entries].sort(compareCatalogEntries);
}

/* ───────────── in-VM install layout ───────────── */

/**
 * Catalog MCP servers install inside the workspace VM under
 * /workspace/.winkit/mcp/<slug> (the workspace bind mount), so the lock config
 * Claude Code consumes can invoke node / the venv interpreter directly — the
 * VM has no Docker CLI or socket. The slug is deterministic per entry id.
 */
export const MCP_INSTALL_ROOT = "/workspace/.winkit/mcp";

export function mcpInstallSlug(id: string): string {
  const base = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "mcp";
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return base + "-" + h.toString(16).padStart(8, "0");
}

export function mcpInstallDir(id: string): string {
  return MCP_INSTALL_ROOT + "/" + mcpInstallSlug(id);
}

/** PyPI console-script name guess; the daemon confirms it from dist-info after install. */
export function pypiScriptName(identifier: string): string {
  return identifier.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/* ───────────── runtime materialization ───────────── */

export type MaterializeSettings = { connectors?: Record<string, string>; browserUseKey?: string };

/**
 * Resolves a catalog entry into an MCP server config. Templates {{workspace}} and {{secret:KEY}}
 * are resolved here; missing required secrets are reported instead of silently left empty.
 */
export function materializeMcpServerConfig(
  entry: CatalogEntry,
  settings: MaterializeSettings,
  resolved?: { version: string },
): { config: Record<string, unknown>; missingSecrets: string[] } {
  const missingSecrets: string[] = [];
  const lookup = (name: string) => settings.connectors?.[name] ?? "";
  if (entry.transport !== "stdio") {
    const remote = entry.remotes[0];
    const headers: Record<string, string> = {};
    for (const h of [...(remote?.headers ?? []), ...entry.env]) {
      const v = lookup(h.name);
      if (!v && h.required && !missingSecrets.includes(h.name)) missingSecrets.push(h.name);
      if (v) headers[h.name === "GH_TOKEN" ? "Authorization" : h.name] = h.name === "GH_TOKEN" ? "Bearer " + v : v;
    }
    return { config: { type: remote?.transport === "sse" ? "sse" : "http", url: remote?.url ?? "", headers }, missingSecrets };
  }
  const pkg = entry.packages[0];
  void resolved;
  const env: Record<string, string> = {};
  for (const e of entry.env) {
    const v = lookup(e.name);
    if (!v && e.required) missingSecrets.push(e.name);
    if (v) env[e.name] = v;
  }
  const args = (pkg?.args ?? []).map((a) => (a === "{{workspace}}" ? "/workspace" : a.replace(/\{\{secret:([A-Z0-9_]+)\}\}/g, (_, k: string) => lookup(k))));
  // In-VM executable shape. The daemon finalizes the exact bin/script path
  // after install (package.json bin / dist-info entry points); it never
  // rewrites these to a host-side docker invocation.
  const dir = mcpInstallDir(entry.id);
  if (pkg?.registry === "pypi") {
    return { config: { command: dir + "/.venv/bin/" + pypiScriptName(pkg.identifier), args, env }, missingSecrets };
  }
  const binPath = pkg ? dir + "/node_modules/" + pkg.identifier : dir;
  return { config: { command: "node", args: [binPath, ...args], env }, missingSecrets };
}
