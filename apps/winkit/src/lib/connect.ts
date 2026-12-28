import { saveConnector, saveCustomConnector, testConnector, removeConnector, removeCustomConnector } from "./connectorsClient";
import type { ConnectorHostState } from "./connectors";
import { getSettings } from "./settings";

/** Services that connect with one pasted token, and where that token comes from. */
export type Service = { id: string; name: string; field: string; does: string; from: string; looksLike?: RegExp };
export const SERVICES: readonly Service[] = [
  { id: "conn:github", name: "GitHub", field: "GH_TOKEN", does: "Repositories, issues and pull requests", from: "https://github.com/settings/personal-access-tokens/new", looksLike: /^(gh[pousr]_|github_pat_)/ },
  { id: "conn:slack", name: "Slack", field: "SLACK_BOT_TOKEN", does: "Read and post in channels", from: "https://api.slack.com/apps", looksLike: /^xoxb-/ },
  { id: "conn:notion", name: "Notion", field: "NOTION_TOKEN", does: "Pages and databases", from: "https://www.notion.so/my-integrations", looksLike: /^(ntn_|secret_)/ },
  { id: "conn:linear", name: "Linear", field: "LINEAR_API_KEY", does: "Issues and projects", from: "https://linear.app/settings/account/security", looksLike: /^lin_api_/ },
  { id: "conn:vercel", name: "Vercel", field: "VERCEL_TOKEN", does: "Deployments and domains", from: "https://vercel.com/account/settings/tokens", looksLike: /^vc[a-z]_/ },
  { id: "conn:telegram", name: "Telegram", field: "TELEGRAM_BOT_TOKEN", does: "Give tasks from your phone", from: "https://t.me/BotFather", looksLike: /^\d{8,12}:[\w-]{30,}$/ },
  { id: "conn:browser-use", name: "Browser Use", field: "BROWSER_USE_API_KEY", does: "Many browsers at once", from: "https://cloud.browser-use.com", looksLike: /^bu_/ },
  { id: "conn:web", name: "Brave Search", field: "BRAVE_SEARCH_API_KEY", does: "More web searches a day", from: "https://api-dashboard.search.brave.com", looksLike: /^BSA/ },
];

export type Found = { kind: "service"; service: Service; token: string } | { kind: "mcp"; url: string; name: string };

/** Works out what was pasted: a known token, `NAME=token`, or the address of an MCP server. */
export function recognize(raw: string): Found | null {
  const text = raw.trim().replace(/^export /, "");
  const pair = text.match(/^([A-Z][A-Z0-9_]{2,60}) ?= ?["']?([^\s"']{8,500})["']?$/);
  const token = pair ? pair[2] : text.replace(/^["']|["']$/g, "");
  if (/\s/.test(token)) return null;
  if (/^https?:\/\//i.test(token)) {
    try {
      const u = new URL(token);
      if (u.username || u.password) return null;
      const part = u.hostname.split(".").filter((p) => !/^(mcp|www|api|com|net|org|ai|io|dev|app|co)$/.test(p))[0];
      return { kind: "mcp", url: u.toString(), name: (part || "server").replace(/[^\w-]/g, "").slice(0, 40) || "server" };
    } catch { return null; }
  }
  const service = SERVICES.find((s) => (pair && s.field === pair[1]) || s.looksLike?.test(token));
  return service ? { kind: "service", service, token } : null;
}

export type Outcome = { ok: boolean; note: string; state?: ConnectorHostState };

/** Saves a token and checks it with the service; a token the service refuses is not kept. */
export async function connectService(service: Service, token: string): Promise<Outcome> {
  const s = getSettings();
  const state = await saveConnector(s, { id: service.id, secrets: { [service.field]: token }, enabled: true });
  const check = await testConnector(s, service.id);
  if (check.status === "invalid") return { ok: false, note: `${service.name} did not accept that token, so it was not kept.`, state: await removeConnector(s, service.id) };
  return { ok: true, note: check.status === "verified" ? `${service.name} connected. ${check.detail}.` : `${service.name} saved. It will be checked on first use.`, state };
}

export async function connectMcp(url: string, name: string, key: string): Promise<Outcome> {
  const state = await saveCustomConnector(getSettings(), { name, transport: "http", url, description: "Added from Connections", ...(key ? { headers: { Authorization: /^\S+ \S/.test(key) ? key : "Bearer " + key } } : {}) });
  return { ok: true, note: `${name} added. Winkit loads its tools when a task needs them.`, state };
}

const MAIL: Record<string, [imap: string, smtp: string]> = {
  "gmail.com": ["imap.gmail.com", "smtp.gmail.com"], "googlemail.com": ["imap.gmail.com", "smtp.gmail.com"],
  "icloud.com": ["imap.mail.me.com", "smtp.mail.me.com"], "me.com": ["imap.mail.me.com", "smtp.mail.me.com"],
  "yahoo.com": ["imap.mail.yahoo.com", "smtp.mail.yahoo.com"], "fastmail.com": ["imap.fastmail.com", "smtp.fastmail.com"],
};
export const mailHosts = (address: string) => MAIL[address.split("@")[1]?.toLowerCase() ?? ""] ?? null;

export async function connectMail(address: string, password: string, imap: string, smtp: string): Promise<Outcome> {
  const s = getSettings();
  const state = await saveConnector(s, { id: "conn:imap", enabled: true, secrets: { IMAP_HOST: imap, IMAP_USER: address, IMAP_PASSWORD: password, SMTP_HOST: smtp } });
  const check = await testConnector(s, "conn:imap");
  if (check.status === "invalid") return { ok: false, note: "The mail server did not accept that password. Most providers need an app password here.", state: await removeConnector(s, "conn:imap") };
  return { ok: true, note: check.status === "verified" ? "Email connected." : "Email saved, but the server could not be reached to check it.", state };
}

export type Connected = { key: string; name: string; does: string; remove: () => Promise<ConnectorHostState> };
export function connectedList(state: ConnectorHostState | null): Connected[] {
  if (!state) return [];
  const has = (id: string) => Object.values(state.items[id]?.secrets ?? {}).some((x) => x.hasSecret);
  const one = (id: string, name: string, does: string): Connected => ({ key: id, name, does, remove: () => removeConnector(getSettings(), id) });
  return [
    ...SERVICES.filter((s) => has(s.id)).map((s) => one(s.id, s.name, s.does)),
    ...(has("conn:imap") ? [one("conn:imap", "Email", "Read, draft and send")] : []),
    ...["conn:gmail", "conn:gcal", "conn:gdrive"].filter(has).map((id) => one(id, { "conn:gmail": "Gmail", "conn:gcal": "Google Calendar", "conn:gdrive": "Google Drive" }[id] ?? id, "Google account")),
    ...state.custom.map((c) => ({ key: c.id, name: c.name, does: c.url || c.description || "MCP server", remove: () => removeCustomConnector(getSettings(), c.name) })),
  ];
}
