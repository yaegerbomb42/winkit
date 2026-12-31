import { Structure, hasDoor, placeOf, solidsOf, type DoorAt, type PieceRow, type Place, type WorldPhysics } from "@winkit/shared";

/** The place a row speaks of, or null when it makes no sense. */
export const placeIn = ([, kind, i, j, turn, h]: PieceRow): Place | null => placeOf({ kind, i, j, turn, h });

/** What stands in this match, as the server says. Prediction meets the same solids as the server does. */
export class Built {
  /** How it hangs together, to show where the next piece would go. What comes down is for the server to say, so here everything rests on the ground. */
  readonly structure = new Structure();
  /** Goes up whenever anything looks different. */ version = 0;
  private all = new Map<number, PieceRow>(); private hung = new Map<number, DoorAt>();
  constructor(private readonly phys: WorldPhysics) {}

  rows(): PieceRow[] { return [...this.all.values()]; }
  at(id: number): Place | undefined { return this.structure.at(id); }
  set(rows: readonly PieceRow[]): void { this.clear(); for (const r of rows) this.put(r); }
  put(row: PieceRow): void { const p = placeIn(row); if (!p) return; const id = row[0]; this.all.set(id, row); this.structure.put(id, p, true); this.phys.putPiece(id, solidsOf(p, row[7])); if (hasDoor(p.kind)) this.hung.set(id, { id, place: p, door: row[7] ?? 0 }); this.version++; }
  crack([id, crack]: readonly [id: number, crack: number]): void { const r = this.all.get(id); if (!r) return; this.all.set(id, [r[0], r[1], r[2], r[3], r[4], r[5], crack, r[7]]); this.version++; }
  /** A door moved. What it stops changes at once, however long it is seen to swing. */
  door(id: number, door: number): Place | null { const r = this.all.get(id), d = this.hung.get(id); if (!r || !d) return null; this.put([r[0], r[1], r[2], r[3], r[4], r[5], r[6], door]); return d.place; }
  doors(): Iterable<DoorAt> { return this.hung.values(); }
  /** The solids of a piece as it stands now. */
  solids(id: number): ReturnType<typeof solidsOf> { const p = this.at(id); return p ? solidsOf(p, this.hung.get(id)?.door) : []; }
  gone(ids: readonly number[]): void { this.structure.remove(ids); for (const id of ids) { this.all.delete(id); this.hung.delete(id); this.phys.removePiece(id); } this.version++; }
  clear(): void { this.all.clear(); this.hung.clear(); this.structure.clear(); this.phys.clearPieces(); this.version++; }
}
