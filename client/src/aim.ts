import { CELL_SIDE, KIND, LEVEL, onEdge, type Place, type Vec3 } from "@winkit/shared";

const QUARTER = Math.PI / 2, HIGH = LEVEL / 100;
/** The nearest an edge may be to whoever builds on it, in metres: a body and half a wall. */
const CLEAR = 0.55;
/** How far ahead a ramp starts being built, and the farthest a floor is, in metres on the ground plan. */
const RAMP_AHEAD = 2.6, FARTHEST = 3.5;
/** Looking up more than this, in radians, asks for what goes overhead. */
const OVERHEAD = 0.45;

const cell = (v: number): number => Math.floor(v / CELL_SIDE);
/** The way `t` quarter turns from north. */
const ahead = (t: number): { x: number; z: number } => ({ x: [0, -1, 0, 1][t]!, z: [-1, 0, 1, 0][t]! });

/** The cell behind the edge that is looked at, and how far away that edge is along the view. */
function behindEdge(eye: Vec3, yaw: number, t: number): { i: number; j: number; far: number } {
  const f = ahead(t), along = f.x * eye.x + f.z * eye.z, line = Math.ceil((along + CLEAR) / CELL_SIDE) * CELL_SIDE, dx = -Math.sin(yaw), dz = -Math.cos(yaw), far = (line - along) / (dx * f.x + dz * f.z);
  return { i: cell(eye.x + dx * far - (f.x * CELL_SIDE) / 2), j: cell(eye.z + dz * far - (f.z * CELL_SIDE) / 2), far };
}

/**
 * What somebody means who looks this way with a piece in hand, best first. `foot` is the height they stand at and
 * `extra` the quarter turns they added. It depends on the view alone and not on what already stands there, so
 * holding the button does not pile pieces up behind each other.
 */
export function aimAt(kind: number, eye: Vec3, foot: number, yaw: number, pitch: number, extra: number): Place[] {
  const facing = ((Math.round(yaw / QUARTER) % 4) + 4) % 4, turn = (facing + extra) % 4, height = (level: number): number => Math.round((foot + level * HIGH) * 100);
  if (onEdge(kind)) {
    const { i, j, far } = behindEdge(eye, yaw, facing), over = eye.y + Math.tan(pitch) * far - foot > HIGH;
    return [{ kind, i, j, turn, h: height(over ? 1 : 0) }];
  }
  const at = (d: number): { i: number; j: number } => ({ i: cell(eye.x - Math.sin(yaw) * d), j: cell(eye.z - Math.cos(yaw) * d) });
  if (kind === KIND.ramp) { const near = at(RAMP_AHEAD), f = ahead(facing); return [{ kind, ...near, turn, h: height(0) }, { kind, i: near.i + f.x, j: near.j + f.z, turn, h: height(0) }]; }
  const up = pitch > OVERHEAD, plane = foot + (up ? HIGH : 0) - eye.y, meets = plane / Math.tan(pitch), d = meets > 0 ? Math.min(FARTHEST, meets) : FARTHEST;
  return [{ kind, ...at(d), turn, h: height(up ? 1 : 0) }];
}
