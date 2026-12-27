"use client";

/** Client for the daemon's provider setup agent (daemon/provider-setup.mjs). Keys go up once and never come back. */
import { daemonBase, daemonHeaders } from "./daemon";
import { getSettings } from "./settings";
import { refreshProfiles } from "./settingsV2";
import { report } from "@/lib/report";

export type SetupProvider = { id: string; name: string; host: string; model: string; models: string[]; main: boolean };
export type SetupState = { free: { models: string[] } | null; mainProfileId: string | null; providers: SetupProvider[] };
export type SetupRow =
  | { status: "connected" | "already" | "backup"; name: string; model?: string }
  | { status: "failed"; name: string; detail?: string }
  | { status: "confirm"; id: string; name: string; host: string; baseUrl: string; model: string | null };
export type SetupReply = { ok: boolean; rows?: SetupRow[]; error?: string; needsBootstrap?: boolean; state?: SetupState };

async function call(path: string, body?: unknown): Promise<SetupReply & Partial<SetupState>> {
  const s = getSettings();
  try {
    const r = await fetch(`${daemonBase(s)}/providers/setup${path}`, {
      method: body === undefined ? "GET" : "POST", headers: daemonHeaders(s), credentials: "include", cache: "no-store",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = (await r.json().catch(() => ({}))) as SetupReply & Partial<SetupState>;
    if (r.status === 401) return { ok: false, error: "Sign in first." };
    return r.ok ? j : { ...j, ok: false, error: j.error || `Something went wrong (${r.status}).` };
  } catch {
    return { ok: false, error: "Winkit could not be reached. Check your connection and try again." };
  }
}

export async function fetchSetup(): Promise<SetupState | null> {
  const r = await call("");
  return r.ok && r.providers ? { free: r.free ?? null, mainProfileId: r.mainProfileId ?? null, providers: r.providers } : null;
}

async function change(path: string, body: unknown): Promise<SetupReply> {
  const r = await call(path, body);
  if (r.state) await refreshProfiles().catch(report("refresh models")); // runs resolve their model from this copy
  return r;
}

export const connectFree = (apiKey: string) => change("/free", { apiKey });
export const addAnything = (text: string) => change("/add", { text });
export const confirmHost = (id: string) => change("/confirm", { id });
export const addManual = (p: { name: string; baseUrl: string; apiKey: string; model: string }) => change("/manual", p);
export const setMain = (id: string, model?: string) => change("/main", { id, model });
export const removeProvider = (id: string) => change("/remove", { id });
