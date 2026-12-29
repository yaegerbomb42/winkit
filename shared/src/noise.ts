import { SOUND } from "./constants";

/** What can be heard of somebody who is out of sight. The server sends it instead of where they are. */
export const NOISE = { crouch: 0, step: 1, sprint: 2, land: 3, voice: 4 } as const;
/** How far each one carries, in metres, by kind. */
export const NOISE_RANGE: readonly number[] = [SOUND.crouchStep, SOUND.footstep, SOUND.sprintStep, 20, 26];
/** Noises are placed on a grid this wide: enough to tell the direction, too rough to aim by. */
export const NOISE_CELL = 3;
/** `id` is 0 unless it is a voice, which has to be matched with its sound. */
export interface Noise { kind: number; id: number; x: number; y: number; z: number }

export interface Gait { crouched: boolean; sprint: boolean; size: number }
/** Metres between two footfalls of somebody else. */
export const strideLength = (g: Gait): number => (g.crouched ? 1.5 : g.sprint ? 2.5 : 1.85) * g.size ** 0.8;
