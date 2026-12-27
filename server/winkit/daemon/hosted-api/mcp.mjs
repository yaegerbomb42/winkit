import { err, oversized } from "./store.mjs";
// Hosted daemon: MCP bridge is local-install only (Next bridgeAvailable()
// is false hosted). Never return a bridge token from hosted route.
export function handle({ method, pathname, body }) {
  if (pathname !== "/api/mcp/config") return null;
  if (method !== "GET" && method !== "POST") return null;
  if (method === "POST" && oversized(body, 4096)) return err(413, "payload too large");
  return err(403, "The MCP bridge is available on local Winkit installs only.", { code: "local_only" });
}
