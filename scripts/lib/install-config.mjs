// Shared install manifest reader. Kept separate from install.mjs so the
// service supervisor and doctor can read it without importing the installer
// (a cycle that would deadlock the installer's top-level await).

import fs from "node:fs";
import path from "node:path";

export const INSTALL_FORMAT = "winkit-install";
export const INSTALL_VERSION = 1;

/** Reads <prefix>/install.json, returning null for missing or foreign manifests. */
export function readInstallConfig(prefix) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(prefix, "install.json"), "utf8"));
    return cfg && cfg.format === INSTALL_FORMAT ? cfg : null;
  } catch {
    return null;
  }
}

const SECRET_ENV_RE = /(^|_)(API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|PRIVATE_?KEY|ACCESS_?KEY)($|_)/i;
const SECRET_ENV_NAMES = new Set(["DATABASE_URL", "WINKIT_TOKEN", "WINKIT_VPS_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"]);

/** Environment for child processes with secret-looking variables removed (allow = explicit exceptions). */
export function scrubEnv(env = process.env, { allow = [] } = {}) {
  const keep = new Set(allow);
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (keep.has(k)) { out[k] = v; continue; }
    if (SECRET_ENV_NAMES.has(k) || SECRET_ENV_RE.test(k)) continue;
    out[k] = v;
  }
  return out;
}
