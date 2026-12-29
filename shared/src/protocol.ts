import type { MatchSettings } from "./constants";
import type { KillClip } from "./killcam";
import type { Flyer, Resting } from "./projectile";
import type { Bolt, DogRow, Parked } from "./streaks";
import type { Zone } from "./zone";

export type Phase = "waiting" | "countdown" | "live" | "ended";
/** One public match, as the start menu shows it. */
export interface LobbyInfo { phase: Phase; people: number; bots: number }
/** The most characters of each part of a bug report or a browser error. */
export const REPORT_LIMITS = { text: 500, name: 16, about: 300, message: 300, stack: 1500 };
/** Answer of the server's /status address. */
export interface ServerStatus { players: number; matches: LobbyInfo[] }
/** A name as everybody sees it, so no bot passes for a person. */
export const shownName = (p: { name: string; bot: boolean }): string => (p.bot ? `${p.name} (bot)` : p.name);
export interface JoinOptions { name?: string; private?: boolean; spectate?: boolean; /** A private room for trying everything out, whose match never starts. */ practice?: boolean }

/** Low-rate messages, server -> client. */
export interface ServerMessages {
  welcome: { id: number; tick: number; build: number; axes: Resting[]; /** Items that are taken right now. */ gone: number[]; zone: Zone | null; drops: Drop[]; parked: Parked[]; earned: number[] };
  spawn: { x: number; y: number; z: number; yaw: number };
  hit: { region: number; damage: number; kill: boolean; victim: number };
  hurt: { from: number; x: number; z: number; damage: number; region: number };
  kill: { killer: number; victim: number; region: number; distance: number; weapon: number; /** Players still standing. */ left: number };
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
  /** Streak rewards waiting to be called in, oldest first, and kills since the last death. */
  earned: { list: number[]; streak: number };
  streak: { by: number; streak: number };
  dogs: DogRow[];
  bolt: Bolt;
  /** A vehicle standing somewhere, and somebody getting into it (0: it was cleared away). */
  park: Parked;
  board: { id: number; by: number };
  /** Voice chat set-up between two browsers, passed on unread. */
  rtc: { from: number; data: unknown };
  end: { winner: number; reason: "time" | "last"; clip: KillClip | null };
  notice: { text: string };
}
/** Client -> server besides the binary command stream. */
export interface ClientMessages {
  hello: Record<string, never>;
  start: Record<string, never>;
  rematch: { yes: boolean };
  settings: Partial<MatchSettings>;
  /** Call in the next streak reward. */
  streak: Record<string, never>;
  /** Practice rooms only: a weapon or reward by its number, health and powers, or somebody to shoot at. */
  practice: { give: "weapon" | "streak" | "supplies" | "target"; i: number };
  voice: { on: boolean };
  rtc: { to: number; data: unknown };
}
/** Raise this when the map, movement or messages change: a page and a server that disagree refuse to play together. */
export const PROTOCOL_VERSION = 9;
export interface Drop { id: number; weapon: number; ammo: number; x: number; y: number; z: number }
export const cleanName = (v: unknown): string => {
  const s = typeof v === "string" ? v.replace(/[^\p{L}\p{N} _.\-]/gu, "").trim().slice(0, 16) : "";
  return s || "Recruit";
};
