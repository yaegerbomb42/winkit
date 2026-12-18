// Pathfinding: BFS shortest path (4-directional) + placement legality.
// Pure, no DOM.
import { tileKey, inBounds, isBlockedTile } from "./grid.js";

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// extraBlocked: Set<string> of tile keys treated as unwalkable (towers).
// Returns array of {x,y} from entry to exit inclusive, or null if no route.
export function findPath(grid, extraBlocked = new Set()) {
  const { cols, rows, entry, exit } = grid;
  const start = tileKey(entry.x, entry.y);
  const goal = tileKey(exit.x, exit.y);
  const prev = new Map();
  const visited = new Set([start]);
  const queue = [entry];
  prev.set(start, null);
  while (queue.length) {
    const cur = queue.shift();
    const ck = tileKey(cur.x, cur.y);
    if (ck === goal) break;
    for (const [dx, dy] of DIRS) {
      const nx = cur.x + dx, ny = cur.y + dy;
      if (!inBounds(grid, nx, ny)) continue;
      const nk = tileKey(nx, ny);
      if (visited.has(nk)) continue;
      if (isBlockedTile(grid, nx, ny)) continue;
      if (extraBlocked.has(nk)) continue;
      visited.add(nk);
      prev.set(nk, ck);
      queue.push({ x: nx, y: ny });
    }
  }
  if (!prev.has(goal)) return null;
  const path = [];
  let k = goal;
  while (k !== null && k !== undefined) {
    const [x, y] = k.split(",").map(Number);
    path.push({ x, y });
    k = prev.get(k);
  }
  path.reverse();
  return path;
}

// Distance (in tiles) from every walkable tile to the exit, via BFS from exit.
export function distanceToExit(grid, extraBlocked = new Set()) {
  const dist = new Map();
  const { exit } = grid;
  const queue = [exit];
  dist.set(tileKey(exit.x, exit.y), 0);
  while (queue.length) {
    const cur = queue.shift();
    const d = dist.get(tileKey(cur.x, cur.y));
    for (const [dx, dy] of DIRS) {
      const nx = cur.x + dx, ny = cur.y + dy;
      if (!inBounds(grid, nx, ny)) continue;
      const nk = tileKey(nx, ny);
      if (dist.has(nk)) continue;
      if (isBlockedTile(grid, nx, ny)) continue;
      if (extraBlocked.has(nk)) continue;
      dist.set(nk, d + 1);
      queue.push({ x: nx, y: ny });
    }
  }
  return dist;
}

// Can a tower be placed at (x,y)? occupied = Set<string> of existing tower tiles.
// Returns { ok, reason?, path? } where path is the new shortest route when ok.
export function checkPlacement(grid, x, y, occupied = new Set()) {
  if (!inBounds(grid, x, y)) return { ok: false, reason: "out-of-bounds" };
  const k = tileKey(x, y);
  if (x === grid.entry.x && y === grid.entry.y) return { ok: false, reason: "entry" };
  if (x === grid.exit.x && y === grid.exit.y) return { ok: false, reason: "exit" };
  if (isBlockedTile(grid, x, y)) return { ok: false, reason: "blocked" };
  if (occupied.has(k)) return { ok: false, reason: "occupied" };
  const next = new Set(occupied);
  next.add(k);
  const path = findPath(grid, next);
  if (!path) return { ok: false, reason: "would-block-path" };
  return { ok: true, path };
}

// Polyline helpers: path points are tile coords; enemy position uses tile-center
// coordinates where tile (x,y) center is (x, y) in "tile space".
export function pathLength(path) {
  if (!path || path.length < 2) return 0;
  let len = 0;
  for (let i = 1; i < path.length; i++) {
    len += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  }
  return len;
}

// Point at distance `d` along the path (clamped). Returns {x,y} in tile space.
export function pointAt(path, d) {
  if (!path || !path.length) return { x: 0, y: 0 };
  if (path.length === 1) return { x: path[0].x, y: path[0].y };
  let remaining = Math.max(0, d);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (remaining <= seg) {
      const t = seg === 0 ? 0 : remaining / seg;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= seg;
  }
  const last = path[path.length - 1];
  return { x: last.x, y: last.y };
}

// Project a point {x,y} onto the path; returns distance-along-path of the
// closest point. Used to remap enemy progress when the route changes.
export function projectToPath(path, px, py) {
  if (!path || path.length < 2) return 0;
  let bestD = 0, bestDist2 = Infinity, acc = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const abx = b.x - a.x, aby = b.y - a.y;
    const segLen = Math.hypot(abx, aby);
    let t = 0;
    if (segLen > 0) t = ((px - a.x) * abx + (py - a.y) * aby) / (segLen * segLen);
    t = Math.max(0, Math.min(1, t));
    const cx = a.x + abx * t, cy = a.y + aby * t;
    const d2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
    if (d2 < bestDist2) { bestDist2 = d2; bestD = acc + segLen * t; }
    acc += segLen;
  }
  return bestD;
}
