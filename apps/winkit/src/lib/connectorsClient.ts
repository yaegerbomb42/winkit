"use client";

import { useSyncExternalStore } from "react";
import { daemonBase } from "./daemon";
import { getSettings, updateSettings, type Settings } from "./settings";
import { BUILTIN_CONNECTORS, legacySecret, serviceOfConnector, type ConnectorHostState, type ConnectorVerification } from "./connectors";

/**
 * Browser client for the daemon's vault-backed connector store (/connectors).
 * Secret values are sent once over the authenticated daemon channel and stored encrypted in the
 * host SecretVault; the browser only ever receives hasSecret/fingerprint metadata.
 */

let host: ConnectorHostState | null = null;
let loadedFor = "";
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

const headers = (s: Settings) => ({ authorization: `Bearer ${s.daemonToken}`, "content-type": "application/json", "x-winkit-workspace": s.workspaceId || "default" });

async function call(s: Settings, method: "GET" | "POST" | "DELETE", body?: unknown, query = ""): Promise<ConnectorHostState> {
  const r = await fetch(`${daemonBase(s)}/connectors${query}`, { method, headers: headers(s), credentials: "include", cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as ConnectorHostState & { error?: string };
  if (!r.ok) throw new Error(j.error || `connectors request failed (${r.status})`);
  host = j;
  loadedFor = s.workspaceId || "default";
  emit();
  return j;
}

export const getConnectorHost = () => host;

export async function refreshConnectors(s: Settings = getSettings()): Promise<ConnectorHostState | null> {
  try {
    return await call(s, "GET");
  } catch {
    return null;
  }
}

export const saveConnector = async (s: Settings, body: { id: string; secrets?: Record<string, string>; enabled?: boolean }) => {
  const state = await call(s, "POST", body);
  // A changed credential invalidates any earlier verification result.
  if (body.secrets && Object.keys(body.secrets).length) clearVerification(body.id);
  return state;
};
export const removeConnector = async (s: Settings, id: string) => {
  const state = await call(s, "DELETE", undefined, "?id=" + encodeURIComponent(id));
  clearVerification(id);
  return state;
};

/* ───────────── live credential verification ───────────── */

const verifications = new Map<string, ConnectorVerification>();
const verificationListeners = new Set<() => void>();
const emitVerifications = () => verificationListeners.forEach((l) => l());

function clearVerification(id: string) {
  const service = serviceOfConnector(id);
  if (service && verifications.delete(service)) emitVerifications();
}

export const getVerification = (id: string): ConnectorVerification | null => {
  const service = serviceOfConnector(id);
  return service ? (verifications.get(service) ?? null) : null;
};

/** Asks the host daemon to ping the service with the vault token (read-only identity check). */
export async function testConnector(s: Settings, id: string): Promise<ConnectorVerification> {
  const r = await fetch(`${daemonBase(s)}/connectors/test`, {
    method: "POST",
    headers: headers(s),
    credentials: "include",
    cache: "no-store",
    body: JSON.stringify({ id }),
  });
  const j = (await r.json().catch(() => ({}))) as ConnectorVerification & { error?: string };
  if (!r.ok) throw new Error(j.error || `connection test failed (${r.status})`);
  if (j.service) {
    verifications.set(j.service, j);
    emitVerifications();
  }
  return j;
}

export function useVerification(id: string): ConnectorVerification | null {
  return useSyncExternalStore(
    (cb) => {
      verificationListeners.add(cb);
      return () => {
        verificationListeners.delete(cb);
      };
    },
    () => getVerification(id),
    () => null,
  );
}
export const saveCustomConnector = (s: Settings, custom: Record<string, unknown>) => call(s, "POST", { custom });
export const removeCustomConnector = (s: Settings, name: string) => call(s, "DELETE", undefined, "?custom=" + encodeURIComponent(name));

/**
 * One-time migration of connector secrets that older versions kept in localStorage. Each legacy
 * value is moved into the host vault and then stripped from browser settings.
 */
export async function migrateLegacyConnectorSecrets(s: Settings = getSettings()): Promise<number> {
  const state = host ?? (await refreshConnectors(s));
  if (!state) return 0;
  let moved = 0;
  const stripConnectors = { ...getSettings().connectors };
  let stripBrowser = false;
  for (const def of BUILTIN_CONNECTORS) {
    const legacy = legacySecret(def, getSettings());
    if (!legacy || !def.legacy) continue;
    const field = def.fields[0];
    if (!field) continue;
    try {
      await saveConnector(s, { id: def.id, secrets: { [field.name]: legacy } });
      moved++;
      if (def.legacy === "browserUseKey") stripBrowser = true;
      else delete stripConnectors[def.legacy];
    } catch {
      /* keep the legacy value if the daemon refused it */
    }
  }
  // Legacy custom MCP JSON may carry plaintext env/header secrets: move them to the vault.
  const legacyCustom = getSettings().mcpCustom;
  const split = splitLegacyCustomMcp(legacyCustom);
  if (split && Object.values(split.secrets).some((x) => Object.keys(x.env).length || Object.keys(x.headers).length)) {
    let allMoved = true;
    for (const [name, cfg] of Object.entries(split.servers)) {
      const sec = split.secrets[name];
      const remote = typeof cfg.url === "string";
      try {
        await saveCustomConnector(s, {
          name,
          transport: remote ? (cfg.type === "sse" ? "sse" : "http") : "stdio",
          command: cfg.command,
          args: cfg.args,
          url: cfg.url,
          env: sec.env,
          headers: sec.headers,
        });
        moved++;
      } catch {
        allMoved = false;
      }
    }
    if (allMoved) updateSettings({ mcpCustom: JSON.stringify(split.servers) });
  }
  if (moved) updateSettings({ connectors: stripConnectors, ...(stripBrowser ? { browserUseKey: "" } : {}) });
  return moved;
}

/** Legacy custom MCP JSON: split secret env/header values out so they can move to the vault. */
export function splitLegacyCustomMcp(text: string): { servers: Record<string, Record<string, unknown>>; secrets: Record<string, { env: Record<string, string>; headers: Record<string, string> }> } | null {
  if (!text.trim()) return null;
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const raw = ((j.mcpServers ?? j) || {}) as Record<string, Record<string, unknown>>;
    const servers: Record<string, Record<string, unknown>> = {};
    const secrets: Record<string, { env: Record<string, string>; headers: Record<string, string> }> = {};
    for (const [name, cfg] of Object.entries(raw)) {
      if (!cfg || typeof cfg !== "object") continue;
      const clean = { ...cfg };
      const sec = { env: {} as Record<string, string>, headers: {} as Record<string, string> };
      for (const key of ["env", "headers"] as const) {
        const m = cfg[key];
        if (m && typeof m === "object") {
          const kept: Record<string, string> = {};
          for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
            const val = String(v ?? "");
            if (/^\${[A-Z_][A-Z0-9_]*}$/.test(val)) kept[k] = val;
            else sec[key][k] = val;
          }
          clean[key] = kept;
        }
      }
      servers[name] = clean;
      secrets[name] = sec;
    }
    return { servers, secrets };
  } catch {
    return null;
  }
}

/**
 * Run-time hints for the daemon. When the vault store is reachable, secrets are not sent from the
 * browser at all (the daemon injects them from its vault). Legacy values are only forwarded while
 * the daemon is too old or unreachable to hold them.
 */
export async function connectorRunHints(s: Settings): Promise<{ env: Record<string, string>; browserUseKey: string; browserCloud: boolean; mcpCustom: string }> {
  const state = loadedFor === (s.workspaceId || "default") && host ? host : await refreshConnectors(s);
  if (state) {
    const split = splitLegacyCustomMcp(s.mcpCustom);
    // Browser Use key lives in the vault; the daemon mounts browser-cloud through its
    // secret proxy. The hint only tells JIT planning the server will exist.
    const item = state.items["conn:browser-use"];
    const browserCloud = !!item && item.enabled !== false && !!item.secrets?.BROWSER_USE_API_KEY?.hasSecret;
    return { env: {}, browserUseKey: "", browserCloud, mcpCustom: split ? JSON.stringify(split.servers) : s.mcpCustom };
  }
  const env: Record<string, string> = {};
  for (const def of BUILTIN_CONNECTORS) {
    const v = legacySecret(def, s);
    if (v && def.legacy && def.legacy !== "browserUseKey") env[def.legacy] = v;
  }
  return { env, browserUseKey: s.browserUseKey, browserCloud: !!s.browserUseKey, mcpCustom: s.mcpCustom };
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

export function useConnectorHost(): ConnectorHostState | null {
  return useSyncExternalStore(subscribe, getConnectorHost, () => null);
}
