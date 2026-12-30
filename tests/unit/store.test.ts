import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEASONS, type MatchFacts } from "@winkit/shared";
import { keyOf, openStore, type Store } from "../../server/src/season/store";
import { report } from "../../server/src/season/counts";

const DAY = Date.UTC(2027, 0, 5, 12), ONE = 86400000, A = keyOf("a".repeat(32)), B = keyOf("b".repeat(32));
const facts = (o: Partial<MatchFacts> = {}): MatchFacts => ({ place: 30, won: false, kills: 0, headshots: 0, dealt: 10, taken: 0, longest: 0, ran: 200, crates: 0, drums: 0, blade: 0, road: 0, ...o });
let dir: string, open: Store[], now: number;
const store = (): Store => { const s = openStore(dir, () => now); open.push(s); return s; };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "winkit-")); open = []; now = DAY; });
afterEach(() => { for (const s of open) s.close(); rmSync(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe("saved profiles", () => {
  it("survive a restart, and nobody else sees them", () => {
    const s = store(); s.settle(A, facts({ place: 2 })); s.close(); open = []; const t = store();
    expect(t.read(A)).toMatchObject({ finished: 1, best: 2 }); expect(t.read(B)).toMatchObject({ finished: 0, best: 0 });
  });
  it("add up when two game processes write to them", () => { const s = store(), t = store(); s.settle(A, facts()); t.settle(A, facts()); s.settle(A, facts()); expect(t.read(A).finished).toBe(3); expect(t.read(A).owned).toContain("founder"); });
  it("remember what is worn, but only what is owned", () => { const s = store(); expect(s.wear(A, { skin: 1 }).look.skin).toBe(0); for (let i = 0; i < 3; i++) s.settle(A, facts()); expect(s.wear(A, { skin: 1 }).look.skin).toBe(1); expect(store().read(A).look.skin).toBe(1); });
  it("never keep the secret itself", () => { const s = store(); s.settle(A, facts()); expect(A).not.toContain("aaaaaaaa"); expect(A).toHaveLength(64); });
  it("are gone when somebody asks for that", () => { const s = store(); s.visit(A, "winkit"); s.settle(A, facts()); s.forget(A); expect(s.read(A).finished).toBe(0); expect(s.counts(7)).toEqual([]); });
  it("take a new day and the end of a season into account when they are read", () => { const s = store(); s.settle(A, facts()); now = SEASONS[0]!.to + 1; expect(s.read(A)).toMatchObject({ season: -1, stars: 0, finished: 1 }); });
  it("do not take the game down when they are damaged", () => {
    const s = store(); s.settle(A, facts()); const db = new DatabaseSync(join(dir, "winkit.db")); db.prepare("UPDATE profiles SET data = '{oops'").run(); db.close();
    vi.spyOn(console, "error").mockImplementation(() => {}); expect(s.read(A).finished).toBe(0);
  });
  it("live in memory when there is no place for them", () => { const s = openStore(null, () => now); open.push(s); s.settle(A, facts()); expect(s.read(A).finished).toBe(1); });
  it("fall back to memory, and say so, when the place cannot be written", () => { const said = vi.spyOn(console, "error").mockImplementation(() => {}); const s = openStore("/dev/null/nowhere", () => now); open.push(s); expect(s.read(A).finished).toBe(0); expect(said).toHaveBeenCalled(); });
});

describe("play counts", () => {
  it("tell visitors, players, matches and who came back, by day", () => {
    const s = store(); s.visit(A, "winkit"); s.visit(A, "winkit"); s.visit(B, "crazygames"); s.join(A); s.join(A); s.settle(A, facts({ place: 1, won: true })); s.stay(A, 600); now += ONE; s.visit(A, "winkit"); s.join(A); s.stay(A, 60);
    const [today, before] = s.counts(7); expect(before).toEqual({ day: "2027-01-05", visitors: 2, fresh: 2, players: 1, joins: 2, finished: 1, minutes: 10, back: 1 }); expect(today).toMatchObject({ day: "2027-01-06", visitors: 1, fresh: 0, players: 1, joins: 1, minutes: 1, back: 0 });
  });
  it("drop days older than they need to be, and people who never played", () => {
    const s = store(); s.visit(A, "winkit"); s.visit(B, "winkit"); s.settle(B, facts()); now += 200 * ONE; s.tidy(); expect(s.counts(400)).toEqual([]); expect(s.read(B).finished).toBe(1);
  });
  it("can be read as a table", () => { const s = store(); s.visit(A, "winkit"); const t = report(s.counts(7)); expect(t).toMatch(/2027-01-05/); expect(t).toMatch(/next day/i); expect(report([])).toMatch(/nobody/i); });
});
