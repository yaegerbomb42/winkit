"use client";

import { Check, Copy, Laptop, Plus, Server, X } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { useAccount } from "@/lib/authClient";
import { chooseComputeMode, fetchComputeMode, pairDaemon, setComputeRoute, type ComputeModeInfo } from "@/lib/daemon";
import {
  activeMachine,
  extractPairCode,
  initialWizard,
  loadFleet,
  machineOsLabel,
  newMachineId,
  normalizeDaemonUrl,
  removeMachine,
  renameMachine,
  saveFleet,
  setActiveMachine,
  setupCommand,
  setupHint,
  shapeMachineStatus,
  shapeReachability,
  subscribeFleet,
  upsertMachine,
  validateMachineInput,
  wizardReduce,
  type MachineFleet,
  type MachineOs,
  type MachineProfile,
  type MachineStatus,
  type Reachability,
} from "@/lib/machines";
import { getSettings, updateSettings } from "@/lib/settings";
import { hostedToggleVisible } from "@/lib/vmSettings";
import { formatErrorForLog } from "@/lib/errorInfo";

/** Local VM for everyone; the hosted toggle renders only for admins. */
export function ComputeModeToggle() {
  const account = useAccount();
  const [info, setInfo] = useState<ComputeModeInfo | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetchComputeMode().then((i) => {
      setInfo(i);
      if (i) setComputeRoute(i.mode);
    });
  }, [account.user?.id]);

  const choose = async (mode: "local" | "vps") => {
    setBusy(true);
    setError("");
    const r = await chooseComputeMode(mode);
    setBusy(false);
    if (r.error) return setError(r.error);
    setInfo(r);
  };

  const allowed = hostedToggleVisible(account.vpsAllowed);
  if (!allowed) {
    return (
      <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
        <div className="label mb-2.5">Local VM</div>
        <div className="glass flex w-fit gap-0.5 rounded-full p-1">
          <button className="seg flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium" data-on={true} disabled={busy} onClick={() => choose("local")}>
            <Laptop size={13} />
            Local VM
          </button>
        </div>
        {error && <div className="mt-2 text-[12px] text-red-300/80">{error}</div>}
        <MachineFleetSection onSwitch={() => void choose("local")} />
      </div>
    );
  }
  return (
    <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
      <div className="label mb-2.5">Local VM</div>
      <div className="glass flex w-fit gap-0.5 rounded-full p-1">
        <button className="seg flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium" data-on={(info?.preferred ?? "local") === "local"} disabled={busy} onClick={() => choose("local")}>
          <Laptop size={13} /> Local VM
        </button>
        <button
          className="seg flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium"
          data-on={info?.preferred === "vps"}
          disabled={busy}
          title="Hosted VM"
          onClick={() => choose("vps")}
        >
          <Server size={13} /> Hosted VM
        </button>
      </div>
      <div className="mt-3 font-mono text-[11px] tabular-nums leading-relaxed text-white/45">
        {info?.vpsConfigured ? info.vpsHost + " · 4 vCPU / 16 GB / 40 GB · persistent · idle-pause" : "Hosted VM not configured."}
        {info?.reason ? " · " + info.reason : ""}
      </div>
      {error && <div className="mt-1 text-[12px] text-red-300/80">{error}</div>}
      <MachineFleetSection onSwitch={() => void choose("local")} />
    </div>
  );
}

/* ───────────────────── machine fleet + connect wizard ───────────────────── */

async function probeDaemon(daemonUrl: string, token: string): Promise<{ checks: Reachability; status: MachineStatus }> {
  try {
    const r = await fetch(`${daemonUrl}/state`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    const state = r.ok ? await r.json().catch((e) => { console.warn("[b3:probeDaemon]", formatErrorForLog(e)); return null; }) : null;
    return {
      checks: shapeReachability({ status: r.status, state, hasToken: !!token }),
      status: r.ok ? shapeMachineStatus(state) : { ...shapeMachineStatus(null), link: r.status === 401 || r.status === 403 ? "auth" : "offline" },
    };
  } catch (e) {
    return {
      checks: shapeReachability({ fetchError: (e as Error).name === "TimeoutError" ? "daemon did not answer in 6s" : "daemon unreachable", hasToken: !!token }),
      status: shapeMachineStatus(null),
    };
  }
}

function useFleet(): MachineFleet {
  return useSyncExternalStore(subscribeFleet, loadFleet, loadFleet);
}

function MachineFleetSection({ onSwitch }: { onSwitch: () => void }) {
  const fleet = useFleet();
  const [statuses, setStatuses] = useState<Record<string, MachineStatus>>({});
  const [wizardOpen, setWizardOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const fleetRef = useRef(fleet);
  useEffect(() => {
    fleetRef.current = fleet;
  }, [fleet]);

  const poll = useCallback(async () => {
    const machines = fleetRef.current.machines;
    if (!machines.length) return;
    const entries = await Promise.all(machines.map(async (m) => [m.id, (await probeDaemon(m.daemonUrl, m.daemonToken)).status] as const));
    setStatuses(Object.fromEntries(entries));
  }, []);

  useEffect(() => {
    void poll();
    const t = setInterval(() => void poll(), 15000);
    return () => clearInterval(t);
  }, [poll, fleet.machines.length]);

  const switchTo = (m: MachineProfile) => {
    saveFleet(setActiveMachine(loadFleet(), m.id));
    updateSettings({ daemonUrl: m.daemonUrl, daemonToken: m.daemonToken });
    onSwitch();
  };

  const active = activeMachine(fleet);

  return (
    <div className="mt-4 border-t border-white/[0.06] pt-4">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="label">Machines</span>
        <button className="neo-btn flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium" onClick={() => setWizardOpen((o) => !o)}>
          {wizardOpen ? <X size={13} /> : <Plus size={13} />}
          {wizardOpen ? "Close" : "Connect your machine"}
        </button>
      </div>

      {fleet.machines.length === 0 && !wizardOpen && (
        <div className="rounded-2xl border border-dashed border-white/[0.09] px-4 py-3.5 text-[12px] leading-relaxed text-white/45">
          No machines yet.
        </div>
      )}

      <div className="space-y-2">
        {fleet.machines.map((m) => {
          const st = statuses[m.id];
          const isActive = active?.id === m.id;
          return (
            <div key={m.id} className={`rounded-2xl border p-3.5 transition ${isActive ? "border-teal-300/[0.28] bg-teal-300/[0.04] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]" : "border-white/[0.06] bg-black/20 hover:border-white/[0.11]"}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <i className={`dot shrink-0 ${st?.link === "online" ? "dot-live text-emerald-300" : st?.link === "auth" ? "text-amber-300" : "text-white/30"}`} />
                  {renaming === m.id ? (
                    <input
                      className="field !h-8 w-36 !rounded-full text-[12px]"
                      value={renameDraft}
                      autoFocus
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => {
                        saveFleet(renameMachine(loadFleet(), m.id, renameDraft));
                        setRenaming(null);
                      }}
                      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                    />
                  ) : (
                    <button
                      className="truncate text-left text-[13px] font-medium tracking-[-0.01em] text-white/90 transition hover:text-white"
                      title="Rename"
                      onClick={() => {
                        setRenaming(m.id);
                        setRenameDraft(m.name);
                      }}
                    >
                      {m.name}
                    </button>
                  )}
                  <span className="shrink-0 rounded-full border border-white/[0.07] bg-black/25 px-2 py-0.5 font-mono text-[10.5px] text-white/45">{machineOsLabel(m.os)}</span>
                  {isActive && <span className="flex shrink-0 items-center gap-1 rounded-full bg-teal-300/[0.14] px-2 py-0.5 font-mono text-[10px] font-medium text-teal-200"><Check size={10} />active</span>}
                </span>
                <span className="flex shrink-0 gap-1">
                  {!isActive && (
                    <button className="neo-btn h-8 rounded-full px-3.5 text-[12px] font-medium" onClick={() => switchTo(m)}>
                      Switch
                    </button>
                  )}
                  <button
                    className="h-8 rounded-full px-2.5 text-[12px] text-white/40 transition hover:bg-red-400/[0.08] hover:text-red-300"
                    title="Remove machine"
                    onClick={() => saveFleet(removeMachine(loadFleet(), m.id))}
                  >
                    Remove
                  </button>
                </span>
              </div>
              <div className="mt-1.5 truncate font-mono text-[10.5px] text-white/35">{m.daemonUrl}</div>
              <div className="mt-2 flex flex-wrap gap-1.5 font-mono text-[10.5px] tabular-nums text-white/50">
                {st?.link === "online" ? (
                  [
                    st.hostCores ? `${st.hostCores} cores` : null,
                    st.hostMemGb ? `${st.hostMemGb} GiB RAM` : null,
                    st.hostCpuPct !== null ? `CPU ${st.hostCpuPct}%` : null,
                    st.hostMemUsedPct !== null ? `RAM ${st.hostMemUsedPct}%` : null,
                    `VM ${st.vm}`,
                    st.docker ? "Docker up" : "Docker down",
                  ]
                    .filter(Boolean)
                    .map((badge) => (
                      <span key={badge} className="rounded-full border border-white/[0.06] bg-black/25 px-2 py-0.5">
                        {badge}
                      </span>
                    ))
                ) : (
                  <span className="rounded-full border border-white/[0.06] bg-black/25 px-2 py-0.5">
                    {st?.link === "auth" ? "reachable · pairing token rejected" : "offline"}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {wizardOpen && (
        <ConnectWizard
          onDone={(m) => {
            setWizardOpen(false);
            switchTo(m);
            void poll();
          }}
        />
      )}
    </div>
  );
}

function ConnectWizard({ onDone }: { onDone: (m: MachineProfile) => void }) {
  const [wiz, dispatch] = useReducer(wizardReduce, undefined, () => initialWizard());
  const [name, setName] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState("");

  const command = setupCommand(wiz.os);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      setLocalError("Clipboard blocked — select the command and copy it manually.");
    }
  };

  const check = async (tok = token) => {
    const url = normalizeDaemonUrl(wiz.daemonUrl);
    if (!url) return dispatch({ type: "fail", error: "Daemon URL must look like http://host:7777." });
    setBusy(true);
    setLocalError("");
    dispatch({ type: "check" });
    const { checks } = await probeDaemon(url, tok);
    setBusy(false);
    dispatch({ type: "check-result", checks });
  };

  const pair = async () => {
    const url = normalizeDaemonUrl(wiz.daemonUrl);
    const code = extractPairCode(pairCode);
    if (!url || !code) return setLocalError("Paste the pairing link or code the daemon printed.");
    setBusy(true);
    setLocalError("");
    try {
      const tok = await pairDaemon(url, code);
      setToken(tok);
      dispatch({ type: "paired" });
    } catch (e) {
      setLocalError((e as Error).message || "Pairing failed — codes are one-time; restart the daemon for a fresh one.");
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    const v = validateMachineInput({ name, os: wiz.os, daemonUrl: wiz.daemonUrl });
    if ("error" in v) return setLocalError(v.error);
    const profile: MachineProfile = {
      id: newMachineId(),
      name: v.name,
      os: v.os,
      daemonUrl: v.daemonUrl,
      daemonToken: token || getSettings().daemonToken,
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    };
    saveFleet(setActiveMachine(upsertMachine(loadFleet(), profile), profile.id));
    dispatch({ type: "saved" });
    onDone(profile);
  };

  const checkRow = (label: string, state: "ok" | "down" | "unknown" | "auth" | "unreachable") => (
    <div className="flex items-center gap-2.5 rounded-full border border-white/[0.06] bg-black/25 px-3 py-1.5 font-mono text-[11px] text-white/60">
      <i className={`dot ${state === "ok" ? "text-emerald-300" : state === "unknown" ? "text-white/30" : "text-amber-300"}`} />
      {label}: {state === "ok" ? "ready" : state}
      {state === "ok" && <Check size={11} className="text-emerald-300" />}
    </div>
  );

  return (
    <div className="mt-3 space-y-4 rounded-2xl border border-white/[0.08] bg-black/30 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
      <div className="flex items-center justify-between">
        <div className="label">Connect your machine</div>
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {(["os", "command", "pair", "name"] as const).map((step) => (
            <i
              key={step}
              className={`h-1.5 rounded-full transition-all ${
                wiz.step === step || (wiz.step === "checking" && step === "command") || (wiz.step === "error" && step === "command")
                  ? "w-5 bg-teal-300"
                  : "w-1.5 bg-white/[0.16]"
              }`}
            />
          ))}
        </div>
      </div>

      {wiz.step === "os" && (
        <>
          <div className="glass flex w-fit gap-0.5 rounded-full p-1">
            {(["macos", "linux", "vps"] as MachineOs[]).map((os) => (
              <button key={os} className="seg flex h-8 items-center rounded-full px-3.5 text-[12px] font-medium" data-on={wiz.os === os} onClick={() => dispatch({ type: "choose-os", os })}>
                {machineOsLabel(os)}
              </button>
            ))}
          </div>
          <div className="text-[12px] text-white/45">Pick where the daemon will run.</div>
        </>
      )}

      {(wiz.step === "command" || wiz.step === "error") && (
        <>
          <div className="max-w-[52ch] text-[12px] leading-relaxed text-white/50">{setupHint(wiz.os)}</div>
          <div className="flex items-start gap-2">
            <code className="scroll min-w-0 flex-1 overflow-x-auto rounded-xl border border-white/[0.06] bg-black/50 p-3 font-mono text-[11px] leading-relaxed text-teal-100/90">{command}</code>
            <button className="neo-btn flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium" onClick={copy}>
              {copied ? <Check size={13} className="text-emerald-300" /> : <Copy size={13} />}
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <label className="block">
            <div className="label mb-1.5">Daemon URL</div>
            <input
              className="field font-mono"
              spellCheck={false}
              value={wiz.daemonUrl}
              onChange={(e) => dispatch({ type: "set-url", daemonUrl: e.target.value })}
              placeholder="http://127.0.0.1:7777"
            />
          </label>
          {wiz.step === "error" && <div className="text-[12px] text-red-300/80">{wiz.error}</div>}
          <div className="flex gap-2">
            <button className="go-btn h-9 rounded-full px-4 text-[12.5px] disabled:opacity-40" disabled={busy} onClick={() => void check()}>
              {busy ? "Checking…" : wiz.step === "error" ? "Retry check" : "I ran it — check connection"}
            </button>
            <button className="h-9 rounded-full px-3 text-[12.5px] text-white/45 transition hover:bg-white/[0.05] hover:text-white" onClick={() => dispatch({ type: "back" })}>
              Back
            </button>
          </div>
        </>
      )}

      {wiz.step === "checking" && <div className="flex items-center gap-2.5 text-[12.5px] text-white/55"><span className="spin h-4 w-4 rounded-full border-2 border-white/10 border-t-teal-300" />Checking daemon + Docker reachability…</div>}

      {wiz.step === "pair" && (
        <>
          {wiz.checks && (
            <div className="flex flex-wrap gap-1.5">
              {checkRow("Daemon", wiz.checks.daemon)}
              {checkRow("Docker", wiz.checks.docker)}
            </div>
          )}
          <div className="max-w-[52ch] text-[12px] leading-relaxed text-white/50">
            Daemon is reachable. Paste the pairing link or code it printed (one-time) to pair this browser.
          </div>
          <input
            className="field font-mono"
            spellCheck={false}
            value={pairCode}
            onChange={(e) => setPairCode(e.target.value)}
            placeholder="/#pair=… or the code"
          />
          <div className="flex gap-2">
            <button className="go-btn h-9 rounded-full px-4 text-[12.5px] disabled:opacity-40" disabled={busy} onClick={() => void pair()}>
              {busy ? "Pairing…" : "Pair"}
            </button>
            <button className="h-9 rounded-full px-3 text-[12.5px] text-white/45 transition hover:bg-white/[0.05] hover:text-white" onClick={() => dispatch({ type: "back" })}>
              Back
            </button>
          </div>
        </>
      )}

      {wiz.step === "name" && (
        <>
          {wiz.checks && (
            <div className="flex flex-wrap gap-1.5">
              {checkRow("Daemon", wiz.checks.daemon)}
              {checkRow("Docker", wiz.checks.docker)}
              {checkRow("Paired", "ok")}
            </div>
          )}
          {wiz.checks?.docker === "down" && (
            <div className="rounded-xl border border-amber-300/[0.16] bg-amber-300/[0.05] px-3.5 py-2.5 text-[12px] leading-relaxed text-amber-200/80">Docker isn&apos;t running there yet — the daemon auto-starts it on first VM boot, so you can still save this machine.</div>
          )}
          <label className="block">
            <div className="label mb-1.5">Machine name</div>
            <input
              className="field"
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              placeholder={wiz.os === "vps" ? "Hetzner VPS" : wiz.os === "linux" ? "Home Linux" : "MacBook"}
              onKeyDown={(e) => e.key === "Enter" && save()}
            />
          </label>
          <button className="go-btn h-9 rounded-full px-4 text-[12.5px]" onClick={save}>
            Save &amp; switch to this machine
          </button>
        </>
      )}

      {localError && <div className="text-[12px] text-red-300/80">{localError}</div>}
    </div>
  );
}
