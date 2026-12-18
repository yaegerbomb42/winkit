// Pure axial hex math. Coordinates: q (east), r (southeast), s = -q-r.
// Pointy-top layout.

export const DIRECTIONS = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

export function keyOf(q, r) {
  return `${q},${r}`;
}

export function parseKey(key) {
  const [q, r] = String(key).split(",").map(Number);
  return { q, r };
}

export function cubeS(q, r) {
  return -q - r;
}

export function hexDistance(a, b) {
  const aq = a.q ?? a[0];
  const ar = a.r ?? a[1];
  const bq = b.q ?? b[0];
  const br = b.r ?? b[1];
  return (
    (Math.abs(aq - bq) + Math.abs(ar - br) + Math.abs(-aq - ar - (-bq - br))) / 2
  );
}

/** All cells in a hexagonal board of given radius (0 = single cell). */
export function hexBoard(radius) {
  const cells = [];
  for (let q = -radius; q <= radius; q++) {
    const r1 = Math.max(-radius, -q - radius);
    const r2 = Math.min(radius, -q + radius);
    for (let r = r1; r <= r2; r++) {
      cells.push({ q, r, s: cubeS(q, r), key: keyOf(q, r) });
    }
  }
  const keySet = new Set(cells.map((c) => c.key));
  for (const cell of cells) {
    cell.neighbors = DIRECTIONS.map((d) => keyOf(cell.q + d.q, cell.r + d.r)).filter((k) =>
      keySet.has(k),
    );
    cell.capacity = cell.neighbors.length;
  }
  return cells;
}

export function neighborKeys(q, r, keySet) {
  return DIRECTIONS.map((d) => keyOf(q + d.q, r + d.r)).filter((k) => !keySet || keySet.has(k));
}

export function ring(center, radius) {
  if (radius === 0) return [{ q: center.q, r: center.r }];
  let hex = { q: center.q + DIRECTIONS[4].q * radius, r: center.r + DIRECTIONS[4].r * radius };
  const results = [];
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < radius; j++) {
      results.push({ q: hex.q, r: hex.r });
      hex = { q: hex.q + DIRECTIONS[i].q, r: hex.r + DIRECTIONS[i].r };
    }
  }
  return results;
}

export function axialToPixel(q, r, size) {
  return {
    x: size * Math.sqrt(3) * (q + r / 2),
    y: size * 1.5 * r,
  };
}

export function axialRound(q, r) {
  let x = q;
  let z = r;
  let y = -x - z;
  let rx = Math.round(x);
  let ry = Math.round(y);
  let rz = Math.round(z);
  const xDiff = Math.abs(rx - x);
  const yDiff = Math.abs(ry - y);
  const zDiff = Math.abs(rz - z);
  if (xDiff > yDiff && xDiff > zDiff) rx = -ry - rz;
  else if (yDiff > zDiff) ry = -rx - rz;
  else rz = -rx - ry;
  return { q: rx === 0 ? 0 : rx, r: rz === 0 ? 0 : rz };
}

export function pixelToAxial(x, y, size) {
  const q = (Math.sqrt(3) / 3 * x - 1 / 3 * y) / size;
  const r = (2 / 3 * y) / size;
  return axialRound(q, r);
}

export function hexCorners(cx, cy, size) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const angleDeg = 60 * i - 30;
    const angleRad = (Math.PI / 180) * angleDeg;
    pts.push({
      x: cx + size * Math.cos(angleRad),
      y: cy + size * Math.sin(angleRad),
    });
  }
  return pts;
}
