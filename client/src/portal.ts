import type { Keeper } from "./season";

export type Site = "winkit" | "crazygames";
/** Where this build is played: our own site, or a games portal it was made for. */
export const SITE: Site = import.meta.env.VITE_PORTAL === "crazygames" ? "crazygames" : "winkit";

/** What the page around the game wants to know, and what it tells. On our own site that is nothing. */
export interface Portal {
  /** What they are called there, or nothing. */ readonly name: string;
  /** Code of the match somebody was invited to, or nothing. */ readonly invited: string;
  /** Straight into a match, without the menu. */ readonly instant: boolean;
  /** Whether voice chat is offered. */ readonly voice: boolean;
  /** Keeps things with their account, or null for this browser's own storage. */ readonly keeper: Keeper | null;
  /** Everything needed to play is here. */ loaded(): void;
  /** Called as often as you like: playing right now, or in a menu, waiting or out. */ playing(on: boolean): void;
  /** The match they are in and whether friends can still join, or null outside one. */ room(code: string | null, open: boolean): void;
  /** Said when this build is older than the server. */ readonly outdated: string;
  won(): void;
  /** A link for friends, or null to use the page's own address. */ invite(code: string): string | null;
  onJoin(join: (code: string) => void): void; onMute(mute: (on: boolean) => void): void;
}
const nothing = (): void => {};
export const NO_PORTAL: Portal = { outdated: "The game has been updated. Reload this page.", name: "", invited: "", instant: false, voice: true, keeper: null, loaded: nothing, playing: nothing, room: nothing, won: nothing, invite: () => null, onJoin: nothing, onMute: nothing };
/** The portal in use. Set once, before the game starts. */
export let portal: Portal = NO_PORTAL;
export async function openPortal(): Promise<void> { if (import.meta.env.VITE_PORTAL === "crazygames") portal = await (await import("./portal-crazygames")).crazyGames(); }
