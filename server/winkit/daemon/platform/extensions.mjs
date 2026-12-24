// Extensions registry: connectors + MCP servers + skills in one catalog with
// install/enable/disable, permission scopes, versions and honest health.
//
// Sources of truth stay where they were:
// - connectors/scopes/connect flows: shared/connector-registry.mjs
// - capabilities (MCP catalog entries, markdown skills, bundles, reference
//   entries): shared/capability-store.mjs (validation, signing, risk gate,
//   auto-install planning)
// This module only normalizes both into one entry shape, persists per-user
// install/enable state (platform/extensions/<user>.json), and enforces the
// gates on every transition:
// - approval: entries carrying approval-required scopes (connector write/send
//   scopes; capability authScope user/company) refuse install/enable until
//   the caller explicitly approves those scopes (428, like confirm_required).
// - credentials: capabilities naming vault credentials, and token/oauth
//   connectors, refuse install until the credential is present. Presence is
//   derived from connectors connected through the platform connect route
//   (names only — this module never reads, stores or returns secret values).
// - grants: the scope grant validated at connect time is persisted on the
//   connector record and enforced at approval enqueue + dispatch
//   (connectorActionGate); disable/uninstall revoke dispatch. A grant
//   narrowed by reconnect blocks already-approved actions at dispatch.
// - blocked: invalid/unsigned/elevated capability manifests never install.
// - reference-only: entries Winkit cannot install say why (409).
// - MCP: without an injected installer the outcome is "planned", never
//   recorded as installed; the pinned catalog installer in the full UI is
//   what actually installs MCP servers.
// Health is derived from state + manifest facts and says "not probed live"
// when nothing probed it. Live connector probing stays with the daemon's
// existing /connectors/test verify endpoint.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync, readJsonStoreSync, storeCorruptError } from "../core/atomic-files.mjs";
import {
  CONNECTOR_REGISTRY,
  authorizeConnectorAction,
  validateGrantedScopes,
} from "../../shared/connector-registry.mjs";
import {
  CAPABILITY_CATALOG,
  capabilityGate,
  capabilityHash,
  isInstallable,
  planAutoInstall,
  validateCapability,
} from "../../shared/capability-store.mjs";

export const EXTENSION_STORE_VERSION = 1;
export const EXTENSION_JOURNAL_MAX = 200;
const USER_MAX = 200;

const userKey = (userId) => crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 32);

function codedError(code, message, extra = {}) {
  return Object.assign(new Error(message || code), { code }, extra);
}

/* ── normalized catalog ────────────────────────────────────────────────── */

function connectorCredentials(c) {
  return (c.connect.envVars || []).map((name) => ({
    name,
    label: name,
    why: "Connect " + c.name + " once; the credential stays in the host vault and is never shown here.",
  }));
}

function connectorEntry(c) {
  return {
    id: c.id,
    kind: "connector",
    name: c.name,
    description: c.description,
    publisher: "Winkit",
    version: c.version || "1.0.0",
    scopes: c.scopes.map((s) => ({ id: s.id, label: s.label, approval: s.approval || "none" })),
    credentials: connectorCredentials(c),
    installable: true,
    installType: "connector",
    connectKind: c.connect.kind,
    connectRequired: [...(c.connect.required || [])],
    triggers: [],
    needs: [],
    listing: null,
  };
}

/** Permission scopes derived from a capability manifest's declared facts. */
export function capabilityScopes(listing) {
  const scopes = [];
  const auth = listing.authScope || "none";
  scopes.push({
    id: "auth:" + auth,
    label: auth === "none" ? "No account access" : "Acts as " + auth + " account",
    approval: auth === "user" || auth === "company" ? "required" : "none",
  });
  scopes.push({
    id: "risk:" + (listing.riskTier || "read"),
    label: "Risk tier: " + (listing.riskTier || "read"),
    approval: "none",
  });
  const sandbox = listing.sandbox || {};
  const egress = sandbox.network?.egress || "none";
  const hosts = sandbox.network?.hosts || [];
  scopes.push({
    id: "network:" + egress,
    label: hosts.length ? "Network: " + egress + " (" + hosts.join(", ") + ")" : "Network: " + egress,
    approval: egress === "open" ? "required" : "none",
  });
  if ((sandbox.fs?.read || []).length) {
    scopes.push({ id: "fs:read", label: "Filesystem read: " + sandbox.fs.read.join(", "), approval: "none" });
  }
  if ((sandbox.fs?.write || []).length) {
    scopes.push({ id: "fs:write", label: "Filesystem write: " + sandbox.fs.write.join(", "), approval: "none" });
  }
  return scopes;
}

function capabilityEntry(l) {
  const problem = validateCapability(l);
  const gate = (() => { try { return capabilityGate(l); } catch { return null; } })();
  let blockedReason = null;
  if (problem) blockedReason = problem;
  else if (isInstallable(l) && (!gate?.signed || gate.approval.level === "elevated")) {
    blockedReason = "internal risk gate: " + (gate.approval.reasons.join(", ") || "unsigned manifest");
  }
  return {
    id: l.id,
    kind: l.kind,
    name: l.name,
    description: l.description,
    publisher: l.publisher,
    version: l.version,
    scopes: capabilityScopes(l),
    credentials: (l.credentials || []).map((c) => ({ name: c.name, label: c.label, why: c.why })),
    installable: isInstallable(l),
    installType: l.install?.type || "none",
    notInstallableReason: l.install?.type === "none" ? l.install.reason : undefined,
    catalogId: l.install?.catalogId,
    riskTier: l.riskTier,
    authScope: l.authScope,
    triggers: l.triggers || [],
    needs: l.needs || [],
    blockedReason,
    listing: l,
  };
}

/** Unified catalog: connectors first, then capabilities. Internal entries
 * carry `listing` (with skill bodies) for the install executor only;
 * `publicEntry` strips it before anything leaves the daemon. */
export function buildExtensionCatalog({ connectors = CONNECTOR_REGISTRY, capabilities = CAPABILITY_CATALOG } = {}) {
  return [...connectors.map(connectorEntry), ...capabilities.map(capabilityEntry)];
}

/** Secret-free view of one entry: no bodies, no listing, no values. */
export function publicEntry(entry) {
  const { listing, ...rest } = entry;
  return {
    ...rest,
    hash: listing ? capabilityHash(listing) : null,
    ...(entry.blockedReason ? { blockedReason: entry.blockedReason } : {}),
  };
}

export function approvalScopesOf(entry) {
  return (entry.scopes || []).filter((s) => s.approval === "required").map((s) => s.id);
}

/** Credential env names a connected connector makes available (names only). */
export function credentialNamesForConnector(connectorId, catalog = null) {
  const entry = (catalog || buildExtensionCatalog()).find((e) => e.id === connectorId && e.kind === "connector");
  return entry ? entry.credentials.map((c) => c.name) : [];
}

/* ── search ────────────────────────────────────────────────────────────── */

export function searchExtensions(entries, query) {
  const q = String(query || "").toLowerCase().trim();
  if (!q) return entries;
  return entries.filter((e) => {
    const hay = [
      e.id, e.name, e.description, e.kind, e.publisher, e.version,
      ...(e.scopes || []).flatMap((s) => [s.id, s.label]),
      ...(e.credentials || []).flatMap((c) => [c.name, c.label]),
      ...(e.triggers || []),
    ].join(" ").toLowerCase();
    return hay.includes(q);
  });
}

/* ── health ────────────────────────────────────────────────────────────── */

/**
 * Honest health from manifest facts + persisted state. "ready" means
 * installed and enabled in this registry — it does not claim a live probe.
 */
export function extensionHealth(entry, record) {
  if (entry.blockedReason) return { status: "blocked", detail: entry.blockedReason };
  if (!entry.installable) {
    return { status: "unavailable", detail: entry.notInstallableReason || "Winkit cannot install this entry." };
  }
  if (!record) {
    if (entry.kind === "connector" && (entry.connectKind === "token" || entry.connectKind === "oauth")) {
      return { status: "needs-credential", detail: "Connect " + entry.name + " before installing; credentials go to the host vault." };
    }
    if ((entry.credentials || []).length) {
      return { status: "available", detail: "Not installed. Needs " + entry.credentials.map((c) => c.name).join(", ") + " on the paired daemon." };
    }
    return { status: "available", detail: "Not installed." };
  }
  if (record.planned && !record.installed) {
    return { status: "planned", detail: "Install planned; finish it with the pinned installer in the full UI before enabling." };
  }
  if (record.installed && entry.kind === "connector" && (entry.connectKind === "token" || entry.connectKind === "oauth") && !record.connected) {
    return { status: "needs-credential", detail: "Installed v" + record.version + " but no credential is connected; connect " + entry.name + " before the agent can use it." };
  }
  if (record.installed && !record.enabled) {
    return { status: "disabled", detail: "Installed v" + record.version + ", disabled. Enable to let the agent use it." };
  }
  if (record.installed && record.enabled) {
    const when = record.enabledAt ? new Date(record.enabledAt).toISOString().slice(0, 19).replace("T", " ") + " UTC" : "unknown time";
    return { status: "ready", detail: "Installed v" + record.version + " · enabled " + when + " · not probed live" };
  }
  return { status: "available", detail: "Not installed." };
}

/* ── per-user store ────────────────────────────────────────────────────── */

function loadJson(file) {
  const parsed = readJsonStoreSync(file, { maxBytes: 8 * 1024 * 1024, label: "extensions store" });
  if (parsed === null) return { v: EXTENSION_STORE_VERSION, entries: {}, journal: [] };
  const okRow = (r) => r && typeof r === "object" && !Array.isArray(r);
  if (!okRow(parsed) || !okRow(parsed.entries) || !Array.isArray(parsed.journal) ||
      !Object.values(parsed.entries).every(okRow)) throw storeCorruptError("extensions store");
  return parsed;
}

export class ExtensionStore {
  constructor({ dir, now = Date.now, catalog = null, installSkillFile = null, uninstallSkillFile = null, installMcp = null } = {}) {
    if (!dir) throw new Error("ExtensionStore requires a dir");
    this.dir = dir;
    this.now = now;
    this._catalog = catalog || buildExtensionCatalog();
    this.installSkillFile = installSkillFile;
    this.uninstallSkillFile = uninstallSkillFile;
    this.installMcp = installMcp;
  }

  catalog() { return this._catalog; }
  entryById(id) { return this._catalog.find((e) => e.id === id) || null; }

  fileFor(userId) {
    if (typeof userId !== "string" || !userId || userId.length > USER_MAX) throw codedError("invalid_user", "userId is required");
    return path.join(this.dir, userKey(userId) + ".json");
  }

  read(userId) { return loadJson(this.fileFor(userId)); }

  write(userId, data) {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileAtomicSync(this.fileFor(userId), JSON.stringify({ v: EXTENSION_STORE_VERSION, entries: data.entries || {}, journal: (data.journal || []).slice(-EXTENSION_JOURNAL_MAX) }));
  }

  journal(data, event) {
    data.journal = [...(data.journal || []), event].slice(-EXTENSION_JOURNAL_MAX);
  }

  /** Mark a connector connected (called by the platform connect route on
   * success). Names-only fact; the credential itself stays in the vault.
   * The scope grant validated at connect time is persisted with the record
   * (re-validated here, unknown scopes dropped — never widened) so approval
   * enqueue/dispatch can enforce it; a reconnect replaces the grant, so
   * narrowing takes effect immediately. */
  markConnected(userId, connectorId, grant = {}) {
    const entry = this.entryById(connectorId);
    if (!entry || entry.kind !== "connector") return null;
    const data = this.read(userId);
    const record = { ...(data.entries[connectorId] || {}), id: connectorId, connected: true, connectedAt: this.now(), updatedAt: this.now() };
    if (Array.isArray(grant?.grantedScopes)) {
      record.grantedScopes = validateGrantedScopes(connectorId, grant.grantedScopes).granted;
      record.manifestVersion = typeof grant.manifestVersion === "string" ? grant.manifestVersion : entry.version;
    }
    data.entries[connectorId] = record;
    this.journal(data, { ts: this.now(), event: "extension-connected", id: connectorId, version: entry.version });
    this.write(userId, data);
    return record;
  }

  /**
   * Runtime gate for one connector action (approval enqueue + dispatch):
   * the persisted grant must cover the action's own scope, and a disabled
   * or uninstalled connector dispatches nothing. No record at all keeps
   * the pre-registry behavior (human approval + executor credential check
   * are the gates); a legacy connected record without a stored grant keeps
   * the connect-time default it was created under (full manifest) until
   * the user reconnects and a real grant is recorded.
   */
  connectorActionGate(userId, connectorId, action) {
    const entry = this.entryById(connectorId);
    if (!entry || entry.kind !== "connector") return { allowed: true, known: false };
    const record = this.read(userId).entries[connectorId] || null;
    if (!record) return { allowed: true, known: false };
    if (record.installed && !record.enabled) {
      return { allowed: false, known: true, code: "connector_disabled", requiredScope: null, reason: entry.name + " is disabled; enable it before running connector actions" };
    }
    if (record.uninstalledAt && !record.installed) {
      return { allowed: false, known: true, code: "connector_uninstalled", requiredScope: null, reason: entry.name + " is uninstalled; reinstall it before running connector actions" };
    }
    const granted = Array.isArray(record.grantedScopes)
      ? record.grantedScopes
      : record.connected ? entry.scopes.map((s) => s.id) : null;
    if (!granted) {
      // A record exists (install/connect was attempted) but carries neither
      // a grant nor a connection: fail closed. Returning allowed/unknown
      // here let a never-connected connector enqueue any action, and let a
      // lost grant record silently widen a narrow grant to everything.
      // Keyless/local installs materialize their grant at install/enable,
      // so this only fires on crafted, corrupt, or half-written state.
      return { allowed: false, known: true, code: "connector_not_connected", requiredScope: null, reason: entry.name + " is not connected and has no recorded scope grant; connect it before running connector actions" };
    }
    const verdict = authorizeConnectorAction(connectorId, action, granted);
    if (verdict.allowed) return { allowed: true, known: true, requiredScope: verdict.requiredScope, risk: verdict.risk };
    return { allowed: false, known: true, code: "scope_not_granted", requiredScope: verdict.requiredScope, risk: verdict.risk, reason: verdict.reason };
  }

  connectedCredentialNames(userId) {
    const data = this.read(userId);
    const names = new Set();
    for (const [id, record] of Object.entries(data.entries)) {
      if (record?.connected) for (const n of credentialNamesForConnector(id, this._catalog)) names.add(n);
    }
    return names;
  }

  list(userId, { query = "" } = {}) {
    const data = this.read(userId);
    const entries = searchExtensions(this._catalog, query).map((entry) => {
      const record = data.entries[entry.id] || null;
      return { ...publicEntry(entry), state: record, health: extensionHealth(entry, record) };
    });
    return { extensions: entries, journal: data.journal || [] };
  }

  get(userId, id) {
    const entry = this.entryById(id);
    if (!entry) return null;
    const data = this.read(userId);
    const record = data.entries[id] || null;
    return { ...publicEntry(entry), state: record, health: extensionHealth(entry, record) };
  }

  /** Agent planning: same decisions/prompts as capability-store, with
   * installed state and connected-credential names from this registry. */
  plan(userId, task) {
    const data = this.read(userId);
    const installed = {};
    for (const [id, record] of Object.entries(data.entries)) if (record?.installed) installed[id] = record;
    return planAutoInstall(task, {
      catalog: CAPABILITY_CATALOG,
      installed,
      vaultNames: [...this.connectedCredentialNames(userId)],
    });
  }

  async act(userId, id, action, opts = {}) {
    if (!["install", "enable", "disable", "uninstall"].includes(action)) {
      throw codedError("invalid_action", "unknown extension action " + action);
    }
    if (action === "install") return this._install(userId, id, opts);
    if (action === "enable") return this._setEnabled(userId, id, true, opts);
    if (action === "disable") return this._setEnabled(userId, id, false, opts);
    return this._uninstall(userId, id, opts);
  }

  /**
   * Approval is bound to the exact scope ids approved, never a blanket
   * boolean: a catalog update adding an approval scope must re-prompt for
   * that scope only. Legacy records carrying only `scopesApproved: true`
   * grandfather the scopes of the version they approved (same version
   * only) and materialize them into `approvedScopes` on next write.
   * `opts.approveScopes === true` approves this entry's required scopes
   * (the ones presented to the caller); an array approves exactly those
   * ids — bundle dependencies are only approved for ids actually named.
   * Returns the approved scope ids to persist on the record.
   */
  _assertApproval(entry, record, opts) {
    const required = approvalScopesOf(entry);
    // De facto self-mod gate (lane B): installing/enabling a skill, MCP
    // server, bundle or connector changes what the agent can do next
    // run. An agent-initiated install/enable can never satisfy its own
    // approval — approveScopes in the same agent call is self-approval,
    // however the scopes are spelled. The human re-issues the action
    // (installedBy user) approving the exact scopes; agent planning
    // (plan()) and disable/uninstall (safe direction) stay ungated.
    // Actor is caller-asserted at this layer; the route derives it from
    // the authenticated session, and this gate is the state-machine
    // half of propose -> human approve -> apply.
    if (opts?.installedBy === "agent") {
      const scopes = [...new Set(["self-mod:install", ...required])];
      throw codedError("approval_required",
        "agent cannot self-approve installing or enabling " + entry.id
        + "; a human must approve: " + scopes.join(", "), { scopes });
    }
    let prior = [];
    if (Array.isArray(record?.approvedScopes)) {
      prior = record.approvedScopes.filter((x) => typeof x === "string");
    } else if (record?.scopesApproved && record.version === entry.version) {
      prior = [...required];
    }
    const granted = opts.approveScopes === true
      ? required
      : Array.isArray(opts.approveScopes)
        ? opts.approveScopes.filter((x) => typeof x === "string")
        : [];
    const approved = [...new Set([...prior, ...granted.filter((id) => required.includes(id))])];
    const missing = required.filter((id) => !approved.includes(id));
    if (missing.length) {
      throw codedError("approval_required", "approving these permission scopes is required: " + missing.join(", "), { scopes: missing });
    }
    return approved;
  }

  _approvalFields(entry, approvedScopes) {
    const required = approvalScopesOf(entry);
    return {
      approvedScopes,
      scopesApproved: required.length > 0 && required.every((id) => approvedScopes.includes(id)),
    };
  }

  async _install(userId, id, opts, depth = 0) {
    const entry = this.entryById(id);
    if (!entry) throw codedError("not_found", "extension not found: " + id);
    const data = this.read(userId);
    const existing = data.entries[id] || null;
    if (existing?.installed) {
      // Re-install is also the approval-upgrade path: if the catalog added
      // an approval scope since install, this throws until it is approved,
      // and an explicit approval is persisted instead of silently dropped.
      const approvedScopes = this._assertApproval(entry, existing, opts);
      const record = { ...existing, ...this._approvalFields(entry, approvedScopes), updatedAt: this.now() };
      data.entries[id] = record;
      this.write(userId, data);
      return { outcome: "already-installed", extension: this.get(userId, id), record };
    }
    if (!entry.installable) {
      throw codedError("reference_only", entry.notInstallableReason || "this entry cannot be installed", { reason: entry.notInstallableReason });
    }
    if (entry.blockedReason) {
      throw codedError("blocked", "blocked by internal risk gate: " + entry.blockedReason, { reason: entry.blockedReason });
    }
    if (depth > 8) throw codedError("blocked", "dependency chain too deep", {});
    const approvedScopes = this._assertApproval(entry, existing, opts);
    const by = opts.installedBy === "agent" ? "agent" : "user";
    const now = this.now();

    if (entry.kind === "connector") {
      const needsConnect = entry.connectKind === "token" || entry.connectKind === "oauth";
      if (needsConnect && !existing?.connected) {
        throw codedError("needs_credential", "connect " + entry.name + " first; the credential is stored in the host vault", {
          missing: entry.credentials,
          connectFields: entry.connectRequired,
        });
      }
      const record = {
        id, version: entry.version, installed: true, enabled: true, planned: false,
        connected: !!existing?.connected, ...this._approvalFields(entry, approvedScopes),
        // Keyless/local connectors have no connect step to record a grant,
        // so install itself is the explicit grant act: persist the manifest
        // scopes (approval scopes already asserted above). An existing
        // narrower grant from the connect route is preserved, never widened.
        ...(Array.isArray(existing?.grantedScopes)
          ? { grantedScopes: existing.grantedScopes, manifestVersion: existing.manifestVersion || entry.version }
          : !needsConnect
            ? { grantedScopes: entry.scopes.map((s) => s.id), manifestVersion: entry.version }
            : {}),
        installedBy: by, installedAt: existing?.installedAt || now, enabledAt: now, updatedAt: now,
      };
      data.entries[id] = record;
      this.journal(data, { ts: now, event: "extension-installed", id, version: entry.version, by });
      this.write(userId, data);
      return { outcome: "installed", extension: this.get(userId, id), record };
    }

    // Capability entries: credentials first (names only, from connect state).
    const available = this.connectedCredentialNames(userId);
    const missing = (entry.credentials || []).filter((c) => !available.has(c.name));
    if (missing.length) {
      throw codedError("needs_credential", "missing credentials: " + missing.map((c) => c.name).join(", "), { missing });
    }

    // Bundles: dependencies first, through the same gates.
    if (entry.installType === "bundle") {
      // A blanket approveScopes:true was presented against the bundle's
      // own scopes only; dependencies inherit exactly those ids, never a
      // blank cheque for scopes the user never saw. An explicit id list
      // (from a prior approval_required error) passes through as-is.
      const depOpts = Array.isArray(opts.approveScopes)
        ? opts
        : { ...opts, approveScopes: approvedScopes };
      for (const need of entry.needs || []) {
        await this._install(userId, need, depOpts, depth + 1);
      }
      const record = {
        id, version: entry.version, installed: true, enabled: true, planned: false,
        ...this._approvalFields(entry, approvedScopes),
        installedBy: by, installedAt: existing?.installedAt || now, enabledAt: now, updatedAt: now,
      };
      const fresh = this.read(userId);
      fresh.entries[id] = record;
      this.journal(fresh, { ts: now, event: "extension-installed", id, version: entry.version, by });
      this.write(userId, fresh);
      return { outcome: "installed", extension: this.get(userId, id), record };
    }

    if (entry.installType === "markdown") {
      if (typeof this.installSkillFile !== "function") {
        throw codedError("executor_not_configured", "skill file executor is not configured on this daemon; install from the full UI", {});
      }
      const res = await this.installSkillFile({ userId, workspaceId: opts.workspaceId || null, listing: entry.listing });
      if (res?.ok === false) throw codedError("executor_failed", res.error || "skill install failed", {});
      const fresh = this.read(userId);
      const record = {
        id, version: entry.version, installed: true, enabled: true, planned: false,
        ...this._approvalFields(entry, approvedScopes),
        installedBy: by, installedAt: existing?.installedAt || now, enabledAt: now, updatedAt: now,
        hash: capabilityHash(entry.listing),
      };
      fresh.entries[id] = record;
      this.journal(fresh, { ts: now, event: "extension-installed", id, version: entry.version, by });
      this.write(userId, fresh);
      return { outcome: "installed", extension: this.get(userId, id), record };
    }

    if (entry.installType === "mcp-catalog") {
      let planned = true;
      if (typeof this.installMcp === "function") {
        const res = await this.installMcp({ userId, workspaceId: opts.workspaceId || null, entry });
        if (res?.state === "installed") planned = false;
        else if (res?.state !== "planned") throw codedError("executor_failed", res?.error || "MCP install failed", {});
      }
      const record = {
        id, version: entry.version, installed: !planned, enabled: !planned, planned,
        ...this._approvalFields(entry, approvedScopes),
        installedBy: by, installedAt: planned ? undefined : (existing?.installedAt || now),
        enabledAt: planned ? undefined : now, updatedAt: now,
        catalogId: entry.catalogId,
      };
      data.entries[id] = record;
      this.journal(data, { ts: now, event: planned ? "extension-planned" : "extension-installed", id, version: entry.version, by });
      this.write(userId, data);
      return { outcome: planned ? "planned" : "installed", extension: this.get(userId, id), record };
    }

    throw codedError("blocked", "unsupported install type " + entry.installType, {});
  }

  _setEnabled(userId, id, enabled, opts) {
    const entry = this.entryById(id);
    if (!entry) throw codedError("not_found", "extension not found: " + id);
    const data = this.read(userId);
    const record = data.entries[id];
    if (!record?.installed) {
      throw codedError("not_installed", (id) + " is not installed" + (record?.planned ? " (only planned; finish the install in the full UI first)" : ""), { planned: !!record?.planned });
    }
    if (enabled && entry.blockedReason) {
      throw codedError("blocked", "blocked by internal risk gate: " + entry.blockedReason, { reason: entry.blockedReason });
    }
    if (enabled && !entry.installable) {
      throw codedError("reference_only", entry.notInstallableReason || "this entry cannot be enabled", { reason: entry.notInstallableReason });
    }
    const approvedScopes = enabled ? this._assertApproval(entry, record, opts) : null;
    if (enabled && entry.kind === "connector" && (entry.connectKind === "token" || entry.connectKind === "oauth") && !record.connected) {
      throw codedError("needs_credential", "connect " + entry.name + " first; the credential is stored in the host vault", {
        missing: entry.credentials,
        connectFields: entry.connectRequired,
      });
    }
    const now = this.now();
    const next = {
      ...record,
      // Legacy keyless/local record enabled by explicit user action with no
      // recorded grant: materialize the manifest grant (same rule as
      // install) so the action gate has a real grant to enforce.
      ...(enabled && entry.kind === "connector" && entry.connectKind !== "token" && entry.connectKind !== "oauth" && !Array.isArray(record.grantedScopes)
        ? { grantedScopes: entry.scopes.map((s) => s.id), manifestVersion: entry.version }
        : {}),
      enabled,
      enabledAt: enabled ? now : record.enabledAt,
      ...(approvedScopes ? this._approvalFields(entry, approvedScopes) : {}),
      updatedAt: now,
    };
    data.entries[id] = next;
    this.journal(data, { ts: now, event: enabled ? "extension-enabled" : "extension-disabled", id, version: entry.version, by: opts.installedBy === "agent" ? "agent" : "user" });
    this.write(userId, data);
    return { outcome: enabled ? "enabled" : "disabled", extension: this.get(userId, id), record: next };
  }

  async _uninstall(userId, id, opts) {
    const entry = this.entryById(id);
    if (!entry) throw codedError("not_found", "extension not found: " + id);
    const data = this.read(userId);
    const record = data.entries[id];
    if (!record) throw codedError("not_installed", id + " is not installed", {});
    if (entry.installType === "markdown" && typeof this.uninstallSkillFile === "function") {
      const res = await this.uninstallSkillFile({ userId, workspaceId: opts.workspaceId || null, listing: entry.listing });
      if (res?.ok === false) throw codedError("executor_failed", res.error || "skill removal failed; record kept", {});
    }
    const now = this.now();
    if (entry.kind === "connector") {
      // Tombstone, not deletion: the vault credential and the scope grant
      // survive uninstall (reinstall must not demand reconnect), while
      // installed/enabled/scopesApproved are revoked so dispatch stops and
      // reinstall re-asks approval for the manifest scopes.
      data.entries[id] = {
        id, version: record.version || entry.version, installed: false, enabled: false, planned: false,
        connected: !!record.connected, scopesApproved: false, approvedScopes: [], uninstalledAt: now, updatedAt: now,
        ...(Array.isArray(record.grantedScopes) ? { grantedScopes: record.grantedScopes, manifestVersion: record.manifestVersion || entry.version } : {}),
      };
    } else {
      delete data.entries[id];
    }
    this.journal(data, { ts: now, event: "extension-uninstalled", id, version: record.version || entry.version, by: opts.installedBy === "agent" ? "agent" : "user" });
    this.write(userId, data);
    return { outcome: "uninstalled", extension: this.get(userId, id), record: null };
  }
}
