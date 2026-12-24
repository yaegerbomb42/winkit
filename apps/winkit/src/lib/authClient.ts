"use client";
import { apiPath } from "./apiBase";

import { useCallback, useEffect, useState } from "react";

export type AccountUser = {
  id: string;
  email: string;
  role: "admin" | "user";
  tier: "free" | "paid";
  computeMode: "local" | "vps";
};

export type AccountState = {
  loaded: boolean;
  user: AccountUser | null;
  vpsAllowed: boolean;
  signupAllowed: boolean;
  accountsExist: boolean;
  compute: { vpsConfigured: boolean; vpsHost: string; mode: "local" | "vps" };
};

const EMPTY: AccountState = { loaded: false, user: null, vpsAllowed: false, signupAllowed: false, accountsExist: false, compute: { vpsConfigured: false, vpsHost: "", mode: "local" } };

let cache: AccountState = EMPTY;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export async function refreshAccount(): Promise<AccountState> {
  try {
    const r = await fetch(apiPath("/api/auth/me"), { credentials: "same-origin", cache: "no-store" });
    const j = (await r.json()) as Partial<AccountState>;
    cache = { ...EMPTY, ...j, compute: { ...EMPTY.compute, ...(j.compute ?? {}) }, loaded: true };
  } catch {
    cache = { ...cache, loaded: true };
  }
  emit();
  return cache;
}

async function postJson(path: string, body?: unknown) {
  const r = await fetch(apiPath(path), { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  return { ok: r.ok, error: j.error };
}

export async function login(email: string, password: string) {
  const r = await postJson("/api/auth/login", { email, password });
  if (r.ok) await refreshAccount();
  return r;
}

export async function register(email: string, password: string) {
  const r = await postJson("/api/auth/register", { email, password });
  if (r.ok) await refreshAccount();
  return r;
}

export async function logout() {
  await postJson("/api/auth/logout");
  await refreshAccount();
}

export function useAccount(): AccountState {
  const [state, setState] = useState(cache);
  useEffect(() => {
    const l = () => setState(cache);
    listeners.add(l);
    if (!cache.loaded) void refreshAccount();
    return () => {
      listeners.delete(l);
    };
  }, []);
  return state;
}

export const useRefreshAccount = () => useCallback(() => refreshAccount(), []);
