"use client";
import { isHosted } from "./apiBase";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount } from "./authClient";
import { fetchComputeMode, fetchState, requestLocalAutoPair, setComputeRoute, startVm, useComputeRoute, type DaemonState, type Link } from "./daemon";
import { getSettings, updateSettings } from "./settings";

export type AutoBootPhase = "idle" | "pairing" | "starting" | "ready" | "stopped" | "signin" | "manual" | "error";

export type AutoBootDecision = "wait" | "start" | "ready" | "stopped" | "skip";

/**
 * Pure decision for automatic VM boot.
 * - Only an online, authenticated daemon link is acted on.
 * - A VM the user stopped explicitly in this session is left stopped.
 * - building/starting means someone is already booting it; running means done.
 */
export function decideAutoBoot(input: { link: Link; vm: DaemonState["vm"] | undefined; userStopped: boolean; attempted: boolean; runnerEnabled?: boolean }): AutoBootDecision {
  // Runner-first daemon: headless execution is ready without any VM/Docker.
  if (input.runnerEnabled && input.link === "online") return "ready";
  if (input.userStopped) return "stopped";
  if (input.link !== "online" || !input.vm) return "wait";
  if (input.vm === "running") return "ready";
  if (input.vm === "building" || input.vm === "starting") return "wait";
  if (input.attempted) return "skip";
  return "start"; // "off" or "paused"
}

export function autoBootLabel(mode: "local" | "vps", phase: AutoBootPhase, state: DaemonState | null): string {
  if (phase === "pairing") return "Connecting to the local daemon…";
  if (phase === "signin") return "Sign in to start your VM automatically";
  if (mode === "vps") return "Starting the hosted VPS VM…";
  const rt = state?.dockerRuntime;
  if (state && !state.docker) {
    const name = rt?.provider === "colima" ? "Colima" : rt?.provider === "orbstack" ? "OrbStack" : rt?.provider === "docker-desktop" ? "Docker Desktop" : "Docker";
    return "Starting " + name + " & booting local VM…";
  }
  if (state?.vm === "building") return "Building the local VM image…";
  return "Booting local VM…";
}

const saneDaemonUrl = () => (typeof window === "undefined" ? "" : getSettings().daemonUrl);

const isLoopbackDaemonUrl = (u: string) => {
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(u).hostname);
  } catch {
    return false;
  }
};

/**
 * Mode-aware automatic compute boot:
 * - Resolves the saved compute mode (local vs hosted VPS) on load, so routing is correct before any request.
 * - Local: silently pairs with the local daemon (same-machine dev only), then starts the VM, which
 *   brings up Colima/Docker in the background with host-fitted resources.
 * - VPS: never touches the local daemon or Docker; starts the hosted VM through the VPS proxy.
 */
export function useAutoCompute({
  link,
  state,
  refresh,
  onStatus,
}: {
  link: Link;
  state: DaemonState | null;
  refresh: () => void;
  onStatus: (s: { busy: boolean; line?: string; error?: string }) => void;
}) {
  const account = useAccount();
  const route = useComputeRoute();
  const [modeReady, setModeReady] = useState(false);
  const [phaseState, setPhase] = useState<AutoBootPhase>("idle");
  const [userStopped, setUserStopped] = useState(false);
  const [tick, setTick] = useState(0);
  const attempted = useRef<{ local: boolean; vps: boolean }>({ local: false, vps: false });
  const pairTried = useRef<{ token: string | null; at: number }>({ token: null, at: 0 });
  const [pairRetry, setPairRetry] = useState(0);
  const pairing = useRef(false);
  const starting = useRef(false);
  const statusRef = useRef(onStatus);
  useEffect(() => {
    statusRef.current = onStatus;
  }, [onStatus]);

  // Resolve the saved compute mode once the account state is known (and again after sign-in/out).
  useEffect(() => {
    if (!account.loaded) return;
    let alive = true;
    void fetchComputeMode().then((info) => {
      if (!alive) return;
      setComputeRoute(info?.mode ?? (isHosted() ? "vps" : "local"));
      setModeReady(true);
    });
    return () => {
      alive = false;
    };
  }, [account.loaded, account.user?.id]);

  // Switching modes clears the "user stopped" choice and allows one fresh auto-boot on the new target.
  const prevRoute = useRef(route);
  useEffect(() => {
    if (prevRoute.current === route) return;
    prevRoute.current = route;
    attempted.current[route] = false;
    queueMicrotask(() => {
      setUserStopped(false);
      setPhase("idle");
      statusRef.current({ busy: false, line: "", error: "" });
      refresh();
    });
  }, [route, refresh]);

  const needsPair = route === "local" && (link === "unpaired" || link === "auth");

  // Silent local pairing.
  useEffect(() => {
    if (!modeReady || !needsPair || pairing.current) return;
    if (isHosted()) return; // hosted: no local-daemon probing/CORS spam
    if (!account.loaded) return;
    const cur = getSettings();
    if (!isLoopbackDaemonUrl(cur.daemonUrl)) return;
    // Don't retry the same rejected token in a tight loop.
    if (link === "auth" && pairTried.current.token === cur.daemonToken && Date.now() - pairTried.current.at < 30_000) return;
    pairing.current = true;
    setPhase("pairing");
    void requestLocalAutoPair()
      .then((r) => {
        if (r.available && r.token) {
          pairTried.current = { token: r.token, at: Date.now() };
          updateSettings({ daemonToken: r.token });
          setPhase("idle");
          refresh();
        } else {
          setPhase(r.signInRequired ? "signin" : "manual");
          // The daemon may still be starting (dev launcher) — retry unless auto-pair is disabled for this app.
          if (!r.signInRequired && !/only available in local dev|opened on this machine/.test(r.reason || "")) {
            setTimeout(() => setPairRetry((n) => n + 1), 3000);
          }
        }
      })
      .finally(() => {
        pairing.current = false;
      });
  }, [modeReady, needsPair, link, account.loaded, account.accountsExist, account.user, refresh, tick, pairRetry]);

  // Local daemon offline (e.g. dev launcher still starting it): keep polling state cheaply via retries.
  useEffect(() => {
    if (!modeReady || route !== "local" || isHosted()) return;
    if (link !== "offline" && !(link === "auth" && phaseState !== "pairing")) return;
    const t = setTimeout(() => setTick((n) => n + 1), 3000);
    return () => clearTimeout(t);
  }, [modeReady, route, link, phaseState, tick]);

  // Automatic VM boot.
  useEffect(() => {
    if (!modeReady || starting.current) return;
    if (route === "vps" && !account.user) return;
    const decision = decideAutoBoot({ link, vm: state?.vm, userStopped, attempted: attempted.current[route], runnerEnabled: !!state?.runner?.runnerEnabled });
    if (decision === "ready" || decision === "stopped") return;
    if (decision !== "start") return;
    attempted.current[route] = true;
    starting.current = true;
    const mode = route;
    setPhase("starting");
    statusRef.current({ busy: true, line: autoBootLabel(mode, "starting", state), error: "" });
    let cancelled = false;
    const progress = setInterval(() => {
      void fetchState(getSettings())
        .then(({ state: st }) => {
          if (!cancelled) statusRef.current({ busy: true, line: autoBootLabel(mode, "starting", st) });
        })
        .catch(() => {});
    }, 2000);
    void startVm(getSettings(), (line) => {
      if (!cancelled && line) statusRef.current({ busy: true, line });
    })
      .then((err) => {
        if (err) {
          setPhase("error");
          statusRef.current({ busy: false, error: err });
        } else {
          setPhase("ready");
          statusRef.current({ busy: false, line: "" });
        }
      })
      .catch(() => {
        setPhase("error");
        statusRef.current({ busy: false, error: mode === "vps" ? "Hosted VPS unreachable" : "Daemon unreachable" });
      })
      .finally(() => {
        clearInterval(progress);
        starting.current = false;
        refresh();
      });
    return () => {
      cancelled = true;
      clearInterval(progress);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modeReady, route, link, state?.vm, state?.runner?.runnerEnabled, userStopped, account.accountsExist, account.user, tick]);

  // Derive display phases that follow directly from current inputs.
  let phase: AutoBootPhase = phaseState;
  if (state?.runner?.runnerEnabled && link === "online") phase = "ready";
  else if (userStopped) phase = "stopped";
  else if (state?.vm === "running" && link === "online") phase = "ready";
  else if (route === "local" && needsPair && !isLoopbackDaemonUrl(saneDaemonUrl())) phase = "manual";

  const markUserStopped = useCallback(() => {
    setUserStopped(true);
    setPhase("stopped");
  }, []);
  const markUserStarted = useCallback(() => {
    setUserStopped(false);
    attempted.current[route] = true;
  }, [route]);

  return {
    mode: route,
    modeReady,
    phase,
    userStopped,
    autoStarting: phase === "starting" || phase === "pairing",
    statusText: autoBootLabel(route, phase, state),
    markUserStopped,
    markUserStarted,
  };
}
