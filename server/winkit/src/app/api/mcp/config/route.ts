import { BRIDGE_TOOL_DEFS, mcpClientSnippets, type McpBridgeTokenView } from "@/lib/connectors/mcpBridge";
import { bridgeAvailable, ensureBridgeToken, rotateBridgeToken, type McpBridgeToken } from "@/lib/connectors/mcpBridgeServer";
import { jsonResponse, readJson, resolveOwner } from "@/lib/server/http";

/**
 * Management endpoint for the Integrations panel (browser session auth, not
 * the bridge bearer token). GET returns the local bridge token and the
 * copy-ready Cursor / Claude Code / VS Code configs; POST { action: "rotate" }
 * replaces the token and invalidates every previously configured client.
 */

function view(req: Request, token: McpBridgeToken): McpBridgeTokenView {
  const endpoint = new URL(req.url).origin + "/api/mcp";
  return {
    endpoint,
    token: token.token,
    createdAt: token.createdAt,
    rotatedAt: token.rotatedAt ?? null,
    tools: BRIDGE_TOOL_DEFS,
    snippets: mcpClientSnippets(endpoint, token.token),
  };
}

export async function GET(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!bridgeAvailable()) return jsonResponse(403, { error: "The MCP bridge is available on local Winkit installs only.", code: "local_only" });
  return jsonResponse(200, view(req, ensureBridgeToken()));
}

export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  if (!bridgeAvailable()) return jsonResponse(403, { error: "The MCP bridge is available on local Winkit installs only.", code: "local_only" });
  const body = await readJson(req, 4096).catch(() => ({}) as Record<string, unknown>);
  if (body.action !== "rotate") return jsonResponse(400, { error: "action must be 'rotate'" });
  return jsonResponse(200, view(req, rotateBridgeToken()));
}
