// Trajectory search bar finish (find-bar pattern, clean-room). One clear
// control resets query + errors-only together, Esc clears the query, the
// errors pill carries the real error count, and the count label states
// matches plainly. Counts cover trajectory entries only — audit rows are
// labelled separately by their own pill, never folded in here.

export type SearchBarEntryLike = {
  kind?: string | null;
  err?: boolean | null;
};

/** Entries the errors-only filter would keep — same predicate, one truth. */
export function trajectoryErrorCount(entries: readonly SearchBarEntryLike[]): number {
  return entries.filter((e) => e.err || e.kind === "error").length;
}

export type SearchBarState = {
  /** A query (non-blank) or errors-only is narrowing the trajectory. */
  active: boolean;
  showClear: boolean;
  clearLabel: string;
  /** e.g. "3 of 12 match" while filtering, "12 entries" when idle. */
  countLabel: string;
  /** e.g. "errors 2", or plain "errors" when there are none. */
  errorsLabel: string;
};

export function searchBarState(input: {
  query: string;
  errorsOnly: boolean;
  filtered: number;
  total: number;
  errorCount: number;
}): SearchBarState {
  const active = input.query.trim().length > 0 || input.errorsOnly;
  return {
    active,
    showClear: active,
    clearLabel: "Clear search and filters",
    countLabel: active
      ? `${input.filtered} of ${input.total} match`
      : `${input.total} ${input.total === 1 ? "entry" : "entries"}`,
    errorsLabel: input.errorCount > 0 ? `errors ${input.errorCount}` : "errors",
  };
}
