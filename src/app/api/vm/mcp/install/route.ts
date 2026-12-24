import { getAggregatedCatalog } from "@/lib/catalog-cache";
import { seedOnlySnapshot } from "@/lib/catalog-aggregator";
import { InstallRequestSchema, isExactVersion, materializeMcpServerConfig } from "@/lib/catalog-schema";
import { buildInVmInstall, checkRemoteUrl, entryInstallable, redactConfigSecrets, resolvePackageDigest, unsupportedInstallRegistry, validateStdioCommand } from "@/lib/catalog-security";
import { crossSiteBlocked, jsonResponse, readJson, resolveOwner, workspaceNamespaceBlocked } from "@/lib/server/http";
import { getVault } from "@/lib/server/vault";
import { readBodyCapped } from "@/lib/providers/probe";


/**
 * 3-state install pipeline: Ready Check (missing secrets) -> Trust Gate (community needs approval)
 * -> pinned in-VM install plan. When a daemon URL + token are supplied the plan is handed to
 * the daemon, which installs the package inside the workspace VM under
 * /workspace/.winkit/mcp/<slug> (npm --ignore-scripts, or a PyPI venv from a hash-verified
 * wheel), health-probes it over stdio, and writes winkit-mcp.lock.json with a config Claude
 * Code can actually execute in the VM (node / venv script — never docker).
 *
 * Secret values never appear in the plan or response: they are stored in the host vault and only
 * `${NAME}` references travel (the daemon resolves them into a 0400 env file at run time).
 */
export async function POST(req: Request) {
  const owner = await resolveOwner(req);
  if ("response" in owner) return owner.response;
  if (crossSiteBlocked(req)) return jsonResponse(403, { error: "cross-site request blocked" });
  const raw = await readJson(req, 64 * 1024).catch(() => null);
  const parsed = InstallRequestSchema.safeParse(raw ?? {});
  if (!parsed.success) return jsonResponse(400, { error: "invalid install request", issues: parsed.error.issues.map((i) => i.path.join(".") + ": " + i.message) });
  const body = parsed.data;
  // Tenant boundary: body.workspaceId becomes the vault owner and the daemon
  // workspace. A signed-in non-admin may only address their own namespace,
  // else they could overwrite another tenant's vaulted MCP secrets.
  const blocked = workspaceNamespaceBlocked(owner.user, body.workspaceId);
  if (blocked) return blocked;

  const snapshot = await getAggregatedCatalog().catch(() => seedOnlySnapshot("aggregation failed"));
  const entry = snapshot.entries.find((e) => e.id === body.id || e.name === body.id);
  if (!entry) return jsonResponse(404, { error: "catalog entry not found" });
  const installable = entryInstallable(entry);
  if (!installable.ok) return jsonResponse(422, { error: installable.reason });

  if (entry.trust === "community" && !body.approveCommunity) {
    return jsonResponse(409, { state: "approval-required", error: "community entries require explicit approval", entry: { id: entry.id, trust: entry.trust, title: entry.title } });
  }

  const materialized = materializeMcpServerConfig(entry, { connectors: body.secrets });
  if (materialized.missingSecrets.length) {
    return jsonResponse(409, { state: "missing-secrets", missingSecrets: materialized.missingSecrets });
  }

  if (body.version && !isExactVersion(body.version)) return jsonResponse(422, { error: "version must be exact semver" });

  const secretNames = (entry.transport === "stdio" ? entry.env : [...(entry.remotes[0]?.headers ?? []), ...entry.env]).map((e) => e.name);
  const providedSecrets = Object.fromEntries(secretNames.filter((n) => body.secrets[n]).map((n) => [n, body.secrets[n]]));
  const vaultOwner = body.workspaceId;
  const secretRefs = Object.fromEntries(Object.keys(providedSecrets).map((n) => [n, "mcp:" + entry.id + ":" + n]));

  let plan: Record<string, unknown>;
  if (entry.transport === "stdio") {
    const pkg = entry.packages.find((p) => p.registry === "npm") ?? entry.packages.find((p) => p.registry === "pypi") ?? entry.packages.find((p) => p.registry === "oci");
    if (!pkg) return jsonResponse(422, { error: "no supported package" });
    let resolved;
    try {
      resolved = await resolvePackageDigest({ ...pkg, version: body.version ?? pkg.version });
    } catch (e) {
      return jsonResponse(502, { error: "could not pin package: " + (e as Error).message });
    }
    const unsupported = unsupportedInstallRegistry(resolved.registry);
    if (unsupported) return jsonResponse(422, { error: unsupported });
    const spec = buildInVmInstall(entry.id, resolved, providedSecrets);
    const problem = validateStdioCommand(spec.config.command, spec.config.args);
    if (problem) return jsonResponse(422, { error: problem });
    const config = materializeMcpServerConfig(entry, { connectors: body.secrets }, { version: resolved.version }).config;
    const redacted = redactConfigSecrets(config, providedSecrets);
    plan = {
      id: entry.id,
      name: entry.name,
      trust: entry.trust,
      transport: "stdio",
      package: { registry: resolved.registry, identifier: resolved.identifier, version: resolved.version, digest: resolved.digest, filename: resolved.filename },
      runtime: { slug: spec.slug, installDir: spec.installDir },
      install: spec.install,
      config: spec.config,
      materialized: redacted,
      secretRefs,
      vaultOwner,
    };
  } else {
    const remote = entry.remotes[0];
    const check = checkRemoteUrl(remote.url);
    if (!check.ok) return jsonResponse(422, { error: check.reason });
    // Secret header values stay on the host; the plan only names the headers it needs.
    const cfg = materialized.config as { headers?: Record<string, string> };
    const redacted = redactConfigSecrets(cfg, providedSecrets);
    plan = {
      id: entry.id,
      name: entry.name,
      trust: entry.trust,
      transport: remote.transport,
      config: { ...redacted, headers: redacted.headers ?? {}, secretHeaders: Object.keys(cfg.headers ?? {}) },
      remote: { url: remote.url },
      secretRefs,
      vaultOwner,
    };
  }

  if (Object.keys(providedSecrets).length) {
    const vault = getVault();
    for (const [name, ref] of Object.entries(secretRefs)) vault.set(vaultOwner, ref, providedSecrets[name]);
  }

  const daemon = daemonTarget(req, body.daemonUrl);
  if (daemon.error) return jsonResponse(400, { error: daemon.error });
  if (daemon.origin && daemon.token) {
    const r = await daemonCall(daemon, "/mcp/install", body.workspaceId, { workspaceId: body.workspaceId, plan });
    if (!r.ok) return jsonResponse(r.status, { state: r.state, error: r.error, plan });
    return jsonResponse(200, { state: "installed", plan, daemon: r.body });
  }
  return jsonResponse(200, { state: "planned", plan });
}

/** Installed lock entries (with health) for the catalog UI, via the daemon. */
export async function GET(req: Request) {
  const owner = await resolveOwner(req);
  if ("response" in owner) return owner.response;
  const url = new URL(req.url);
  const workspaceId = url.searchParams.get("workspaceId") || "default";
  const blocked = workspaceNamespaceBlocked(owner.user, workspaceId);
  if (blocked) return blocked;
  const daemon = daemonTarget(req, url.searchParams.get("daemonUrl") || undefined);
  if (daemon.error) return jsonResponse(400, { error: daemon.error });
  if (!daemon.origin || !daemon.token) return jsonResponse(200, { servers: {} });
  const r = await daemonCall(daemon, "/mcp/lock", workspaceId, null, "GET");
  if (!r.ok) return jsonResponse(r.status, { state: r.state, error: r.error, servers: {} });
  return jsonResponse(200, r.body);
}

/** Uninstall: removes the lock entry and the installed directory in the workspace. */
export async function DELETE(req: Request) {
  const owner = await resolveOwner(req);
  if ("response" in owner) return owner.response;
  if (crossSiteBlocked(req)) return jsonResponse(403, { error: "cross-site request blocked" });
  const url = new URL(req.url);
  const id = url.searchParams.get("id") || "";
  const workspaceId = url.searchParams.get("workspaceId") || "default";
  if (!id || id.length > 300) return jsonResponse(400, { error: "id is required" });
  const blocked = workspaceNamespaceBlocked(owner.user, workspaceId);
  if (blocked) return blocked;
  const daemon = daemonTarget(req, url.searchParams.get("daemonUrl") || undefined);
  if (daemon.error) return jsonResponse(400, { error: daemon.error });
  if (!daemon.origin || !daemon.token) return jsonResponse(409, { state: "daemon-required", error: "daemon connection required to uninstall" });
  const r = await daemonCall(daemon, "/mcp/uninstall", workspaceId, { workspaceId, id });
  if (!r.ok) return jsonResponse(r.status, { state: r.state, error: r.error });
  return jsonResponse(200, { state: "uninstalled", daemon: r.body });
}

function daemonTarget(req: Request, daemonUrl: string | undefined): { origin?: string; token?: string; error?: string } {
  const token = req.headers.get("x-winkit-daemon-token") || undefined;
  if (!daemonUrl) return { token };
  let daemon: URL;
  try {
    daemon = new URL(daemonUrl);
  } catch {
    return { error: "invalid daemonUrl" };
  }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(daemon.hostname)) return { error: "daemonUrl must be loopback" };
  return { origin: daemon.origin, token };
}

async function daemonCall(
  daemon: { origin?: string; token?: string },
  path: string,
  workspaceId: string,
  body: unknown,
  method = "POST",
): Promise<{ ok: boolean; status: number; state?: string; error?: string; body?: Record<string, unknown> }> {
  try {
    const r = await fetch(daemon.origin + path, {
      method,
      headers: { "content-type": "application/json", authorization: "Bearer " + daemon.token, "x-winkit-workspace": workspaceId },
      body: body === null ? undefined : JSON.stringify(body),
      // Install may boot the VM, download the package and health-probe it.
      signal: AbortSignal.timeout(600_000),
    });
    // Capped streaming read (1 MiB estimate: install result/error) — the
    // 600s install window must not double as an unbounded-buffer window.
    const text = await readBodyCapped(r, 1024 * 1024).then((t) => t, () => null);
    if (text === null) return { ok: false, status: 502, state: "daemon-error", error: "daemon response too large" };
    let j: Record<string, unknown> = {};
    if (text) {
      try { j = JSON.parse(text) as Record<string, unknown>; }
      catch (err) { void err; /* invalid JSON: same verdict as the old parse-failure path */ }
    }
    if (!r.ok) return { ok: false, status: r.status === 401 ? 502 : r.status, state: "daemon-error", error: String(j.error ?? "daemon request failed") };
    return { ok: true, status: 200, body: j };
  } catch {
    return { ok: false, status: 502, state: "daemon-unreachable", error: "daemon unreachable" };
  }
}
