// Daemon HTTP routes for the platform lane (typed telemetry, approvals,
// connectors, relay, share links). Mounted after the daemon's auth gate for
// everything except the public read-only share route.
//
// userId comes from the authenticated session namespace (never the body):
// `auth.namespace || "operator"` — same convention as /claude and /computer.
import path from "node:path";
import { TelemetryJournal } from "./telemetry-journal.mjs";
import { PlatformShareStore, SHARE_PATH_PREFIX } from "./shares.mjs";
import { ApprovalQueue, approvalNotification } from "./approvals.mjs";
import { createRelayRoutes, RelayStore } from "./relay.mjs";
import {
  CONNECTOR_REGISTRY,
  connectorActionRisk,
  connectorById,
  connectorConnectPlan,
  connectorPermissionManifest,
  connectorScopeSummary,
  validateConnectRequest,
} from "../../shared/connector-registry.mjs";
import { makeTelemetryEvent } from "../../shared/telemetry-events.mjs";
import { ExtensionStore } from "./extensions.mjs";

const ID_RE = /^[0-9a-f]{16}$/;

// Per-account workspace namespace prefix (mirrors userNamespace() in
// src/lib/vps-proxy.ts: "u" + up to 12 [a-z0-9] chars + "-").
const SCOPED_NS_RE = /^(u[a-z0-9]{0,12}-)/;

/**
 * Platform identity for an authenticated daemon request:
 * - paired sessions use their bound workspace namespace;
 * - the hosted VPS proxy forwards the operator token plus the account-scoped
 *   workspace ("u…-<bare>"), which carries the namespace prefix;
 * - everything else is the local operator.
 */
export function platformUserId(auth, headers = {}) {
  const ns = typeof auth?.namespace === "string" && auth.namespace ? auth.namespace : null;
  if (ns) return ns;
  const hinted = String(headers?.["x-winkit-workspace"] || "").trim().toLowerCase();
  const m = SCOPED_NS_RE.exec(hinted);
  return m ? m[1] : "operator";
}

/** Owner key for run-stream telemetry recorded against a workspace id. */
export function platformUserForWorkspace(workspaceId) {
  const id = String(workspaceId || "").toLowerCase();
  const m = SCOPED_NS_RE.exec(id);
  if (m) return m[1];
  return !id || id === "default" ? "operator" : id;
}

export function createPlatformRoutes({
  home,
  env = process.env,
  now = Date.now,
  telemetry = null,
  shares = null,
  approvals = null,
  relay = null,
  // Executes one approved external action. Returns the connector result.
  dispatchAction = async () => {
    throw Object.assign(new Error("connector dispatch is not configured on this daemon"), { code: "NOT_CONFIGURED" });
  },
  // Saves connector credentials for the authenticated user's workspace.
  connectConnector = null,
  // Extensions registry store + executors (skill files / MCP installer).
  // Defaults to a per-user store under home/platform/extensions; executors
  // default to none, in which case installs refuse honestly (never fake).
  extensions = null,
  installSkillFile = null,
  uninstallSkillFile = null,
  installMcp = null,
  notify = null,
  // Relay user minting is opt-in: on a reachable VPS it must not be anonymous.
  relayMintEnabled = () => String(env?.WINKIT_RELAY_MINT || "").toLowerCase() === "on",
} = {}) {
  const base = home ? path.join(home, "platform") : null;
  const telemetryJournal = telemetry || (base ? new TelemetryJournal({ dir: path.join(base, "telemetry"), now }) : null);
  const shareStore = shares || (base ? new PlatformShareStore({ dir: path.join(base, "shares"), now }) : null);
  const approvalQueue = approvals || (base ? new ApprovalQueue({ dir: path.join(base, "approvals"), now }) : null);
  const relayStore = relay || (base ? new RelayStore({ dir: path.join(base, "relay"), now }) : null);
  const extensionStore = extensions || (base ? new ExtensionStore({
    dir: path.join(base, "extensions"), now, installSkillFile, uninstallSkillFile, installMcp,
  }) : null);
  const relayRoutes = relayStore ? createRelayRoutes({ store: relayStore, mintEnabled: relayMintEnabled }) : null;

  function emit(event, entry, ctx = {}) {
    if (typeof notify !== "function" || !entry) return;
    try {
      notify({ ...approvalNotification(entry, event), userId: ctx.userId || null, workspaceId: ctx.workspaceId || null });
    } catch {
      /* notification is best-effort; approval state is the source of truth */
    }
  }

  // Lifecycle telemetry is best-effort: it must never fail a primary op that
  // already persisted/executed (enqueue/resolve/dispatch/connect), or the
  // client sees an error for an action that DID happen and retries into a
  // duplicate/already-resolved wall. Only the client telemetry POST is
  // strict (invalid client events are a 400 there).
  function appendTelemetry(userId, input, { strict = false } = {}) {
    try {
      const safe = strict ? input : { ...input, route: typeof input?.route === "string" && /^[A-Za-z0-9_.:/-]{1,80}$/.test(input.route) ? input.route : null };
      const event = makeTelemetryEvent(safe, { now });
      const res = telemetryJournal.append(userId, event);
      return { ...res, event: res.event || event };
    } catch (e) {
      if (strict) throw e;
      return { appended: false, reason: "telemetry_error", event: null };
    }
  }

  // Public share read: token is the credential, payload is redacted + read-only.
  async function handlePublic({ method, pathname }) {
    if (!pathname.startsWith(SHARE_PATH_PREFIX)) return null;
    if (method !== "GET") return { status: 405, body: { error: "method not allowed" } };
    const token = pathname.slice(SHARE_PATH_PREFIX.length);
    let payload;
    try { payload = shareStore ? shareStore.resolve(token) : null; } catch (e) {
      if (e?.code === "store_corrupt") return { status: 503, body: { error: e.message, code: e.code } };
      throw e;
    }
    if (!payload) return { status: 404, body: { error: "shared replay not found" } };
    return { status: 200, body: payload, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } };
  }

  async function handle({ method, pathname, body = {}, userId = null, workspaceId = null, headers = null, auth = null, query = null } = {}) {
    // Callers may pass the query either embedded in pathname (?q=…) or as a
    // URLSearchParams-like `query`; normalize once for the routes below.
    let queryParams = query && typeof query.get === "function" ? query : null;
    if (typeof pathname === "string" && pathname.includes("?")) {
      const [clean, qs] = pathname.split("?");
      pathname = clean;
      if (!queryParams) queryParams = new URLSearchParams(qs || "");
    }
    const queryValue = (name) => {
      if (body && typeof body === "object" && body[name] !== undefined) return body[name];
      try { return queryParams?.get(name) ?? undefined; } catch { return undefined; }
    };
    if (relayRoutes && pathname.startsWith("/platform/relay/")) {
      // The relay has its own per-user bearer tokens (a separate identity
      // system from the daemon pairing session). Minting a new relay user is
      // an owner/admin action: it requires both the env opt-in and the
      // daemon's operator/admin credential.
      if (pathname === "/platform/relay/users") {
        if (!relayMintEnabled() || !auth?.operator) return { status: 403, body: { error: "relay user minting is disabled" } };
      }
      const requestHeaders = headers || auth?.rawHeaders || {};
      return relayRoutes.handle({ method, pathname, headers: requestHeaders, body });
    }
    if (!pathname.startsWith("/platform/")) return null;
    if (!userId) return { status: 401, body: { error: "unauthorized" } };

    /* ── telemetry ── */
    if (pathname === "/platform/telemetry" && method === "GET") {
      return { status: 200, body: {
        ok: true,
        enabled: telemetryJournal.isEnabled(userId),
        events: telemetryJournal.list(userId),
        summary: telemetryJournal.replay(userId).summary,
      } };
    }
    if (pathname === "/platform/telemetry" && method === "POST") {
      const raw = Array.isArray(body?.events) ? body.events : [body];
      const events = [];
      try {
        // Validate the whole batch before appending any of it: a mid-batch
        // 400 after partial appends makes a client retry duplicate history
        // (journal id-dedupe is the second line of defense).
        const validated = raw.slice(0, 100).map((item) => makeTelemetryEvent(item, { now }));
        for (const event of validated) {
          const res = telemetryJournal.append(userId, event);
          if (res.appended) events.push(res.event);
        }
      } catch (e) {
        return { status: 400, body: { error: String(e.message || e) } };
      }
      return { status: events.length ? 201 : 202, body: { ok: true, appended: events.length, events } };
    }
    if (pathname === "/platform/telemetry" && method === "DELETE") {
      return { status: 200, body: { ok: true, ...telemetryJournal.erase(userId) } };
    }
    if (pathname === "/platform/telemetry/toggle" && method === "POST") {
      if (typeof body?.enabled !== "boolean") return { status: 400, body: { error: "enabled must be a boolean" } };
      return { status: 200, body: { ok: true, ...telemetryJournal.setEnabled(userId, body.enabled) } };
    }
    if (pathname === "/platform/telemetry/replay" && method === "GET") {
      return { status: 200, body: { ok: true, ...telemetryJournal.replay(userId) } };
    }
    if (pathname === "/platform/telemetry/shares" && method === "GET") {
      try { return { status: 200, body: { ok: true, shares: shareStore.list(userId) } }; }
      catch (e) { if (e?.code === "store_corrupt") return { status: 503, body: { error: e.message, code: e.code } }; throw e; }
    }
    if (pathname === "/platform/telemetry/share" && method === "POST") {
      const events = telemetryJournal.list(userId);
      try {
        const grant = shareStore.create(userId, { sessionId: body?.sessionId || null, events, ttlMs: body?.ttlMs });
        return { status: 201, body: { ok: true, ...grant } };
      } catch (e) { if (e?.code === "store_corrupt") return { status: 503, body: { error: e.message, code: e.code } }; throw e; }
    }
    const shareDel = pathname.match(/^\/platform\/telemetry\/shares\/([A-Za-z0-9_-]{1,40})$/);
    if (shareDel && method === "DELETE") {
      try {
        return shareStore.revoke(userId, shareDel[1])
          ? { status: 200, body: { ok: true, revoked: shareDel[1] } }
          : { status: 404, body: { error: "share not found" } };
      } catch (e) { if (e?.code === "store_corrupt") return { status: 503, body: { error: e.message, code: e.code } }; throw e; }
    }

    /* ── approvals ── */
    if (pathname === "/platform/approvals" && method === "GET") {
      try {
        return { status: 200, body: { ok: true, approvals: approvalQueue.list(userId) } };
      } catch (e) {
        return { status: statusForApprovalError(e), body: { error: String(e.message || e), code: e.code } };
      }
    }
    if (pathname === "/platform/approvals" && method === "POST") {
      // Registry validation: for a registry connector the action must
      // classify — an unrecognized action is default-denied here, not
      // dispatched to the executor on approval, and the risk class is
      // recorded on the entry. Custom (non-registry) connectors keep the
      // generic approval path with risk honestly recorded as unknown.
      let risk = null;
      if (body?.connector != null && body.connector !== "" && connectorById(String(body.connector))) {
        risk = connectorActionRisk(String(body.connector), body?.action);
        if (risk === "unknown") {
          return { status: 400, body: { error: "unrecognized action for connector (default-deny)", connector: String(body.connector), action: String(body?.action || "").slice(0, 120) } };
        }
        // Grant gate: a known grant that does not cover this action (or a
        // disabled/uninstalled connector) is refused before a human is
        // asked to approve something they never granted. Re-checked at
        // dispatch, since the grant can narrow after approval.
        const gate = extensionStore?.connectorActionGate(userId, String(body.connector), body?.action);
        if (gate && !gate.allowed) {
          return { status: 403, body: { error: gate.reason, code: gate.code, requiredScope: gate.requiredScope, connector: String(body.connector), action: String(body?.action || "").slice(0, 120) } };
        }
      }
      try {
        const res = approvalQueue.enqueue(userId, { ...(body || {}), risk });
        if (!res.duplicate) {
          appendTelemetry(userId, {
            type: "approval.requested",
            actor: "connector",
            title: res.entry.title,
            detail: res.entry.action,
            route: res.entry.connector,
            tokens: 0,
            cost: null,
            files: [],
            status: "pending",
          });
          emit("requested", res.entry, { userId, workspaceId });
        }
        return { status: res.duplicate ? 200 : 201, body: { ok: true, duplicate: res.duplicate, approval: res.entry } };
      } catch (e) {
        return { status: statusForApprovalError(e), body: { error: String(e.message || e), code: e.code } };
      }
    }
    const ap = pathname.match(/^\/platform\/approvals\/([0-9a-f]{16})(?:\/(resolve|dispatch|reauthorize))?$/);
    if (ap) {
      const [, id, action] = ap;
      if (!action && method === "GET") {
        try {
          const entry = approvalQueue.get(userId, id);
          return entry ? { status: 200, body: { ok: true, approval: entry } } : { status: 404, body: { error: "approval not found" } };
        } catch (e) {
          return { status: statusForApprovalError(e), body: { error: String(e.message || e), code: e.code } };
        }
      }
      if (action === "resolve" && method === "POST") {
        try {
          const entry = approvalQueue.resolve(userId, id, body?.decision, { actor: userId, note: body?.note });
          appendTelemetry(userId, {
            type: "approval.resolved",
            actor: "user",
            title: entry.title,
            detail: body?.decision === "approve" ? "approved" : "denied",
            route: entry.connector,
            tokens: 0,
            cost: null,
            files: [],
            status: entry.status === "approved" ? "success" : "denied",
          });
          emit("resolved", entry, { userId, workspaceId });
          return { status: 200, body: { ok: true, approval: entry } };
        } catch (e) {
          return { status: statusForApprovalError(e), body: { error: String(e.message || e), code: e.code } };
        }
      }
      if (action === "dispatch" && method === "POST") {
        // Dispatch-time grant gate: approval does not widen the scope grant,
        // and disable/uninstall after approval revokes dispatch. Refusal
        // leaves the approval approved (not consumed) so fixing the
        // grant/enable state lets the same approval dispatch.
        let pending;
        try {
          pending = approvalQueue.get(userId, id);
        } catch (e) {
          return { status: statusForApprovalError(e), body: { error: String(e.message || e), code: e.code } };
        }
        if (pending?.status === "approved" && pending.connector && connectorById(String(pending.connector))) {
          const gate = extensionStore?.connectorActionGate(userId, String(pending.connector), pending.action);
          if (gate && !gate.allowed) {
            return { status: 403, body: { error: gate.reason, code: gate.code, requiredScope: gate.requiredScope, connector: String(pending.connector), action: String(pending.action || "").slice(0, 120) } };
          }
        }
        try {
          const entry = await approvalQueue.dispatch(userId, id, async (approval) => {
            const result = await dispatchAction({ userId, approval, workspaceId });
            return result;
          });
          appendTelemetry(userId, {
            type: "connector.action",
            actor: "connector",
            title: entry.title,
            detail: entry.action,
            route: entry.connector,
            tokens: 0,
            cost: null,
            files: [],
            status: entry.status === "succeeded" ? "success" : entry.status === "uncertain" ? "uncertain" : "failed",
          });
          if (entry.status === "uncertain") emit("uncertain", entry, { userId, workspaceId });
          else if (entry.status === "failed") emit("dispatch_failed", entry, { userId, workspaceId });
          return { status: 200, body: { ok: entry.status === "succeeded", approval: entry } };
        } catch (e) {
          return { status: statusForApprovalError(e), body: { error: String(e.message || e), code: e.code } };
        }
      }
      if (action === "reauthorize" && method === "POST") {
        try {
          const entry = approvalQueue.reauthorizeUncertain(userId, id, { confirm: body?.confirm === true, actor: userId, note: body?.note });
          return { status: 200, body: { ok: true, approval: entry } };
        } catch (e) {
          return { status: statusForApprovalError(e), body: { error: String(e.message || e), code: e.code } };
        }
      }
      return { status: 405, body: { error: "method not allowed" } };
    }

    /* ── connectors ── */
    if (pathname === "/platform/connectors" && method === "GET") {
      return { status: 200, body: { ok: true, connectors: CONNECTOR_REGISTRY, scopes: connectorScopeSummary() } };
    }
    const conn = pathname.match(/^\/platform\/connectors\/([a-z0-9_-]{1,40})(?:\/(connect-plan|connect|risk))?$/);
    if (conn) {
      const [, id, action] = conn;
      if (!connectorById(id)) return { status: 404, body: { error: "connector not found" } };
      if (!action && method === "GET") {
        const def = connectorById(id);
        return { status: 200, body: { ok: true, connector: def, connectPlan: connectorConnectPlan(id), manifest: connectorPermissionManifest(id) } };
      }
      if (action === "connect-plan" && method === "GET") {
        return { status: 200, body: { ok: true, plan: connectorConnectPlan(id) } };
      }
      if (action === "risk" && method === "POST") {
        return { status: 200, body: { ok: true, connector: id, action: String(body?.action || ""), risk: connectorActionRisk(id, body?.action) } };
      }
      if (action === "connect" && method === "POST") {
        const valid = validateConnectRequest(id, body);
        if (!valid.ok) return { status: 400, body: { error: valid.unknownScopes?.length ? "scopes outside the connector permission manifest" : "missing required fields", missing: valid.missing, unknownScopes: valid.unknownScopes || [] } };
        const saved = connectConnector ? await connectConnector({ userId, connectorId: id, payload: body || {}, grantedScopes: valid.grantedScopes, manifestVersion: valid.manifestVersion, workspaceId }) : { ok: false, error: "connector connect is not configured on this daemon" };
        if (saved?.ok) {
          appendTelemetry(userId, {
            type: "connector.connect",
            actor: "user",
            title: connectorById(id).name,
            detail: "connected scopes=" + valid.grantedScopes.join(",") + " manifest=" + valid.manifestVersion,
            route: id,
            tokens: 0,
            cost: null,
            files: [],
            status: "success",
          });
          // Extensions registry: record the (secret-free) fact of connection
          // and the exact scope grant the action gate enforces. If that
          // record cannot be persisted, the vault write landed but the
          // grant did not — reporting success would silently widen a
          // narrow grant to the no-record compat path, so fail honestly
          // and let the user reconnect to record it.
          if (extensionStore) {
            let recorded = null;
            try { recorded = extensionStore.markConnected(userId, id, { grantedScopes: valid.grantedScopes, manifestVersion: valid.manifestVersion }); } catch { recorded = null; }
            if (!recorded) {
              return { status: 500, body: { ok: false, grantRecorded: false, connector: id, grantedScopes: valid.grantedScopes, error: "credential saved but the scope grant could not be recorded; reconnect " + connectorById(id).name + " to record it before running connector actions" } };
            }
          }
        }
        return { status: saved?.ok ? 200 : 400, body: saved?.ok ? { ...saved, grantedScopes: valid.grantedScopes, manifestVersion: valid.manifestVersion, grantRecorded: !!extensionStore, ...(extensionStore ? {} : { warning: "extensions registry not configured; scope grant is not recorded or enforced on this daemon" }) } : saved || { error: "connect failed" } };
      }
    }

    /* ── extensions registry (connectors/MCP/skills: install, scopes,
       versions, health, approval + credential gates) ── */
    if (!extensionStore && pathname.startsWith("/platform/extensions")) {
      return { status: 503, body: { error: "extensions registry is not configured on this daemon" } };
    }
    if (pathname === "/platform/extensions" && method === "GET") {
      try { return { status: 200, body: { ok: true, ...extensionStore.list(userId, { query: String(queryValue("q") || "") }) } }; }
      catch (e) { if (e?.code === "store_corrupt") return { status: 503, body: { error: e.message, code: e.code } }; throw e; }
    }
    if (pathname === "/platform/extensions/plan") {
      if (method !== "POST") return { status: 405, body: { error: "method not allowed" } };
      if (typeof body?.task !== "string" || !body.task.trim()) return { status: 400, body: { error: "task is required" } };
      try {
        const plan = extensionStore.plan(userId, body.task);
        return { status: 200, body: { ok: true, decisions: plan.decisions, prompts: plan.prompts } };
      } catch (e) { if (e?.code === "store_corrupt") return { status: 503, body: { error: e.message, code: e.code } }; throw e; }
    }
    const ext = pathname.match(/^\/platform\/extensions\/([a-z0-9][a-z0-9._-]{0,63})(?:\/(install|enable|disable|uninstall))?$/);
    if (ext) {
      const [, id, action] = ext;
      if (!extensionStore.entryById(id)) return { status: 404, body: { error: "extension not found" } };
      if (!action && method === "GET") {
        try {
          const { extensions, journal } = extensionStore.list(userId);
          void extensions;
          return { status: 200, body: { ok: true, extension: extensionStore.get(userId, id), journal } };
        } catch (e) { if (e?.code === "store_corrupt") return { status: 503, body: { error: e.message, code: e.code } }; throw e; }
      }
      if (action && method === "POST") {
        try {
          const res = await extensionStore.act(userId, id, action, {
            approveScopes: body?.approveScopes === true
              ? true
              : Array.isArray(body?.approveScopes)
                ? body.approveScopes.filter((x) => typeof x === "string" && x.length <= 64).slice(0, 32)
                : false,
            installedBy: body?.installedBy === "agent" ? "agent" : "user",
            workspaceId,
          });
          appendTelemetry(userId, {
            type: "extension." + action,
            actor: res.record ? (body?.installedBy === "agent" ? "agent" : "user") : "user",
            title: id,
            detail: res.outcome,
            route: id,
            tokens: 0,
            cost: null,
            files: [],
            status: "success",
          });
          return { status: res.outcome === "planned" ? 202 : 200, body: { ok: true, outcome: res.outcome, extension: res.extension } };
        } catch (e) {
          return { status: statusForExtensionError(e), body: { error: String(e.message || e), code: e.code, ...(e.scopes ? { scopes: e.scopes } : {}), ...(e.missing ? { missing: e.missing } : {}), ...(e.reason ? { reason: e.reason } : {}), ...(e.connectFields ? { connectFields: e.connectFields } : {}) } };
        }
      }
      return { status: 405, body: { error: "method not allowed" } };
    }
    return { status: 404, body: { error: "not found" } };
  }

  return {
    handle,
    handlePublic,
    telemetryJournal,
    shareStore,
    approvalQueue,
    relayStore,
    extensionStore,
    dispatchApproval: (userId, id, executor) => approvalQueue.dispatch(userId, id, executor),
  };
}

function statusForExtensionError(e) {
  switch (e?.code) {
    case "store_corrupt":
      return 503;
    case "not_found":
      return 404;
    case "approval_required":
      return 428;
    case "needs_credential":
    case "reference_only":
    case "blocked":
    case "not_installed":
    case "executor_not_configured":
      return 409;
    case "executor_failed":
      return 502;
    case "invalid_action":
    case "invalid_user":
      return 400;
    default:
      return 500;
  }
}

function statusForApprovalError(e) {
  switch (e?.code) {
    case "not_found":
      return 404;
    case "queue_full":
    case "idempotency_conflict":
    case "already_resolved":
    case "not_approved":
    case "already_dispatched":
    case "dispatch_in_flight":
    case "uncertain_no_auto_resend":
    case "not_uncertain":
      return 409;
    case "confirm_required":
      return 428;
    case "queue_corrupt":
      return 503;
    case "invalid_decision":
    case "invalid_idempotency_key":
    case "invalid_action":
    case "invalid_user":
      return 400;
    default:
      return 500;
  }
}

export { ID_RE };
