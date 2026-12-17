export const W: number;
export const H: number;
export const PERIOD_MS: number;
export function createMatch(): Match;
export function faceoff(m: Match): void;
export function step(m: Match, dt: number, inputs: Record<number, { x: number; y: number }>): Match;
export function aiInput(m: Match, id: number): { x: number; y: number };
export function setRoster(m: Match, count: number): void;

export type Match = {
  phase: string;
  clock: number;
  ot: boolean;
  score: number[];
  freeze: number;
  winner: number | null;
  message: string;
  lastGoal: number | null;
  puck: { x: number; y: number; vx: number; vy: number };
  players: {
    id: number;
    team: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    homeX: number;
    homeY: number;
    active: boolean;
  }[];
};
