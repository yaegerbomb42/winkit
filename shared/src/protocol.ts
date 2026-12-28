import type { MatchSettings, ModeId } from "./constants";
import type { KillClip } from "./killcam";
import type { Flyer, Resting } from "./projectile";
import type { Zone } from "./zone";

export type Phase = "waiting" | "countdown" | "live" | "ended";
export interface JoinOptions { mode?: ModeId; name?: string; weapon?: number; team?: number; private?: boolean; spectate?: boolean }

/** Low-rate messages, server -> client. */
export interface ServerMessages {
  welcome: { id: number; tick: number; build: number; axes: Resting[]; /** Items that are taken right now. */ gone: number[]; zone: Zone | null; drops: Drop[] };
  spawn: { x: number; y: number; z: number; yaw: number; /** Which map the player now stands on. */ map: number };
  hit: { region: number; damage: number; kill: boolean; victim: number };
  hurt: { from: number; x: number; z: number; damage: number; region: number };
  kill: { killer: number; victim: number; region: number; distance: number; weapon: number; /** Players still standing, in battle royale. */ left: number };
  power: { id: number; power: number };
  fly: Flyer;
  /** A flight ended: in a wall, or in somebody. A tomahawk stays where it stuck. */
  land: { id: number; x: number; y: number; z: number; nx: number; ny: number; nz: number; surface: number; rest: Resting | null };
  axe: { id: number; by: number };
  item: { i: number; on: boolean; by: number };
  /** A weapon left on the ground after someone picked up another. */
  drop: Drop;
  take: { id: number; by: number };
  zone: Zone;
  /** Voice chat set-up between two browsers, passed on unread. */
  rtc: { from: number; data: unknown };
  end: { winner: number; winnerTeam: number; reason: "score" | "time" | "forfeit" | "last"; clip: KillClip | null };
  notice: { text: string };
}
/** Client -> server besides the binary command stream. */
export interface ClientMessages {
  hello: Record<string, never>;
  weapon: { weapon: number };
  team: { team: number };
  start: Record<string, never>;
  rematch: { yes: boolean };
  settings: Partial<MatchSettings>;
  voice: { on: boolean };
  rtc: { to: number; data: unknown };
}
/** Raise this when the map, movement or messages change: a page and a server that disagree refuse to play together. */
export const PROTOCOL_VERSION = 5;
export interface Drop { id: number; weapon: number; ammo: number; x: number; y: number; z: number }
export const cleanName = (v: unknown): string => {
  const s = typeof v === "string" ? v.replace(/[^\p{L}\p{N} _.\-]/gu, "").trim().slice(0, 16) : "";
  return s || "Recruit";
};
