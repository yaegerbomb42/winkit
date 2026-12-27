// Shared owner-scoped file store for hosted API parity routes.
// One JSON file per owner under daemon HOME, atomic write, mode 0600.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const BODY_CAPS = { small: 16 * 1024, medium: 64 * 1024, large: 256 * 1024, events: 2 * 1024 * 1024 };
export const nowIso = () => new Date().toISOString();
export const newId = (p) => p + "_" + crypto.randomBytes(12).toString("hex");
export const err = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
export const notFound = (what) => err(404, what + " not found");

export function homeDir(deps = {}) {
  return deps.home || process.env.WINKIT_HOME || path.join(os.homedir(), ".winkit");
}
function ownerFile(owner, deps) {
  const key = crypto.createHash("sha256").update(String(owner)).digest("hex").slice(0, 32);
  return path.join(homeDir(deps), "hosted-api", key + ".json");
}
const empty = () => ({ sessions: {}, memories: {}, skills: {}, ollamaProfiles: [] });
export function loadStore(owner, deps = {}) {
  const file = ownerFile(owner, deps);
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch (e) { if (e.code === "ENOENT") return plain(empty()); throw e; }
  // An unreadable store is an error, not an empty one: the next save would erase it.
  return plain({ ...empty(), ...JSON.parse(text) });
}
// Ids and workspace names come from requests. Null-prototype maps keep names
// like "constructor" from resolving to (and writing onto) the global Object.
const bare = (o) => Object.assign(Object.create(null), o);
function plain(d) {
  const skills = bare(d.skills);
  for (const ws of Object.keys(skills)) skills[ws] = bare(skills[ws]);
  return { ...d, sessions: bare(d.sessions), memories: bare(d.memories), skills };
}
export function saveStore(owner, data, deps = {}) {
  const file = ownerFile(owner, deps);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp-" + process.pid + "-" + crypto.randomBytes(4).toString("hex");
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}
// Body cap check: dispatcher passes raw byte length when available.
export function oversized(body, cap) {
  if (body == null) return false;
  try { return Buffer.byteLength(typeof body === "string" ? body : JSON.stringify(body)) > cap; }
  catch { return true; }
}
export const str = (v, max = 200) => (typeof v === "string" ? v.slice(0, max) : undefined);
export const seg = (pathname, i) => {
  const raw = pathname.split("/").filter(Boolean)[i] || "";
  try { return decodeURIComponent(raw); } catch { return raw; } // malformed escape: matches no id
};
