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
  try {
    const data = JSON.parse(fs.readFileSync(ownerFile(owner, deps), "utf8"));
    return { ...empty(), ...data };
  } catch { return empty(); }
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
export const seg = (pathname, i) => decodeURIComponent(pathname.split("/").filter(Boolean)[i] || "");
