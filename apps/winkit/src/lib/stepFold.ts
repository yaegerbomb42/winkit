// Bulk fold for tool-step groups (transcript fold pattern, clean-room).
// Steps fold one-by-one; a long run means clicking every group to read it.
// One control expands/collapses every visible step group at once. The
// count is the real visible step-group count (audit rows never count),
// the control hides below two groups where bulk adds nothing, and an
// individual step toggle after a bulk fold still wins — the signal only
// re-applies when its nonce bumps.

export type StepFoldSignal = {
  open: boolean;
  /** Bumps on every bulk fold so a repeat fold re-applies to all steps. */
  nonce: number;
};

type RowLike = { kind: string; block?: { kind: string } | null };

/** Visible step groups in the rendered timeline rows. */
export function stepBlockCount(rows: readonly RowLike[]): number {
  return rows.filter((r) => r.kind === "block" && r.block?.kind === "step").length;
}

export type StepFoldState = {
  show: boolean;
  /** What the next bulk click does. */
  nextOpen: boolean;
  /** e.g. "expand 3 steps" / "collapse 3 steps". */
  label: string;
  ariaLabel: string;
};

export function stepFoldState(input: {
  stepCount: number;
  signal: StepFoldSignal | null;
}): StepFoldState {
  const nextOpen = !(input.signal?.open ?? false);
  const verb = nextOpen ? "expand" : "collapse";
  return {
    show: input.stepCount >= 2,
    nextOpen,
    label: `${verb} ${input.stepCount} steps`,
    ariaLabel: `${nextOpen ? "Expand" : "Collapse"} all ${input.stepCount} tool steps`,
  };
}

/** Next bulk signal: flip open, bump nonce. First fold expands. */
export function nextFoldSignal(signal: StepFoldSignal | null): StepFoldSignal {
  return { open: !(signal?.open ?? false), nonce: (signal?.nonce ?? 0) + 1 };
}
