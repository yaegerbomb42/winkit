/**
 * Composer draft autosave (v2): an unsent prompt survives reload / tab
 * restore, per workspace. Text only — attachments are File objects and
 * cannot be persisted honestly, so the composer labels that limit.
 * Pure helpers, unit-tested in tests/composer-draft.test.mjs.
 */

export const DRAFT_MAX_CHARS = 20000;

export type ComposerDraft = { text: string; savedAt: number };

export type DraftStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function draftKey(workspaceId: string | null | undefined): string {
  const id = (workspaceId || "default").trim() || "default";
  return `winkit.composerDraft.v1.${id}`;
}

/** Parse a stored draft; corrupt/empty/whitespace-only restores nothing. */
export function parseDraft(raw: string | null | undefined): ComposerDraft | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { text?: unknown; savedAt?: unknown };
    if (typeof v.text !== "string" || !v.text.trim()) return null;
    return {
      text: v.text.slice(0, DRAFT_MAX_CHARS),
      savedAt: typeof v.savedAt === "number" && Number.isFinite(v.savedAt) ? v.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function loadDraft(storage: DraftStorage, workspaceId?: string | null): ComposerDraft | null {
  try {
    return parseDraft(storage.getItem(draftKey(workspaceId)));
  } catch {
    return null;
  }
}

/** Save verbatim (capped); empty/whitespace clears instead of storing. */
export function saveDraft(
  storage: DraftStorage,
  workspaceId: string | null | undefined,
  text: string,
  now: number = Date.now(),
): ComposerDraft | null {
  try {
    if (!text.trim()) {
      storage.removeItem(draftKey(workspaceId));
      return null;
    }
    const draft = { text: text.slice(0, DRAFT_MAX_CHARS), savedAt: now };
    storage.setItem(draftKey(workspaceId), JSON.stringify(draft));
    return draft;
  } catch {
    return null;
  }
}

export function clearDraft(storage: DraftStorage, workspaceId?: string | null): boolean {
  try {
    storage.removeItem(draftKey(workspaceId));
    return true;
  } catch {
    return false; // storage unavailable: nothing persisted to clear
  }
}

/** Visible chip label: restored once, then saved-at time while typing. */
export function draftLabel(draft: ComposerDraft, restored: boolean): string {
  if (restored) return "Draft restored";
  if (!draft.savedAt) return "Draft saved";
  const d = new Date(draft.savedAt);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `Draft saved ${hh}:${mm}`;
}
