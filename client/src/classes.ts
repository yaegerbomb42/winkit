import { MAX_CLASSES, STARTING_CLASSES, cleanClassName, cleanClasses, type ClassSetup } from "@winkit/shared";

/*
 * The classes somebody set up, kept by this browser. Every change makes a new set; what is read back is cleaned as if
 * a stranger had written it, because anybody can edit their own storage and older versions knew other guns.
 */
export interface ClassSet { readonly list: readonly ClassSetup[]; /** Which one they play. */ readonly active: number }
const KEY = "winkit.classes", VERSION = 1;
export const NEW_SET: ClassSet = { list: STARTING_CLASSES, active: 0 };

/** What was saved, or the starting classes when that is nothing, broken or from a version this one does not know. */
export function readClasses(text: string | null): ClassSet {
  try {
    const v: unknown = JSON.parse(text ?? "null"); if (v === null || typeof v !== "object" || (v as { v?: unknown }).v !== VERSION) return NEW_SET;
    const { list, active } = v as { list?: unknown; active?: unknown }, classes = cleanClasses(list); if (!classes.length) return NEW_SET;
    return { list: classes, active: typeof active === "number" && Number.isInteger(active) && active >= 0 && active < classes.length ? active : 0 };
  } catch { return NEW_SET; }
}
export const writeClasses = (s: ClassSet): string => JSON.stringify({ v: VERSION, ...s });

export function loadClasses(): ClassSet { try { return readClasses(localStorage.getItem(KEY)); } catch { return NEW_SET; } }
/** False when the browser keeps nothing, so the screen can say so. */
export function saveClasses(s: ClassSet): boolean { try { localStorage.setItem(KEY, writeClasses(s)); return true; } catch { return false; } }

export const activeClass = (s: ClassSet): ClassSetup => s.list[s.active] ?? STARTING_CLASSES[0]!;
export const chooseClass = (s: ClassSet, i: number): ClassSet => (s.list[i] ? { ...s, active: i } : s);
export const editClass = (s: ClassSet, change: Partial<ClassSetup>): ClassSet => ({ ...s, list: s.list.map((c, i) => (i === s.active ? { ...c, ...change } : c)) });
export const renameClass = (s: ClassSet, name: string): ClassSet => editClass(s, { name: cleanClassName(name) });
/** A name nobody in the list has yet: "Rusher 2" after "Rusher". */
function freeName(s: ClassSet, name: string): string {
  const base = name.replace(/ \d+$/, ""), taken = new Set(s.list.map((c) => c.name)); if (!taken.has(base)) return base;
  for (let n = 2; ; n++) { const end = ` ${n}`, next = cleanClassName(base).slice(0, 16 - end.length).trim() + end; if (!taken.has(next)) return next; }
}
const insert = (s: ClassSet, c: ClassSetup, at: number): ClassSet => (s.list.length >= MAX_CLASSES ? s : { list: [...s.list.slice(0, at), c, ...s.list.slice(at)], active: at });
export const addClass = (s: ClassSet): ClassSet => insert(s, { ...STARTING_CLASSES[0]!, name: freeName(s, "New class") }, s.list.length);
export const copyClass = (s: ClassSet): ClassSet => { const c = activeClass(s); return insert(s, { ...c, name: freeName(s, c.name) }, s.active + 1); };
/** The last one stays: somebody always has a class. */
export const deleteClass = (s: ClassSet): ClassSet => (s.list.length < 2 ? s : { list: s.list.filter((_, i) => i !== s.active), active: Math.min(s.active, s.list.length - 2) });
export function moveClass(s: ClassSet, by: -1 | 1): ClassSet {
  const to = s.active + by, c = s.list[s.active]; if (!c || to < 0 || to >= s.list.length) return s; const rest = s.list.filter((_, i) => i !== s.active);
  return { list: [...rest.slice(0, to), c, ...rest.slice(to)], active: to };
}
