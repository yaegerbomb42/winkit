/**
 * Provider profile metadata store (docs/notes/03). Metadata (no secrets) lives in
 * ~/.winkit/providers.json; credentials live in the SecretVault under "profile:<id>".
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getVault, winkitHome, writePrivateFile } from "./vault";
import { normalizeCapabilityMeta, type CapabilityMeta } from "../../../shared/model-capabilities.mjs";

export type ProfileProtocol = "anthropic" | "openai-chat" | "openai-responses" | "gemini-native";
export type ProfileAuth = "bearer" | "header" | "query" | "none";

export type StoredProfile = {
  id: string;
  owner: string;
  label: string;
  providerId: string;
  protocol: ProfileProtocol;
  authScheme: ProfileAuth;
  baseUrl: string;
  model: string;
  models: string[];
  /** Non-secret tier hints used by TopographicField preset routing. */
  tierModels?: Partial<Record<"fast" | "balanced" | "frontier", string>>;
  /** Provider-reported capability metadata (e.g. Ollama /api/show), preserved verbatim. */
  capabilities?: CapabilityMeta;
  /** Per-model reported capabilities keyed by model id. */
  modelCapabilities?: Record<string, CapabilityMeta>;
  /** User-verified capabilities; highest precedence, explicit false wins. */
  verifiedCapabilities?: CapabilityMeta;
  /** Provider-level routing switch. */
  enabled: boolean;
  /** Per-model routing switches; a missing model is active. */
  modelStates: Record<string, boolean>;
  createdAt: string;
  updatedAt: string;
};

export type PublicProfile = Omit<StoredProfile, "owner"> & {
  credentialMeta: { hasSecret: boolean; fingerprint: string | null };
};

type FileShape = { v: 1; profiles: Record<string, StoredProfile>; active: Record<string, string> };

const PROTOCOLS: ProfileProtocol[] = ["anthropic", "openai-chat", "openai-responses", "gemini-native"];
const AUTHS: ProfileAuth[] = ["bearer", "header", "query", "none"];

function file() {
  return path.join(winkitHome(), "providers.json");
}

function load(): FileShape {
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8")) as FileShape;
    return { v: 1, profiles: j.profiles ?? {}, active: j.active ?? {} };
  } catch {
    return { v: 1, profiles: {}, active: {} };
  }
}

function save(data: FileShape) {
  writePrivateFile(file(), JSON.stringify(data, null, 2));
}

const vaultName = (id: string) => "profile:" + id;

export function toPublic(p: StoredProfile): PublicProfile {
  const secret = getVault().get(p.owner, vaultName(p.id));
  const { owner: _owner, ...rest } = p;
  void _owner;
  return { ...rest, credentialMeta: { hasSecret: !!secret, fingerprint: secret ? getVault().fingerprint(secret) : null } };
}

export function listProfiles(owner: string): PublicProfile[] {
  return Object.values(load().profiles)
    .filter((p) => p.owner === owner)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(toPublic);
}

export function getProfile(owner: string, id: string): StoredProfile | null {
  const p = load().profiles[id];
  return p && p.owner === owner ? p : null;
}

export function getProfileSecret(p: StoredProfile): string {
  return getVault().get(p.owner, vaultName(p.id)) ?? "";
}

/**
 * Every vaulted secret for an owner, for exact-value scrubbing of text
 * about to leave the host (Stage-B extraction). Server-only: never
 * serialize into a response.
 */
export function listProfileSecrets(owner: string): string[] {
  return Object.values(load().profiles)
    .filter((p) => p.owner === owner)
    .map((p) => getProfileSecret(p))
    .filter(Boolean);
}

export function activeProfileId(owner: string): string | null {
  const data = load();
  const id = data.active[owner];
  if (id && data.profiles[id]?.owner === owner) return id;
  const first = Object.values(data.profiles).find((p) => p.owner === owner);
  return first?.id ?? null;
}

export function setActiveProfile(owner: string, id: string): boolean {
  const data = load();
  if (data.profiles[id]?.owner !== owner) return false;
  data.active[owner] = id;
  save(data);
  return true;
}

export type ProfileInput = {
  id?: string;
  label?: string;
  providerId?: string;
  protocol?: string;
  authScheme?: string;
  baseUrl?: string;
  model?: string;
  models?: unknown;
  tierModels?: unknown;
  capabilities?: unknown;
  modelCapabilities?: unknown;
  verifiedCapabilities?: unknown;
  enabled?: unknown;
  modelStates?: unknown;
  apiKey?: string;
};

const clean = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function upsertProfile(owner: string, input: ProfileInput): PublicProfile {
  const data = load();
  const now = new Date().toISOString();
  const existing = input.id ? data.profiles[input.id] : undefined;
  if (input.id && (!existing || existing.owner !== owner)) throw new Error("profile not found");
  const protocol = PROTOCOLS.includes(input.protocol as ProfileProtocol) ? (input.protocol as ProfileProtocol) : existing?.protocol ?? "openai-chat";
  const authScheme = AUTHS.includes(input.authScheme as ProfileAuth) ? (input.authScheme as ProfileAuth) : existing?.authScheme ?? "bearer";
  const baseUrl = clean(input.baseUrl, 500) || existing?.baseUrl || "";
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) throw new Error("baseUrl must be an http(s) URL");
  // baseUrl is echoed back in PublicProfile; credentials embedded in it would
  // leak to the client and bypass the vault. Keys belong in the vault only.
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
    if (parsed.username || parsed.password) throw new Error("baseUrl must not contain credentials; save the key separately");
  } catch (e) {
    if (e instanceof Error && e.message.includes("credentials")) throw e;
    throw new Error("baseUrl must be a valid http(s) URL");
  }
  // A vaulted secret is bound to the origin it was saved for. Changing
  // scheme/host/port without a fresh key would silently re-aim that secret
  // at a new host on the next request; refuse and make the user re-enter
  // the key for the new origin. Same-origin path changes keep the key.
  if (existing && !(typeof input.apiKey === "string" && input.apiKey.trim())) {
    let existingOrigin = "";
    try { existingOrigin = new URL(existing.baseUrl).origin; } catch { existingOrigin = ""; }
    if (existingOrigin && existingOrigin !== parsed.origin && getVault().get(owner, vaultName(existing.id))) {
      throw new Error("baseUrl origin changed; re-enter a fresh api key for the new host (the saved key stays bound to " + existingOrigin + ")");
    }
  }
  const id = existing?.id ?? "prof_" + crypto.randomBytes(8).toString("hex");
  const models = Array.isArray(input.models) ? input.models.filter((m): m is string => typeof m === "string").slice(0, 500) : existing?.models ?? [];
  const tierModels =
    input.tierModels && typeof input.tierModels === "object"
      ? (Object.fromEntries(Object.entries(input.tierModels as Record<string, unknown>).filter(([k, v]) => ["fast", "balanced", "frontier"].includes(k) && typeof v === "string")) as StoredProfile["tierModels"])
      : existing?.tierModels;
  const cleanCaps = (v: unknown, fallback: CapabilityMeta | undefined) => normalizeCapabilityMeta(v) ?? fallback;
  const modelCapabilities =
    input.modelCapabilities && typeof input.modelCapabilities === "object"
      ? (Object.fromEntries(Object.entries(input.modelCapabilities as Record<string, unknown>).map(([k, v]) => [k.slice(0, 200), normalizeCapabilityMeta(v)]).filter(([, v]) => v).slice(0, 500)) as Record<string, CapabilityMeta>)
      : existing?.modelCapabilities;
  const modelStates =
    input.modelStates && typeof input.modelStates === "object"
      ? (Object.fromEntries(Object.entries(input.modelStates as Record<string, unknown>).filter(([k, v]) => k.length <= 200 && typeof v === "boolean").slice(0, 500)) as Record<string, boolean>)
      : existing?.modelStates ?? {};
  const profile: StoredProfile = {
    id,
    owner,
    label: clean(input.label, 80) || existing?.label || clean(input.providerId, 40) || "Provider",
    providerId: clean(input.providerId, 40) || existing?.providerId || "custom",
    protocol,
    authScheme,
    baseUrl: baseUrl.replace(/\/+$/, ""),
    model: clean(input.model, 200) || existing?.model || "",
    models,
    tierModels,
    capabilities: cleanCaps(input.capabilities, existing?.capabilities),
    modelCapabilities,
    verifiedCapabilities: cleanCaps(input.verifiedCapabilities, existing?.verifiedCapabilities),
    enabled: typeof input.enabled === "boolean" ? input.enabled : existing?.enabled ?? true,
    modelStates,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  // Vault-first: the secret is encrypted at rest before any profile metadata
  // is persisted, so a vault failure can never leave a keyless profile that
  // looks connected. (A metadata failure after this leaves only an orphan
  // vault entry, which no profile references.)
  if (typeof input.apiKey === "string" && input.apiKey.trim()) getVault().set(owner, vaultName(id), input.apiKey.trim());
  data.profiles[id] = profile;
  if (!data.active[owner]) data.active[owner] = id;
  save(data);
  return toPublic(profile);
}

export function deleteProfile(owner: string, id: string): boolean {
  const data = load();
  if (data.profiles[id]?.owner !== owner) return false;
  delete data.profiles[id];
  if (data.active[owner] === id) delete data.active[owner];
  save(data);
  getVault().delete(owner, vaultName(id));
  return true;
}

/** Moves profiles (and their vault secrets) from one owner to another. */
export function transferProfiles(from: string, to: string): number {
  if (from === to) return 0;
  const data = load();
  let n = 0;
  const vault = getVault();
  for (const p of Object.values(data.profiles)) {
    if (p.owner !== from) continue;
    const secret = vault.get(from, vaultName(p.id));
    p.owner = to;
    if (secret) {
      vault.set(to, vaultName(p.id), secret);
      vault.delete(from, vaultName(p.id));
    }
    n++;
  }
  if (data.active[from] && !data.active[to]) data.active[to] = data.active[from];
  delete data.active[from];
  if (n) save(data);
  return n;
}
