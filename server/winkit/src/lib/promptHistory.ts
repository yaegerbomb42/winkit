/**
 * Prompt history recall: sent prompts are remembered per workspace so
 * Up in the composer recalls older prompts and Down walks back to the
 * draft that was stashed when recall started (Claude Code / shell
 * pattern, clean-room). Only prompts the user actually sent are stored;
 * attachments are not part of history. Pure helpers, unit-tested in
 * tests/prompt-history.test.mjs.
 */

export const HISTORY_MAX = 50;
export const HISTORY_MAX_CHARS = 4000;

export type HistoryStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type RecallState = { index: number | null; stash: string };

export function historyKey(workspaceId: string | null | undefined): string {
  const id = (workspaceId || "default").trim() || "default";
  return `winkit.promptHistory.v1.${id}`;
}

/** Newest first; re-sending a prompt moves it to the front, cap holds. */
export function pushHistory(history: string[], prompt: string): string[] {
  const p = prompt.trim().slice(0, HISTORY_MAX_CHARS);
  if (!p) return history;
  return [p, ...history.filter((h) => h !== p)].slice(0, HISTORY_MAX);
}

/** Parse stored history; corrupt/non-string entries restore nothing. */
export function parseHistory(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    const out: string[] = [];
    for (const item of v) {
      if (typeof item !== "string" || !item.trim()) continue;
      const p = item.slice(0, HISTORY_MAX_CHARS);
      if (!out.includes(p)) out.push(p);
      if (out.length >= HISTORY_MAX) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function loadHistory(storage: HistoryStorage, workspaceId?: string | null): string[] {
  try {
    return parseHistory(storage.getItem(historyKey(workspaceId)));
  } catch {
    return [];
  }
}

export function saveHistory(
  storage: HistoryStorage,
  workspaceId: string | null | undefined,
  history: string[],
): boolean {
  try {
    storage.setItem(historyKey(workspaceId), JSON.stringify(history.slice(0, HISTORY_MAX)));
    return true;
  } catch {
    return false; // storage unavailable: recall still works in memory
  }
}

/**
 * One Up/Down step. Up from the draft stashes it and recalls the newest
 * prompt; Down past the newest restores the stash. Returns null when the
 * step does nothing (empty history, Down while not recalling).
 */
export function recallStep(
  state: RecallState,
  history: string[],
  dir: "up" | "down",
  currentText: string,
): (RecallState & { text: string }) | null {
  if (dir === "up") {
    if (history.length === 0) return null;
    if (state.index === null) {
      return { index: 0, stash: currentText, text: history[0] };
    }
    const index = Math.min(state.index + 1, history.length - 1);
    return { index, stash: state.stash, text: history[index] };
  }
  if (state.index === null) return null;
  if (state.index === 0) {
    return { index: null, stash: "", text: state.stash };
  }
  const index = state.index - 1;
  return { index, stash: state.stash, text: history[index] };
}

/**
 * Recall only from the first line (Up) or last line (Down) so arrow keys
 * still move the cursor inside a multiline prompt.
 */
export function shouldRecall(text: string, caret: number, dir: "up" | "down"): boolean {
  const at = Math.max(0, Math.min(caret, text.length));
  return dir === "up" ? !text.slice(0, at).includes("\n") : !text.slice(at).includes("\n");
}

export function historyLabel(index: number, total: number): string {
  return `History ${index + 1} of ${total} · ↓ back to draft`;
}
