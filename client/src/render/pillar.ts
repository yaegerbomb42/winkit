/**
 * The light over a dead player's weapon: tall from afar, no more than any loot's glow up close, so that a fight on top of it stays clear to see.
 * Distances in metres, sizes in times the usual glow.
 */
export const PILLAR = { near: 4, far: 22, range: 140, width: 1.3, height: 5, color: 0xffb020 } as const;
export function pillarScale(distance: number): { width: number; height: number } { const k = Math.min(1, Math.max(0, (distance - PILLAR.near) / (PILLAR.far - PILLAR.near))); return { width: 1 + (PILLAR.width - 1) * k, height: 1 + (PILLAR.height - 1) * k }; }
