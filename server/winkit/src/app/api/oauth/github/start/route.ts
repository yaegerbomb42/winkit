import { jsonResponse, loginLimited, readJson, resolveOwner } from "@/lib/server/http";
import { startGitHubDeviceFlow } from "@/lib/server/oauth-device";

/**
 * Start GitHub device sign-in (RFC 8628). Body: { scopes? } — scopes must
 * be inside the server allowlist (default ["read:user"]).
 *
 * Returns { status:"started", userCode, verificationUri,
 * verificationUriComplete, deviceCode, expiresInSec, intervalSec, scopes }.
 * Show the user code + verification URI; keep deviceCode in memory only
 * (short-lived, treat as a secret, never log it) and poll
 * POST /api/oauth/github/poll with it.
 *
 * When WINKIT_GITHUB_OAUTH_CLIENT_ID is unset this is an honest 501 naming
 * the missing env var and the paste-a-token fallback — never a fake start.
 */
export async function POST(req: Request) {
  const o = await resolveOwner(req);
  if ("response" in o) return o.response;
  let body: Record<string, unknown>;
  try {
    body = await readJson(req, 16 * 1024);
  } catch {
    return jsonResponse(400, { error: "invalid body" });
  }
  // Abuse bound: starting flows mints upstream codes; 10 per owner per 15 min
  // is far above a human retrying sign-in.
  if (loginLimited("oauth-github-start|" + o.owner, 10)) {
    return jsonResponse(429, { error: "too many sign-in attempts; wait a few minutes and try again" });
  }
  const result = await startGitHubDeviceFlow({ scopes: body.scopes, owner: o.owner });
  switch (result.status) {
    case "started":
      return jsonResponse(200, result);
    case "unconfigured":
      return jsonResponse(501, { ...result, code: "oauth_not_configured" });
    case "invalid_scope":
      return jsonResponse(400, { error: result.error, code: "invalid_scope" });
    default:
      return jsonResponse(502, { error: result.error, code: result.code });
  }
}
