/**
 * Loop-breaker card model for the trajectory stream.
 *
 * The daemon tool registry journals `tool.loop_breaker_tripped` when the
 * same call (same tool, same input, same normalized error) has failed at
 * the threshold, and `tool.loop_breaker` when the next identical retry is
 * denied pending approval. This model renders exactly that evidence —
 * tool, verbatim failed count, short fingerprint — and never invents a
 * clearing/approval outcome the daemon did not report. Clean-room pattern
 * (agent UIs surface a stuck-loop guard instead of silent retries); no
 * copied code.
 */

export type LoopBreakerMeta = {
  state: "tripped" | "blocked";
  toolId: string;
  /** Identical failures so far, verbatim from the daemon event/result. */
  count: number;
  /** Error fingerprint from the journal event; null on the text fallback. */
  fingerprint: string | null;
  requiresApproval: boolean;
  source: "journal" | "denied-result";
};

const FINGERPRINT = /^[0-9a-f]{8,64}$/i;

function validCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

/**
 * Parse a daemon journal frame into loop-breaker meta, or null when the
 * frame is unrelated or malformed (a wrong card is worse than no card).
 * Accepts the raw journal type and the winkit-wrapped event variant.
 */
export function parseLoopBreakerEvent(ev: unknown): LoopBreakerMeta | null {
  if (!ev || typeof ev !== "object") return null;
  const e = ev as Record<string, unknown>;
  const name = e.type === "winkit" ? e.event : e.type;
  if (name !== "tool.loop_breaker_tripped" && name !== "tool.loop_breaker") return null;
  const toolId = typeof e.toolId === "string" ? e.toolId.trim() : "";
  if (!toolId || !validCount(e.count)) return null;
  if (typeof e.fingerprint !== "string" || !FINGERPRINT.test(e.fingerprint)) return null;
  const blocked = name === "tool.loop_breaker";
  return {
    state: blocked ? "blocked" : "tripped",
    toolId,
    count: e.count,
    fingerprint: e.fingerprint,
    requiresApproval: blocked && e.requiresApproval === true,
    source: "journal",
  };
}

const DENIED_TEXT = /loop-breaker: identical call already failed (\d+)× with the same error; approval required to retry/;

/**
 * Fallback for runs where only the denied tool result reaches the stream:
 * the daemon's error text carries the count verbatim, but no fingerprint —
 * so fingerprint stays null rather than being reconstructed.
 */
export function loopBreakerFromDeniedText(text: string, toolId?: string | null): LoopBreakerMeta | null {
  const m = DENIED_TEXT.exec(text ?? "");
  if (!m) return null;
  const count = Number(m[1]);
  if (!validCount(count)) return null;
  return {
    state: "blocked",
    toolId: (toolId ?? "").trim() || "tool",
    count,
    fingerprint: null,
    requiresApproval: true,
    source: "denied-result",
  };
}

export type LoopBreakerCard = {
  headline: string;
  guidance: string;
  fingerprintShort: string | null;
};

/** Honest card copy: change-or-approve only when approval is actually required. */
export function loopBreakerCard(meta: LoopBreakerMeta): LoopBreakerCard {
  const fingerprintShort = meta.fingerprint ? meta.fingerprint.slice(0, 8) : null;
  if (meta.state === "blocked") {
    return {
      headline: `Identical call blocked — ${meta.toolId} already failed ${meta.count}× with the same error`,
      guidance: meta.requiresApproval
        ? "Change the input or approve one retry."
        : "Change the input before retrying.",
      fingerprintShort,
    };
  }
  return {
    headline: `Loop breaker tripped — ${meta.toolId} failed ${meta.count}× identically`,
    guidance: "The next identical retry will be blocked unless it is approved.",
    fingerprintShort,
  };
}

/**
 * The denied result and its journal event describe the same block; when the
 * journal card is already in the stream, the inline fallback hides so the
 * block is said once, with the fingerprint.
 */
export function shouldHideInlineLoopBreaker(meta: LoopBreakerMeta, journalMetas: LoopBreakerMeta[]): boolean {
  if (meta.source !== "denied-result") return false;
  return journalMetas.some(
    (j) => j.source === "journal" && j.state === "blocked" && j.toolId === meta.toolId && j.count === meta.count,
  );
}
