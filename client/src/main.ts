import { watchRelease } from "./release";
import { initPhysics } from "@winkit/shared";
import { Game } from "./game";
import { openPortal, portal } from "./portal";
import { reportError, watchErrors } from "./reports";
import { keepPassIn } from "./season";
import { UI } from "./ui";

const ui = new UI();
watchErrors(() => ui.about());
async function boot() {
  await openPortal(); keepPassIn(portal.keeper); await initPhysics(); ui.loading(0.1);
  let game: Game;
  try { game = new Game(document.getElementById("view") as HTMLCanvasElement, ui); } catch (e) { console.error(e); reportError(e); ui.fatal("Winkit needs WebGL 2. Turn on hardware acceleration or try another browser."); return; }
  ui.bind(game);
  await game.view.load((f) => ui.loading(0.1 + f * 0.8), game.phys);
  // Test hook, only present when asked for.
  if (new URLSearchParams(location.search).has("debug")) (window as unknown as { winkit: Game }).winkit = game;
  if (import.meta.env.VITE_WINKIT_RELEASE) watchRelease(game, import.meta.env.VITE_WINKIT_RELEASE);
  await game.start(); ui.loading(1); ui.ready(); portal.loaded(); portal.onMute((m) => game.audio.hush(m)); portal.onJoin((code) => { game.leave(); ui.joinMatch(code); });
  // An invite link pasted into a tab that is on the start menu already: the page itself does not load again
  addEventListener("hashchange", () => { if (location.hash.length > 1 && !game.net.connected && document.querySelector(".screen.menu")) ui.showMenu(); });
  void ui.party.resume();
  if (sessionStorage.getItem("winkit.session")) { game.begin(); if (await game.net.resume()) return; game.leave(); return; }
  if (portal.invited) ui.joinMatch(portal.invited); else if (portal.instant) ui.playNow(); else ui.showMenu();
}
boot().catch((e) => { console.error(e); reportError(e); ui.fatal("Winkit could not start. Reload the page to try again."); });
