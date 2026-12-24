/**
 * Keyboard shortcut registry: the single source the shortcuts overlay
 * renders. Every entry here is a binding that actually exists in the app —
 * global chords in Workspace, composer keys in InputBar, navigation in
 * CommandPalette, replay stepping in ActivityLog, divider resize in
 * SplitHandle. Do not add an entry without wiring the binding first; an
 * overlay that lists dead shortcuts is worse than no overlay.
 * Pure helpers, unit-tested in tests/shortcuts.test.mjs.
 */

export type Shortcut = {
  id: string;
  group: string;
  label: string;
  /** Display tokens, one <kbd> each, e.g. ["⌘", "K"] or ["Alt", "N"]. */
  keys: string[];
  /** Condition the binding depends on, shown muted after the label. */
  note?: string;
};

export type ShortcutContext = {
  /** macOS/iOS: ⌘ chords; elsewhere Ctrl. */
  mac: boolean;
  /**
   * Inspector tab labels in Alt+1… order, or null when the Alt+digit
   * bindings are inactive (narrow layout or simple view).
   */
  inspectorTabs: string[] | null;
};

/** True for elements where plain keys type text (so "?" must not hijack). */
export function isEditableTarget(el: { tagName?: string; isContentEditable?: boolean } | null | undefined): boolean {
  if (!el) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || !!el.isContentEditable;
}

export type KeyEventLike = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
};

/**
 * Should this keydown toggle the shortcuts overlay?
 * "?" (Shift+/) outside text fields, or ⌘/ / Ctrl+/ anywhere.
 */
export function isShortcutsToggle(e: KeyEventLike, inEditable: boolean): boolean {
  if (e.altKey) return false;
  const mod = !!e.metaKey || !!e.ctrlKey;
  if (mod) return e.key === "/";
  return e.key === "?" && !inEditable;
}

/** The full registry for the current platform/layout. Order = display order. */
export function buildShortcuts({ mac, inspectorTabs }: ShortcutContext): Shortcut[] {
  const mod = mac ? "⌘" : "Ctrl";
  const list: Shortcut[] = [
    { id: "palette", group: "Global", label: "Command palette", keys: [mod, "K"] },
    { id: "mind", group: "Global", label: "Mind drawer (Soul/Memory/Why/Contexts)", keys: [mod, "M"] },
    { id: "lens-prev", group: "Global", label: "Previous lens", keys: ["["], note: "outside text fields" },
    { id: "lens-next", group: "Global", label: "Next lens", keys: ["]"], note: "outside text fields" },
    { id: "esc-stop", group: "Global", label: "Stop running agent", keys: ["esc"], note: "when no dialog is open" },
    { id: "cmd-enter", group: "Global", label: "Focus composer / send", keys: [mod, "↵"] },
    { id: "shortcuts", group: "Global", label: "Keyboard shortcuts", keys: ["?"], note: `or ${mod} /` },
    { id: "new-session", group: "Global", label: "New session", keys: ["Alt", "N"], note: "outside text fields" },
  ];
  if (inspectorTabs?.length) {
    list.push({
      id: "inspector-tabs",
      group: "Global",
      label: "Inspector tab",
      keys: ["Alt", `1–${inspectorTabs.length}`],
      note: inspectorTabs.map((t, i) => `${i + 1} ${t}`).join(" · "),
    });
  }
  list.push(
    { id: "send", group: "Composer", label: "Send prompt", keys: ["↵"] },
    { id: "newline", group: "Composer", label: "New line", keys: ["Shift", "↵"] },
    { id: "slash", group: "Composer", label: "Slash commands", keys: ["/"], note: "at the start of the prompt" },
    { id: "slash-nav", group: "Composer", label: "Move in slash menu", keys: ["↑", "↓"] },
    { id: "slash-run", group: "Composer", label: "Run slash command", keys: ["↵"], note: "or Tab" },
    { id: "palette-nav", group: "Command palette", label: "Move selection", keys: ["↑", "↓"] },
    { id: "palette-run", group: "Command palette", label: "Run command", keys: ["↵"] },
    { id: "palette-ends", group: "Command palette", label: "First / last command", keys: ["Home", "End"], note: "empty search" },
    { id: "close", group: "Dialogs", label: "Close palette, drawer or sheet", keys: ["esc"] },
    { id: "replay-step", group: "Activity log", label: "Step through replay", keys: ["↑", "↓"], note: "replaying, step focused" },
    { id: "replay-select", group: "Activity log", label: "Select step", keys: ["↵"], note: "or Space, step focused" },
    { id: "resize", group: "Layout", label: "Resize pane", keys: ["←", "→"], note: "divider focused; Shift for larger steps" },
  );
  return list;
}

/** Filter by label/group/keys; every query token must match somewhere. */
export function filterShortcuts(shortcuts: Shortcut[], query: string): Shortcut[] {
  const q = query.trim().toLowerCase();
  if (!q) return shortcuts;
  const tokens = q.split(/\s+/).filter(Boolean);
  return shortcuts.filter((s) => {
    const haystack = `${s.label} ${s.group} ${s.keys.join(" ")} ${s.note ?? ""}`.toLowerCase();
    return tokens.every((t) => haystack.includes(t));
  });
}

/** Cycle lens ids with [ / ] ; wraps, unknown current starts at first. */
export function lensStep<T extends string>(ids: readonly T[], current: T, dir: 1 | -1): T {
  const i = ids.indexOf(current);
  if (i < 0) return ids[0];
  return ids[(i + dir + ids.length) % ids.length];
}
/** Esc: dialogs close first; only stop the agent when nothing overlays. */
export function escAction(o: { overlayOpen: boolean; running: boolean }): "close" | "stop" | "none" {
  if (o.overlayOpen) return "close";
  return o.running ? "stop" : "none";
}
export function isCmdEnter(e: KeyEventLike): boolean {
  return (!!e.metaKey || !!e.ctrlKey) && !e.altKey && e.key === "Enter";
}
