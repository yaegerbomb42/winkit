import { jsonResponse, loginLimited, readJson, resolveOwner } from "@/lib/server/http";
import { refreshGoogleAccessToken } from "@/lib/server/oauth-device";

/**
 * Refresh a Google access token. Body: { refreshToken } (from the
 * caller's vault; never logged/persisted server-side). 200 authorized
 * with a fresh accessToken, 401 reauth_required when Google says
 * invalid_grant (sign in again), 501 unconfigured, 502 upstream.
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  let body: Record<string, unknown>;
  try { body = await readJson(req, 16 * 1024); } catch { return jsonResponse(400, { error: "invalid body" }); }
  if (loginLimited("oauth-google-refresh|" + o.owner, 60)) {
    return jsonResponse(429, { error: "too many refresh attempts; wait and try again" });
  }
  const refreshToken = typeof body.refreshToken === "string" ? body.refreshToken : "";
  const result = await refreshGoogleAccessToken({ refreshToken });
  switch (result.status) {
    case "authorized": return jsonResponse(200, result);
    case "reauth_required": return jsonResponse(401, { ...result, code: "reauth_required" });
    case "unconfigured": return jsonResponse(501, { ...result, code: "oauth_not_configured" });
    default: return jsonResponse(502, { error: "error" in result ? result.error : "Google refresh failed", code: "code" in result ? result.code : "upstream" });
  }
}
