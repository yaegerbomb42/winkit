#!/usr/bin/env node
// winkit-connectors MCP (built-in). Email/calendar/files tools for Gmail, Google
// Calendar/Drive, IMAP/SMTP and CalDAV. This server holds no credentials: every call is
// POSTed to the host secret-proxy bridge (/connectors/action), where the daemon executes
// it with vault credentials and writes a redacted audit entry to the trajectory.
// Sends and deletes are approval-gated by the PreToolUse hook (tool-name classification).
"use strict";

const BASE = (process.env.WINKIT_PROXY_BASE || "http://127.0.0.1:8787").replace(/\/$/, "");

/** tool name -> [connector, action]. Connector may be overridden per call (provider arg). */
const TOOL_MAP = {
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
  tool("pr_merge", "Merge a GitHub pull request. APPROVAL REQUIRED.", { owner: str("Repository owner"), repo: str("Repository name"), pr: { type: "integer", description: "Pull request number" }, commit_title: str("Merge commit title") }, ["owner", "repo", "pr"]),
];

async function callAction(connector, action, args, fetchImpl = fetch) {
  const res = await fetchImpl(BASE + "/connectors/action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ connector, action, args }),
    signal: AbortSignal.timeout(60_000),
  });
  const j = await res.json().catch(() => null);
  if (!res.ok || !j || j.ok !== true) throw new Error((j && j.error) || "connector action failed (HTTP " + res.status + ")");
  return j.result;
}

async function callTool(name, args = {}, fetchImpl = fetch) {
  const mapped = TOOL_MAP[name];
  if (!mapped) throw new Error("unknown tool " + name);
  const [defaultConnector, action] = mapped;
  const connector = typeof args.provider === "string" && args.provider ? args.provider : defaultConnector;
  const { provider, ...rest } = args;
  return callAction(connector, action, rest, fetchImpl);
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
function negotiateProtocolVersion(requested) {
  return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1];
}
const out = (m) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: "2.0" }, m)) + "\n");

async function handle(msg) {
  if (msg.id === undefined || msg.id === null) return;
  const id = msg.id;
  if (msg.method === "initialize") return out({ id, result: { protocolVersion: negotiateProtocolVersion(msg.params && msg.params.protocolVersion), capabilities: { tools: {} }, serverInfo: { name: "winkit-connectors", version: "1.0.0" } } });
  if (msg.method === "tools/list") return out({ id, result: { tools: TOOLS } });
  if (msg.method === "ping") return out({ id, result: {} });
  if (msg.method === "tools/call") {
    const p = msg.params || {};
    const a = p.arguments && typeof p.arguments === "object" ? p.arguments : {};
    try {
      const r = await callTool(p.name, a);
      return out({ id, result: { content: [{ type: "text", text: JSON.stringify(r) }] } });
    } catch (e) {
      return out({ id, result: { isError: true, content: [{ type: "text", text: String((e && e.message) || e) }] } });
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
      } catch (e) {}
    }
  }
});

module.exports = { TOOLS, TOOL_MAP, callTool, callAction, negotiateProtocolVersion };
