// Claude Code context economy: boilerplate is sent once per session, not
// once per run. Measured 2026-12-22 (main 52f654d5): run-config +
// trajectory boilerplate cost ~356 tokens and was repeated verbatim on
// every resumed run, where the CLI session history already contains it.
// Fresh sessions get compact boilerplate + a one-time token-discipline
// contract; resumed sessions with an unchanged boilerplate digest get a
// one-line delta. A changed config always re-sends (never silently stale).
import crypto from "node:crypto";

/** Rough token estimate (ceil utf8Bytes/4), same convention as repo-map. */
export function estimateTokens(text) {
  return Math.ceil(Buffer.byteLength(String(text || ""), "utf8") / 4);
}

// One-time contract, ~50 tokens, aimed at the real sinks: full-suite test
// dumps and whole-file reads landing in context as tool results.
export const TOKEN_DISCIPLINE =
  "Token discipline: targeted tests first, full suite only at the gate; " +
  "summarize command/test output (counts, failures, tail) instead of dumping it; " +
  "read file ranges, not whole files; reuse context already loaded instead of re-reading.";

export function boilerplateDigest(configPrompt) {
  return crypto.createHash("sha256").update(String(configPrompt || "")).digest("hex").slice(0, 16);
}

/**
 * Assemble the user prompt for one Claude Code run.
 * Returns { prompt, digest, deduped, boilerplateTokens } — digest is what
 * the caller persists on the session so the next resumed run can dedupe.
 */
export function assembleClaudePrompt({ configPrompt, task, resumed = false, priorDigest = null } = {}) {
  const digest = boilerplateDigest(configPrompt);
  const deduped = Boolean(resumed && priorDigest && priorDigest === digest);
  if (deduped) {
    return {
      prompt: `Winkit: same run config as before [${digest}]. Task: ${task}`,
      digest, deduped, boilerplateTokens: estimateTokens(configPrompt),
    };
  }
  return {
    prompt: `${configPrompt}\n${TOKEN_DISCIPLINE}\n\nTask: ${task}`,
    digest, deduped, boilerplateTokens: estimateTokens(configPrompt),
  };
}
