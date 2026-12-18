/**
 * Connector registry for the Connectors UI (isomorphic, no secrets).
 *
 * A connector is a service or MCP server the agent can use. Built-in service connectors expose a
 * credential as an environment variable to the agent (through the host vault + secret bridge);
 * MCP connectors are registered as Claude Code MCP servers and discovered on demand at runtime.
 */

export const CONNECTOR_CATEGORIES = ["Productivity", "Developer", "Communication", "Data & Web", "Custom"] as const;
export type ConnectorCategory = (typeof CONNECTOR_CATEGORIES)[number];

export type ConnectorField = {
  /** Environment variable (or vault key) the value is stored under. */
  name: string;
  label: string;
  placeholder?: string;
  help?: string;
  secret: boolean;
};

export type ConnectorDefinition = {
  id: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  /** Short monogram shown when no icon is available. */
  monogram: string;
  /** Accent colour for the monogram tile. */
  color: string;
  fields: ConnectorField[];
  /** Legacy settings key used before secrets moved to the host vault. */
  legacy?: string;
  /** MCP server enabled together with this connector (MCP_CATALOG id). */
  mcpId?: string;
  /** Keyless connectors connect with one click. */
  keyless: boolean;
  builtin?: boolean;
};

export const BUILTIN_CONNECTORS: ConnectorDefinition[] = [
  { id: "conn:workspace", name: "Workspace", description: "Files in the VM workspace at /workspace.", category: "Developer", monogram: "WS", color: "#94a3b8", fields: [], keyless: true, builtin: true },
  {
    id: "conn:github",
    name: "GitHub",
    description: "Clone, read and push repositories; use gh through the host proxy.",
    category: "Developer",
    monogram: "GH",
    color: "#e6edf3",
    fields: [{ name: "GH_TOKEN", label: "Personal access token", placeholder: "github_pat_…", help: "Fine-grained token with access to the repositories Winkit should use.", secret: true }],
    legacy: "GH_TOKEN",
    keyless: false,
  },
  {
    id: "conn:vercel",
    name: "Vercel",
    description: "Inspect projects, deployments and logs.",
    category: "Developer",
    monogram: "▲",
    color: "#f8fafc",
    fields: [{ name: "VERCEL_TOKEN", label: "Access token", placeholder: "Vercel token", help: "Create one under Vercel → Account Settings → Tokens.", secret: true }],
    legacy: "VERCEL_TOKEN",
    keyless: false,
  },
  {
    id: "conn:slack",
    name: "Slack",
    description: "Read channels, draft messages, and bridge Slack threads to Winkit sessions.",
    category: "Communication",
    monogram: "SL",
    color: "#e879f9",
    fields: [
      { name: "SLACK_BOT_TOKEN", label: "Bot token", placeholder: "xoxb-…", help: "Bot User OAuth Token from your Slack app.", secret: true },
      {
        name: "SLACK_SIGNING_SECRET",
        label: "Signing secret",
        placeholder: "Signing secret",
        help: "Slack app → Basic Information → App Credentials. Verifies inbound Events API and slash-command requests.",
        secret: true,
      },
    ],
    legacy: "SLACK_BOT_TOKEN",
    keyless: false,
  },
  {
    id: "conn:telegram",
    name: "Telegram",
    description: "Message Winkit from Telegram. The daemon long-polls (no public webhook). Unknown chats are denied.",
    category: "Communication",
    monogram: "TG",
    color: "#38bdf8",
    fields: [
      { name: "TELEGRAM_BOT_TOKEN", label: "Bot token", placeholder: "123456:ABC…", help: "From BotFather. Stored only in the host vault; the daemon long-polls getUpdates and never puts the token in the agent environment.", secret: true },
      { name: "TELEGRAM_ALLOWED_CHATS", label: "Allowed chat ids", placeholder: "123456789", help: "Comma-separated Telegram chat ids. Empty denies everyone. The first allowed chat becomes the owner until you revoke it.", secret: false },
      { name: "TELEGRAM_OWNER_CHAT_ID", label: "Owner chat id (optional)", placeholder: "123456789", help: "Locks the bot to this private chat. Group chats are always denied. Leave blank to claim the first allowed private chat.", secret: false },
      { name: "TELEGRAM_OWNER_USER_ID", label: "Owner user id (optional)", placeholder: "123456789", help: "Locks the bot to this Telegram user id on messages and Approve/Deny buttons. Claimed automatically with the owner chat.", secret: false },
      { name: "TELEGRAM_REVOKED", label: "Revoke (1 to lock out)", placeholder: "1", help: "Set to 1 to revoke the owner. Clear it to restore the same owner.", secret: false },
    ],
    keyless: false,
  },
  {
    id: "conn:linear",
    name: "Linear",
    description: "Look up and update issues and projects.",
    category: "Productivity",
    monogram: "LN",
    color: "#818cf8",
    fields: [{ name: "LINEAR_API_KEY", label: "API key", placeholder: "lin_api_…", help: "Personal API key from Linear → Settings → Security & access.", secret: true }],
    legacy: "LINEAR_API_KEY",
    keyless: false,
  },
  {
    id: "conn:notion",
    name: "Notion",
    description: "Search and edit pages and databases shared with the integration.",
    category: "Productivity",
    monogram: "N",
    color: "#f1f5f9",
    fields: [{ name: "NOTION_TOKEN", label: "Integration token", placeholder: "ntn_…", help: "Internal integration secret; share the pages it should access.", secret: true }],
    legacy: "NOTION_TOKEN",
    keyless: false,
  },
  {
    id: "conn:browser-use",
    name: "Browser Use Cloud",
    description: "Parallel headless web research in cloud browsers.",
    category: "Data & Web",
    monogram: "BU",
    color: "#5eead4",
    fields: [{ name: "BROWSER_USE_API_KEY", label: "API key", placeholder: "bu_…", help: "API key from the Browser Use dashboard.", secret: true }],
    legacy: "browserUseKey",
    keyless: false,
  },

  {
    id: "conn:web",
    name: "Web",
    description: "Fetch public web pages as readable text and search the web. Fetches are SSRF-filtered host-side (private/loopback/metadata hosts refused, redirects re-validated); search needs an optional Brave Search API key and is live-unverified until used.",
    category: "Data & Web",
    monogram: "WB",
    color: "#22d3ee",
    fields: [{ name: "BRAVE_SEARCH_API_KEY", label: "Brave Search API key (optional)", placeholder: "Brave Search subscription token", help: "Only needed for web.search; web.fetch works without it. Create one in the Brave Search API dashboard. Stored in the host vault and never exposed to the agent.", secret: true }],
    keyless: true,
  },

  {
    id: "conn:gmail",
    name: "Gmail",
    description: "Search and read mail, create drafts, and send with your approval. Scopes: gmail.readonly + gmail.compose + gmail.send (no permanent delete).",
    category: "Communication",
    monogram: "GM",
    color: "#f87171",
    fields: [
      { name: "GOOGLE_REFRESH_TOKEN", label: "OAuth refresh token", placeholder: "1//0…", help: "From your own Google Cloud OAuth client (Desktop app). Stored only in the host vault; the daemon exchanges it for short-lived access tokens host-side.", secret: true },
      { name: "GOOGLE_CLIENT_ID", label: "OAuth client ID", placeholder: "….apps.googleusercontent.com", help: "Your Google Cloud OAuth client ID.", secret: true },
      { name: "GOOGLE_CLIENT_SECRET", label: "OAuth client secret", placeholder: "GOCSPX-…", help: "Your Google Cloud OAuth client secret.", secret: true },
      { name: "GOOGLE_ACCESS_TOKEN", label: "Access token (optional, short-lived)", placeholder: "ya29.…", help: "Optional: a current access token instead of a refresh token. Expires within the hour.", secret: true },
    ],
    keyless: false,
  },
  {
    id: "conn:gcal",
    name: "Google Calendar",
    description: "Read events and create events (guest notifications only when you ask). Scope: calendar.events. Shares the Google OAuth bundle with Gmail/Drive.",
    category: "Productivity",
    monogram: "GC",
    color: "#60a5fa",
    fields: [
      { name: "GOOGLE_REFRESH_TOKEN", label: "OAuth refresh token", placeholder: "1//0…", help: "From your own Google Cloud OAuth client (Desktop app). Stored only in the host vault; the daemon exchanges it for short-lived access tokens host-side.", secret: true },
      { name: "GOOGLE_CLIENT_ID", label: "OAuth client ID", placeholder: "….apps.googleusercontent.com", help: "Your Google Cloud OAuth client ID.", secret: true },
      { name: "GOOGLE_CLIENT_SECRET", label: "OAuth client secret", placeholder: "GOCSPX-…", help: "Your Google Cloud OAuth client secret.", secret: true },
      { name: "GOOGLE_ACCESS_TOKEN", label: "Access token (optional, short-lived)", placeholder: "ya29.…", help: "Optional: a current access token instead of a refresh token. Expires within the hour.", secret: true },
    ],
    keyless: false,
  },
  {
    id: "conn:gdrive",
    name: "Google Drive",
    description: "Search, read and create files; deletes go to trash with your approval. Scope: drive.file (only files Winkit creates/opens) or drive.readonly.",
    category: "Data & Web",
    monogram: "GD",
    color: "#fbbf24",
    fields: [
      { name: "GOOGLE_REFRESH_TOKEN", label: "OAuth refresh token", placeholder: "1//0…", help: "From your own Google Cloud OAuth client (Desktop app). Stored only in the host vault; the daemon exchanges it for short-lived access tokens host-side.", secret: true },
      { name: "GOOGLE_CLIENT_ID", label: "OAuth client ID", placeholder: "….apps.googleusercontent.com", help: "Your Google Cloud OAuth client ID.", secret: true },
      { name: "GOOGLE_CLIENT_SECRET", label: "OAuth client secret", placeholder: "GOCSPX-…", help: "Your Google Cloud OAuth client secret.", secret: true },
      { name: "GOOGLE_ACCESS_TOKEN", label: "Access token (optional, short-lived)", placeholder: "ya29.…", help: "Optional: a current access token instead of a refresh token. Expires within the hour.", secret: true },
    ],
    keyless: false,
  },
  {
    id: "conn:imap",
    name: "Email (IMAP/SMTP)",
    description: "Any non-Google mailbox: IMAP read/search + SMTP send with your approval. Credentials stay in the host vault; the daemon connects host-side.",
    category: "Communication",
    monogram: "EM",
    color: "#a78bfa",
    fields: [
      { name: "IMAP_HOST", label: "IMAP host", placeholder: "imap.example.com", help: "TLS IMAP server (port 993 unless IMAP_PORT says otherwise).", secret: true },
      { name: "IMAP_PORT", label: "IMAP port (optional)", placeholder: "993", secret: true },
      { name: "IMAP_USER", label: "Username / email", placeholder: "you@example.com", secret: true },
      { name: "IMAP_PASSWORD", label: "Password / app password", placeholder: "App password", help: "Use an app password where your provider supports one.", secret: true },
      { name: "SMTP_HOST", label: "SMTP host", placeholder: "smtp.example.com", help: "TLS SMTP server (port 465 unless SMTP_PORT says otherwise).", secret: true },
      { name: "SMTP_PORT", label: "SMTP port (optional)", placeholder: "465", secret: true },
      { name: "SMTP_USER", label: "SMTP username (optional)", placeholder: "Defaults to IMAP username", secret: true },
      { name: "SMTP_PASSWORD", label: "SMTP password (optional)", placeholder: "Defaults to IMAP password", secret: true },
    ],
    keyless: false,
  },
  {
    id: "conn:caldav",
    name: "Calendar (CalDAV)",
    description: "Any CalDAV calendar (Fastmail, iCloud, Nextcloud…): read and create events host-side with vault credentials.",
    category: "Productivity",
    monogram: "CD",
    color: "#34d399",
    fields: [
      { name: "CALDAV_URL", label: "CalDAV calendar URL", placeholder: "https://caldav.example.com/calendars/you/personal/", help: "The calendar collection URL from your provider.", secret: true },
      { name: "CALDAV_USER", label: "Username", placeholder: "you@example.com", secret: true },
      { name: "CALDAV_PASSWORD", label: "Password / app password", placeholder: "App password", secret: true },
    ],
    keyless: false,
  },
  { id: "mcp:filesystem", name: "Filesystem", description: "Structured file operations inside /workspace.", category: "Developer", monogram: "FS", color: "#7dd3fc", fields: [], mcpId: "filesystem", keyless: true },
  { id: "mcp:memory", name: "Memory", description: "Knowledge-graph memory the agent can write and recall.", category: "Productivity", monogram: "ME", color: "#c4b5fd", fields: [], mcpId: "memory", keyless: true },
  { id: "mcp:sequential-thinking", name: "Sequential Thinking", description: "Step-by-step reasoning scratchpad for complex tasks.", category: "Productivity", monogram: "ST", color: "#fcd34d", fields: [], mcpId: "sequential-thinking", keyless: true },
  { id: "mcp:context7", name: "Context7", description: "Up-to-date library documentation lookup.", category: "Data & Web", monogram: "C7", color: "#6ee7b7", fields: [], mcpId: "context7", keyless: true },
  {
    id: "mcp:github",
    name: "GitHub MCP",
    description: "GitHub tools (issues, pull requests, code search) over MCP.",
    category: "Developer",
    monogram: "GH",
    color: "#e6edf3",
    fields: [{ name: "GH_TOKEN", label: "Personal access token", placeholder: "github_pat_…", help: "Uses the same token as the GitHub connector.", secret: true }],
    legacy: "GH_TOKEN",
    mcpId: "github",
    keyless: false,
  },
];

/** Service connectors whose tokens stay in the host vault behind the secret proxy. */
export const SERVICE_CONNECTOR_IDS: Record<string, string> = {
  "conn:github": "github",
  "mcp:github": "github",
  "conn:slack": "slack",
  "conn:telegram": "telegram",
  "conn:linear": "linear",
  "conn:notion": "notion",
  "conn:vercel": "vercel",
  "conn:browser-use": "browseruse",
  "conn:web": "web",
  "conn:gmail": "gmail",
  "conn:gcal": "gcal",
  "conn:gdrive": "gdrive",
  "conn:imap": "imap",
  "conn:caldav": "caldav",
};

/** Google connectors share one OAuth bundle: a bundle saved under any of them serves all three. */
export const GOOGLE_CONNECTOR_IDS = ["conn:gmail", "conn:gcal", "conn:gdrive"];

export const serviceOfConnector = (id: string): string | null => SERVICE_CONNECTOR_IDS[id] ?? null;

/** Live credential check result from the host daemon (POST /connectors/test). Never carries the token. */
export type ConnectorVerification = {
  service: string | null;
  status: "verified" | "invalid" | "unchecked";
  detail: string;
  checkedAt: string;
};

export const VERIFICATION_LABEL: Record<ConnectorVerification["status"], string> = {
  verified: "Verified",
  invalid: "Invalid token",
  unchecked: "Unchecked",
};

export type ConnectorStatus = "connected" | "needs-auth" | "disabled";

export const STATUS_LABEL: Record<ConnectorStatus, string> = {
  connected: "Connected",
  "needs-auth": "Needs Auth",
  disabled: "Disabled",
};

/** Host-side (daemon vault) state returned by GET /connectors. Never includes secret values. */
export type ConnectorHostState = {
  workspaceId: string;
  items: Record<string, { id: string; enabled: boolean; secrets: Record<string, { hasSecret: boolean; fingerprint: string | null }>; updatedAt: string | null }>;
  custom: CustomMcpRecord[];
};

export type CustomMcpRecord = {
  id: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  transport: "stdio" | "http" | "sse";
  command?: string;
  args?: string[];
  url?: string;
  enabled: boolean;
  secretEnv: string[];
  secretHeaders: string[];
  hasSecrets: boolean;
  secretCount: number;
  updatedAt?: string;
  createdAt?: string;
};

export type LegacyConnectorSettings = { connectors: Record<string, string>; browserUseKey: string; mcpEnabled: string[] };

/** Legacy plaintext value still sitting in browser settings (pre-vault), if any. */
export function legacySecret(def: ConnectorDefinition, s: LegacyConnectorSettings): string {
  if (!def.legacy) return "";
  if (def.legacy === "browserUseKey") return s.browserUseKey || "";
  return s.connectors?.[def.legacy] || "";
}

export function connectorHasCredential(def: ConnectorDefinition, host: ConnectorHostState | null, s: LegacyConnectorSettings): boolean {
  if (def.keyless) return true;
  const item = host?.items[def.id];
  if (def.fields.some((f) => item?.secrets[f.name]?.hasSecret)) return true;
  // GitHub MCP shares the GitHub connector credential.
  if (def.id === "mcp:github" && host?.items["conn:github"]?.secrets.GH_TOKEN?.hasSecret) return true;
  if (def.id === "conn:github" && host?.items["mcp:github"]?.secrets.GH_TOKEN?.hasSecret) return true;
  if (GOOGLE_CONNECTOR_IDS.includes(def.id) && GOOGLE_CONNECTOR_IDS.some((id) => host?.items[id]?.secrets.GOOGLE_REFRESH_TOKEN?.hasSecret || host?.items[id]?.secrets.GOOGLE_ACCESS_TOKEN?.hasSecret)) return true;
  return !!legacySecret(def, s);
}

export function connectorEnabled(def: ConnectorDefinition, host: ConnectorHostState | null, s: LegacyConnectorSettings): boolean {
  if (def.builtin) return true;
  const item = host?.items[def.id];
  if (item) return item.enabled;
  if (def.mcpId) return s.mcpEnabled.includes(def.mcpId);
  return true;
}

/** True when the connector has been added (credential saved, enabled, or explicitly toggled). */
export function connectorAdded(def: ConnectorDefinition, host: ConnectorHostState | null, s: LegacyConnectorSettings): boolean {
  if (def.builtin) return true;
  if (host?.items[def.id]) return true;
  if (def.mcpId) return s.mcpEnabled.includes(def.mcpId);
  return connectorHasCredential(def, host, s);
}

export function connectorStatus(def: ConnectorDefinition, host: ConnectorHostState | null, s: LegacyConnectorSettings): ConnectorStatus {
  if (!connectorEnabled(def, host, s)) return "disabled";
  if (!connectorHasCredential(def, host, s)) return "needs-auth";
  return "connected";
}

export function matchesConnectorQuery(c: { name: string; description?: string; category?: string }, query: string): boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const hay = (c.name + " " + (c.description ?? "") + " " + (c.category ?? "")).toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

export const monogramOf = (name: string) =>
  name
    .replace(/[^a-z0-9 ]/gi, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

/* ───────────── custom MCP form ───────────── */

export type CustomMcpDraft = {
  name: string;
  description: string;
  transport: "stdio" | "http" | "sse";
  command: string;
  args: string;
  url: string;
  /** One NAME=value per line. */
  env: string;
  /** One Header: value per line. */
  headers: string;
};

export const EMPTY_CUSTOM_DRAFT: CustomMcpDraft = { name: "", description: "", transport: "stdio", command: "npx", args: "", url: "", env: "", headers: "" };

export function parseKeyValueLines(text: string, sep: "=" | ":"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf(sep);
    if (i <= 0) throw new Error("expected NAME" + sep + " value: " + line.slice(0, 40));
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

export const CUSTOM_STDIO_COMMANDS = ["npx", "node", "python", "python3", "uvx", "uv", "docker", "bunx", "deno"];

/** Client-side validation mirroring the daemon; returns an error string or null. */
export function validateCustomDraft(d: CustomMcpDraft): string | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(d.name.trim())) return "Name must use letters, digits, dot, dash or underscore.";
  if (["computer", "browser-local", "browser-cloud", "winkit-plugins", "winkit-contexts"].includes(d.name.trim())) return "That name is reserved for a built-in server.";
  if (d.transport === "stdio") {
    if (!CUSTOM_STDIO_COMMANDS.includes(d.command.trim())) return "Choose a supported command (npx, node, python3, uvx, docker…).";
  } else {
    try {
      const u = new URL(d.url.trim());
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
      if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) return "Remote servers must use HTTPS (http is allowed for localhost).";
    } catch {
      return "Enter a valid server URL.";
    }
  }
  try {
    for (const k of Object.keys(parseKeyValueLines(d.env, "="))) if (!/^[A-Z_][A-Z0-9_]{0,80}$/.test(k)) return "Invalid env name " + k + " (use UPPER_SNAKE_CASE).";
    for (const k of Object.keys(parseKeyValueLines(d.headers, ":"))) if (!/^[A-Za-z0-9-]{1,80}$/.test(k)) return "Invalid header name " + k + ".";
  } catch (e) {
    return (e as Error).message;
  }
  return null;
}

/* ───────────── max context per turn ───────────── */

export const CONTEXT_BUDGET_PRESETS = [32_000, 64_000, 128_000, 200_000] as const;
export const MIN_CONTEXT_BUDGET = 1_000;
export const MAX_CONTEXT_BUDGET = 1_000_000;

/** Parses a user-entered budget such as "96k", "96,000" or "96000"; null when invalid. */
export function parseContextBudget(input: string): number | null {
  const raw = input.trim().toLowerCase().replace(/[,\s_]/g, "");
  const m = raw.match(/^(\d+(?:\.\d+)?)(k?)$/);
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "k" ? 1000 : 1);
  if (!Number.isFinite(n) || n < MIN_CONTEXT_BUDGET || n > MAX_CONTEXT_BUDGET) return null;
  return Math.round(n);
}

export const formatContextBudget = (n: number) => (n % 1000 === 0 ? n / 1000 + "k" : n.toLocaleString("en-US"));
