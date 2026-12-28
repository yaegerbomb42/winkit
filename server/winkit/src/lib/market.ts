/** Quotes before a run and the receipt after it. Every figure comes from the daemon (daemon/market/). */
import { daemonJson } from "./daemon";
import type { Settings } from "./settings";
import type { RunLimits } from "./runLimits";

export { parseSettlement, type Settlement } from "./settlement";

export type Autonomy = "read-only" | "local-edits" | "external-ask" | "full";
export type Offer = {
  id: string; mode: "hosted" | "byok" | "local"; free: boolean; title: string; model: string; available: boolean; reason: string | null;
  priceUsd: number; providerCostUsd: number | null; priceSource: { source: string; asOf: string } | null; quota: string | null;
  tokens: number; etaSeconds: number; basis: string; confidence: number; confidenceLabel: string;
  capUsd: number; minutes: number; autonomy: Autonomy; onTimeout: "best" | "pause"; lane: string; proof: string; escalation: string; rule: string;
};
export type Account = { balanceUsd: number; heldUsd: number };
export type Quotes = { id: string; expiresAt: string; lane: string; laneName: string; offers: Offer[]; recommended: string | null; autopilot: boolean; account: Account; checkout: { open: boolean; label: string } };
export type Custom = { capUsd?: number; minutes?: number; autonomy?: Autonomy; onTimeout?: "best" | "pause" };
export type Choice = { id: string; offerId: string; customize: Custom };
export const fetchQuotes = (s: Settings, prompt: string, lane: string, customize: Custom) => daemonJson<Quotes>(s, "/market/quotes", { method: "POST", body: { prompt, lane, customize } });

export const AUTONOMY: { id: Autonomy; label: string; hint: string }[] = [
  { id: "full", label: "Autopilot", hint: "Never stops to ask" },
  { id: "external-ask", label: "Ask first", hint: "Asks before it sends, buys, publishes or deletes" },
  { id: "read-only", label: "Read only", hint: "Changes nothing" },
];
export const autonomyOf = (id: Autonomy) => AUTONOMY.find((a) => a.id === id) ?? { id, label: "Local edits", hint: "Edits files, nothing outside" };

export const money = (n: number) => "$" + (n === 0 ? "0" : n < 0.01 ? n.toFixed(4) : n.toFixed(2));
export const about = (seconds: number) => (seconds < 90 ? "~1 min" : seconds < 5400 ? `~${Math.round(seconds / 60)} min` : `~${(seconds / 3600).toFixed(1)} h`);
export const count = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(n));

/** One plain line about who pays, under the option's name. */
export function whoPays(o: Offer): string {
  if (o.mode === "hosted") return o.available ? "Runs on Winkit’s key" : o.reason ?? "Not available";
  if (!o.available) return o.reason ?? "Not available";
  if (o.mode === "local") return "Your machine, no quota";
  if (o.free) return o.quota ? "Your key. " + o.quota : "Your key, free model";
  return o.providerCostUsd === null ? "Your key. This provider publishes no price we can cite" : `Your key. ${o.title} bills you about ${money(o.providerCostUsd)}`;
}

/** The dials become the starting point of each offer; the card can still change them. */
export const customFrom = (l: RunLimits): Custom => ({ minutes: l.minutes, ...(l.usd > 0 ? { capUsd: l.usd } : {}), ...(l.autonomy ? { autonomy: l.autonomy } : {}) });

const ORDER = ["scout", "fast", "balanced", "thorough", "max"];
export const strongerLane = (lane: string) => ORDER[Math.min(ORDER.length - 1, ORDER.indexOf(lane) + 1)];
