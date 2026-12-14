import { AuthError, createSession, registerUser, sessionCookieHeader, signupAllowed, toPublicUser } from "@/lib/server/auth";
import { clientIp, crossSiteBlocked, jsonResponse, loginLimited, readJson, requestIsSecure } from "@/lib/server/http";


export async function GET() {
  return jsonResponse(200, { signupAllowed: signupAllowed() });
}

export async function POST(req: Request) {
  if (crossSiteBlocked(req)) return jsonResponse(403, { error: "cross-site request blocked" });
  if (!signupAllowed()) return jsonResponse(403, { error: "sign-up is disabled" });
  const ip = clientIp(req.headers);
  if (loginLimited("register|" + ip, 20)) return jsonResponse(429, { error: "too many attempts, try again later" });
  let body: Record<string, unknown>;
  try {
    body = await readJson(req, 16 * 1024);
  } catch {
    return jsonResponse(400, { error: "invalid body" });
  }
  try {
    const user = await registerUser(String(body.email ?? ""), String(body.password ?? ""));
    const { cookieValue } = await createSession(user.id);
    return jsonResponse(201, { user: toPublicUser(user) }, { "set-cookie": sessionCookieHeader(cookieValue, { secure: requestIsSecure(req) }) });
  } catch (e) {
    if (e instanceof AuthError) return jsonResponse(e.status, { error: e.message });
    return jsonResponse(500, { error: "registration failed" });
  }
}
