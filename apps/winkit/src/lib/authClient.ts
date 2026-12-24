"use client";
import { apiPath, HOSTED_DAEMON_BASE, isHosted } from "./apiBase";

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

/**
 * Hosted (winkit.live) there is no Next server: /api/auth/* does not exist
 * there and the daemon auth gate answers it 401 "unauthorized" — the exact
 * bug that made correct admin credentials fail (2026-12-23). Hosted auth
 * goes to the daemon's real routes under /winkit (admin is a role on the
 * normal session); local dev keeps the Next /api/auth/* routes.
 */
export function mapAuthError(status: number, error?: string): string {
  const e = (error || "").trim();
  if (status === 401 || /unauthorized|invalid email or password/i.test(e)) return "Invalid email or password.";
  if (status === 404 || /not found/i.test(e)) return "Sign-in service not found — this tab may be stale. Refresh the page and try again.";
  if (status === 429) return e || "Too many sign-in attempts. Wait a minute and try again.";
  if (status >= 500) return "Sign-in service error. Try again in a moment.";
  return e || "Something went wrong";
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

async function refreshHostedAccount(): Promise<AccountState> {
  const [me, status] = await Promise.all([
    fetch(`${HOSTED_DAEMON_BASE}/auth/me`, { credentials: "same-origin", cache: "no-store" }).then((r) => r, () => null),
    fetch(`${HOSTED_DAEMON_BASE}/admin/status`, { credentials: "same-origin", cache: "no-store" }).then((r) => r, () => null),
  ]);
  const statusJson = status?.ok ? ((await status.json().then((j) => j, () => ({}))) as { configured?: boolean }) : {};
  let user: AccountUser | null = null;
  let isAdmin = false;
  if (me?.ok) {
    const j = (await me.json().then((j) => j, () => ({}))) as { user?: Partial<AccountUser> | null; isAdmin?: boolean; role?: string };
    isAdmin = j.isAdmin === true || j.role === "admin";
    if (j.user?.email) {
      user = {
        id: j.user.id || "admin",
        email: j.user.email,
        role: j.user.role === "admin" || isAdmin ? "admin" : "user",
        tier: j.user.tier === "paid" || isAdmin ? "paid" : "free",
        computeMode: "vps",
      };
    }
  }
  cache = {
    loaded: true,
    user,
    vpsAllowed: isAdmin,
    signupAllowed: false,
    accountsExist: statusJson.configured === true || user !== null,
    compute: { vpsConfigured: true, vpsHost: "winkit.live", mode: "vps" },
  };
  emit();
  return cache;
}

export async function refreshAccount(): Promise<AccountState> {
  if (isHosted()) return refreshHostedAccount();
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

async function postJsonUrl(url: string, body?: unknown) {
  const r = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const j = (await r.json().then((j) => j, () => ({}))) as { error?: string };
  return { ok: r.ok, status: r.status, error: r.ok ? undefined : mapAuthError(r.status, j.error) };
}

async function postJson(path: string, body?: unknown) {
  return postJsonUrl(apiPath(path), body);
}

export async function login(email: string, password: string) {
  const body = { email: normalizeEmail(email), password };
  const r = isHosted()
    ? await postJsonUrl(`${HOSTED_DAEMON_BASE}/admin/login`, body)
    : await postJson("/api/auth/login", body);
  if (r.ok) await refreshAccount();
  return r;
}

export async function register(email: string, password: string) {
  if (isHosted()) {
    return { ok: false, status: 403, error: "Sign-up is closed on the hosted site. Sign in with the admin account." };
  }
  const r = await postJson("/api/auth/register", { email: normalizeEmail(email), password });
  if (r.ok) await refreshAccount();
  return r;
}

export async function logout() {
  if (isHosted()) await postJsonUrl(`${HOSTED_DAEMON_BASE}/admin/logout`).then((r) => r, () => null);
  else await postJson("/api/auth/logout").then((r) => r, () => null);
  cache = { ...cache, user: null, vpsAllowed: false };
  emit();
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
