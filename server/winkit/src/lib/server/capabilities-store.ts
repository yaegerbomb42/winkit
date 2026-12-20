import fs from "node:fs";
import path from "node:path";
import {
  CAPABILITY_CATALOG,
  applyCapabilityInstall,
  applyCapabilityUninstall,
  capabilityProvenance,
  emptyCapabilityContext,
  planAutoInstall,
  publishCapability,
  type CapabilityContext,
  type CapabilityListing,
} from "../../../shared/capability-store.mjs";
import { workspaceMountDir } from "@/lib/catalog-security";
import { deleteCustomSkill, safeWorkspaceId, saveCustomSkill } from "@/lib/server/skills-store";
import { getVault } from "@/lib/server/vault";
import { DELETE as uninstallMcpRoute, POST as installMcpRoute } from "@/app/api/vm/mcp/install/route";

/**
 * Capability Store executor (agent-managed; see shared/capability-store.mjs).
 *
 * State per workspace: <workspace>/.winkit/capabilities.json
 *   { context: CapabilityContext, published: CapabilityListing[] }
 * Markdown capabilities install as real workspace skills
 * (.winkit/skills/<slug>/SKILL.md, discovered by the daemon library MCP).
 * MCP capabilities delegate to the existing pinned in-VM install pipeline
 * (digest resolution, vault secret refs, daemon health probe) — an MCP
 * capability is only recorded installed when that pipeline says "installed";
 * a daemon-less "planned" result is reported as such, never recorded.
 * Credentials are checked in the host vault by name only; values move only
 * vault -> install pipeline, never into responses or the journal.
 */

type StoreFile = { context: CapabilityContext; published: CapabilityListing[] };

export function capabilitiesFile(workspaceId: string, home?: string): string {
  return path.join(workspaceMountDir(safeWorkspaceId(workspaceId), home), ".winkit", "capabilities.json");
}

export function loadCapabilityStore(workspaceId: string, home?: string): StoreFile {
  try {
    const raw = JSON.parse(fs.readFileSync(capabilitiesFile(workspaceId, home), "utf8")) as Partial<StoreFile>;
    return {
      context: raw.context && typeof raw.context === "object" ? raw.context : emptyCapabilityContext(safeWorkspaceId(workspaceId)),
      published: Array.isArray(raw.published) ? raw.published : [],
    };
  } catch {
    return { context: emptyCapabilityContext(safeWorkspaceId(workspaceId)), published: [] };
  }
}

function saveCapabilityStore(workspaceId: string, store: StoreFile, home?: string): void {
  const file = capabilitiesFile(workspaceId, home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + ".tmp-" + process.pid;
  try {
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o644 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (cleanup) {
      if ((cleanup as NodeJS.ErrnoException)?.code !== "ENOENT") {
        console.error("winkit: could not remove temp file " + tmp + ":", cleanup);
      }
    }
    throw e;
  }
}

export const capabilityCatalogFor = (store: StoreFile): CapabilityListing[] => [
  ...CAPABILITY_CATALOG,
  ...store.published,
];

/** Credential NAMES present in the vault for this workspace/owner (never values). */
export function vaultCredentialNames(workspaceId: string, owner?: string): string[] {
  const vault = getVault();
  const names = new Set<string>();
  const owners = [safeWorkspaceId(workspaceId), "connectors:" + safeWorkspaceId(workspaceId), ...(owner ? [owner] : [])];
  for (const o of owners) {
    let list: string[] = [];
    try {
      list = vault.list(o);
    } catch {
      continue; // unreadable vault = no credentials, prompts will say what's needed
    }
    for (const entry of list) {
      names.add(entry);
      const tail = entry.split(":").pop();
      if (tail) names.add(tail);
    }
  }
  return [...names];
}

function vaultSecret(workspaceId: string, catalogId: string, name: string, owner?: string): string | null {
  const vault = getVault();
  const ws = safeWorkspaceId(workspaceId);
  return (
    vault.get(ws, "mcp:" + catalogId + ":" + name) ??
    vault.get("connectors:" + ws, "item:conn:github:" + name) ??
    (owner ? vault.get(owner, name) : null) ??
    vault.get(ws, name)
  );
}

export type AutoInstallOutcome = {
  id: string;
  action: string;
  reason: string;
  outcome?: string;
  error?: string;
};

export type ExecutorOpts = {
  owner?: string;
  home?: string;
  daemonUrl?: string;
  daemonToken?: string;
  /** Forwarded to the MCP install route so its owner check sees the caller. */
  headers?: Record<string, string>;
};

/**
 * Plan + execute auto-install for a task. Returns decisions with outcomes,
 * credential prompts (the only user-facing ask), and provenance after.
 */
export async function executeAutoInstall(
  workspaceId: string,
  task: string,
  opts: ExecutorOpts = {},
): Promise<{ decisions: AutoInstallOutcome[]; prompts: unknown[]; installed: unknown[]; journal: unknown[] }> {
  const ws = safeWorkspaceId(workspaceId);
  const store = loadCapabilityStore(ws, opts.home);
  const catalog = capabilityCatalogFor(store);
  const byId = new Map(catalog.map((l) => [l.id, l]));
  const plan = planAutoInstall(task, {
    catalog,
    installed: store.context.capabilities,
    vaultNames: vaultCredentialNames(ws, opts.owner),
  });

  const decisions: AutoInstallOutcome[] = [];
  let context = store.context;
  for (const d of plan.decisions) {
    if (d.action !== "install") {
      decisions.push({ id: d.id, action: d.action, reason: d.reason });
      continue;
    }
    const listing = byId.get(d.id)!;
    try {
      if (listing.install.type === "markdown") {
        const saved = saveCustomSkill(
          ws,
          {
            name: listing.name,
            description: listing.description,
            tags: [listing.kind, "capability"],
            body: listing.install.body,
            triggers: { keywords: listing.triggers ?? [] },
          },
          { home: opts.home },
        );
        if (!saved.ok) throw new Error(saved.errors.join("; "));
        context = applyCapabilityInstall(context, listing, { reason: d.reason });
        (context.capabilities[listing.id] as unknown as Record<string, unknown>).slug = saved.skill.slug;
        decisions.push({ id: d.id, action: d.action, reason: d.reason, outcome: "installed" });
      } else if (listing.install.type === "bundle") {
        context = applyCapabilityInstall(context, listing, { reason: d.reason });
        decisions.push({ id: d.id, action: d.action, reason: d.reason, outcome: "installed" });
      } else if (listing.install.type === "mcp-catalog") {
        const catalogId = listing.install.catalogId;
        const secrets: Record<string, string> = {};
        for (const c of listing.credentials ?? []) {
          const v = vaultSecret(ws, catalogId, c.name, opts.owner);
          if (v) secrets[c.name] = v;
        }
        const res = await installMcpRoute(
          new Request("http://localhost/api/vm/mcp/install", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(opts.headers ?? {}),
              ...(opts.daemonToken ? { "x-winkit-daemon-token": opts.daemonToken } : {}),
            },
            body: JSON.stringify({ id: catalogId, workspaceId: ws, secrets, daemonUrl: opts.daemonUrl }),
          }),
        );
        const body = (await res.json().catch(() => ({}))) as { state?: string; error?: string };
        if (res.ok && body.state === "installed") {
          context = applyCapabilityInstall(context, listing, { reason: d.reason });
          decisions.push({ id: d.id, action: d.action, reason: d.reason, outcome: "installed" });
        } else if (res.ok && body.state === "planned") {
          decisions.push({
            id: d.id, action: d.action, reason: d.reason,
            outcome: "planned-daemon-required",
            error: "install plan built and pinned, but no daemon is connected to execute it; not recorded as installed",
          });
        } else {
          decisions.push({ id: d.id, action: d.action, reason: d.reason, outcome: "failed", error: body.error || "MCP install failed (" + res.status + ")" });
        }
      }
    } catch (e) {
      decisions.push({ id: d.id, action: d.action, reason: d.reason, outcome: "failed", error: (e as Error).message });
    }
  }

  if (context !== store.context) saveCapabilityStore(ws, { ...store, context }, opts.home);
  return {
    decisions,
    prompts: plan.prompts,
    installed: capabilityProvenance(context),
    journal: context.journal.slice(-20),
  };
}

export async function executeCapabilityUninstall(
  workspaceId: string,
  id: string,
  opts: ExecutorOpts = {},
): Promise<{ ok: boolean; error?: string; installed?: unknown[] }> {
  const ws = safeWorkspaceId(workspaceId);
  const store = loadCapabilityStore(ws, opts.home);
  const record = store.context.capabilities[id] as (typeof store.context.capabilities)[string] & { slug?: string };
  if (!record) return { ok: false, error: "capability not installed: " + id };
  if (record.installType === "mcp-catalog") {
    if (!opts.daemonUrl || !opts.daemonToken) {
      return { ok: false, error: "daemon connection required to uninstall an MCP capability; record kept" };
    }
    const q = new URLSearchParams({ id: record.catalogId || "", workspaceId: ws, daemonUrl: opts.daemonUrl });
    const res = await uninstallMcpRoute(
      new Request("http://localhost/api/vm/mcp/install?" + q.toString(), {
        method: "DELETE",
        headers: { ...(opts.headers ?? {}), "x-winkit-daemon-token": opts.daemonToken },
      }),
    );
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: body.error || "MCP uninstall failed (" + res.status + ")" };
    }
  } else if (record.installType === "markdown" && record.slug) {
    deleteCustomSkill(ws, record.slug, opts.home);
  }
  const context = applyCapabilityUninstall(store.context, id);
  saveCapabilityStore(ws, { ...store, context }, opts.home);
  return { ok: true, installed: capabilityProvenance(context) };
}

export function publishToStore(
  workspaceId: string,
  input: unknown,
  opts: { home?: string } = {},
): { ok: boolean; error?: string; findings?: unknown; listing?: CapabilityListing } {
  const ws = safeWorkspaceId(workspaceId);
  const store = loadCapabilityStore(ws, opts.home);
  const result = publishCapability(input, capabilityCatalogFor(store));
  if (!result.ok) return result;
  saveCapabilityStore(ws, { ...store, published: [...store.published, result.listing] }, opts.home);
  return { ok: true, listing: result.listing };
}

/** Catalog summary for provenance/agent use: honest install state, no bodies. */
export function capabilityCatalogSummary(store: StoreFile) {
  return capabilityCatalogFor(store).map((l) => ({
    id: l.id, kind: l.kind, name: l.name, description: l.description,
    publisher: l.publisher, version: l.version, license: l.license,
    riskTier: l.riskTier, authScope: l.authScope, triggers: l.triggers ?? [],
    needs: l.needs ?? [],
    credentials: (l.credentials ?? []).map((c) => ({ name: c.name, label: c.label, why: c.why, profile: !!c.profile })),
    installable: l.install.type !== "none",
    installType: l.install.type,
    ...(l.install.type === "none" ? { notInstallableReason: l.install.reason } : {}),
    installed: !!store.context.capabilities[l.id],
  }));
}
