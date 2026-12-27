import { BODY_CAPS, err, loadStore, oversized, saveStore } from "./store.mjs";
// Custom skills owner-scoped in daemon store. starters:[] — dashboard bundles
// STARTER_SKILLS locally (LibraryPanes imports it); shape preserved.
const SLUG = /^[a-z0-9][a-z0-9-]{1,59}$/;
const safeWs = (v) => (typeof v === "string" && /^[a-z0-9][a-z0-9_-]{1,47}$/.test(v) ? v : "default");
export function handle({ method, pathname, query, body, owner }, deps = {}) {
  if (pathname !== "/api/skills") return null;
  const store = loadStore(owner, deps);
  const save = () => saveStore(owner, store, deps);
  const list = (ws) => Object.values(store.skills[ws] || {});
  if (method === "GET") {
    const workspaceId = safeWs(query.get("workspaceId"));
    return { status: 200, body: { workspaceId, custom: list(workspaceId), starters: [] } };
  }
  if (method === "POST") {
    if (oversized(body, 128 * 1024)) return err(413, "payload too large");
    if (!body || typeof body !== "object") return err(400, "invalid JSON body");
    const workspaceId = safeWs(body.workspaceId);
    const sk = body.skill || {};
    const errors = [];
    if (!SLUG.test(sk.slug || "")) errors.push("slug must be lowercase letters, numbers and dashes");
    if (!sk.name || typeof sk.name !== "string") errors.push("name is required");
    if (!sk.description || typeof sk.description !== "string") errors.push("description is required");
    if (!sk.body || typeof sk.body !== "string") errors.push("body is required");
    if (errors.length) return { status: 422, body: { error: errors.join("; "), errors } };
    store.skills[workspaceId] ||= Object.create(null);
    if (!store.skills[workspaceId][sk.slug] && Object.keys(store.skills[workspaceId]).length >= 200)
      return { status: 422, body: { error: "custom skill limit reached", errors: ["custom skill limit reached"] } };
    if (typeof body.previousSlug === "string" && body.previousSlug !== sk.slug) delete store.skills[workspaceId][body.previousSlug];
    const skill = {
      slug: sk.slug, name: sk.name.slice(0, 120), description: sk.description.slice(0, 500),
      tags: Array.isArray(sk.tags) ? sk.tags.map(String).slice(0, 12) : [],
      body: sk.body.slice(0, 20000),
      ...(sk.triggers && typeof sk.triggers === "object" ? { triggers: sk.triggers } : {}),
    };
    store.skills[workspaceId][sk.slug] = skill; save();
    return { status: 200, body: { ok: true, workspaceId, skill, custom: list(workspaceId) } };
  }
  if (method === "DELETE") {
    if (oversized(body, BODY_CAPS.small)) return err(413, "payload too large");
    if (!body || typeof body.slug !== "string") return err(400, "slug is required");
    const workspaceId = safeWs(body.workspaceId);
    const removed = !!store.skills[workspaceId]?.[body.slug];
    if (removed) delete store.skills[workspaceId][body.slug];
    save();
    return { status: 200, body: { ok: true, workspaceId, removed, custom: list(workspaceId) } };
  }
  return null;
}
