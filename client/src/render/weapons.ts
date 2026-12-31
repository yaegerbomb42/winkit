import * as THREE from "three";
import { FIT_SLOTS, WP } from "@winkit/shared";
import { engraving } from "./brand";
import { GLASS, addFitting, looksOf, muzzleShift, type Looks, type Reticle } from "./fittings";
import { gun, scanMaterial, scans, type Far, type Sheet } from "./gun";
import { addArrow, tipOf } from "./handmade";
import { HOLDS, v, type Hold } from "./holds";
import type { Kit } from "./kit";
import { Kit as MakeKit, kitMaterial } from "./kit";
import { MODELS, type Model, type PartName, type Piece } from "./models";
import { RAIL_Y, SPAN, STRING_Y, TIP_Z } from "./oddities";
import { addFar } from "./rifle";

/* Puts a weapon together from its parts and whatever is mounted on it: in the player's own hands with every part free to move, and as one piece for everybody else's. */
export { HOLDS, type Hold } from "./holds";
export { BOW } from "./handmade";

const modelOf = (i: number): Model => MODELS[i] ?? MODELS[WP.rifle]!;
/** What is on it, its own sight counted where that is one of the parts. */
const dressed = (i: number, fit: number): Looks => { const l = looksOf(i, fit), own = modelOf(i).own; return own && !l.optic ? { ...l, optic: own } : l; };
/** One piece with everything it carries. What was added since `first` counts as its own, and is drawn out or cut down with it. */
function build(k: Kit, m: Model, p: Piece, l: Looks, detail: boolean, first = k.count): void {
  p.add?.(k, detail, l); const taken = new Set(m.pieces.flatMap((q) => q.carries ?? [])), mine = p.carries ?? (p.name ? [] : FIT_SLOTS.filter((s) => !taken.has(s)));
  for (const slot of mine) addFitting(k, slot, l[slot], m.mount, detail, first);
}
const farOf = (p: Piece): Far | null => (p.scan === "rifle" ? gun.far : p.name === "bolt" || p.scan === "magazine" || !p.scan ? null : scans[p.scan].far);
/** The copy other players carry, added to a soldier's body so it costs no extra draw call. */
export function addWorldWeapon(k: Kit, i: number, fit = 0): void {
  const m = modelOf(i), l = dressed(i, fit), was = k.plain; k.plain = true; if (i === WP.bow || i === WP.crossbow || i === WP.quarrel) addString(k, i, l);
  const first = k.count; for (const p of m.pieces) { const from = p.scan === "magazine" ? first : k.count, far = farOf(p); if (far) addFar(k, far, i === WP.tomahawk ? 0.5 : undefined); if (p.name === "arrow") { const was = k.base.clone(); k.base.makeTranslation(0, 0, i === WP.bow ? -0.14 : NOCKED); build(k, m, p, l, false); k.base.copy(was); } else build(k, m, p, l, false, from); }
  k.plain = was;
}
const NOCKED = -0.12;
function addString(k: Kit, i: number, l: Looks): void { k.paint(0xe9e4d2, 0.8); for (const s of [1, -1]) k.rod(tieOf(i, l, s).toArray(), i === WP.bow ? [0, 0, -0.14] : [0, i === WP.quarrel ? 0.04 : STRING_Y, NOCKED], 0.0022, 0.0022, 4); }
/** Where the string of a bow or a crossbow is tied, on one side. */
const tieOf = (i: number, l: Looks, s: number): THREE.Vector3 => { if (i === WP.bow) { const t = tipOf(l); return v(0, s * t[1], t[2]); } if (i === WP.quarrel) return v(s * ((l.barrel === "short" ? 0.22 : 0.3) - 0.018), 0.04, -0.22); return v(s * (SPAN * (l.barrel === "short" ? 0.8 : 1) - 0.018), STRING_Y - 0.012, TIP_Z + 0.012); };
export const worldArrow = () => { const k = new MakeKit(); addArrow(k, false); return k.build(); };

/** What one looks through when aiming, and where that is. */
export interface Aim { sight: number; sightX: number; adsZ: number; reticle: Reticle | null }
/** Eye to sight for guns held at arm's length. */
const ARM = 0.07;
function aimOf(i: number, l: Looks): Aim {
  const H = HOLDS[i]!, m = modelOf(i).mount, g = l.optic ? GLASS[l.optic] : undefined, bareDot: Reticle | null = i === WP.rifle && !l.optic ? "dot" : i === WP.marksman && !l.optic ? "cross" : null;
  if (!g || !m.rail) return { sight: H.sight, sightX: H.sightX ?? 0, adsZ: H.adsZ, reticle: bareDot };
  const near = m.fist || i === WP.machine || i === WP.minigun; return { sight: m.rail[0] + g.rise, sightX: 0, adsZ: g.relief === 0 ? H.adsZ : near ? (g.round ? -g.relief - ARM - m.rail[1] : H.adsZ) : -g.relief - m.rail[1], reticle: g.reticle };
}

/** A weapon in the player's own hands, with the parts that move. */
export interface Held extends Partial<Record<PartName, THREE.Object3D>> {
  root: THREE.Group; aim: Aim; muzzle: THREE.Vector3; hold: Hold;
  /** Puts the string between the tips and this point. */
  string?: (z: number) => void;
  /** Light along the rails of the charge rifle, 0 to 1. */
  glow?: (much: number) => void;
}
const MOST_KEPT = 48, cache = new Map<number, Held>(), FITS = 1 << 16;
export function held(i: number, pbr: boolean, fit = 0): Held {
  const key = i * FITS + fit, old = cache.get(key); if (old) return old; const h = assemble(i, pbr, fit); cache.set(key, h);
  if (cache.size > MOST_KEPT) for (const [k, q] of cache) if (k % FITS && k !== key && !q.root.parent) { cache.delete(k); q.root.traverse((o) => { if (o instanceof THREE.Mesh && o.userData.own) (o.geometry as THREE.BufferGeometry).dispose(); }); break; } // Bare ones stay, they are what most people carry
  return h;
}
const scanOf = (p: Piece): { geo: THREE.BufferGeometry; sheet: Sheet; metal: number } | null => (!p.scan ? null : p.scan === "rifle" ? { geo: gun.body, sheet: gun.sheet, metal: 0.8 } : p.scan === "magazine" ? { geo: gun.magazine, sheet: gun.sheet, metal: 0.8 } : { geo: p.name === "bolt" ? scans[p.scan].bolt! : scans[p.scan].geo, sheet: scans[p.scan].sheet, metal: 1 });
/** How far below the gun the left hand sits on a grip that stands out from it. */
const LOWER: Readonly<Partial<Record<string, number>>> = { vertical: 0.04, angled: 0.016 };
/** The left hand goes to a grip under the gun, where there is one. */
const reached = (h: Hold, m: Model, l: Looks): Hold => { const low = l.grip ? LOWER[l.grip] : undefined; return low && m.mount.under ? { ...h, guard: v(h.guard.x, h.guard.y - low, m.mount.under[1] + 0.012) } : h; };
const sheets = new Map<Sheet, THREE.Material>();
function assemble(i: number, pbr: boolean, fit: number): Held {
  const m = modelOf(i), l = dressed(i, fit), hold = reached(HOLDS[i]!, m, l), root = new THREE.Group(), mat = kitMaterial(pbr, 0.8), aim = aimOf(i, l), h: Held = { root, aim, hold, muzzle: hold.muzzle.clone() }; h.muzzle.z -= muzzleShift(m.mount, l.barrel);
  for (const p of m.pieces) {
    const k = new MakeKit(), scan = scanOf(p), g = new THREE.Group(), geo = scan && (fit ? scan.geo.clone() : scan.geo); if (geo && fit) k.beside.push(geo);
    build(k, m, p, l, true); if (scan && geo) { let sm = sheets.get(scan.sheet); if (!sm) sheets.set(scan.sheet, (sm = scanMaterial(scan.sheet, pbr, scan.metal))); const mesh = new THREE.Mesh(geo, sm); mesh.userData.own = fit > 0; g.add(mesh); }
    if (k.count) { const mesh = new THREE.Mesh(k.build(), mat); mesh.userData.own = true; g.add(mesh); }
    if (p.pivot) { for (const c of g.children) (c as THREE.Mesh).geometry.translate(-p.pivot[0], -p.pivot[1], -p.pivot[2]); g.position.set(...p.pivot); }
    if (p.carries?.includes("optic") || (!p.name && !m.pieces.some((q) => q.carries?.includes("optic")))) lens(g, m, l, p, i); root.add(g); if (p.name) h[p.name] = g;
  }
  if (h.arrow) string(h, i, l); if (i === WP.rail || i === WP.coil) h.glow = glow(root, muzzleShift(m.mount, l.barrel)); if (m.mark) (i === WP.pistol || i === WP.desert ? h.slide! : root).add(engraving(m.mark, pbr)); return h;
}
const GLASS_TINT = new THREE.MeshBasicMaterial({ color: 0x7f9fb8, transparent: true, opacity: 0.08, depthWrite: false, side: THREE.DoubleSide });
/** The pane in a sight. */
function lens(g: THREE.Group, m: Model, l: Looks, p: Piece, i: number): void {
  const at = l.optic ? GLASS[l.optic]?.lens : null, r = m.mount.rail, [x, y, z] = p.pivot ?? [0, 0, 0]; if (!r || (l.optic && !at) || (!l.optic && i !== WP.rifle)) return;
  const [w, tall, front] = at ?? [0.0232, 0.0232, 0.018], line = l.optic ? r[0] + GLASS[l.optic]!.rise : HOLDS[i]!.sight, pane = new THREE.Mesh(!l.optic || GLASS[l.optic]!.round ? new THREE.CircleGeometry(w, 32) : new THREE.PlaneGeometry(w * 2, tall * 2), GLASS_TINT); pane.position.set(-x, line - y, r[1] - front - z); g.add(pane);
}
const UP = v(0, 1, 0);
function string(h: Held, i: number, l: Looks): void {
  const cord = new THREE.MeshStandardMaterial({ color: 0xe9e4d2, roughness: 0.8 }), thin = i === WP.bow ? 0.0007 : 0.0014, g = new THREE.CylinderGeometry(thin, thin, 1, 6), sides = [1, -1].map((s) => ({ tie: tieOf(i, l, s), mesh: new THREE.Mesh(g, cord) })), y = i === WP.bow ? 0 : i === WP.quarrel ? 0.04 : STRING_Y; h.root.add(...sides.map((s) => s.mesh)); const p = v(0, 0, 0), d = v(0, 0, 0);
  h.string = (z) => { p.set(0, y, z); for (const { tie, mesh } of sides) { mesh.position.lerpVectors(tie, p, 0.5); mesh.scale.y = tie.distanceTo(p); mesh.quaternion.setFromUnitVectors(UP, d.subVectors(tie, p).normalize()); } h.arrow!.position.set(0, 0, z); }; h.string(i === WP.bow ? -0.34 : NOCKED);
}
/** The light between the rails brightens as it charges. */
function glow(root: THREE.Group, longer: number): (much: number) => void {
  const long = 0.44 + Math.min(0, longer), mat = new THREE.MeshBasicMaterial({ color: 0x3fa8ff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }), core = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, long, 12), mat), halo = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, long, 14), mat);
  for (const m of [core, halo]) { m.rotation.x = Math.PI / 2; m.position.set(0, RAIL_Y, -0.265 - long / 2); root.add(m); } return (much) => { mat.opacity = 0.16 + much * 0.84; halo.scale.set(0.6 + much * 0.7, 1, 0.6 + much * 0.7); };
}
