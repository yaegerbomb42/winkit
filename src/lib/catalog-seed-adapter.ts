/**
 * Offline/seed adapter (docs/notes/02): turns the static groups in catalog.ts into normalized,
 * serializable CatalogEntry records. Always available, even with no network.
 */
import { CONNECTOR_GROUPS, MCP_CATALOG, TOOL_GROUPS } from "./catalog";
import { CatalogEntrySchema, normalizeSearch, type CatalogEntry } from "./catalog-schema";
import { listSkillPacks } from "./skillPacks/registry";

type SeedMcp = {
  id: string;
  title: string;
  description: string;
  registryName: string;
  pkg?: { identifier: string; args?: string[] };
  remote?: string;
  env?: { name: string; required: boolean; secret: boolean; description?: string }[];
  needs?: string;
  allowedHosts?: string[];
  category: string;
};

const SEED_MCP: SeedMcp[] = [
  { id: "filesystem", title: "Filesystem", description: "Read, write, search and manage files under /workspace.", registryName: "io.github.modelcontextprotocol/server-filesystem", pkg: { identifier: "@modelcontextprotocol/server-filesystem", args: ["{{workspace}}"] }, category: "Files" },
  { id: "memory", title: "Memory", description: "Knowledge-graph based persistent memory.", registryName: "io.github.modelcontextprotocol/server-memory", pkg: { identifier: "@modelcontextprotocol/server-memory" }, category: "Memory" },
  { id: "sequential-thinking", title: "Sequential Thinking", description: "Structured step-by-step reasoning tool.", registryName: "io.github.modelcontextprotocol/server-sequential-thinking", pkg: { identifier: "@modelcontextprotocol/server-sequential-thinking" }, category: "Reasoning" },
  { id: "context7", title: "Context7", description: "Up-to-date library documentation for coding agents.", registryName: "io.github.upstash/context7", pkg: { identifier: "@upstash/context7-mcp" }, allowedHosts: ["mcp.context7.com"], category: "Docs" },
  {
    id: "github",
    title: "GitHub",
    description: "GitHub repositories, issues and pull requests through the official remote server.",
    registryName: "io.github.github/github-mcp-server",
    remote: "https://api.githubcopilot.com/mcp/",
    env: [{ name: "GH_TOKEN", required: true, secret: true, description: "GitHub personal access token" }],
    needs: "conn:github",
    allowedHosts: ["api.githubcopilot.com"],
    category: "Developer",
  },
];

export function seedCatalogEntries(): CatalogEntry[] {
  const out: CatalogEntry[] = [];
  const known = new Set(MCP_CATALOG.map((m) => m.id));
  for (const m of SEED_MCP) {
    if (!known.has(m.id)) continue;
    out.push(
      CatalogEntrySchema.parse({
        id: "mcp:" + m.id,
        name: m.registryName,
        kind: "mcp",
        title: m.title,
        description: m.description,
        category: m.category,
        trust: "builtin",
        source: "seed",
        transport: m.remote ? "streamable-http" : "stdio",
        packages: m.pkg ? [{ registry: "npm", identifier: m.pkg.identifier, runtimeHint: "npx", args: m.pkg.args ?? [] }] : [],
        remotes: m.remote ? [{ transport: "streamable-http", url: m.remote, headers: [] }] : [],
        env: m.env ?? [],
        needs: m.needs,
        allowedHosts: m.allowedHosts ?? [],
        search: normalizeSearch(m.id, m.title, m.description, m.category, m.pkg?.identifier, m.registryName),
      }),
    );
  }
  for (const g of TOOL_GROUPS) {
    for (const t of g.items) {
      out.push(
        CatalogEntrySchema.parse({
          id: t.id,
          name: t.id,
          kind: "tool",
          title: t.label,
          description: "Built-in agent tool.",
          category: g.label,
          trust: "builtin",
          source: "seed",
          transport: "in-process",
          needs: t.needs === "browserUse" ? "conn:browser-use" : undefined,
          search: normalizeSearch(t.id, t.label, g.label),
        }),
      );
    }
  }
  for (const g of CONNECTOR_GROUPS) {
    for (const c of g.items) {
      out.push(
        CatalogEntrySchema.parse({
          id: c.id,
          name: c.id,
          kind: "connector",
          title: c.label,
          description: c.env ? "Connector authenticated with " + c.env + "." : "Built-in connector.",
          category: g.label,
          trust: "builtin",
          source: "seed",
          transport: "in-process",
          env: c.env ? [{ name: c.env, required: true, secret: true }] : [],
          search: normalizeSearch(c.id, c.label, g.label, c.env),
        }),
      );
    }
  }
  for (const pack of listSkillPacks()) {
    out.push(
      CatalogEntrySchema.parse({
        id: "skillpack:" + pack.id,
        name: pack.id,
        kind: "tool",
        title: pack.name,
        description: pack.description,
        category: "Skill Packs",
        trust: "builtin",
        source: "seed",
        transport: "in-process",
        search: normalizeSearch(pack.id, pack.name, pack.description, pack.category, ...pack.tags),
      }),
    );
  }
  return out;
}

export function seedSnapshotEntries(): CatalogEntry[] {
  return seedCatalogEntries();
}
