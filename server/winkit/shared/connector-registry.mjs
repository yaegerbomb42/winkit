/**
 * Platform connector registry (pure, no secrets).
 *
 * Canonical list of services the agent can use, each with the scopes it
 * requests, how the user connects it, and per-action risk classification
 * (read / write / approval). Approval-gated actions are dispatched through
 * daemon/platform/approvals.mjs, never directly.
 *
 * This registry is additive to src/lib/connectors.ts (the UI catalog) and the
 * daemon's SERVICE_CONNECTORS (credential plumbing); it is the single place
 * that states scope + approval semantics.
 */

const scope = (id, label, approval = "none") => Object.freeze({ id, label, approval });

export const CONNECTOR_REGISTRY = Object.freeze([
  Object.freeze({
    id: "github",
    name: "GitHub",
    version: "1.0.0",
    description: "Repositories, issues and pull requests. Merging, creating issues/PRs and other mutations need your approval.",
    scopes: Object.freeze([
      scope("repo:read", "Read repositories"),
      scope("issues:write", "Create/comment issues", "required"),
      scope("pull_requests:write", "Create/merge pull requests", "required"),
    ]),
    connect: Object.freeze({ kind: "token", envVars: Object.freeze(["GH_TOKEN"]), required: Object.freeze(["token"]) }),
  }),
  Object.freeze({
    id: "gmail",
    name: "Gmail",
    version: "1.0.0",
    description: "Search and read mail, draft messages; sending and deleting need your approval.",
    scopes: Object.freeze([
      scope("gmail.readonly", "Read mail"),
      scope("gmail.compose", "Create drafts"),
      scope("gmail.send", "Send mail", "required"),
      scope("gmail.delete", "Trash/delete mail", "required"),
    ]),
    connect: Object.freeze({ kind: "oauth", envVars: Object.freeze(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"]), required: Object.freeze(["clientId", "clientSecret", "refreshToken"]) }),
  }),
  Object.freeze({
    id: "calendar",
    name: "Calendar",
    version: "1.0.0",
    description: "Read and create calendar events; deleting or cancelling events needs your approval.",
    scopes: Object.freeze([
      scope("calendar.readonly", "Read events"),
      scope("calendar.events", "Create/update events"),
      scope("calendar.delete", "Delete/cancel events", "required"),
    ]),
    connect: Object.freeze({ kind: "oauth", envVars: Object.freeze(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"]), required: Object.freeze(["clientId", "clientSecret", "refreshToken"]) }),
  }),
  Object.freeze({
    id: "drive",
    name: "Google Drive",
    version: "1.0.0",
    description: "Search, read and upload files; permanent deletion needs your approval.",
    scopes: Object.freeze([
      scope("drive.readonly", "Read files"),
      scope("drive.file", "Create/update Winkit files"),
      scope("drive.delete", "Delete files", "required"),
    ]),
    connect: Object.freeze({ kind: "oauth", envVars: Object.freeze(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"]), required: Object.freeze(["clientId", "clientSecret", "refreshToken"]) }),
  }),
  Object.freeze({
    id: "slack",
    name: "Slack",
    version: "1.0.0",
    description: "Read channels; posting messages needs your approval.",
    scopes: Object.freeze([
      scope("channels:read", "Read channels"),
      scope("chat:write", "Post messages", "required"),
    ]),
    connect: Object.freeze({ kind: "token", envVars: Object.freeze(["SLACK_BOT_TOKEN"]), required: Object.freeze(["token"]) }),
  }),
  Object.freeze({
    id: "search",
    name: "Search",
    version: "1.0.0",
    description: "Fetch public web pages (SSRF-filtered, no key required) and web search with an optional Brave Search key.",
    scopes: Object.freeze([
      scope("web.fetch", "Fetch public pages"),
      scope("web.search", "Search the web"),
    ]),
    connect: Object.freeze({ kind: "keyless", envVars: Object.freeze(["BRAVE_SEARCH_API_KEY"]), required: Object.freeze([]) }),
  }),
  Object.freeze({
    id: "media",
    name: "Media",
    version: "1.0.0",
    description: "Generate, edit and transcribe media with local/free pipelines.",
    scopes: Object.freeze([
      scope("media:generate", "Generate media"),
      scope("media:transcribe", "Transcribe audio"),
    ]),
    connect: Object.freeze({ kind: "local", envVars: Object.freeze([]), required: Object.freeze([]) }),
  }),
]);

export function connectorById(id) {
  return CONNECTOR_REGISTRY.find((c) => c.id === id) || null;
}

/** Honest, secret-free connect instructions for one connector. */
export function connectorConnectPlan(id) {
  const c = connectorById(id);
  if (!c) return null;
  const steps = c.connect.kind === "oauth"
    ? [
        "Create an OAuth client in the provider's developer console (Desktop app type).",
        "Authorize the scopes listed for this connector.",
        "Paste the client id, client secret and refresh token into Winkit; they are stored in the host vault only.",
      ]
    : c.connect.kind === "token"
      ? [
          "Create a scoped token in the service's developer settings.",
          "Grant only the scopes listed for this connector.",
          "Paste the token into Winkit; it is stored in the host vault and never enters the VM.",
        ]
      : c.connect.kind === "keyless"
        ? ["No credential is required.", "Optionally add a search API key for web.search."]
        : ["No setup required; this connector runs locally."];
  return {
    connectorId: c.id,
    name: c.name,
    kind: c.connect.kind,
    scopes: c.scopes.map((s) => s.id),
    envVars: [...c.connect.envVars],
    steps,
  };
}

/** Validate a connect request's payload shape. Returns { ok, missing } — never echoes secrets. */
export function validateConnectRequest(id, payload) {
  const c = connectorById(id);
  if (!c) return { ok: false, missing: [], error: "unknown connector" };
  const input = payload && typeof payload === "object" ? payload : {};
  const missing = c.connect.required.filter((field) => typeof input[field] !== "string" || !input[field].trim());
  return { ok: missing.length === 0, missing };
}

export function connectorScopeSummary() {
  const readOnlyScopes = [];
  const approvalRequiredScopes = [];
  const byConnector = {};
  for (const c of CONNECTOR_REGISTRY) {
    const req = c.scopes.filter((s) => s.approval === "required").map((s) => s.id);
    const ro = c.scopes.filter((s) => s.approval !== "required").map((s) => s.id);
    approvalRequiredScopes.push(...req);
    readOnlyScopes.push(...ro);
    byConnector[c.id] = { readOnly: ro, approvalRequired: req };
  }
  return { totalConnectors: CONNECTOR_REGISTRY.length, readOnlyScopes, approvalRequiredScopes, byConnector };
}

const ALWAYS_APPROVAL = /(?:^|[._:-])(?:send|delete|remove|trash|cancel|merge|post|postmessage|postephemeral|publish|create_issue|createissue|create_pr|createpullrequest|mergepullrequest|destroy|drop|overwrite|curl_mutation|open_pr|openpr)(?:$|[._:-])|\.(?:send|delete|merge|post)$|pr\.merge|issue\.create|pr\.create|repo\.create|postMessage|postEphemeral|batchDelete|batchModify/i;
const READ_ACTION = /(?:^|[._:-])(?:read|search|list|get|fetch|query|find|describe|show|status|lookup|download|view)(?:$|[._:-])/i;
const WRITE_ACTION = /(?:^|[._:-])(?:write|create|update|patch|put|upload|edit|append|generate|transcribe|compose|draft|schedule)(?:$|[._:-])/i;

/**
 * Risk class for one connector action: "read" | "write" | "approval" | "unknown".
 * Approval wins over everything. Non-read/write shapes are "unknown"
 * (callers must treat unknown as requiring human review).
 */
export function connectorActionRisk(connectorId, action) {
  if (!connectorById(connectorId)) return "unknown";
  const a = String(action || "");
  if (!a) return "unknown";
  if (ALWAYS_APPROVAL.test(a)) return "approval";
  if (READ_ACTION.test(a)) return "read";
  if (WRITE_ACTION.test(a)) {
    // Registry scopes: every GitHub mutation (issues/PRs) and every Slack
    // post is approval-gated, so a generic write shape there (pulls.create,
    // repos.create, pulls.update) must not slip through as plain "write".
    if (connectorId === "github" || connectorId === "slack") return "approval";
    return "write";
  }
  return "unknown";
}
