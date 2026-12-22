/**
 * GitHub OAuth device flow (RFC 8628) — connect GitHub without pasting a token.
 *
 * The user opens github.com/login/device, types the short user code, and
 * approves; Winkit polls GitHub until a token is issued. This module is the
 * pure protocol core: fetch and clock are injectable so every branch is
 * unit-tested with a mocked upstream (tests/oauth-device.test.mjs).
 *
 * Configuration: the OAuth app client id comes ONLY from the
 * WINKIT_GITHUB_OAUTH_CLIENT_ID env var — never hardcoded, and there is no
 * client secret in a device flow. Until James registers a GitHub OAuth app
 * (Settings → Developer settings → OAuth Apps, "Enable Device Flow") and
 * sets that env var, every entry point returns an honest "unconfigured"
 * result naming the missing var and the paste-a-token fallback. Nothing
 * here fakes a connection.
 *
 * Token handling: the access token is returned exactly once, to the
 * authenticated caller that started the flow. It is never logged, never
 * embedded in an error, and never persisted server-side by this module or
 * its routes — the client stores it the same way it stores other provider
 * keys (browser/vault). Upstream error text is never echoed back, because
 * upstream text is untrusted and could contain credential-shaped strings.
 *
 * Honest limits: this issues a GitHub OAuth token for the requested scopes.
 * It does NOT perform the separate Copilot token exchange (Copilot chat
 * needs its own token endpoint and an eligible Copilot subscription), and
 * it does not cover Google (Google's device flow needs its own OAuth
 * client and limited-input scopes). See docs/oauth-device-flows.md.
 */

export const GITHUB_OAUTH_CLIENT_ID_ENV = "WINKIT_GITHUB_OAUTH_CLIENT_ID";
export const GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code";
export const GITHUB_ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token";
const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/**
 * Least-privilege scope allowlist. Anything broader (repo, workflow,
 * admin:*, delete_repo, …) is refused in code, not just in the UI:
 * widening this list is a deliberate, reviewed change. The default asks
 * for identity only.
 */
export const ALLOWED_GITHUB_SCOPES = ["read:user", "user:email", "read:org"] as const;
export const DEFAULT_GITHUB_SCOPES: readonly string[] = ["read:user"];

/** Hard bounds so a misbehaving upstream or caller cannot loop forever. */
export const MAX_DEVICE_POLLS = 200;
const MAX_EXPIRES_IN_SEC = 30 * 60;
const MIN_INTERVAL_SEC = 1;
const MAX_INTERVAL_SEC = 60;
const SLOW_DOWN_STEP_SEC = 5; // RFC 8628 §3.5: add 5s on slow_down.
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const MAX_BODY_BYTES_CAP = 1024 * 1024;

export type FetchLike = (
  input: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: string },
) => Promise<{
  status: number;
  headers?: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
  text?: () => Promise<string>;
}>;

type EnvLike = Record<string, string | undefined>;

export type ScopeValidation = { ok: true; scopes: string[] } | { ok: false; error: string };

export function validateGitHubScopes(input?: unknown): ScopeValidation {
  if (input === undefined || input === null) return { ok: true, scopes: [...DEFAULT_GITHUB_SCOPES] };
  // A bare string is one scope, never a space/comma list to split apart.
  const list = typeof input === "string" ? [input] : input;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, error: "scopes must be a non-empty list" };
  }
  if (list.length > ALLOWED_GITHUB_SCOPES.length) {
    return { ok: false, error: "too many scopes requested" };
  }
  const scopes: string[] = [];
  for (const s of list) {
    if (typeof s !== "string" || !(ALLOWED_GITHUB_SCOPES as readonly string[]).includes(s)) {
      return {
        ok: false,
        error: "scope not allowed: " + (typeof s === "string" ? s.slice(0, 64) : typeof s) +
          " (allowed: " + ALLOWED_GITHUB_SCOPES.join(", ") + ")",
      };
    }
    if (!scopes.includes(s)) scopes.push(s);
  }
  return { ok: true, scopes };
}

export function githubOAuthClientId(env: EnvLike = process.env): string {
  const v = env[GITHUB_OAUTH_CLIENT_ID_ENV];
  return typeof v === "string" ? v.trim() : "";
}

export function githubOAuthConfigured(env: EnvLike = process.env): boolean {
  return githubOAuthClientId(env).length > 0;
}

const unconfigured = () => ({
  status: "unconfigured" as const,
  missingEnv: GITHUB_OAUTH_CLIENT_ID_ENV,
  error: "GitHub device sign-in is not configured on this server (" + GITHUB_OAUTH_CLIENT_ID_ENV + " is not set).",
  fallback: "Paste a GitHub token instead, or ask the operator to register a GitHub OAuth app and set " +
    GITHUB_OAUTH_CLIENT_ID_ENV + ".",
});

type FlowError = { status: "error"; code: string; error: string };
const flowError = (code: string, error: string): FlowError => ({ status: "error", code, error });

export type DeviceFlowStart =
  | {
      status: "started";
      deviceCode: string;
      userCode: string;
      verificationUri: string;
      verificationUriComplete: string | null;
      expiresInSec: number;
      intervalSec: number;
      scopes: string[];
    }
  | ReturnType<typeof unconfigured>
  | { status: "invalid_scope"; error: string }
  | FlowError;

export type DeviceFlowPoll =
  | { status: "authorized"; accessToken: string; tokenType: string; scopes: string[] }
  | { status: "pending"; intervalSec: number }
  | { status: "slow_down"; intervalSec: number }
  | { status: "expired"; error: string }
  | { status: "denied"; error: string }
  | { status: "incorrect_device_code"; error: string }
  | ReturnType<typeof unconfigured>
  | FlowError;

type CommonOpts = {
  clientId?: string;
  env?: EnvLike;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxBodyBytes?: number;
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function resolveClientId(opts: CommonOpts): string {
  const explicit = typeof opts.clientId === "string" ? opts.clientId.trim() : "";
  return explicit || githubOAuthClientId(opts.env ?? process.env);
}

/** Streaming body read with a hard byte cap; null when the cap is exceeded. */
async function readBodyCapped(
  res: Awaited<ReturnType<FetchLike>>,
  limit: number,
): Promise<string | null> {
  const declared = Number(res.headers?.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel().catch((cancelErr: unknown) => { void cancelErr; /* stream already errored; cap verdict stands */ });
    return null;
  }
  if (!res.body) {
    if (!res.text) return "";
    const text = await res.text();
    return new TextEncoder().encode(text).byteLength > limit ? null : text;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > limit) {
        await reader.cancel().catch((cancelErr: unknown) => { void cancelErr; /* stream already errored; cap verdict stands */ });
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    try { reader.releaseLock(); } catch (releaseErr) { void releaseErr; /* lock already released by cancel; nothing to free */ }
  }
}

/** GitHub replies JSON when asked, form-encoded otherwise; accept both. */
function parseUpstream(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const j: unknown = JSON.parse(trimmed);
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    const out: Record<string, unknown> = {};
    for (const [k, v] of new URLSearchParams(trimmed)) out[k] = v;
    return Object.keys(out).length ? out : null;
  }
}

type UpstreamResult =
  | { ok: true; status: number; body: Record<string, unknown> }
  | { ok: false; error: FlowError };

async function postOAuth(url: string, params: Record<string, string>, opts: CommonOpts, provider = "GitHub", allowEmpty = false): Promise<UpstreamResult> {
  const fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const timeoutMs = clamp(Math.floor(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS, 100, MAX_TIMEOUT_MS);
  const maxBodyBytes = clamp(Math.floor(opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES) || DEFAULT_MAX_BODY_BYTES, 1024, MAX_BODY_BYTES_CAP);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      signal: controller.signal,
      redirect: "error", // never re-POST device_code to a redirect target
    });
    const text = await readBodyCapped(res, maxBodyBytes);
    if (text === null) return { ok: false, error: flowError("response_too_large", provider + " returned an oversized response; refusing it.") };
    const body = parseUpstream(text);
    if (!body) { if (allowEmpty && res.status >= 200 && res.status < 300 && !text.trim()) return { ok: true, status: res.status, body: {} };
      return { ok: false, error: flowError("bad_response", provider + " returned an unreadable response (HTTP " + res.status + ").") }; }
    return { ok: true, status: res.status, body };
  } catch {
    // Never echo the exception: it is untrusted text and must not carry
    // anything credential-shaped into an error the caller might log.
    return controller.signal.aborted
      ? { ok: false, error: flowError("timeout", provider + " did not respond in time; try again.") }
      : { ok: false, error: flowError("network", "Could not reach " + provider + "; check the server connection and try again.") };
  } finally {
    clearTimeout(timer);
  }
}

const isGitHubHttps = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length > 512) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && u.hostname === "github.com" && !u.username && !u.password;
  } catch {
    return false;
  }
};

const boundedInt = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.floor(n) : null;
};

/* Owner binding: a device code is redeemable only by the owner who
   started the flow. In-memory, expiry-pruned, never logged/persisted;
   a server restart drops bindings and poll honestly says start again. */
const deviceCodeOwners = new Map<string, { owner: string; expiresAt: number }>();
function bindDeviceCodeOwner(deviceCode: string, owner: string, expiresInSec: number, provider = "github") { deviceCode = provider + ":" + deviceCode;
  const now = Date.now();
  for (const [k, v] of deviceCodeOwners) if (v.expiresAt <= now) deviceCodeOwners.delete(k);
  if (deviceCodeOwners.size >= 1000) deviceCodeOwners.delete(deviceCodeOwners.keys().next().value as string);
  deviceCodeOwners.set(deviceCode, { owner, expiresAt: now + expiresInSec * 1000 });
}
function deviceCodeOwnerOk(deviceCode: string, owner: string, provider = "github"): boolean { deviceCode = provider + ":" + deviceCode;
  const b = deviceCodeOwners.get(deviceCode);
  return !!b && b.owner === owner && b.expiresAt > Date.now();
}

/** Step 1 (RFC 8628 §3.1): request a device code + short user code. */
export async function startGitHubDeviceFlow(
  opts: CommonOpts & { scopes?: unknown; owner?: string } = {},
): Promise<DeviceFlowStart> {
  const clientId = resolveClientId(opts);
  if (!clientId) return unconfigured();
  const scopeCheck = validateGitHubScopes(opts.scopes);
  if (!scopeCheck.ok) return { status: "invalid_scope", error: scopeCheck.error };

  const up = await postOAuth(GITHUB_DEVICE_CODE_URL, { client_id: clientId, scope: scopeCheck.scopes.join(" ") }, opts);
  if (!up.ok) return up.error;
  const b = up.body;
  if (typeof b.error === "string") {
    return flowError("upstream_" + b.error.slice(0, 64).replace(/[^a-z0-9_]/gi, "_"),
      "GitHub refused to start device sign-in (HTTP " + up.status + "). Check the OAuth app configuration.");
  }
  const expiresIn = boundedInt(b.expires_in);
  const interval = boundedInt(b.interval);
  if (
    typeof b.device_code !== "string" || b.device_code.length < 8 || b.device_code.length > 256 || /\s/.test(b.device_code) ||
    typeof b.user_code !== "string" || b.user_code.length < 4 || b.user_code.length > 32 || /\s/.test(b.user_code) ||
    !isGitHubHttps(b.verification_uri) ||
    expiresIn === null || expiresIn <= 0 ||
    interval === null || interval < 0
  ) {
    return flowError("bad_response", "GitHub returned a malformed device-flow response; refusing it.");
  }
  if (opts.owner) bindDeviceCodeOwner(b.device_code, opts.owner, clamp(expiresIn, 1, MAX_EXPIRES_IN_SEC));
  return {
    status: "started",
    deviceCode: b.device_code,
    userCode: b.user_code,
    verificationUri: b.verification_uri,
    verificationUriComplete: isGitHubHttps(b.verification_uri_complete) ? b.verification_uri_complete : null,
    expiresInSec: clamp(expiresIn, 1, MAX_EXPIRES_IN_SEC),
    intervalSec: clamp(interval || 5, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC),
    scopes: scopeCheck.scopes,
  };
}

/** One poll (RFC 8628 §3.4). The caller owns timing between polls. */
export async function pollGitHubDeviceFlowOnce(
  opts: CommonOpts & { deviceCode: string; intervalSec?: number; owner?: string },
): Promise<DeviceFlowPoll> {
  const clientId = resolveClientId(opts);
  if (!clientId) return unconfigured();
  const intervalSec = clamp(Math.floor(opts.intervalSec ?? 5) || 5, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC);
  if (typeof opts.deviceCode !== "string" || opts.deviceCode.length < 8 || opts.deviceCode.length > 256 || /\s/.test(opts.deviceCode)) {
    return { status: "incorrect_device_code", error: "That device code is not valid; start sign-in again." };
  }
  if (opts.owner && !deviceCodeOwnerOk(opts.deviceCode, opts.owner)) {
    return { status: "incorrect_device_code", error: "That device code was not started by this session; start sign-in again." };
  }

  const up = await postOAuth(GITHUB_ACCESS_TOKEN_URL, {
    client_id: clientId,
    device_code: opts.deviceCode,
    grant_type: DEVICE_GRANT_TYPE,
  }, opts);
  if (!up.ok) return up.error;
  const b = up.body;

  if (typeof b.error === "string") {
    switch (b.error) {
      case "authorization_pending":
        return { status: "pending", intervalSec };
      case "slow_down":
        return { status: "slow_down", intervalSec: clamp(intervalSec + SLOW_DOWN_STEP_SEC, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC) };
      case "expired_token":
        return { status: "expired", error: "The sign-in code expired; start sign-in again." };
      case "access_denied":
        return { status: "denied", error: "Sign-in was declined on GitHub." };
      case "incorrect_device_code":
        return { status: "incorrect_device_code", error: "That device code is not valid; start sign-in again." };
      default:
        return flowError("upstream_" + b.error.slice(0, 64).replace(/[^a-z0-9_]/gi, "_"),
          "GitHub refused the sign-in poll (HTTP " + up.status + ").");
    }
  }

  const token = b.access_token;
  const tokenType = typeof b.token_type === "string" ? b.token_type.toLowerCase() : "";
  if (typeof token !== "string" || token.length < 8 || token.length > 1024 || /\s/.test(token) || tokenType !== "bearer") {
    return flowError("bad_response", "GitHub returned a malformed token response; refusing it.");
  }
  // Granted scopes must stay inside the allowlist; a broader grant than this
  // code ever requests means something upstream changed — discard the token.
  const granted = typeof b.scope === "string" ? b.scope.split(/[\s,]+/).filter(Boolean) : [];
  if (granted.some((s) => !(ALLOWED_GITHUB_SCOPES as readonly string[]).includes(s))) {
    return flowError("scope_exceeded", "GitHub granted broader scopes than Winkit allows; the token was discarded.");
  }
  return { status: "authorized", accessToken: token, tokenType, scopes: granted };
}

/**
 * Bounded polling loop (RFC 8628 §3.5): waits the server interval before
 * each poll, grows it on slow_down, and stops at the code's expiry or the
 * hard poll cap — whichever comes first. For server-side callers that can
 * block; the HTTP route polls once per request instead.
 */
export async function pollGitHubDeviceFlow(
  opts: CommonOpts & {
    deviceCode: string;
    intervalSec?: number;
    owner?: string;
    expiresInSec?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    maxPolls?: number;
  },
): Promise<DeviceFlowPoll> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  let intervalSec = clamp(Math.floor(opts.intervalSec ?? 5) || 5, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC);
  const expiresInSec = clamp(Math.floor(opts.expiresInSec ?? 900) || 900, 1, MAX_EXPIRES_IN_SEC);
  const maxPolls = clamp(Math.floor(opts.maxPolls ?? MAX_DEVICE_POLLS) || MAX_DEVICE_POLLS, 1, MAX_DEVICE_POLLS);
  const deadline = now() + expiresInSec * 1000;

  for (let poll = 0; poll < maxPolls; poll++) {
    if (now() + intervalSec * 1000 > deadline && poll > 0) break;
    await sleep(intervalSec * 1000);
    if (now() > deadline) break;
    const r = await pollGitHubDeviceFlowOnce({ ...opts, intervalSec });
    if (r.status === "pending") continue;
    if (r.status === "slow_down") {
      intervalSec = r.intervalSec;
      continue;
    }
    return r;
  }
  return { status: "expired", error: "The sign-in code expired; start sign-in again." };
}

/* ------------------------------------------------------------------ */
/* Google device flow (RFC 8628, limited-input devices) + refresh/revoke.
 *
 * Real endpoints (Google OAuth 2.0 for TV/limited-input devices):
 *   POST https://oauth2.googleapis.com/device/code  (client_id, scope)
 *   POST https://oauth2.googleapis.com/token        (device_code grant,
 *        refresh_token grant; client_id + client_secret required)
 *   POST https://oauth2.googleapis.com/revoke       (token)
 * Google requires a "TVs and Limited Input devices" OAuth client; the
 * client secret lives ONLY in WINKIT_GOOGLE_OAUTH_CLIENT_SECRET (server
 * env / vault), is sent only to Google's token endpoint, and is never
 * logged, echoed, or returned. Identity scopes only: Google restricts
 * limited-input device scopes, and Winkit asks for the minimum (openid
 * + email by default; profile optional). Gmail/Drive/etc. scopes are
 * refused in code — connector access stays on its own consent path.
 * Copilot: no public third-party device flow exists for Copilot chat;
 * it needs a GitHub token (above) plus Copilot's own token exchange and
 * an eligible subscription — labeled honestly, never faked here.
 */
export const GOOGLE_OAUTH_CLIENT_ID_ENV = "WINKIT_GOOGLE_OAUTH_CLIENT_ID";
export const GOOGLE_OAUTH_CLIENT_SECRET_ENV = "WINKIT_GOOGLE_OAUTH_CLIENT_SECRET";
export const GOOGLE_DEVICE_CODE_URL = "https://oauth2.googleapis.com/device/code";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const ALLOWED_GOOGLE_SCOPES = ["openid", "email", "profile"] as const;
export const DEFAULT_GOOGLE_SCOPES: readonly string[] = ["openid", "email"];
/** Google may report identity scopes in expanded URL form when granted. */
const GOOGLE_GRANTED_SCOPE_EQUIVALENTS = new Set([
  ...ALLOWED_GOOGLE_SCOPES,
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
]);

export function validateGoogleScopes(input?: unknown): ScopeValidation {
  if (input === undefined || input === null) return { ok: true, scopes: [...DEFAULT_GOOGLE_SCOPES] };
  const list = typeof input === "string" ? [input] : input;
  if (!Array.isArray(list) || list.length === 0) return { ok: false, error: "scopes must be a non-empty list" };
  if (list.length > ALLOWED_GOOGLE_SCOPES.length) return { ok: false, error: "too many scopes requested" };
  const scopes: string[] = [];
  for (const s of list) {
    if (typeof s !== "string" || !(ALLOWED_GOOGLE_SCOPES as readonly string[]).includes(s)) {
      return { ok: false, error: "scope not allowed: " + (typeof s === "string" ? s.slice(0, 64) : typeof s) +
        " (allowed: " + ALLOWED_GOOGLE_SCOPES.join(", ") + ")" };
    }
    if (!scopes.includes(s)) scopes.push(s);
  }
  return { ok: true, scopes };
}

type GoogleOpts = CommonOpts & { clientSecret?: string };
function googleConfig(opts: GoogleOpts): { clientId: string; clientSecret: string } {
  const env = opts.env ?? process.env;
  const id = (typeof opts.clientId === "string" && opts.clientId.trim()) || (env[GOOGLE_OAUTH_CLIENT_ID_ENV] ?? "").trim();
  const secret = (typeof opts.clientSecret === "string" && opts.clientSecret.trim()) || (env[GOOGLE_OAUTH_CLIENT_SECRET_ENV] ?? "").trim();
  return { clientId: id, clientSecret: secret };
}
export function googleOAuthConfigured(env: EnvLike = process.env): boolean {
  const c = googleConfig({ env });
  return c.clientId.length > 0 && c.clientSecret.length > 0;
}
const googleUnconfigured = () => ({
  status: "unconfigured" as const,
  missingEnv: GOOGLE_OAUTH_CLIENT_ID_ENV + ", " + GOOGLE_OAUTH_CLIENT_SECRET_ENV,
  error: "Google device sign-in is not configured on this server (" +
    GOOGLE_OAUTH_CLIENT_ID_ENV + " and " + GOOGLE_OAUTH_CLIENT_SECRET_ENV + " must both be set).",
  fallback: "Paste a Google token instead, or ask the operator to register a Google limited-input OAuth client and set both env vars.",
});

export type GoogleDeviceFlowPoll =
  | { status: "authorized"; accessToken: string; refreshToken: string | null; tokenType: string; expiresInSec: number; scopes: string[] }
  | { status: "pending"; intervalSec: number }
  | { status: "slow_down"; intervalSec: number }
  | { status: "expired"; error: string }
  | { status: "denied"; error: string }
  | { status: "incorrect_device_code"; error: string }
  | { status: "reauth_required"; error: string }
  | ReturnType<typeof googleUnconfigured>
  | FlowError;

const isGoogleHttps = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length > 512) return false;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && (u.hostname === "www.google.com" || u.hostname === "accounts.google.com") && !u.username && !u.password;
  } catch { return false; }
};
const validTokenShape = (v: unknown, max = 2048): v is string =>
  typeof v === "string" && v.length >= 8 && v.length <= max && !/\s/.test(v);

function parseGoogleTokenBody(b: Record<string, unknown>, status: number): GoogleDeviceFlowPoll {
  if (typeof b.error === "string") {
    switch (b.error) {
      case "authorization_pending": return { status: "pending", intervalSec: 5 };
      case "slow_down": return { status: "slow_down", intervalSec: 10 };
      case "expired_token": return { status: "expired", error: "The sign-in code expired; start sign-in again." };
      case "access_denied": return { status: "denied", error: "Sign-in was declined on Google." };
      case "invalid_grant": return { status: "reauth_required", error: "Google sign-in is no longer valid; sign in again." };
      default:
        return flowError("upstream_" + b.error.slice(0, 64).replace(/[^a-z0-9_]/gi, "_"),
          "Google refused the request (HTTP " + status + "). Check the OAuth client configuration.");
    }
  }
  const tokenType = typeof b.token_type === "string" ? b.token_type.toLowerCase() : "";
  const expiresIn = boundedInt(b.expires_in);
  if (!validTokenShape(b.access_token) || tokenType !== "bearer" || expiresIn === null || expiresIn <= 0) {
    return flowError("bad_response", "Google returned a malformed token response; refusing it.");
  }
  const granted = typeof b.scope === "string" ? b.scope.split(/[\s,]+/).filter(Boolean) : [];
  if (granted.some((s) => !GOOGLE_GRANTED_SCOPE_EQUIVALENTS.has(s))) {
    return flowError("scope_exceeded", "Google granted broader scopes than Winkit allows; the tokens were discarded.");
  }
  return {
    status: "authorized",
    accessToken: b.access_token,
    refreshToken: validTokenShape(b.refresh_token) ? b.refresh_token : null,
    tokenType,
    expiresInSec: clamp(expiresIn, 1, 24 * 3600),
    scopes: granted,
  };
}

/** Step 1: request device + user codes. Client secret is NOT sent here. */
export async function startGoogleDeviceFlow(
  opts: GoogleOpts & { scopes?: unknown; owner?: string } = {},
): Promise<DeviceFlowStart | ReturnType<typeof googleUnconfigured>> {
  const { clientId, clientSecret } = googleConfig(opts);
  if (!clientId || !clientSecret) return googleUnconfigured();
  const scopeCheck = validateGoogleScopes(opts.scopes);
  if (!scopeCheck.ok) return { status: "invalid_scope", error: scopeCheck.error };
  const up = await postOAuth(GOOGLE_DEVICE_CODE_URL, { client_id: clientId, scope: scopeCheck.scopes.join(" ") }, opts, "Google");
  if (!up.ok) return up.error;
  const b = up.body;
  if (typeof b.error === "string") {
    return flowError("upstream_" + b.error.slice(0, 64).replace(/[^a-z0-9_]/gi, "_"),
      "Google refused to start device sign-in (HTTP " + up.status + "). Check the OAuth client configuration.");
  }
  const expiresIn = boundedInt(b.expires_in);
  const interval = boundedInt(b.interval);
  // Google names it verification_url (GitHub: verification_uri).
  const verificationUri = b.verification_url ?? b.verification_uri;
  if (
    typeof b.device_code !== "string" || b.device_code.length < 8 || b.device_code.length > 512 || /\s/.test(b.device_code) ||
    typeof b.user_code !== "string" || b.user_code.length < 4 || b.user_code.length > 32 || /\s/.test(b.user_code) ||
    !isGoogleHttps(verificationUri) || expiresIn === null || expiresIn <= 0 || interval === null || interval < 0
  ) {
    return flowError("bad_response", "Google returned a malformed device-flow response; refusing it.");
  }
  if (opts.owner) bindDeviceCodeOwner(b.device_code, opts.owner, clamp(expiresIn, 1, MAX_EXPIRES_IN_SEC), "google");
  return {
    status: "started",
    deviceCode: b.device_code,
    userCode: b.user_code,
    verificationUri,
    verificationUriComplete: isGoogleHttps(b.verification_url_complete) ? b.verification_url_complete : null,
    expiresInSec: clamp(expiresIn, 1, MAX_EXPIRES_IN_SEC),
    intervalSec: clamp(interval || 5, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC),
    scopes: scopeCheck.scopes,
  };
}

/** One poll. Tokens returned once to the owner who started the flow. */
export async function pollGoogleDeviceFlowOnce(
  opts: GoogleOpts & { deviceCode: string; intervalSec?: number; owner?: string },
): Promise<GoogleDeviceFlowPoll> {
  const { clientId, clientSecret } = googleConfig(opts);
  if (!clientId || !clientSecret) return googleUnconfigured();
  const intervalSec = clamp(Math.floor(opts.intervalSec ?? 5) || 5, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC);
  if (typeof opts.deviceCode !== "string" || opts.deviceCode.length < 8 || opts.deviceCode.length > 512 || /\s/.test(opts.deviceCode)) {
    return { status: "incorrect_device_code", error: "That device code is not valid; start sign-in again." };
  }
  if (opts.owner && !deviceCodeOwnerOk(opts.deviceCode, opts.owner, "google")) {
    return { status: "incorrect_device_code", error: "That device code was not started by this session; start sign-in again." };
  }
  const up = await postOAuth(GOOGLE_TOKEN_URL, {
    client_id: clientId, client_secret: clientSecret,
    device_code: opts.deviceCode, grant_type: DEVICE_GRANT_TYPE,
  }, opts, "Google");
  if (!up.ok) return up.error;
  const r = parseGoogleTokenBody(up.body, up.status);
  if (r.status === "pending") return { status: "pending", intervalSec };
  if (r.status === "slow_down") return { status: "slow_down", intervalSec: clamp(intervalSec + SLOW_DOWN_STEP_SEC, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC) };
  return r;
}

/** Refresh an access token. invalid_grant => honest reauth_required. */
export async function refreshGoogleAccessToken(
  opts: GoogleOpts & { refreshToken: string },
): Promise<GoogleDeviceFlowPoll> {
  const { clientId, clientSecret } = googleConfig(opts);
  if (!clientId || !clientSecret) return googleUnconfigured();
  if (!validTokenShape(opts.refreshToken)) {
    return { status: "reauth_required", error: "No valid Google refresh token stored; sign in again." };
  }
  const up = await postOAuth(GOOGLE_TOKEN_URL, {
    client_id: clientId, client_secret: clientSecret,
    refresh_token: opts.refreshToken, grant_type: "refresh_token",
  }, opts, "Google");
  if (!up.ok) return up.error;
  return parseGoogleTokenBody(up.body, up.status);
}

/** Revoke an access or refresh token at Google. Token never echoed. */
export async function revokeGoogleToken(
  opts: GoogleOpts & { token: string },
): Promise<{ status: "revoked" } | ReturnType<typeof googleUnconfigured> | FlowError> {
  const { clientId, clientSecret } = googleConfig(opts);
  if (!clientId || !clientSecret) return googleUnconfigured();
  if (!validTokenShape(opts.token)) return flowError("invalid_token", "That token is not valid; nothing to revoke.");
  const up = await postOAuth(GOOGLE_REVOKE_URL, { token: opts.token }, opts, "Google", true);
  if (!up.ok) return up.error;
  if (typeof up.body.error === "string") {
    return flowError("upstream_" + up.body.error.slice(0, 64).replace(/[^a-z0-9_]/gi, "_"),
      "Google refused the revocation (HTTP " + up.status + "); revoke it at myaccount.google.com/permissions.");
  }
  return { status: "revoked" };
}
