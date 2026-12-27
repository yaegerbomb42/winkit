/** How a quoted run ended and what it cost, as the daemon's ledger wrote it. */
type Figures = { costUsd: number | null; seconds: number | null; tokens: number | null; basis?: string };
export type Settlement = {
  quoteId: string; mode: "hosted" | "byok" | "local"; title: string; model: string; lane: string; outcome: "verified" | "best" | "input" | "failed" | "uncertain"; outcomeLabel: string; reason: string | null;
  priceUsd: number; chargedUsd: number; returnedUsd: number; rule: string; predicted: Figures; actual: Figures;
};

export const parseSettlement = (v: unknown): Settlement | null => {
  const s = v as Settlement | null;
  return s && typeof s === "object" && typeof s.outcomeLabel === "string" && !!s.predicted && !!s.actual && typeof s.chargedUsd === "number" ? s : null;
};
