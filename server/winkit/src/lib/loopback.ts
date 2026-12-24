/**
 * Loopback view model: where work actually runs, derived ONLY from real
 * inputs the workspace already holds — compute route (local vs hosted),
 * daemon link state, the configured daemon URL, whether this page itself
 * is hosted, pairing-token presence, the last daemon state the poll
 * returned, and the last measured daemon-check round-trip (hist.lat).
 * Nothing is probed here and nothing is invented: no host/version rows
 * without daemon state, no latency number without a measurement, and
 * your own machine is never called a VM.
 */
import type { Link } from "./daemon";

export type LoopbackWhere = "this-machine" | "hosted" | "paired-machine";
export type LoopbackTone = "on" | "warn" | "off";
export type LoopbackRow = { label: string; value: string };
export type LoopbackView = {
  where: LoopbackWhere;
  chipLabel: string;
  tone: LoopbackTone;
  headline: string;
  rows: LoopbackRow[];
  nextStep: string;
};

export type LoopbackInput = {
  route: "local" | "vps";
  link: Link;
  daemonUrl: string;
  hostedPage: boolean;
  paired: boolean;
  state: { version?: string; host?: { platform: string; cores: number } } | null;
  lastRttMs?: number | null;
};

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]", "::1"];

function parseDaemonUrl(u: string): { hostPort: string; loopback: boolean } | null {
  try {
    const url = new URL(u);
    return { hostPort: url.port ? `${url.hostname}:${url.port}` : url.hostname, loopback: LOOPBACK_HOSTS.includes(url.hostname) };
  } catch {
    return null;
  }
}

function platformLabel(platform: string): string {
  if (platform === "darwin") return "Mac";
  if (platform === "win32") return "Windows";
  if (platform === "linux") return "Linux";
  return platform;
}

function latencyRow(lastRttMs: number | null | undefined): LoopbackRow {
  if (typeof lastRttMs === "number" && Number.isFinite(lastRttMs) && lastRttMs > 0) {
    return { label: "Last daemon check", value: `${Math.round(lastRttMs)} ms round-trip (measured)` };
  }
  return { label: "Last daemon check", value: "not measured yet" };
}

function stateRows(state: LoopbackInput["state"]): LoopbackRow[] {
  if (!state) return [];
  const rows: LoopbackRow[] = [];
  if (state.host) rows.push({ label: "Machine", value: `${platformLabel(state.host.platform)} · ${state.host.cores} cores` });
  if (state.version) rows.push({ label: "Daemon", value: `v${state.version}` });
  return rows;
}

export function buildLoopbackView(input: LoopbackInput): LoopbackView {
  const { route, link, hostedPage, paired, state, lastRttMs } = input;

  if (route === "vps") {
    const online = link === "online";
    return {
      where: "hosted",
      chipLabel: online ? "Hosted" : link === "auth" ? "Hosted · sign in" : "Hosted · offline",
      tone: online ? "on" : link === "auth" ? "warn" : "off",
      headline: "Work runs on the hosted computer",
      rows: [
        { label: "Connection", value: "same-origin proxy to the hosted daemon" },
        { label: "Pairing", value: "your account — no local pairing token" },
        ...stateRows(state),
        latencyRow(lastRttMs),
      ],
      nextStep: online
        ? "Nothing to pair. Switch compute to this machine in Compute settings to run locally instead."
        : link === "auth"
          ? "Sign in again so the hosted daemon accepts this session."
          : "The hosted daemon is not answering yet — it usually recovers on its own; check Compute settings if it stays offline.",
    };
  }

  const parsed = parseDaemonUrl(input.daemonUrl);
  const where: LoopbackWhere = parsed?.loopback ? "this-machine" : "paired-machine";
  const place = where === "this-machine" ? "This machine" : "Paired machine";
  const connection: LoopbackRow = parsed
    ? {
        label: "Connection",
        value: parsed.loopback ? `loopback daemon at ${parsed.hostPort}` : `daemon at ${parsed.hostPort}`,
      }
    : { label: "Connection", value: "daemon address not understood" };
  const pairing: LoopbackRow = {
    label: "Pairing",
    value: link === "online" ? "paired" : paired ? "token saved, not accepted yet" : "not paired",
  };
  const rows = [connection, pairing, ...stateRows(state), latencyRow(lastRttMs)];

  if (link === "online") {
    return {
      where,
      chipLabel: place,
      tone: "on",
      headline: where === "this-machine" ? "Work runs on this machine" : "Work runs on your paired machine",
      rows,
      nextStep: parsed
        ? "Nothing to do — runs execute there and stream back here."
        : "It answered, but the saved daemon address is not understood — fix it in Compute settings so this stays reliable.",
    };
  }
  if (link === "auth") {
    return {
      where,
      chipLabel: `${place} · re-pair`,
      tone: "warn",
      headline: `${place} rejected the pairing token`,
      rows,
      nextStep: "Re-pair from Compute settings — the saved token expired or was rotated on the daemon.",
    };
  }
  if (link === "offline") {
    return {
      where,
      chipLabel: `${place} · offline`,
      tone: "off",
      headline: `${place} daemon is not answering`,
      rows,
      nextStep: parsed
        ? `Start the Winkit daemon on that machine (expected at ${parsed.hostPort}), then this chip turns green on its own.`
        : "Fix the daemon address in Compute settings, then start the daemon on that machine.",
    };
  }
  // unpaired
  return {
    where,
    chipLabel: `${place} · not paired`,
    tone: "off",
    headline: `${place} is not paired yet`,
    rows,
    nextStep:
      hostedPage && where === "this-machine"
        ? "This hosted page will not probe a loopback daemon you have not paired. Pair this machine from Compute settings (or open Winkit on the machine itself) and work runs there."
        : "Pair this machine from Compute settings and work runs there — files and tools stay on it.",
  };
}
