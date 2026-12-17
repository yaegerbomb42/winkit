/** Pure pose interpolation + race progress. No THREE, safe for unit tests. */

export interface Pose {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  gear: string;
  t: number;
}

export interface LapRow {
  lap: number;
  best: number;
  last: number;
  s: number;
  crossed: number;
}

export interface RaceState {
  mode: 'roam' | 'race';
  laps: Record<string, LapRow>;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export function stepGhost(cur: Pose, sample: Pose, dt: number, lag = 0.1): Pose {
  const k = 1 - Math.exp(-Math.max(0, dt) / Math.max(0.02, lag));
  return {
    ...sample,
    x: lerp(cur.x, sample.x, k),
    y: lerp(cur.y, sample.y, k),
    z: lerp(cur.z, sample.z, k),
    yaw: lerpAngle(cur.yaw, sample.yaw, k),
  };
}

export function emptyRace(): RaceState {
  return { mode: 'roam', laps: {} };
}

/** Road parameter `s` is meters along the main loop. Crossing from the last quarter into the first quarter completes a lap. */
export function noteProgress(state: RaceState, id: string, s: number, now: number, lapLen: number): RaceState {
  const prev = state.laps[id] ?? { lap: 0, best: 0, last: 0, s, crossed: now };
  let { lap, best, last, crossed } = prev;
  if (state.mode === 'race' && lapLen > 1 && prev.s > lapLen * 0.75 && s < lapLen * 0.25 && now - crossed > 4000) {
    last = (now - crossed) / 1000;
    best = best <= 0 ? last : Math.min(best, last);
    lap += 1;
    crossed = now;
  }
  return { ...state, laps: { ...state.laps, [id]: { lap, best, last, s, crossed } } };
}

export function leaderboard(state: RaceState): Array<{ id: string } & LapRow> {
  return Object.entries(state.laps)
    .map(([id, v]) => ({ id, ...v }))
    .sort((a, b) => b.lap - a.lap || (a.best || 1e9) - (b.best || 1e9));
}

export function formatTime(sec: number): string {
  if (!sec || sec <= 0) return '--:--';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

export function packPose(p: Pose): number[] {
  return [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10, Math.round(p.z * 10) / 10, Math.round(p.yaw * 1000) / 1000, Math.round(p.speed)];
}
