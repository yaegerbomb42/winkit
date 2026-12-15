import { AuthError, authenticateUser, canUseVps, createSession, sessionCookieHeader, signupAllowed, toPublicUser } from "@/lib/server/auth";
import { clientIp, crossSiteBlocked, jsonResponse, loginLimited, loginSucceeded, readJson, requestIsSecure } from "@/lib/server/http";


export async function POST(req: Request) {
  if (crossSiteBlocked(req)) return jsonResponse(403, { error: "cross-site request blocked" });
  let body: Record<string, unknown>;
  try {
    body = await readJson(req, 16 * 1024);
  } catch {
    return jsonResponse(400, { error: "invalid body" });
  }
  const email = typeof body.email === "string" ? body.email : "";
  const password = typeof body.password === "string" ? body.password : "";
  const ip = clientIp(req.headers);
  const key = ip + "|" + email.trim().toLowerCase();
  if (loginLimited(key)) return jsonResponse(429, { error: "too many attempts, try again later" });
  try {
    const user = await authenticateUser(email, password);
    if (!user) return jsonResponse(401, { error: "invalid email or password" });
    loginSucceeded(key);
    const { cookieValue } = await createSession(user.id);
    return jsonResponse(200, { user: toPublicUser(user), vpsAllowed: canUseVps(user), signupAllowed: signupAllowed() }, { "set-cookie": sessionCookieHeader(cookieValue, { secure: requestIsSecure(req) }) });
  } catch (e) {
    if (e instanceof AuthError) return jsonResponse(e.status, { error: e.message });
    return jsonResponse(500, { error: "login failed" });
  }
}
