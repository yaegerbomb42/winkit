/** For failures the page can carry on from: say what broke in the console instead of hiding it. */
export const report = (where: string) => (e: unknown): null => {
  console.warn(`[winkit] ${where}: ${e instanceof Error ? e.message : String(e)}`);
  return null;
};

/** localStorage throws when a browser blocks it; the value then lasts for this tab only. */
export function readLocal(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch (e) { return report(`read ${key}`)(e); }
}
export function writeLocal(key: string, value: string) {
  try { if (value) window.localStorage.setItem(key, value); else window.localStorage.removeItem(key); } catch (e) { report(`save ${key}`)(e); }
}
