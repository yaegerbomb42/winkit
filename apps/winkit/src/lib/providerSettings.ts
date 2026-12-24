/**
 * Provider settings + normal-login role (S4, CEO-COMMS #896 contracts).
 * Pure helpers + daemon calls. Values go straight to the daemon vault;
 * this module never logs or stores a key value (admin pool reveal renders once, on click) — masked
 * preview is env NAMES only, reports are counts/status only.
 */
import { daemonBase, daemonHeaders } from "./daemon";
import { HOSTED_DAEMON_BASE, isHosted } from "./apiBase";
import type { Settings } from "./settings";

export type ProviderRow = {
  providerId: string;
  label: string;
  kind?: string;
  note?: string;
  keyUrl?: string | null;
  ways?: string[];
  configured?: boolean;
  backupCount?: number;
  profileId?: string | null;
  mainModel?: string | null;
  isMain?: boolean;
};
export type ProviderSettings = { role: string; catalog: ProviderRow[]; mainProfileId?: string | null };
export type Me = { authenticated: boolean; role: string; isAdmin: boolean; user?: { email?: string } | null };

const ENV_NAMES: Record<string, string> = {
  LITELLM_API_KEY: "LiteLLM Pool", GROQ_API_KEY: "Groq", MISTRAL_API_KEY: "Mistral",
  NVIDIA_API_KEY: "NVIDIA", OPENROUTER_API_KEY: "OpenRouter", GEMINI_API_KEY: "Gemini",
  GOOGLE_API_KEY: "Gemini", ZAI_API_KEY: "Z.AI", SILICONFLOW_API_KEY: "SiliconFlow",
  CLOUDFLARE_API_TOKEN: "Cloudflare", BEDROCK_API_KEY: "Bedrock", CRUSOE_API_KEY: "Crusoe",
  RADIUM_API_KEY: "Radium", NEWSAPI_API_KEY: "NewsAPI",
};

/** Names-only masked preview of a paste; never a value substring/length. */
export function detectedNames(text: string): string[] {
  const found: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*?)(?:_\d+)?\s*=/);
    const label = m ? ENV_NAMES[m[1]] : undefined;
    if (label && !found.includes(label)) found.push(label);
  }
  return found;
}

/** Grouped masked report line from import results (counts only). */
export function groupedReport(j: Record<string, unknown> | null): string {
  if (!j) return "";
  const groups = Array.isArray(j.groups) ? (j.groups as Record<string, unknown>[]) : [];
  if (groups.length)
    return groups.map((g) => `${g.label ?? g.providerId}: ${g.active ?? 0} active, ${g.backup ?? 0} backup${g.invalid ? `, ${g.invalid} invalid` : ""}`).join(" · ");
  const results = Array.isArray(j.results) ? (j.results as Record<string, unknown>[]) : [];
  if (results.length)
    return results.map((r) => `${r.label ?? r.providerId}: ${r.ok === false || r.status === "invalid" ? "rejected" : r.status ?? "saved"}`).join(" · ");
  return j.ok ? "Saved to vault." : String(j.error ?? "Import failed.");
}

async function call(s: Settings, path: string, init?: RequestInit): Promise<{ status: number; j: Record<string, unknown> | null }> {
  // Admin/provider routes live on the daemon root; VPS compute proxy base
  // (/winkit/api/compute/vps) 404s them — hosted always uses /winkit.
  const base = isHosted() ? HOSTED_DAEMON_BASE : daemonBase(s);
  const r = await fetch(`${base}${path}`, {
    ...init, headers: daemonHeaders(s), credentials: "include", cache: "no-store",
  }).then((res) => res, (e: unknown) => e instanceof Error ? e : new Error("daemon unreachable"));
  if (r instanceof Error) return { status: 0, j: { error: r.message } };
  return { status: r.status, j: (await r.json().then((j) => j, () => null)) as Record<string, unknown> | null };
}
const post = (s: Settings, path: string, body: unknown) =>
  call(s, path, { method: "POST", body: JSON.stringify(body) });

export async function fetchMe(s: Settings): Promise<Me | null> {
  const { status, j } = await call(s, "/auth/me");
  return status === 200 && j ? (j as unknown as Me) : null;
}
export async function fetchProviderSettings(s: Settings): Promise<ProviderSettings | null> {
  const { status, j } = await call(s, "/providers/settings");
  return status === 200 && j ? (j as unknown as ProviderSettings) : null;
}
/** Normal dashboard login; admin is a role on the same session. */
export const loginDashboard = (s: Settings, email: string, password: string) =>
  post(s, "/admin/login", { email, password });
export const configureProvider = (s: Settings, providerId: string, apiKey: string, accountId?: string) =>
  post(s, "/providers/settings/configure", { providerId, apiKey, accountId: accountId || undefined });
/** Priority: make a saved provider the main model route. */
export const activateProvider = (s: Settings, providerId: string) =>
  post(s, "/providers/settings/activate", { providerId });
export const importProviders = (s: Settings, text: string) => post(s, "/providers/import", { text });
export const serverPool = (s: Settings) => post(s, "/providers/server-pool", {});
/** Owner recovery: admin session only; value returned once, never stored. */
export const revealServerPool = (s: Settings) =>
  post(s, "/admin/providers/server-pool/reveal", { confirm: "reveal" });
export async function importProviderFile(s: Settings, filename: string, content: string) {
  const up = await post(s, "/providers/import-upload", { filename, content });
  const uploadId = up.j?.uploadId;
  if (typeof uploadId !== "string") return up;
  return post(s, `/providers/import-upload/${uploadId}/import`, {});
}

/** Opt-in only, default off: agent may set up keys from a chat paste. */
export const AGENT_CONSENT_KEY = "winkit.agentKeyImportConsent";
export function agentKeyImportConsent(): boolean {
  try { return localStorage.getItem(AGENT_CONSENT_KEY) === "true"; } catch (e) { void e; return false; }
}
export function setAgentKeyImportConsent(on: boolean): void {
  try { localStorage.setItem(AGENT_CONSENT_KEY, String(on)); } catch (e) { void e; /* private mode: consent stays session-only */ }
}
