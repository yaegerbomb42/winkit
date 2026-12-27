import type { Settings } from "./settings";
import { parsePlanItems, planSummary, type PlanItem } from "./planCard";
import { parseFileEdit, type FileEdit } from "./changedFiles";
import { skillPackCatalogGroups } from "./skillPacks/registry";

export { STARTER_SKILLS, type SkillDef } from "./skills";

export type Group<T> = { label: string; items: T[] };

export type ToolDef = { id: string; label: string; needs?: "browserUse" };
export const TOOL_GROUPS: Group<ToolDef>[] = [
  {
    label: "Desktop",
    items: [
      { id: "tool:computer", label: "Computer Use" },
      { id: "tool:browser", label: "Browser Use", needs: "browserUse" },
    ],
  },
  {
    label: "System",
    items: [
      { id: "tool:bash", label: "Bash" },
      { id: "tool:files", label: "Files" },
      { id: "tool:search", label: "Search" },
    ],
  },
  {
    label: "Agent",
    items: [
      { id: "tool:web", label: "Web" },
      { id: "tool:agent", label: "Subagents" },
      { id: "tool:plan", label: "Plan" },
    ],
  },
];

export type ConnectorDef = { id: string; label: string; env?: string; pattern: RegExp };
export const CONNECTOR_GROUPS: Group<ConnectorDef>[] = [
  {
    label: "Local",
    items: [{ id: "conn:workspace", label: "Workspace", pattern: /\/workspace/ }],
  },
  {
    label: "Cloud",
    items: [
      { id: "conn:github", label: "GitHub", env: "GH_TOKEN", pattern: /\bgh\b|github\.com|GH_TOKEN|GITHUB_TOKEN/i },
      { id: "conn:browser-use", label: "Browser Use", pattern: /browser-use/i },
      { id: "conn:slack", label: "Slack", env: "SLACK_BOT_TOKEN", pattern: /slack/i },
      { id: "conn:linear", label: "Linear", env: "LINEAR_API_KEY", pattern: /linear/i },
      { id: "conn:notion", label: "Notion", env: "NOTION_TOKEN", pattern: /notion/i },
      { id: "conn:vercel", label: "Vercel", env: "VERCEL_TOKEN", pattern: /\bvercel\b/i },
    ],
  },
];
export const CONNECTORS = CONNECTOR_GROUPS.flatMap((g) => g.items);

/**
 * Verified Skill Packs surfaced in the catalog. Packs register themselves in
 * skillPacks/registry, so a new vertical appears here (and in the API) with no
 * catalog edit.
 */
export const SKILL_PACK_GROUPS: Group<{ id: string; label: string; description: string }>[] = skillPackCatalogGroups();

export type McpDef = { id: string; needs?: string; config: (s: Settings) => Record<string, unknown> };
export const MCP_CATALOG: McpDef[] = [
  { id: "filesystem", config: () => ({ command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/workspace"] }) },
  { id: "memory", config: () => ({ command: "npx", args: ["-y", "@modelcontextprotocol/server-memory"] }) },
  { id: "sequential-thinking", config: () => ({ command: "npx", args: ["-y", "@modelcontextprotocol/server-sequential-thinking"] }) },
  { id: "context7", config: () => ({ command: "npx", args: ["-y", "@upstash/context7-mcp"] }) },
  {
    id: "github",
    needs: "conn:github",
    config: (s) => ({ type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer ${GH_TOKEN}" } }),
  },
];

export function customMcp(s: Settings): Record<string, unknown> {
  if (!s.mcpCustom.trim()) return {};
  try {
    const j = JSON.parse(s.mcpCustom);
    return (j.mcpServers ?? j) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function mcpServers(s: Settings): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of MCP_CATALOG) {
    if (!s.mcpEnabled.includes(m.id)) continue;
    // Credentials come from the host vault at run time; the daemon drops servers whose secret is missing or disabled.
    out[m.id] = m.config(s);
  }
  return { ...out, ...customMcp(s) };
}

export function connectorEnv(s: Settings): Record<string, string> {
  const env: Record<string, string> = {};
  for (const c of CONNECTORS) if (c.env && s.connectors[c.env]) env[c.env] = s.connectors[c.env];
  return env;
}

export const connectorReady = (s: Settings, c: ConnectorDef) =>
  c.id === "conn:workspace" ? true : c.id === "conn:browser-use" ? !!s.browserUseKey : !!(c.env && s.connectors[c.env]);

/* ── classify a tool call into catalog ids ── */

export type Classified = {
  ids: string[];
  kind: "computer" | "browser" | "tool" | "bash" | "file";
  tag: string;
  text: string;
  files: string[];
  /** Parsed checklist for plan tool calls (TodoWrite / update_plan). */
  plan?: PlanItem[];
  /** Parsed file change for edit tools (Write/Edit/MultiEdit/NotebookEdit). */
  fileEdit?: FileEdit;
};

const clip = (s: string, n = 220) => (s.length > n ? s.slice(0, n) + "…" : s);

/** Desktop steps in words: "Opened example.com, clicked b5, typed “hello”". Typed text can be private, so it is cut short. */
export function describeDesk(tool: string, input: Record<string, unknown>): string {
  if (tool === "computer_look") return "Looked at the screen" + (input.find ? ` for “${clip(String(input.find), 60)}”` : "");
  const steps = Array.isArray(input.steps) ? (input.steps as { do?: string; at?: string; to?: string; text?: string }[]) : [];
  const words = steps.filter((s) => s?.do !== "wait").map((s) => {
    const text = clip(String(s.text ?? ""), 40);
    switch (s.do) {
      case "open": return `opened ${text.replace(/^https?:\/\/(www\.)?/, "")}`;
      case "click": return `clicked ${s.at ?? ""}`;
      case "double": return `double-clicked ${s.at ?? ""}`;
      case "right": return `right-clicked ${s.at ?? ""}`;
      case "hover": return `pointed at ${s.at ?? ""}`;
      case "type": return `typed “${text}”`;
      case "key": return `pressed ${text}`;
      case "scroll": return "scrolled";
      case "drag": return `dragged ${s.at ?? ""} to ${s.to ?? ""}`;
      default: return String(s.do ?? "");
    }
  }).filter(Boolean);
  const line = words.join(", ") || "Waited";
  return line[0].toUpperCase() + line.slice(1);
}

export function classify(name: string, input: Record<string, unknown>): Classified {
  const ids = new Set<string>();
  const files: string[] = [];
  const blob = JSON.stringify(input);
  let kind: Classified["kind"] = "tool";
  let tag = name.toLowerCase();
  let text = "";
  let plan: PlanItem[] | undefined;
  let fileEdit: FileEdit | undefined;

  if (name.startsWith("mcp__")) {
    const [, server = "mcp", ...rest] = name.split("__");
    const tool = rest.join("__");
    ids.add(`mcp:${server}`);
    tag = server;
    if (server === "computer") {
      ids.add("tool:computer");
      kind = "computer";
      tag = "computer";
      const i = input as { action?: string; x?: number; y?: number; text?: string; direction?: string; to_x?: number; to_y?: number };
      text = [i.action, i.x !== undefined ? `${i.x}, ${i.y}` : "", i.to_x !== undefined ? `→ ${i.to_x}, ${i.to_y}` : "", i.direction ?? "", i.text ? `"${i.text}"` : ""].filter(Boolean).join(" ");
    } else if (server === "desk") {
      ids.add("tool:computer");
      kind = "computer";
      tag = "computer";
      text = describeDesk(tool, input);
    } else if (server === "winkit-web") {
      ids.add("tool:web");
      kind = "browser";
      tag = "web";
      const i = input as { query?: string; url?: string; find?: string };
      text = i.query ? `Searched “${clip(i.query, 120)}”` : `Read ${clip(String(i.url ?? "").replace(/^https?:\/\/(www\.)?/, ""), 120)}${i.find ? ` for “${clip(i.find, 60)}”` : ""}`;
    } else if (server === "browser-use" || server === "browser-local") {
      ids.add("tool:browser");
      if (server === "browser-use") ids.add("conn:browser-use");
      kind = "browser";
      tag = "browser";
      const i = input as { task?: string; session_id?: string };
      text = i.task ? clip(i.task) : tool.replace(/_/g, " ");
    } else {
      text = `${tool} ${clip(blob, 140)}`;
    }
    if (server === "github") ids.add("conn:github");
  } else {
    switch (name) {
      case "Bash": {
        ids.add("tool:bash");
        kind = "bash";
        tag = "bash";
        text = clip(String((input as { command?: string }).command ?? ""));
        break;
      }
      case "Read":
      case "Write":
      case "Edit":
      case "MultiEdit":
      case "NotebookEdit": {
        ids.add("tool:files");
        kind = "file";
        const p = String((input as { file_path?: string; notebook_path?: string }).file_path ?? (input as { notebook_path?: string }).notebook_path ?? "");
        if (p) files.push(p);
        fileEdit = parseFileEdit(name, input) ?? undefined;
        tag = name.toLowerCase();
        text = p;
        break;
      }
      case "Glob":
      case "Grep":
        ids.add("tool:search");
        tag = name.toLowerCase();
        text = String((input as { pattern?: string }).pattern ?? "");
        break;
      case "WebFetch":
      case "WebSearch":
        ids.add("tool:web");
        tag = name === "WebFetch" ? "fetch" : "search";
        text = String((input as { url?: string; query?: string }).url ?? (input as { query?: string }).query ?? "");
        break;
      case "Task":
        ids.add("tool:agent");
        tag = "agent";
        text = clip(String((input as { description?: string }).description ?? ""));
        break;
      case "TodoWrite":
      case "update_plan": {
        ids.add("tool:plan");
        tag = "plan";
        plan = parsePlanItems(name, input);
        text = plan.length ? planSummary(plan).headline : "plan updated";
        break;
      }
      default:
        text = clip(blob, 140);
    }
  }

  for (const c of CONNECTORS) if (c.pattern.test(blob) || (c.id === "conn:workspace" && files.some((f) => f.startsWith("/workspace")))) ids.add(c.id);
  return { ids: [...ids], kind, tag, text, files, ...(plan?.length ? { plan } : {}), ...(fileEdit ? { fileEdit } : {}) };
}
