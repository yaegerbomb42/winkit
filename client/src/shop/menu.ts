import type { ShopInfo } from "@winkit/shared";
import type { Game } from "../game";
import { hasSkins, info } from "./api";
import { painter, type Painter } from "./pictures";
import { openShop, type Return } from "./screen";

/* The way from the start menu to the shop. This whole folder is left out of builds for games portals. */
const PARAM = "shop", CLOSED: ShopInfo = { open: false, test: false, off: [], contact: "" };
let known: Promise<ShopInfo> | null = null, paints: Painter | null = null;
/** How somebody came back from paying, said once: the address is cleaned at the same time. */
function returned(): Return {
  const u = new URL(location.href), v = u.searchParams.get(PARAM); if (v === null) return null;
  u.searchParams.delete(PARAM); history.replaceState(null, "", u.href); return v === "paid" || v === "back" ? v : null;
}
/** Puts a button on the menu, once the server says there is a shop or this browser has skins of its own. */
export async function offerSkins(menu: HTMLElement, game: Game, show: (n: HTMLElement) => void, back: () => void): Promise<void> {
  if (window.top !== window) return; // Within somebody else's page nobody could see where they pay
  const how = returned(), shop = await (known ??= info()).catch(() => { known = null; return CLOSED; }); if (!menu.isConnected || (!shop.open && !hasSkins())) return;
  const open = (h: Return): void => { const v = game.view; paints ??= painter(v.renderer, v.scene.environment, v.quality.pbr); show(openShop({ season: game.season, painter: paints, info: shop, worn: () => game.net.send("look", {}), back, leave: (url) => { location.assign(url); } }, h)); };
  const b = document.createElement("button"); b.className = "btn skins"; b.textContent = "Skins"; b.onclick = () => open(null); menu.querySelector(".btn.season")?.after(b); if (how) open(how);
}
