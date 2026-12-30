import { describe, expect, it } from "vitest";
import { cleanName } from "@winkit/shared";
import { isRude } from "../../shared/src/names";

const rot = (s: string): string => s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));
describe("names", () => {
  it("lets ordinary names through, also those with an unlucky middle", () => { for (const n of ["Scunthorpe", "Assassin", "Cassandra", "Dickens", "Grape", "Peacock", "Bassist", "Therapist", "Analyst", "Essex", "Hancock", "Shiitake", "Raccoon", "Titan", "Classic", "Pickle", "Basshunter"]) expect(isRude(n), n).toBe(false); });
  it("stops slurs and swearing, however they are dressed up", () => { for (const w of [rot("shpx"), rot("shpxre").toUpperCase(), rot("s_h_p_x"), rot("fu1g"), rot("a1ttre"), rot("a.v.t.t.r.e"), `xX${rot("phag")}Xx`, rot("anmv"), rot("uvgyre"), rot("cbea")]) expect(isRude(w), w).toBe(true); });
  it("gives a rude name the name of a recruit", () => { expect(cleanName(rot("shpx") + "you")).toBe("Recruit"); expect(cleanName("Pickle")).toBe("Pickle"); });
  it("fits a portal's longest name", () => { expect(cleanName("SingingCheeses.TLNUx")).toBe("SingingCheeses.TLNUx"); });
});
