/**
 * Co-op snapshot types shared by the engine (snapshotForKillcam) and the
 * online guest renderer. Networking lives in src/net + shared/protocol-v1.ts.
 */

export type CoopRole = 'NONE' | 'P1' | 'P2';

export interface P2Input {
  left: boolean;
  right: boolean;
  jump: boolean;
  dash: boolean;
  fire: boolean;
  aimX: number;
  aimY: number;
}

type StickState = { x: number; y: number; facing: number; hp: number; walk: number; aim: number; alive: boolean };

export interface GameSnapshot {
  mode: string;
  camX: number;
  camY: number;
  camW: number;
  camH: number;
  p1: StickState;
  p2: StickState | null;
  /** Every stick in the session, slot-ordered (0 = host). Optional for old hosts. */
  players?: (StickState & { slot: number; color: string })[];
  enemies: { x: number; y: number; w: number; h: number; kind: string; hp: number; maxHp: number; facing: number; alive: boolean }[];
  bullets: { x: number; y: number; vx: number; vy: number; fromPlayer: boolean }[];
  platforms: { x: number; y: number; w: number; h: number; oneWay: boolean }[];
  theme: string;
  score: number;
  missionName: string;
  missionNo: number;
  levelW: number;
  levelH: number;
}
