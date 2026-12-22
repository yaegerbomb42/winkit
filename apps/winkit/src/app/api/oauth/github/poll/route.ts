import { jsonResponse, loginLimited, readJson, resolveOwner } from "@/lib/server/http";
import { pollGitHubDeviceFlowOnce } from "@/lib/server/oauth-device";

/**
 * Poll GitHub device sign-in once (RFC 8628 §3.4). Body:
 * { deviceCode, intervalSec? }. The client owns timing: wait intervalSec
 * between polls, and adopt the larger intervalSec a slow_down returns.
 *
 * Statuses: 200 pending/slow_down (keep polling), 200 authorized
 * ({ accessToken, tokenType, scopes } — returned once to the authenticated
 * session that started the flow; the client stores it like other provider
 * keys, it is never persisted or logged server-side), 410 expired,
 * 403 denied, 400 incorrect_device_code, 501 unconfigured (missing
 * WINKIT_GITHUB_OAUTH_CLIENT_ID, paste-a-token fallback), 502 upstream.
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
  const deviceCode = typeof body.deviceCode === "string" ? body.deviceCode : "";
  if (deviceCode.length < 8 || deviceCode.length > 256 || /\s/.test(deviceCode)) {
    return jsonResponse(400, { error: "deviceCode is missing or malformed; start sign-in again", code: "incorrect_device_code" });
  }
  // Abuse bound: a legit flow polls every >=5s for <=15 min (~180 polls);
  // 240 per owner per 15 min leaves headroom and caps upstream hammering.
  if (loginLimited("oauth-github-poll|" + o.owner, 240)) {
    return jsonResponse(429, { error: "polling too fast; wait and try again", code: "slow_down" });
  }
  const intervalSec = typeof body.intervalSec === "number" ? body.intervalSec : undefined;
  const result = await pollGitHubDeviceFlowOnce({ deviceCode, intervalSec, owner: o.owner });
  switch (result.status) {
    case "authorized":
    case "pending":
    case "slow_down":
      return jsonResponse(200, result);
    case "expired":
      return jsonResponse(410, { ...result, code: "expired_token" });
    case "denied":
      return jsonResponse(403, { ...result, code: "access_denied" });
    case "incorrect_device_code":
      return jsonResponse(400, { ...result, code: "incorrect_device_code" });
    case "unconfigured":
      return jsonResponse(501, { ...result, code: "oauth_not_configured" });
    default:
      return jsonResponse(502, { error: result.error, code: result.code });
  }
}
