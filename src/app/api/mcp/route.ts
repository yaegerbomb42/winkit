import { BRIDGE_TOOL_DEFS, MCP_BRIDGE_REALM, MCP_PROTOCOL_VERSION, MCP_SERVER_NAME, MCP_SERVER_VERSION, bridgeTokensEqual, createMcpBridge, parseBearerToken, rpcError, type JsonRpcResponse } from "@/lib/connectors/mcpBridge";
import { bridgeAvailable, bridgeWorkspaceId, createWinkitBridgeTools, readBridgeToken } from "@/lib/connectors/mcpBridgeServer";
import { jsonResponse, readJson } from "@/lib/server/http";

/**
 * Winkit MCP bridge (Streamable HTTP, JSON-RPC 2.0).
 *
 * Local installs only: in hosted mode the route does not exist, so the
 * admin-only VPS compute is never reachable through it. Every request needs
 * `Authorization: Bearer <token>` where the token was generated locally
 * (WINKIT_HOME/mcp-bridge.json, 0600) and is shown in the Integrations panel.
 */

const notFound = () => jsonResponse(404, { error: "not found" });

function authorize(req: Request): Response | null {
  const saved = readBridgeToken();
  const presented = parseBearerToken(req.headers.get("authorization"));
  if (!saved || !presented || !bridgeTokensEqual(presented, saved.token)) {
    return jsonResponse(401, { error: "invalid MCP bridge token", hint: "Open Winkit → Settings → Tools → Integrations to copy the bridge token." }, { "www-authenticate": MCP_BRIDGE_REALM });
  }
  return null;
}

function workspaceFrom(req: Request): string {
  const url = new URL(req.url);
  return bridgeWorkspaceId(url.searchParams.get("workspace") || req.headers.get("x-winkit-workspace") || "default");
}

export async function POST(req: Request) {
  if (!bridgeAvailable()) return notFound();
  const denied = authorize(req);
  if (denied) return denied;
  let body: Record<string, unknown>;
  try {
    body = await readJson(req, 512 * 1024);
  } catch {
    return jsonResponse(400, rpcError(null, -32700, "parse error"));
  }
  if (Array.isArray(body)) return jsonResponse(400, rpcError(null, -32600, "batch requests are not supported"));
  const bridge = createMcpBridge(createWinkitBridgeTools(workspaceFrom(req)));
  const response: JsonRpcResponse | null = await bridge.handle(body);
  if (!response) return new Response(null, { status: 202 });
  return jsonResponse(200, response);
}

/** Transport metadata for humans and MCP clients that probe with GET. */
export async function GET(req: Request) {
  if (!bridgeAvailable()) return notFound();
  const denied = authorize(req);
  if (denied) return denied;
  return jsonResponse(200, {
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: "streamable-http",
    endpoint: "/api/mcp",
    workspace: workspaceFrom(req),
    tools: BRIDGE_TOOL_DEFS.map((t) => ({ name: t.name, description: t.description })),
  });
}

export async function OPTIONS() {
  if (!bridgeAvailable()) return notFound();
  return new Response(null, {
    status: 204,
    headers: {
      allow: "GET, POST, OPTIONS",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "authorization, content-type, accept, x-winkit-workspace",
      "access-control-max-age": "600",
    },
  });
}
