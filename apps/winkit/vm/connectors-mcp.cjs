#!/usr/bin/env node
// winkit-connectors MCP (built-in). Email/calendar/files tools for Gmail, Google
// Calendar/Drive, IMAP/SMTP and CalDAV. This server holds no credentials: every call is
// POSTed to the host secret-proxy bridge (/connectors/action), where the daemon executes
// it with vault credentials and writes a redacted audit entry to the trajectory.
// Sends and deletes are approval-gated by the PreToolUse hook (tool-name classification).
"use strict";

const DEFAULT_PROXY_BASE = "http://127.0.0.1:8787";

/**
 * The proxy bridge is loopback-only by construction. A non-loopback, credentialed
 * or malformed WINKIT_PROXY_BASE falls back to the default loopback bridge rather
 * than sending connector arguments (queries, drafts) to an arbitrary host.
 */
function resolveProxyBase(raw) {
  const value = String(raw || "").trim();
  if (!value) return DEFAULT_PROXY_BASE;
  try {
    const u = new URL(value);
    const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
    if (u.protocol !== "http:" || !loopback || u.username || u.password) return DEFAULT_PROXY_BASE;
    return u.origin;
  } catch {
    return DEFAULT_PROXY_BASE;
  }
}

const BASE = resolveProxyBase(process.env.WINKIT_PROXY_BASE);

/** Strips credential-shaped values from error text bound for the agent; caps length. */
function redactErrorText(value, maxChars = 300) {
  let text = String(value ?? "")
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|ya29\.[A-Za-z0-9_-]+|1\/\/[A-Za-z0-9_-]{8,}|GOCSPX-[A-Za-z0-9_-]+)\b/g, "[redacted]");
  text = text.replace(/\s+/g, " ").trim();
  const max = Math.max(20, Math.floor(maxChars) || 300);
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

const ALLOWED_PROVIDERS = new Set(["web", "gmail", "gcal", "gdrive", "imap", "caldav", "github"]);
/** Tool prefix -> connectors allowed to serve it (fail closed on mismatched pairs). */
const PROVIDERS_BY_PREFIX = {
  web: ["web"],
  email: ["gmail", "imap"],
  calendar: ["gcal", "caldav"],
  drive: ["gdrive"],
  repo: ["github"],
  issue: ["github"],
  pr: ["github"],
  actions: ["github"],
};

/** tool name -> [connector, action]. Connector may be overridden per call (provider arg). */
const TOOL_MAP = {
  web_search: ["web", "web.search"],
  web_read: ["web", "web.fetch"],
  email_search: ["gmail", "email.search"],
  email_read: ["gmail", "email.read"],
  email_draft: ["gmail", "email.draft"],
  email_send: ["gmail", "email.send"],
  email_delete: ["gmail", "email.delete"],
  calendar_list: ["gcal", "calendar.list"],
  calendar_create: ["gcal", "calendar.create"],
  calendar_delete: ["gcal", "calendar.delete"],
  drive_search: ["gdrive", "drive.search"],
  drive_read: ["gdrive", "drive.read"],
  drive_create: ["gdrive", "drive.create"],
  drive_delete: ["gdrive", "drive.delete"],
  repo_search: ["github", "repo.search"],
  repo_read: ["github", "repo.read"],
  issue_list: ["github", "issue.list"],
  issue_create: ["github", "issue.create"],
  pr_list: ["github", "pr.list"],
  pr_create: ["github", "pr.create"],
  pr_merge: ["github", "pr.merge"],
  repo_list: ["github", "repo.list"],
  pr_read: ["github", "pr.read"],
  pr_checks: ["github", "pr.checks"],
  issue_read: ["github", "issue.read"],
  issue_comment: ["github", "issue.comment"],
  actions_list: ["github", "actions.list"],
};

const providerProp = { type: "string", enum: ["gmail", "gcal", "gdrive", "imap", "caldav", "github"], description: "Which connected account to use (default: the Google one for this tool; use imap/caldav for non-Google, github for GitHub)." };
const str = (description) => ({ type: "string", description });
const tool = (name, description, properties, required = []) => ({
  name,
  description,
  inputSchema: { type: "object", properties: { provider: providerProp, ...properties }, required, additionalProperties: false },
});

const TOOLS = [
  tool("email_search", "Search email (Gmail query syntax, or IMAP text search with provider=imap). Returns id/from/subject/date/snippet.", { query: str("Search query"), limit: { type: "integer", minimum: 1, maximum: 50 }, mailbox: str("IMAP mailbox (default INBOX)") }),
  tool("email_read", "Read one email by id from email_search.", { id: str("Message id"), mailbox: str("IMAP mailbox (default INBOX)") }, ["id"]),
  tool("email_draft", "Create an email draft (does not send).", { to: str("Recipient(s), comma-separated"), subject: str("Subject"), body: str("Plain-text body"), cc: str("Cc recipient(s)") }, ["to"]),
  tool("email_send", "Send email. APPROVAL REQUIRED: the user is asked before this runs. Prefer email_draft + showing the draft first. Pass draftId to send an existing Gmail draft.", { to: str("Recipient(s), comma-separated"), subject: str("Subject"), body: str("Plain-text body"), cc: str("Cc recipient(s)"), draftId: str("Gmail draft id to send instead of composing") }),
  tool("email_delete", "Delete (trash) one email by id. APPROVAL REQUIRED. Never permanent.", { id: str("Message id"), mailbox: str("IMAP mailbox (default INBOX)") }, ["id"]),
  tool("calendar_list", "List calendar events in a time window (default: from now).", { timeMin: str("ISO 8601 start"), timeMax: str("ISO 8601 end"), query: str("Text filter (Google only)"), limit: { type: "integer", minimum: 1, maximum: 100 }, calendarId: str("Google calendar id (default primary)") }),
  tool("calendar_create", "Create a calendar event. Guests are NOT notified unless notifyGuests=true (only set that when the user explicitly asked to invite/notify).", { summary: str("Event title"), start: str("ISO 8601 start"), end: str("ISO 8601 end"), description: str("Description"), location: str("Location"), attendees: { type: "array", items: { type: "string" }, description: "Guest emails (Google only)" }, notifyGuests: { type: "boolean", description: "Email guests about the event (default false)" }, calendarId: str("Google calendar id (default primary)") }, ["summary", "start", "end"]),
  tool("calendar_delete", "Delete one calendar event by id. APPROVAL REQUIRED. Guests are not notified.", { id: str("Event id"), calendarId: str("Google calendar id (default primary)") }, ["id"]),
  tool("drive_search", "Search Google Drive files by name.", { query: str("Name contains…"), limit: { type: "integer", minimum: 1, maximum: 100 } }),
  tool("drive_read", "Read a Drive file's metadata and (for text files) content.", { id: str("File id") }, ["id"]),
  tool("drive_create", "Create a Drive file, optionally with text content.", { name: str("File name"), content: str("Text content"), mimeType: str("MIME type (default text/plain)") }, ["name"]),
  tool("drive_delete", "Trash a Drive file by id. APPROVAL REQUIRED. Never permanent.", { id: str("File id") }, ["id"]),
  tool("repo_search", "Search GitHub repositories by query. Returns full_name, name, owner, description, html_url.", { query: str("Search query"), limit: { type: "integer", minimum: 1, maximum: 50 } }),
  tool("repo_read", "Read one GitHub repository by owner and repo name.", { owner: str("Repository owner"), repo: str("Repository name") }, ["owner", "repo"]),
  tool("issue_list", "List issues in a GitHub repository (default: open).", { owner: str("Repository owner"), repo: str("Repository name"), state: { type: "string", enum: ["open", "closed", "all"], description: "Issue state (default open)" }, labels: str("Comma-separated label filter"), limit: { type: "integer", minimum: 1, maximum: 50 } }, ["owner", "repo"]),
  tool("issue_create", "Create a GitHub issue. APPROVAL REQUIRED.", { owner: str("Repository owner"), repo: str("Repository name"), title: str("Issue title"), body: str("Issue body") }, ["owner", "repo", "title"]),
  tool("pr_list", "List pull requests in a GitHub repository (default: open).", { owner: str("Repository owner"), repo: str("Repository name"), state: { type: "string", enum: ["open", "closed", "all"], description: "PR state (default open)" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, ["owner", "repo"]),
  tool("pr_create", "Create a GitHub pull request. APPROVAL REQUIRED.", { owner: str("Repository owner"), repo: str("Repository name"), title: str("PR title"), body: str("PR body"), head: str("Source branch"), base: str("Target branch") }, ["owner", "repo", "title", "head", "base"]),
  tool("repo_list", "List your GitHub repositories (repo picker), most recently updated first. Returns full_name, private, default_branch, language, open_issues_count.", { limit: { type: "integer", minimum: 1, maximum: 100 } }),
  tool("pr_read", "Read one GitHub pull request: state, mergeable, diff stats, head/base refs and SHAs.", { owner: str("Repository owner"), repo: str("Repository name"), pr: { type: "integer", description: "Pull request number" } }, ["owner", "repo", "pr"]),
  tool("pr_checks", "CI verdict for a pull request: check-runs + commit statuses summarized as passing/failing/pending/none with counts. Use before claiming a PR is green or merging.", { owner: str("Repository owner"), repo: str("Repository name"), pr: { type: "integer", description: "Pull request number" } }, ["owner", "repo", "pr"]),
  tool("issue_read", "Read one GitHub issue including body and labels.", { owner: str("Repository owner"), repo: str("Repository name"), issue: { type: "integer", description: "Issue number" } }, ["owner", "repo", "issue"]),
  tool("issue_comment", "Comment on a GitHub issue or pull request. APPROVAL REQUIRED.", { owner: str("Repository owner"), repo: str("Repository name"), issue: { type: "integer", description: "Issue or PR number" }, body: str("Comment body (markdown)") }, ["owner", "repo", "issue", "body"]),
  tool("actions_list", "List recent GitHub Actions workflow runs for a repository (deploy/CI status).", { owner: str("Repository owner"), repo: str("Repository name"), branch: str("Filter by branch"), limit: { type: "integer", minimum: 1, maximum: 50 } }, ["owner", "repo"]),
  tool("pr_merge", "Merge a GitHub pull request. APPROVAL REQUIRED.", { owner: str("Repository owner"), repo: str("Repository name"), pr: { type: "integer", description: "Pull request number" }, commit_title: str("Merge commit title") }, ["owner", "repo", "pr"]),
];

/** Mounted on its own in every run; needs no connected account. */
const WEB_TOOLS = [
  { name: "web_search", description: "Search the web. Returns titles, links and extracts. Follow with web_read for the page itself.",
    inputSchema: { type: "object", properties: { query: str("What to search for"), count: { type: "integer", minimum: 1, maximum: 10 } }, required: ["query"], additionalProperties: false } },
  { name: "web_read", description: "Read a public web page or text file as plain text. Long pages come in slices: use find to jump to a passage, or offset with the returned nextOffset.",
    inputSchema: { type: "object", properties: { url: str("Full URL"), find: str("Jump to this text"), offset: { type: "integer", minimum: 0 }, chars: { type: "integer", minimum: 500, maximum: 20000 } }, required: ["url"], additionalProperties: false } },
];
const WEB_ONLY = process.env.WINKIT_TOOLSET === "web";

async function callAction(connector, action, args, fetchImpl = fetch) {
  if (typeof connector !== "string" || !connector || typeof action !== "string" || !action) throw new Error("connector and action are required");
  let res;
  try {
    res = await fetchImpl(BASE + "/connectors/action", {
      method: "POST",
      // Runner mode has no VM secret-bridge injecting the proxy token; the
      // daemon references the agent-held token into this env by name. In VM
      // mode the var is absent and the bridge injects as before.
      headers: { "content-type": "application/json", ...(process.env.WINKIT_PROXY_TOKEN ? { "x-winkit-proxy-token": process.env.WINKIT_PROXY_TOKEN } : {}) },
      body: JSON.stringify({ connector, action, args: args ?? {} }),
      signal: AbortSignal.timeout(60_000),
      redirect: "error",
    });
  } catch (e) {
    if (e && e.name === "TimeoutError") throw new Error("connector request timed out after 60s");
    throw new Error("connector proxy unreachable");
  }
  const j = await res.json().catch(() => null);
  if (!res.ok || !j || j.ok !== true) {
    const detail = j && typeof j.error === "string" ? redactErrorText(j.error) : "";
    throw new Error(detail || "connector action failed (HTTP " + res.status + ")");
  }
  return j.result;
}

async function callTool(name, args = {}, fetchImpl = fetch) {
  const mapped = TOOL_MAP[name];
  if (!mapped) throw new Error("unknown tool " + name);
  const [defaultConnector, action] = mapped;
  const connector = typeof args.provider === "string" && args.provider ? args.provider : defaultConnector;
  if (!ALLOWED_PROVIDERS.has(connector)) throw new Error("unsupported connector provider for this tool");
  const prefix = String(name).split("_")[0];
  const compatible = PROVIDERS_BY_PREFIX[prefix] || [];
  if (!compatible.includes(connector)) throw new Error("provider cannot be used for this tool");
  const { provider, ...rest } = args;
  const defn = [...TOOLS, ...WEB_TOOLS].find((t) => t.name === name);
  for (const key of (defn && defn.inputSchema && defn.inputSchema.required) || []) {
    const v = rest[key];
    if (v === undefined || v === null || (typeof v === "string" && !v.trim())) throw new Error(name + " needs " + key);
  }
  if (name === "web_read") rest.slice = true;
  const result = await callAction(connector, action, rest, fetchImpl);
  // Page and search text reads better, and costs less, as text than as escaped JSON.
  if (connector === "web" && result && typeof result.text === "string") {
    const { text, ...meta } = result;
    return JSON.stringify(meta) + "\n\n" + text;
  }
  return result;
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
function negotiateProtocolVersion(requested) {
  return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];
}
const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");

async function handle(msg) {
  if (msg.id === undefined || msg.id === null) return;
  const id = msg.id;
  if (msg.method === "initialize") return out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: WEB_ONLY ? "winkit-web" : "winkit-connectors", version: "1.0.0" } } });
  if (msg.method === "tools/list") return out({ id, result: { tools: WEB_ONLY ? WEB_TOOLS : TOOLS } });
  if (msg.method === "ping") return out({ id, result: {} });
  if (msg.method === "tools/call") {
    const p = msg.params || {};
    const a = p.arguments && typeof p.arguments === "object" ? p.arguments : {};
    try {
      if (WEB_ONLY !== /^web_/.test(String(p.name))) throw new Error("unknown tool " + p.name);
      const r = await callTool(p.name, a);
      return out({ id, result: { content: [{ type: "text", text: typeof r === "string" ? r : JSON.stringify(r) }] } });
    } catch (e) {
      const text = redactErrorText((e && e.message) || e) || "connector action failed";
      return out({ id, result: { isError: true, content: [{ type: "text", text }] } });
    }
  }
  out({ id, error: { code: -32601, message: "method not found" } });
}

let buf = "";
if (require.main === module) process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (line) {
      try {
        Promise.resolve(handle(JSON.parse(line))).catch(() => {});
      } catch (e) {
        out({ id: null, error: { code: -32700, message: "parse error" } });
      }
    }
  }
});

module.exports = { TOOLS, WEB_TOOLS, TOOL_MAP, callTool, callAction, negotiateProtocolVersion, resolveProxyBase, redactErrorText, BASE };
