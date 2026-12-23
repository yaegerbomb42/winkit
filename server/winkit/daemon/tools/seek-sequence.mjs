// Adapted from OpenAI Codex `codex-rs/apply-patch/src/seek_sequence.rs`
// (openai/codex @ 254fb6369c0ee81c68cdcf0c996116e7156410a4, Apache-2.0,
// Copyright 2025 OpenAI). Ported from Rust to JavaScript; behavior, ladder
// order, and edge cases are preserved. License text: legal/third-party/
// openai-codex-LICENSE-Apache-2.0.txt. Listed in THIRD_PARTY_NOTICES.md.
//
// Changes from upstream: Rust slices/Option -> arrays/null; the return value
// also reports which strictness level matched (`seekSequenceDetailed`) so the
// caller can label an edit "exact" or "fuzzy" honestly instead of hiding drift.

/** Attempt to find `pattern` lines within `lines` at or after `start`.
 *  Strictness ladder: exact, trailing-whitespace-insensitive, trim-both,
 *  then Unicode-punctuation-normalised. When `eof` is true the search starts at
 *  end-of-file (upstream's doc also promises a fallback to `start`, but upstream's
 *  code has none; this port matches the code).
 *  Empty pattern -> start (no-op). pattern longer than lines -> null. */
export function seekSequenceDetailed(lines, pattern, start = 0, eof = false) {
  if (pattern.length === 0) return { index: start, level: "exact" };
  if (pattern.length > lines.length) return null;
  const searchStart = eof && lines.length >= pattern.length
    ? Math.max(lines.length - pattern.length, start)
    : start;
  const last = lines.length - pattern.length;
  const ladder = [
    ["exact", (a, b) => a === b],
    ["rstrip", (a, b) => a.trimEnd() === b.trimEnd()],
    ["trim", (a, b) => a.trim() === b.trim()],
    ["unicode", (a, b) => normalise(a) === normalise(b)],
  ];
  for (const [level, eq] of ladder) {
    for (let i = searchStart; i <= last; i++) {
      let ok = true;
      for (let p = 0; p < pattern.length; p++) {
        if (!eq(lines[i + p], pattern[p])) { ok = false; break; }
      }
      if (ok) return { index: i, level };
    }
  }
  return null;
}

export function seekSequence(lines, pattern, start = 0, eof = false) {
  const hit = seekSequenceDetailed(lines, pattern, start, eof);
  return hit ? hit.index : null;
}

// Common typographic punctuation -> ASCII, mirroring the upstream table.
function normalise(s) {
  return s.trim().replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u2018-\u201B]/g, "'")
    .replace(/[\u201C-\u201F]/g, '"')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}
