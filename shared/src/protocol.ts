import { isRude } from "./names";
import type { ThingRow } from "./things";
import type { BuildRules, PieceRow, Place, Refusal } from "./building";
import type { MatchSettings } from "./constants";
import type { Ping, PingSpot } from "./pings";
import type { KitState } from "./classes";
import type { Purse } from "./buyback";
import type { Crate } from "./crates";
import type { ChatLine } from "./chat";
import type { CameraRow, LethalAct } from "./lethals";
import type { ClassSetup } from "./loadout";
import type { EntitySample } from "./codec";
import type { KillClip, PackedClip } from "./killcam";
import type { Flight } from "./planes";
import type { Flyer, Resting } from "./projectile";
import type { Danger, RigRow, Shell, Wreck } from "./callins";
import type { Bolt, DogRow, Parked, RollRow } from "./streaks";
import type { Progress } from "./season";
import type { MateRow, Mode, TeamJoin } from "./teams";
import type { Zone } from "./zone";

export type Phase = "waiting" | "countdown" | "live" | "ended";
/** One public match, as the start menu shows it. */
export interface LobbyInfo { mode: Mode; phase: Phase; people: number; bots: number; /** Seconds until it starts, while people are gathering. */ startsIn: number }
/** The most characters of each part of a bug report or a browser error. */
export const REPORT_LIMITS = { text: 500, name: 16, about: 300, message: 300, stack: 1500 };
/** Answer of the server's /status address. */
export interface ServerStatus { players: number; matches: LobbyInfo[] }
/** A name as everybody sees it, so no bot passes for a person. */
export const shownName = (p: { name: string; bot: boolean }): string => (p.bot ? `${p.name} (bot)` : p.name);
export interface JoinOptions extends TeamJoin { name?: string; private?: boolean; spectate?: boolean; /** A private room for trying everything out, whose match never starts. */ practice?: boolean; /** The secret this browser made up to find its season progress again. */ pass?: string; /** What they want to play with, once they may. */ class?: ClassSetup }

/** Low-rate messages, server -> client. */
export interface ServerMessages {
  welcome: { id: number; /** Furniture that is no longer where the map puts it. */ strays: ThingRow[]; chat: ChatLine[]; cams: CameraRow[]; smoke: SmokeRow[]; tick: number; build: number; axes: Resting[]; /** Items that are taken right now. */ gone: number[]; zone: Zone | null; drops: Drop[]; parked: Parked[]; earned: number[]; crates: Crate[]; /** Fuel drums that are gone. */ burnt: number[]; /** The planes, while they are in the air. */ flight: Flight | null; /** What people have built, the rules of it, and when you have all your charges again. */ pieces: PieceRow[]; rules: BuildRules; full: number };
  spawn: { x: number; y: number; z: number; yaw: number };
  /** Somebody on your team points at something. */
  ping: Ping;
  hit: { region: number; damage: number; kill: boolean; victim: number };
  hurt: { from: number; x: number; z: number; damage: number; region: number };
  kill: { killer: number; victim: number; region: number; distance: number; weapon: number; /** Players still standing, and how many sides they are: in teams, teams. */ left: number; sides: number };
  /** How you died, to you alone and only while the others fight on. */
  replay: PackedClip;
  power: { id: number; power: number };
  fly: Flyer;
  /** A flight ended: in a wall, or in somebody. A tomahawk stays where it stuck. */
  land: { id: number; weapon: number; x: number; y: number; z: number; nx: number; ny: number; nz: number; surface: number; rest: Resting | null };
  axe: { id: number; by: number };
  item: { i: number; on: boolean; by: number };
  /** A weapon left on the ground after someone picked up another. */
  drop: Drop;
  take: { id: number; by: number };
  zone: Zone;
  /** The planes set off, with everybody aboard. */
  flight: Flight;
  /** Somebody hit the ground after the jump, and left a hole. */
  crater: { id: number; x: number; y: number; z: number; speed: number };
  /** A power crate let go over the map, and one opened (by 0: it was cleared away). */
  crate: Crate;
  crateOpen: { id: number; by: number };
  /** A fuel drum went off, or stands there again. */
  fuel: { i: number; on: boolean };
  /** Somebody hit the church bell. */
  bell: Record<string, never>;
  /** Streak rewards waiting to be called in, oldest first, and kills since the last death. */
  earned: { list: number[]; streak: number };
  /** To one player: how far along their class is. */
  kit: KitState;
  streak: { by: number; streak: number };
  dogs: DogRow[];
  bolt: Bolt;
  /** Everything called in that stands or flies. */
  rigs: RigRow[];
  wreck: Wreck;
  /** Only to whoever it is about. */
  danger: Danger;
  shell: Shell;
  /** A vehicle standing somewhere, and somebody getting into it (0: it was cleared away). */
  park: Parked;
  board: { id: number; by: number };
  /** Vehicles nobody drives that moved, and two vehicles running into each other at `hit` m/s. */
  roll: RollRow[];
  crash: { x: number; y: number; z: number; hit: number };
  /** Furniture and clutter that moved: where each lies now. */
  things: ThingRow[];
  /** Somebody built something; it looks worse than before; and these are gone, all at once. */
  piece: PieceRow;
  crack: [id: number, crack: number];
  gone: number[];
  /** A door stands differently now, see DOOR; `kicked` tells how. */
  door: { id: number; door: number; kicked: boolean };
  /** To the builder alone: the tick at which all charges are back, and why something was not built. */
  charges: { full: number };
  refused: { why: Refusal };
  /** Voice chat set-up between two browsers, passed on unread. */
  rtc: { from: number; data: unknown };
  /** To a team: how each of them is doing. */
  squad: MateRow[];
  /** To a team: its money, and what a respawn kit costs. */
  purse: Purse;
  /** A respawn kit was opened: these are in the match again. */
  back: { team: number; by: number; ids: number[] };
  end: { winner: number; /** The team that won; 0 where everybody is on their own. */ team: number; reason: "time" | "last"; clip: KillClip | null; /** The winner where they stood at the end, then up to three of their team who were still up. */ stage: EntitySample[]; /** What people were best at. */ awards: { id: number; title: string; detail: string }[] };
  /** What the match brought you, as soon as your place is known. */
  progress: Progress;
  notice: { text: string };
  chat: ChatLine;
  /** To one player: what is in their third pocket, and how many. */
  lethal: { kind: number; left: number };
  /** A camera was thrown, or stuck to something. And one is gone; `boom` when it went off. */
  cam: CameraRow;
  camGone: { id: number; boom: boolean; x: number; y: number; z: number };
  /** A cloud of smoke came up. */
  smoke: SmokeRow;
  /** To one player: poison is in them for this many seconds, 0 when it is over. */
  poison: { seconds: number };
}
/** Smoke hanging somewhere, until the tick `until`. */
export interface SmokeRow { id: number; x: number; y: number; z: number; radius: number; until: number }
/** Client -> server besides the binary command stream. */
export interface ClientMessages {
  hello: Record<string, never>;
  start: Record<string, never>;
  rematch: { yes: boolean };
  settings: Partial<MatchSettings>;
  /** Call in the next streak reward. */
  streak: Record<string, never>;
  /** Another class was chosen or changed, and: send it down to me. */
  class: ClassSetup;
  callClass: Record<string, never>;
  /** Teams: spend the team's money on a respawn kit near me. */
  buyBack: Record<string, never>;
  /** Private matches only, while waiting: over to this team. */
  team: { team: number };
  /** Practice rooms only: a weapon or reward by its number, health and powers, a crate from the sky, or somebody to shoot at. */
  practice: { give: "weapon" | "lethal" | "streak" | "supplies" | "crate" | "target"; i: number; /** Attachments to go on the weapon. */ fit?: number };
  /** Put this up here. The server finds the exact height and may refuse. */
  build: Place;
  voice: { on: boolean };
  /** Look at this: for my team. */
  ping: PingSpot;
  /** Something else was put on: the server looks up what. */
  look: Record<string, never>;
  rtc: { to: number; data: unknown };
  /** Something said to everybody in this match, at any time, or to one's own team. */
  chat: { text: string; team?: boolean };
  /** Throw a camera, look through the newest one, stop looking, or blow it up. */
  lethal: { act: LethalAct };
}
/** Raise this when the map, movement or messages change: a page and a server that disagree refuse to play together. */
export const PROTOCOL_VERSION = 31;
export interface Drop { id: number; weapon: number; /** What is still on it. */ fit: number; ammo: number; x: number; y: number; z: number; /** Left by somebody who died, not traded in. */ fallen: boolean }
/** As long as the longest name on CrazyGames. */
export const NAME_LENGTH = 20;
export const cleanName = (v: unknown): string => {
  const s = typeof v === "string" ? v.replace(/[^\p{L}\p{N} _.\-]/gu, "").trim().slice(0, NAME_LENGTH) : "";
  return s && !isRude(s) ? s : "Recruit";
};
