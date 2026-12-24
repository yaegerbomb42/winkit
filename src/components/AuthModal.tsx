"use client";

import { X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { login, logout, register, useAccount } from "@/lib/authClient";

export function AccountButton({ onOpen }: { onOpen: () => void }) {
  const a = useAccount();
  const label = a.user ? a.user.email.split("@")[0] : "Sign in";
  return (
    <button onClick={onOpen} className="neo-btn h-10 gap-2 rounded-full px-3.5 text-[12.5px] text-white/80" title={a.user ? a.user.email : "Sign in"}>
      <span className="max-w-[110px] truncate">{label}</span>
      {a.user && <span className="rounded-full bg-white/[0.08] px-1.5 py-0.5 font-mono text-[10px] text-teal-100/80">{a.user.role === "admin" ? "admin" : a.user.tier}</span>}
    </button>
  );
}

export function AuthModal({ onClose }: { onClose: () => void }) {
  const a = useAccount();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = mode === "login" ? await login(email, password) : await register(email, password);
      if (!r.ok) {
        setError(r.error || "Something went wrong");
        return;
      }
      setPassword("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 backdrop-blur-[3px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="glass w-[380px] max-w-[calc(100vw-2rem)] rounded-[24px] !bg-[#0a0d13]/90 p-6" role="dialog" aria-label="Account">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[17px] font-semibold">{a.user ? "Account" : mode === "login" ? "Sign in" : "Create account"}</h2>
          <button onClick={onClose} className="neo-btn h-8 w-8 rounded-full" aria-label="Close">
            <X size={15} />
          </button>
        </div>
        {a.user ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-white/[0.06] bg-black/25 p-3 text-[13px] text-white/80">
              <div className="truncate">{a.user.email}</div>
              <div className="mt-1 font-mono text-[11px] text-white/45">
                role {a.user.role} · tier {a.user.tier} · compute {a.user.computeMode === "vps" ? "hosted VPS" : "local VM"}
              </div>
            </div>
            <button
              onClick={async () => {
                await logout();
                onClose();
              }}
              className="neo-btn h-9 w-full rounded-xl text-[13px]"
            >
              Sign out
            </button>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={submit}>
            <label className="block">
              <div className="label mb-1.5">Email</div>
              <input className="field" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label className="block">
              <div className="label mb-1.5">Password</div>
              <input className="field" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
            </label>
            {error && <div className="text-[12px] text-red-300/85">{error}</div>}
            <button disabled={busy} className="neo-btn h-10 w-full rounded-xl text-[13px] disabled:opacity-40" type="submit">
              {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
            </button>
            {a.signupAllowed ? (
              <button type="button" className="w-full text-center text-[12px] text-white/45 hover:text-white" onClick={() => setMode(mode === "login" ? "register" : "login")}>
                {mode === "login" ? "Need an account? Create one" : "Have an account? Sign in"}
              </button>
            ) : (
              <p className="text-center text-[11.5px] text-white/35">Sign-up is closed. Ask the admin for an account.</p>
            )}
            {!a.accountsExist && a.loaded && <p className="text-center text-[11.5px] text-white/35">No accounts yet. Run npm run seed:admin to create the admin account.</p>}
          </form>
        )}
      </div>
    </div>
  );
}
