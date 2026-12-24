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
 * string lengths, patterns and enums. Returns an error string, or null when
 * valid. Patterns are enforced here, not left to handler fallbacks: a
 * workspaceId that fails its pattern must be an error, never a silent reroute
 * of a destructive tool (vm_exec, checkpoint_rollback) to the default
 * workspace.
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
      // Own-property check: `key in properties` also matches the prototype
      // chain, so constructor/__proto__/toString slipped past the schema.
      if (!Object.prototype.hasOwnProperty.call(properties, key)) return "unexpected argument: " + key;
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
      if (typeof spec.pattern === "string" && spec.pattern) {
        let re: RegExp;
        try {
          re = new RegExp(spec.pattern);
        } catch {
          return "argument " + key + " has an invalid schema pattern";
        }
        if (!re.test(value)) return "argument " + key + " does not match the required format";
      }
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


/**
 * Lane H lazy schema discovery (opt-in): `tools/list` with
 * `{ lazy: true }` returns name+description+required/property names and
 * a stub inputSchema instead of every full schema; the full definition
 * is fetched per tool via `tools/schema { name }`. Default tools/list
 * is unchanged for existing MCP clients. The stub keeps
 * additionalProperties open because the server still validates calls
 * against the real schema — a stub must never reject valid args.
 */
export type LazyToolDefinition = McpToolDefinition & {
  _meta: { lazySchema: true; schemaBytes: number; required: string[]; propertyNames: string[] };
};
export function lazyToolDefinition(definition: McpToolDefinition): LazyToolDefinition {
  const schema = rec(definition.inputSchema);
  const properties = rec(schema.properties);
  return {
    name: definition.name,
    description: definition.description,
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    _meta: {
      lazySchema: true,
      schemaBytes: JSON.stringify(definition.inputSchema).length,
      required: Array.isArray(schema.required) ? schema.required.map((r) => String(r)) : [],
      propertyNames: Object.keys(properties),
    },
  };
}
export function measureLazySchemaSavings(definitions: McpToolDefinition[]): {
  tools: number; fullBytes: number; lazyBytes: number; savedBytes: number; savedPct: number;
} {
  const fullBytes = JSON.stringify(definitions).length;
  const lazyBytes = JSON.stringify(definitions.map(lazyToolDefinition)).length;
  const savedBytes = Math.max(0, fullBytes - lazyBytes);
  return {
    tools: definitions.length, fullBytes, lazyBytes, savedBytes,
    savedPct: fullBytes ? Math.round((savedBytes / fullBytes) * 1000) / 10 : 0,
  };
}

export type McpBridgeOptions = {
  name?: string;
  version?: string;
  instructions?: string;
  /** Per-tool-call deadline. Default sits above the longest tool (vm_exec, 300s). */
  toolTimeoutMs?: number;
  /** Cap on the serialized tool result; oversized results are truncated with a marker. */
  maxResultChars?: number;
};

export const MCP_DEFAULT_TOOL_TIMEOUT_MS = 330_000;
export const MCP_DEFAULT_MAX_RESULT_CHARS = 4_000_000;

const isPlainRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** Client-supplied names echoed into errors are capped and redacted. */
const echoName = (v: string): string => redactSecretText(v.slice(0, 128), 140) || "(missing)";

/**
 * Bounds a handler result before it reaches the client: malformed shapes
 * become an honest tool error, oversized text is truncated with a marker and
 * oversized structuredContent is dropped (never silently kept unbounded).
 */
function boundToolResult(result: unknown, maxChars: number): McpToolResult {
  const malformed: McpToolResult = { content: [{ type: "text", text: "Error: tool returned a malformed result" }], isError: true };
  if (!isPlainRecord(result) || !Array.isArray(result.content)) return malformed;
  const content: McpTextContent[] = [];
  for (const item of result.content) {
    if (!isPlainRecord(item) || item.type !== "text" || typeof item.text !== "string") return malformed;
    content.push({ type: "text", text: item.text });
  }
  const bounded: McpToolResult = {
    content,
    ...(result.isError === true ? { isError: true } : {}),
    ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
  };
  let serialized: string;
  try {
    serialized = JSON.stringify(bounded);
  } catch {
    return malformed;
  }
  if (serialized.length <= maxChars) return bounded;
  const marker = "\n[truncated: MCP result exceeded " + maxChars + " chars]";
  const budget = Math.max(0, maxChars - marker.length - 64);
  let used = 0;
  const truncated = content.map((item) => {
    const room = Math.max(0, budget - used);
    used += Math.min(item.text.length, room);
    return { type: "text" as const, text: item.text.slice(0, room) };
  });
  if (truncated.length) truncated[truncated.length - 1].text += marker;
  else truncated.push({ type: "text", text: marker.trim() });
  return { content: truncated, ...(bounded.isError ? { isError: true } : {}) };
}

/**
 * Stateless MCP server: every JSON-RPC request is handled independently, which
 * is exactly what the Streamable HTTP transport allows.
 */
export class McpBridge {
  readonly tools: McpTool[];
  private readonly name: string;
  private readonly version: string;
  private readonly instructions: string;
  private readonly toolTimeoutMs: number;
  private readonly maxResultChars: number;

  constructor(tools: McpTool[], opts: McpBridgeOptions = {}) {
    const seen = new Set<string>();
    for (const tool of tools) {
      const name = tool?.definition?.name;
      if (typeof name !== "string" || !name) throw new Error("MCP tool definition requires a name");
      if (seen.has(name)) throw new Error("duplicate MCP tool name: " + name);
      seen.add(name);
    }
    this.tools = tools;
    this.name = opts.name ?? MCP_SERVER_NAME;
    this.version = opts.version ?? MCP_SERVER_VERSION;
    this.instructions = opts.instructions ?? "";
    const timeout = Number(opts.toolTimeoutMs);
    this.toolTimeoutMs = Number.isFinite(timeout) && timeout > 0 ? Math.floor(timeout) : MCP_DEFAULT_TOOL_TIMEOUT_MS;
    const maxChars = Number(opts.maxResultChars);
    this.maxResultChars = Number.isFinite(maxChars) && maxChars >= 256 ? Math.floor(maxChars) : MCP_DEFAULT_MAX_RESULT_CHARS;
  }

  tool(name: string): McpTool | null {
    return this.tools.find((t) => t.definition.name === name) ?? null;
  }

  /** Handles one JSON-RPC message. Notifications resolve to null (no response is sent). */
  async handle(message: unknown): Promise<JsonRpcResponse | null> {
    // Envelope first: a malformed message must never dispatch a tool. Several
    // bridge tools are destructive, so coercing garbage params/arguments to
    // {} and running anyway (the old behavior) is not an option.
    if (!isPlainRecord(message)) return rpcError(null, JSONRPC_ERRORS.invalidRequest, "invalid request: expected a JSON-RPC object");
    const msg = message;
    const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
    const rawId = msg.id;
    const validId = (typeof rawId === "string" && rawId.length <= 256) || (typeof rawId === "number" && Number.isSafeInteger(rawId));
    if (msg.jsonrpc !== "2.0") {
      return rpcError(hasId && validId ? (rawId as JsonRpcId) : null, JSONRPC_ERRORS.invalidRequest, 'invalid request: jsonrpc must be "2.0"');
    }
    if (hasId && !validId) return rpcError(null, JSONRPC_ERRORS.invalidRequest, "invalid request: id must be a string or integer");
    const id: JsonRpcId = hasId ? (rawId as JsonRpcId) : null;
    const method = str(msg.method);
    if (!method) return hasId ? rpcError(id, JSONRPC_ERRORS.invalidRequest, "missing method") : null;
    if (method.startsWith("notifications/") || method === "logging/setLevel") return null;
    if (!hasId) return null;
    if (msg.params !== undefined && !isPlainRecord(msg.params)) {
      return rpcError(id, JSONRPC_ERRORS.invalidParams, "params must be an object");
    }
    const params = rec(msg.params);

    if (method === "initialize") {
      const requested = str(params.protocolVersion);
      const protocolVersion = MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSION;
      return rpcResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          experimental: { lazyToolSchema: { method: "tools/schema", listParam: "lazy" } },
        },
        serverInfo: { name: this.name, version: this.version },
        ...(this.instructions ? { instructions: this.instructions } : {}),
      });
    }

    if (method === "ping") return rpcResult(id, {});

    if (method === "tools/list") {
      if (params.lazy === true) {
        const definitions = this.tools.map((t) => t.definition);
        return rpcResult(id, {
          tools: definitions.map(lazyToolDefinition),
          _meta: { lazySchema: measureLazySchemaSavings(definitions) },
        });
      }
      return rpcResult(id, { tools: this.tools.map((t) => t.definition) });
    }

    if (method === "tools/schema") {
      const name = str(params.name);
      const tool = this.tool(name);
      if (!tool) return rpcError(id, JSONRPC_ERRORS.invalidParams, "unknown tool: " + echoName(name));
      return rpcResult(id, {
        tool: tool.definition,
        _meta: { schemaBytes: JSON.stringify(tool.definition.inputSchema).length },
      });
    }

    if (method === "tools/call") {
      const name = str(params.name);
      if (params.arguments !== undefined && !isPlainRecord(params.arguments)) {
        return rpcError(id, JSONRPC_ERRORS.invalidParams, "arguments must be an object");
      }
      const args = rec(params.arguments);
      const tool = this.tool(name);
      if (!tool) return rpcError(id, JSONRPC_ERRORS.invalidParams, "unknown tool: " + echoName(name));
      const invalid = validateToolArgs(tool.definition, args);
      if (invalid) return rpcError(id, JSONRPC_ERRORS.invalidParams, invalid);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          tool.handler(args),
          new Promise<never>((_, reject) => {
            // The timer must stay ref'd: with unref() a hung handler holding
            // no other handles lets the event loop drain first, so the
            // process exits with the call unsettled instead of ever
            // delivering the UNCERTAIN timeout (CI cancelledByParent).
            timer = setTimeout(() => reject(new Error("__mcp_tool_timeout__")), this.toolTimeoutMs);
          }),
        ]);
        return rpcResult(id, boundToolResult(result, this.maxResultChars));
      } catch (e) {
        if (e instanceof Error && e.message === "__mcp_tool_timeout__") {
          // The handler is not cancelled by the race; say so honestly instead
          // of claiming failure, so clients do not blindly retry destructive
          // calls whose outcome is UNCERTAIN.
          return rpcResult(id, {
            content: [{ type: "text", text: "Error: tool timed out after " + this.toolTimeoutMs + "ms; outcome UNCERTAIN — the tool may still be running" }],
            isError: true,
          });
        }
        const text = redactSecretText(e instanceof Error ? e.message : String(e)) || "tool failed";
        return rpcResult(id, { content: [{ type: "text", text: "Error: " + text }], isError: true });
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }

    return rpcError(id, JSONRPC_ERRORS.methodNotFound, "method not found: " + echoName(method));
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
