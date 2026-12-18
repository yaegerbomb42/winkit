/**
 * Universal IDE / agent MCP bridge core (isomorphic, dependency-free).
 *
 * Exposes Winkit over the Model Context Protocol (JSON-RPC 2.0 over
 * Streamable HTTP). The route (`src/app/api/mcp/route.ts`) owns the bearer
 * token and the server-side tool handlers; this module owns the protocol
 * surface, the tool catalog and the ready-to-copy client configs.
 */

export const MCP_SERVER_NAME = "winkit";
export const MCP_SERVER_VERSION = "1.0.0";
export const MCP_PROTOCOL_VERSION = "2025-06-18";
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export const MCP_ENDPOINT_PATH = "/api/mcp";
export const MCP_BRIDGE_TOKEN_FILE = "mcp-bridge.json";
export const MCP_BRIDGE_REALM = 'Bearer realm="winkit-mcp"';

export type JsonRpcId = string | number | null;

export type JsonRpcError = { code: number; message: string; data?: unknown };

export type JsonRpcResponse = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcError;
};

export const JSONRPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

export function rpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

export function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } };
}

/* ───────────── auth helpers ───────────── */

/** Extracts a Bearer token from an Authorization header (case-insensitive scheme). */
export function parseBearerToken(header: string | null | undefined): string | null {
  const value = String(header ?? "").trim();
  const m = value.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

/** Strips credential-shaped values from error text bound for an MCP client; caps length. */
export function redactSecretText(value: unknown, maxChars = 500): string {
  let text = String(value ?? "")
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, "$1 [redacted]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|ya29\.[A-Za-z0-9_-]+|1\/\/[A-Za-z0-9_-]{8,}|GOCSPX-[A-Za-z0-9_-]+)\b/g, "[redacted]");
  text = text.replace(/\s+/g, " ").trim();
  const max = Math.max(20, Math.floor(maxChars) || 500);
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

/** Constant-time-ish comparison for bearer tokens (no early exit on prefix). */
export function bridgeTokensEqual(a: string, b: string): boolean {
  const x = String(a ?? "");
  const y = String(b ?? "");
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

/* ───────────── tool surface ───────────── */

export type McpTextContent = { type: "text"; text: string };

export type McpToolResult = {
  content: McpTextContent[];
  isError?: boolean;
  structuredContent?: unknown;
};

export type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
};

export type McpToolHandler = (args: Record<string, unknown>) => Promise<McpToolResult>;

export type McpTool = { definition: McpToolDefinition; handler: McpToolHandler };

const WORKSPACE_ID_SCHEMA = {
  type: "string",
  description: "Winkit workspace id (defaults to this bridge's workspace).",
  pattern: "^[a-z0-9][a-z0-9_-]{1,47}$",
};

/** The capabilities Winkit exposes to Cursor, Claude Code, VS Code and any other MCP client. */
export const BRIDGE_TOOL_DEFS: McpToolDefinition[] = [
  {
    name: "winkit_vm_exec",
    description: "Run a shell command inside the workspace VM and return its exit code, stdout and stderr.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run in /workspace inside the VM.", minLength: 1, maxLength: 8000 },
        timeoutMs: { type: "integer", description: "Timeout in milliseconds (1000-300000).", minimum: 1000, maximum: 300000 },
        workspaceId: WORKSPACE_ID_SCHEMA,
      },
      required: ["command"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
  {
    name: "winkit_checkpoint_create",
    description: "Snapshot the workspace with the shadow-git checkpoint engine and return the new commit sha.",
    inputSchema: {
      type: "object",
      properties: { workspaceId: WORKSPACE_ID_SCHEMA },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "winkit_checkpoint_diff",
    description: "Diff two workspace checkpoints (file stats and hunks) without changing anything.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Base checkpoint sha." },
        to: { type: "string", description: "Target checkpoint sha (defaults to the current head)." },
        path: { type: "string", description: "Limit the diff to one workspace path." },
        workspaceId: WORKSPACE_ID_SCHEMA,
      },
      required: ["from"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "winkit_checkpoint_rollback",
    description: "Restore the workspace to a checkpoint sha. Takes a safety snapshot first and refuses while a run is active.",
    inputSchema: {
      type: "object",
      properties: {
        targetSha: { type: "string", description: "Checkpoint commit sha to restore.", pattern: "^[0-9a-f]{7,64}$" },
        workspaceId: WORKSPACE_ID_SCHEMA,
      },
      required: ["targetSha"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "winkit_memory_search",
    description: "Search the workspace's long-term memory (WINKIT_MEMORY.md), short-term scratchpad and .winkit/memory notes.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words or phrase to search for.", minLength: 1, maxLength: 500 },
        limit: { type: "integer", description: "Maximum matches (1-50, default 10).", minimum: 1, maximum: 50 },
        workspaceId: WORKSPACE_ID_SCHEMA,
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "winkit_preview_status",
    description: "List the dev-server ports currently listening inside the workspace VM (preview proxies).",
    inputSchema: {
      type: "object",
      properties: { workspaceId: WORKSPACE_ID_SCHEMA },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "winkit_skill_catalog",
    description: "List the skills available in this workspace: custom SKILL.md skills plus Winkit starters.",
    inputSchema: {
      type: "object",
      properties: { workspaceId: WORKSPACE_ID_SCHEMA },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
];

export const BRIDGE_TOOL_NAMES = BRIDGE_TOOL_DEFS.map((t) => t.name);

/* ───────────── MCP protocol ───────────── */

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * Structural validation of tool arguments against the advertised input schema:
 * required fields, additionalProperties, primitive types, numeric bounds,
 * string lengths and enums. Returns an error string, or null when valid.
 * Format patterns (e.g. workspace ids) are deliberately left to the handlers,
 * which own their fallback semantics.
 */
export function validateToolArgs(definition: McpToolDefinition, args: Record<string, unknown>): string | null {
  const schema = rec(definition.inputSchema);
  const properties = rec(schema.properties);
  const required = Array.isArray(schema.required) ? schema.required.map((r) => String(r)) : [];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null) return "missing required argument: " + key;
  }
  if (Object.keys(properties).length && schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!(key in properties)) return "unexpected argument: " + key;
    }
  }
  for (const [key, raw] of Object.entries(properties)) {
    const spec = rec(raw);
    const value = args[key];
    if (value === undefined || value === null) continue;
    const type = str(spec.type);
    if (type === "string") {
      if (typeof value !== "string") return "argument " + key + " must be a string";
      const minLength = typeof spec.minLength === "number" ? spec.minLength : 0;
      const maxLength = typeof spec.maxLength === "number" ? spec.maxLength : null;
      if (value.length < minLength) return "argument " + key + " is too short";
      if (maxLength !== null && value.length > maxLength) return "argument " + key + " is too long (max " + maxLength + " chars)";
    } else if (type === "integer") {
      if (typeof value !== "number" || !Number.isInteger(value)) return "argument " + key + " must be an integer";
      if (typeof spec.minimum === "number" && value < spec.minimum) return "argument " + key + " is below the minimum of " + spec.minimum;
      if (typeof spec.maximum === "number" && value > spec.maximum) return "argument " + key + " exceeds the maximum of " + spec.maximum;
    } else if (type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) return "argument " + key + " must be a number";
      if (typeof spec.minimum === "number" && value < spec.minimum) return "argument " + key + " is below the minimum of " + spec.minimum;
      if (typeof spec.maximum === "number" && value > spec.maximum) return "argument " + key + " exceeds the maximum of " + spec.maximum;
    } else if (type === "boolean") {
      if (typeof value !== "boolean") return "argument " + key + " must be a boolean";
    } else if (type === "array") {
      if (!Array.isArray(value)) return "argument " + key + " must be an array";
    }
    if (Array.isArray(spec.enum) && !spec.enum.includes(value)) return "argument " + key + " is not an allowed value";
  }
  return null;
}

export type McpBridgeOptions = { name?: string; version?: string; instructions?: string };

/**
 * Stateless MCP server: every JSON-RPC request is handled independently, which
 * is exactly what the Streamable HTTP transport allows.
 */
export class McpBridge {
  readonly tools: McpTool[];
  private readonly name: string;
  private readonly version: string;
  private readonly instructions: string;

  constructor(tools: McpTool[], opts: McpBridgeOptions = {}) {
    this.tools = tools;
    this.name = opts.name ?? MCP_SERVER_NAME;
    this.version = opts.version ?? MCP_SERVER_VERSION;
    this.instructions = opts.instructions ?? "";
  }

  tool(name: string): McpTool | null {
    return this.tools.find((t) => t.definition.name === name) ?? null;
  }

  /** Handles one JSON-RPC message. Notifications resolve to null (no response is sent). */
  async handle(message: unknown): Promise<JsonRpcResponse | null> {
    const msg = rec(message);
    const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
    const rawId = msg.id;
    const id: JsonRpcId = typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
    const method = str(msg.method);
    if (!method) return hasId ? rpcError(id, JSONRPC_ERRORS.invalidRequest, "missing method") : null;
    const params = rec(msg.params);

    if (method === "initialize") {
      if (!hasId) return null;
      const requested = str(params.protocolVersion);
      const protocolVersion = MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSION;
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: this.name, version: this.version },
        ...(this.instructions ? { instructions: this.instructions } : {}),
      });
    }

    if (method === "notifications/initialized" || method === "notifications/cancelled" || method === "logging/setLevel") return null;

    if (method === "ping") return hasId ? rpcResult(id, {}) : null;

    if (method === "tools/list") return hasId ? rpcResult(id, { tools: this.tools.map((t) => t.definition) }) : null;

    if (method === "tools/call") {
      if (!hasId) return null;
      const name = str(params.name);
      const args = rec(params.arguments);
      const tool = this.tool(name);
      if (!tool) return rpcError(id, JSONRPC_ERRORS.invalidParams, "unknown tool: " + (name || "(missing)"));
      const invalid = validateToolArgs(tool.definition, args);
      if (invalid) return rpcError(id, JSONRPC_ERRORS.invalidParams, invalid);
      try {
        return rpcResult(id, await tool.handler(args));
      } catch (e) {
        const text = redactSecretText(e instanceof Error ? e.message : String(e)) || "tool failed";
        return rpcResult(id, { content: [{ type: "text", text: "Error: " + text }], isError: true });
      }
    }

    if (!hasId) return null;
    return rpcError(id, JSONRPC_ERRORS.methodNotFound, "method not found: " + method);
  }
}

export function createMcpBridge(tools: McpTool[], opts: McpBridgeOptions = {}): McpBridge {
  return new McpBridge(tools, opts);
}

/* ───────────── copy-ready client configs ───────────── */

export type McpClientId = "cursor" | "claude-code" | "vscode";

export type McpClientSnippet = {
  id: McpClientId;
  label: string;
  configPath: string;
  language: "json";
  snippet: string;
  note: string;
};

/** Shape returned by /api/mcp/config to the Integrations panel. */
export type McpBridgeTokenView = {
  endpoint: string;
  token: string;
  createdAt: string;
  rotatedAt: string | null;
  tools: McpToolDefinition[];
  snippets: McpClientSnippet[];
};

const pretty = (value: unknown) => JSON.stringify(value, null, 2);

/**
 * Ready-to-paste configs for the three main local MCP clients. The bearer
 * token is included because these files are the client's own credential
 * store (the UI reveals it on demand and never logs it).
 */
export function mcpClientSnippets(endpoint: string, token: string): McpClientSnippet[] {
  const auth = { Authorization: "Bearer " + token };
  const url = String(endpoint ?? "").replace(/\/+$/, "");
  const winkitServer = { url, headers: auth };
  return [
    {
      id: "cursor",
      label: "Cursor",
      configPath: "~/.cursor/mcp.json",
      language: "json",
      snippet: pretty({ mcpServers: { winkit: winkitServer } }),
      note: "Cursor → Settings → MCP → add the server, or paste this into the file.",
    },
    {
      id: "claude-code",
      label: "Claude Code",
      configPath: ".mcp.json",
      language: "json",
      snippet: pretty({ mcpServers: { winkit: { type: "http", ...winkitServer } } }),
      note: `CLI: claude mcp add --transport http winkit ${url} --header "Authorization: Bearer ${token}"`,
    },
    {
      id: "vscode",
      label: "VS Code",
      configPath: ".vscode/mcp.json",
      language: "json",
      snippet: pretty({ servers: { winkit: { type: "http", ...winkitServer } } }),
      note: "Works with GitHub Copilot Chat in VS Code (agent mode) and other MCP-aware extensions.",
    },
  ];
}
