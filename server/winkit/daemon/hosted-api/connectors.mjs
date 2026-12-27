import crypto from "node:crypto";
import { BODY_CAPS, err, loadStore, newId, oversized, saveStore } from "./store.mjs";

// Ollama: loopback hosts only (SSRF guard stricter than Next probe check).
function resolveHost(raw) {
  const host = String(raw ?? "").trim() || "http://127.0.0.1:11434";
  let u;
  try { u = new URL(host); } catch { return { error: "invalid host" }; }
  if (!["http:", "https:"].includes(u.protocol)) return { error: "invalid host" };
  if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(u.hostname)) return { error: "host must be loopback" };
  return { host: u.origin };
}
async function discover(host, deps) {
  const started = Date.now();
  const fetchImpl = deps.fetchImpl || fetch;
  try {
    const r = await fetchImpl(host + "/api/tags", { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error("ollama responded " + r.status);
    const data = await r.json();
    const models = (Array.isArray(data.models) ? data.models : []).slice(0, 200).map((m) => ({
      id: String(m.name || m.model || ""), name: String(m.name || m.model || ""),
      sizeBytes: Number(m.size) || null, modifiedAt: m.modified_at || null,
      capabilities: Array.isArray(m.details?.capabilities) ? m.details.capabilities : ["chat"],
    })).filter((m) => m.id);
    return { host, online: true, latencyMs: Date.now() - started, checkedAt: new Date().toISOString(), models };
  } catch (e) {
    return { host, online: false, latencyMs: Date.now() - started, checkedAt: new Date().toISOString(), error: String(e?.message || e).slice(0, 200), models: [] };
  }
}
export async function handle({ method, pathname, query, body, owner, headers, raw }, deps = {}) {
  if (pathname === "/api/connectors/ollama") {
    const store = loadStore(owner, deps);
    if (method === "GET") {
      const r = resolveHost(query.get("host"));
      if (r.error) return err(400, r.error);
      return { status: 200, body: await discover(r.host, deps) };
    }
    if (method === "POST") {
      if (oversized(body, BODY_CAPS.medium)) return err(413, "payload too large");
      const r = resolveHost(body?.host);
      if (r.error) return err(400, r.error);
      const d = await discover(r.host, deps);
      if (!d.online) return { status: 200, body: { ...d, registered: [], profile: null } };
      const requested = Array.isArray(body?.models) ? body.models.filter((m) => typeof m === "string") : [];
      const chosen = requested.length ? d.models.filter((m) => requested.includes(m.id)) : d.models;
      if (!chosen.length) return err(422, d.models.length ? "none of the requested models are installed in Ollama" : "no chat-capable models are installed in Ollama");
      let profile = store.ollamaProfiles.find((p) => p.baseUrl === r.host + "/v1");
      if (!profile) { profile = { id: newId("prof"), providerId: "ollama", baseUrl: r.host + "/v1" }; store.ollamaProfiles.push(profile); }
      profile.models = chosen.map((m) => m.id);
      profile.model = profile.models.includes(profile.model) ? profile.model : profile.models[0];
      profile.active = body?.activate !== false;
      saveStore(owner, store, deps);
      return { status: 200, body: { ...d, registered: profile.models, profile } };
    }
    if (method === "DELETE") {
      const hostParam = query.get("host");
      const before = store.ollamaProfiles.length;
      store.ollamaProfiles = hostParam ? store.ollamaProfiles.filter((p) => p.baseUrl !== resolveHost(hostParam).host + "/v1") : [];
      saveStore(owner, store, deps);
      return { status: 200, body: { removed: before - store.ollamaProfiles.length, profiles: store.ollamaProfiles } };
    }
    return null;
  }
  if (pathname === "/api/connectors/slack") {
    const configured = !!(process.env.SLACK_SIGNING_SECRET || deps.slackSigningSecret);
    if (method === "GET") return { status: 200, body: { ok: true, configured, connector: "slack" } };
    if (method === "POST") {
      if (oversized(raw ?? body, BODY_CAPS.large)) return err(413, "payload too large");
      if (!configured) return err(503, "The Slack connector is not configured: add the signing secret in Winkit → Settings → Tools → Connectors.");
      // Verify v0 HMAC over raw body; dispatch to a run is not wired hosted,
      // so only url_verification is answered, other events get honest 503.
      const secret = deps.slackSigningSecret || process.env.SLACK_SIGNING_SECRET;
      const ts = headers?.["x-slack-request-timestamp"] || "";
      const sig = headers?.["x-slack-signature"] || "";
      if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return err(401, "invalid Slack signature", { reason: "stale timestamp" });
      const expected = "v0=" + crypto.createHmac("sha256", secret).update("v0:" + ts + ":" + (raw || "")).digest("hex");
      const a = Buffer.from(sig), b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return err(401, "invalid Slack signature", { reason: "signature mismatch" });
      if (body?.type === "url_verification") return { status: 200, body: { challenge: body.challenge } };
      return err(503, "Slack event dispatch is not wired on the hosted daemon yet.");
    }
    return null;
  }
  return null;
}
