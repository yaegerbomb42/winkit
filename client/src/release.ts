import type { Game } from "./game";
import type { Phase } from "@winkit/shared";

export function updateState(phase: Phase, pending: boolean, changed: boolean) {
  if (phase === "live") return "play";
  return pending ? "wait" : changed ? "refresh" : "play";
}

export function watchRelease(game: Game, current: string) {
  const dialog = document.createElement("dialog");
  dialog.className = "panel";
  dialog.style.cssText = "inset:0;margin:auto;color:var(--bone);background:#14171a;border:1px solid var(--line);max-width:420px";
  dialog.innerHTML = '<h2>Game update</h2><p class="sub" role="status"></p><button class="btn go">Refresh Winkit</button>';
  dialog.oncancel = e => e.preventDefault();
  const button = dialog.querySelector("button")!;
  button.onclick = () => {
    if (game.net.connected && game.phase === "live") return;
    sessionStorage.removeItem("winkit.session");
    location.reload();
  };
  document.body.append(dialog);
  let pending = false, changed = false, endedAt = 0;
  const draw = () => {
    const phase = game.net.connected ? game.phase : "waiting";
    if (phase !== "ended") endedAt = 0;
    else if (!endedAt) endedAt = performance.now();
    const mode = updateState(phase, pending, changed);
    if (mode === "play" || (endedAt && performance.now() - endedAt < 5000)) {
      if (dialog.open) dialog.close();
      return;
    }
    const waiting = mode === "wait";
    if (!dialog.open || button.hidden !== waiting) {
      button.hidden = waiting;
      dialog.querySelector("p")!.textContent = waiting ? "Finishing public matches and updating the server. Keep this tab open." : "The new version is ready. Refresh to play your next round.";
      if (!dialog.open) { document.exitPointerLock?.(); dialog.showModal(); }
    }
  };
  const check = async () => {
    try {
      const response = await fetch("/release", { cache: "no-store", signal: AbortSignal.timeout(4000) });
      if (response.ok) {
        const data = await response.json();
        pending = data.pending === true; changed = !!data.release && data.release !== current;
      }
    } catch { /* Keep the waiting prompt through the container changeover. */ }
    draw(); setTimeout(check, pending ? 2000 : 8000);
  };
  setInterval(draw, 500);
  void check();
}
