/** Bind physical positions, not layout-dependent characters. A swap keeps every action reachable. */
export const actions: Record<string, string> = {
  KeyW: "Forward", KeyS: "Back", KeyA: "Left", KeyD: "Right", Space: "Jump", KeyC: "Crouch",
  KeyE: "Use", KeyR: "Reload / turn piece", KeyT: "Swap weapon", KeyQ: "Build", KeyI: "Inspect",
  KeyB: "Streak", KeyH: "Class", KeyJ: "Buy back", KeyN: "Throw camera", KeyK: "View camera", KeyY: "Ping", KeyM: "Map", KeyV: "Voice",
  KeyF: "Power 1", KeyX: "Power 2", KeyZ: "Power 3", KeyG: "Power 4",
};
const positions = ["Space", ...Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", c => "Key" + c)];
export type Bindings = Record<string, string>;
export const boundKey = (bindings: Bindings, action: string) => bindings[action] ?? action;
export const labelFor = (code: string) => code.replace(/^Key/, "");
export function actionFor(bindings: Bindings, code: string): string {
  for (const action in bindings) if (bindings[action] === code) return action;
  return bindings[code] ? "" : code;
}
export function validBindings(value: unknown): Bindings {
  if (!value || typeof value !== "object") return {};
  const result: Bindings = {}, taken = new Set<string>();
  for (const key of Object.keys(actions)) {
    const code = boundKey(value as Bindings, key);
    if (!positions.includes(code) || taken.has(code)) return {};
    if (key !== code) result[key] = code;
    taken.add(code);
  }
  return result;
}
export function rebind(keys: Bindings, action: string, code: string): Bindings {
  const next = { ...keys, [action]: code }, other = actionFor(keys, code);
  if (Object.hasOwn(actions, other)) next[other] = boundKey(keys, action);
  return validBindings(next);
}

export function bindingPanel(read: () => Bindings, save: (keys: Bindings) => void) {
  const panel = document.createElement("details");
  panel.className = "binding-panel";
  panel.innerHTML = "<summary>Keyboard controls</summary><p>Keys use physical US keyboard positions. Choosing an occupied key swaps the two actions.</p>";
  const selects = new Map<string, HTMLSelectElement>();
  const refresh = () => selects.forEach((select, action) => { select.value = boundKey(read(), action); });
  for (const [action, name] of Object.entries(actions)) {
    const row = document.createElement("label"), select = document.createElement("select");
    row.className = "opt"; row.append(name, select);
    for (const code of positions) select.add(new Option(labelFor(code), code));
    select.onchange = () => { save(rebind(read(), action, select.value)); refresh(); };
    selects.set(action, select); panel.append(row);
  }
  const reset = document.createElement("button");
  reset.type = "button"; reset.textContent = "Restore default keys";
  reset.onclick = () => { save({}); refresh(); };
  panel.append(reset); refresh();
  return panel;
}
