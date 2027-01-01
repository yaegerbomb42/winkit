import { LADDER, type StreakId } from "@winkit/shared";

/*
 * A stencil for every kill streak, drawn here so nothing has to be downloaded. Each is 96 by 60, in three greys of the same
 * metal and one signal colour, which tells how dear the streak is wherever it turns up on screen.
 */
const TIERS = [{ upTo: 4, color: "#c3ccd2" }, { upTo: 8, color: "#e9a23b" }, { upTo: Infinity, color: "#e0523a" }] as const;
export const tierColor = (kills: number): string => TIERS.find((t) => kills <= t.upTo)!.color;
const colorOf = (id: StreakId): string => tierColor(LADDER.find((s) => s.id === id)?.kills ?? 1);

const LIT = "#e6eaec", MID = "#99a4ac", DIM = "#57626b", CUT = "#14181b", HOT = "var(--c)";
const p = (d: string, fill: string, more = ""): string => `<path d="${d}" fill="${fill}"${more}/>`;
const line = (d: string, color: string, w: number, more = ""): string => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}"${more}/>`;
const at = (x: number, y: number, k: number, what: string, turn = 0): string => `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${k})">${what}</g>`;
const tyre = (x: number, y: number, r: number): string => `<circle cx="${x}" cy="${y}" r="${r}" fill="${CUT}" stroke="${DIM}" stroke-width="1.6"/><circle cx="${x}" cy="${y}" r="${r * 0.55}" fill="${MID}"/><circle cx="${x}" cy="${y}" r="${r * 0.2}" fill="${CUT}"/>`;
const bolt = (fill: string): string => p("M6-26-14 4h11l-7 22L15-7H3l9-19z", fill);
const round = p("M-5-7C-5-16-3-22 0-26 3-22 5-16 5-7z", HOT) + p("M-5.500-6h11v24h-11z", LIT) + p("M2-6h3.500v24H2z", MID) + p("M-5.500 15h11v1.800h-11z", CUT) + p("M-6.500 18h13v3.500h-13z", MID);
/** A shepherd's head in profile, ears up and teeth out. */
const hound = (coat: string, shade: string): string => p("M-20 30C-22 18-20 8-15 0L-18-21-6-10-1-22 5-7C12-5 16-2 20 2L34 6C37 7 37 11 35 13L30 15H16L13 18 27 19 23 25 10 26C6 27 4 28 4 30z", coat)
  + p("M-20 30C-22 18-20 8-15 0L-8 4C-10 12-8 22-6 30z", shade) + p("M-15-15-8-8-12-4zM-1-16 2-7-4-8z", CUT) + p("m6 0 7 2-5 2z", CUT) + p("M31 6.500 35 8c1 1 1 2 0 3l-4-1z", CUT) + p("m18 15 2 4 2-4zM24 15l2 4 2-4z", LIT);

const ART: Readonly<Record<StreakId, string>> = {
  uav: line("M48 30 16 8A39 39 0 0 1 80 8", HOT, 1.2, ' opacity=".55"') + p("M48 30 66 3a33 33 0 0 1 14 5z", HOT, ' opacity=".22"') + p("M46 12c.6-4 3.400-4 4 0l1.600 13L91 31v3.500l-39.500-.5-1.200 12 9.700 6v2.500L48 52l-12 2.500V52l9.700-6-1.200-12L5 34.500V31l39.400-6z", LIT) + p("M48 9c1 0 1.700 1 2 3l1.600 13L91 31v1.800L48 30z", MID) + p("M46.500 14h3v6h-3z", CUT) + p("M26 30.500h5v4h-5zM65 30.500h5v4h-5z", DIM),
  double: at(35, 31, 1.02, round, 24) + at(57, 31, 1.02, round, 24) + line("m74 20 9 10-9 10M83 20l9 10-9 10", HOT, 3) + line("M4 24h12M8 32h9M3 40h11", DIM, 2),
  atv: p("M20 30c4-6 11-8 18-7l6-7h10l-2 7 14 1c8 0 14 4 16 11l-9-1c-5-4-12-3-15 3H40c-3-7-12-9-17-3l-7 1z", LIT) + p("M38 23 44 16h10l-2 7z", DIM) + line("m53 17 9-5m-3-1 6 3", MID, 3) + line("M18 27h13M68 24l12 3", MID, 2.500) + p("M36 37h26l-3 7H40z", DIM) + p("m78 29 5 3-1 3-5-2z", HOT) + tyre(27, 43, 11.500) + tyre(71, 43, 11.500) + line("M15 43a12 12 0 0 1 24 0M59 43a12 12 0 0 1 24 0", DIM, 1.2, ' stroke-dasharray="2 2"'),
  dog: at(42, 27, 1.06, hound(LIT, MID)) + p("M20 50h27l1 5H20z", HOT) + p("M31 50h6v8h-6z", MID),
  lightning: `<ellipse cx="48" cy="51" rx="27" ry="6" fill="none" stroke="${MID}" stroke-width="1.5"/><ellipse cx="48" cy="51" rx="14" ry="3" fill="${HOT}" opacity=".4"/>` + line("M14 51h12M70 51h12", LIT, 2) + at(48, 26, 1, bolt(LIT)) + p("M54 0 48 19h12L40 50l8-20H37l17-26z", HOT, ' opacity=".55"'),
  car: p("M5 41c0-6 4-8 13-10l12-2c6-7 12-11 21-11 12 0 19 4 27 11 8 1 12 4 13 9l-2 5H6z", LIT) + p("M35 29c4-5 9-8 15-8v9zM54 21c7 0 12 3 17 8l-17 1z", CUT) + p("M5 38h86l-2 5H6z", MID) + p("M84 33l5 2v3h-6z", HOT) + p("M5 33h5v4H5z", HOT) + line("M52 30v11", DIM, 1.2) + tyre(25, 43, 9) + tyre(73, 43, 9),
  juggernaut: p("M10 60c1-13 9-19 21-21h34c12 2 20 8 21 21z", DIM) + p("M26 41h44l4 19H22z", MID) + p("M29 26C29 11 37 4 48 4s19 7 19 22l-3 15c-8 5-24 5-32 0z", LIT) + p("M48 4c11 0 19 7 19 22l-3 15c-4 3-10 4-16 4z", MID) + p("M33 21h30l-1 9H34z", CUT) + p("M36 23.500h10v4H36zM50 23.500h10v4H50z", HOT) + p("M40 34h16v8H40z", CUT) + line("M44 34v8M48 34v8M52 34v8", MID, 1.400) + line("M30 50h36M28 55h40", CUT, 1.800),
  pack: at(25, 22, 0.66, hound(DIM, "#414a52")) + at(74, 22, 0.66, hound(DIM, "#414a52")) + at(45, 32, 0.9, hound(LIT, MID)) + p("M26 52h24l1 5H26z", HOT),
  storm: at(22, 36, 0.66, bolt(MID)) + at(74, 36, 0.66, bolt(MID)) + at(48, 36, 0.86, bolt(HOT)) + p("M6 20l7-9 13 2 8-9h20l7 7 13-3 8 7 9 1-2 6H8z", DIM) + p("M14 15l12-1 9-8h18l5 6-16 2-6 5H12z", MID),
  sentry: line("M47 36 30 57M49 36l18 21M48 36v19", DIM, 4) + p("M40 33h16v6H40z", MID) + p("M25 13h30l8 6v10l-6 5H28l-6-5V18z", LIT) + p("M22 23h41v6l-6 5H28l-6-5z", MID) + p("M62 17h22v4.500H62zM62 24h22v4.500H62z", MID) + p("M83 15h6v15h-6z", DIM) + p("M32 5h13v8H32z", DIM) + `<circle cx="38.500" cy="9" r="2.400" fill="${HOT}"/>` + p("M8 20h14v13H11z", DIM) + line("M12 20v13M17 20v13", CUT, 1.400),
  drone: line("m40 30-21-13M56 30l21-13M40 34 22 46M56 34l18 12", MID, 3.500) + `<g fill="none" stroke="${LIT}" stroke-width="1.800"><ellipse cx="18" cy="15" rx="15" ry="4.500"/><ellipse cx="78" cy="15" rx="15" ry="4.500"/><ellipse cx="21" cy="46" rx="14" ry="4"/><ellipse cx="75" cy="46" rx="14" ry="4"/></g>` + p("M17 12h3v6h-3zM76.500 12h3v6h-3zM19.500 43h3v6h-3zM73.500 43h3v6h-3z", LIT) + p("M37 22h22l4 8-5 9H38l-5-9z", LIT) + p("M33 30h30l-5 9H38z", MID) + p("M43 39h10v9l-5 8-5-8z", HOT) + `<circle cx="48" cy="31" r="4" fill="${CUT}"/>`,
  emp: `<g fill="none" stroke="${MID}"><circle cx="48" cy="30" r="27" stroke-width="1.500" stroke-dasharray="22 7"/><circle cx="48" cy="30" r="20" stroke-width="2.500" stroke-dasharray="34 8" stroke="${LIT}"/></g><circle cx="48" cy="30" r="14" fill="${DIM}"/>` + at(48, 30, 0.58, bolt(HOT)) + line("M2 30h11M83 30h11M8 24v12M88 24v12", DIM, 2),
  gunship: line("M10 9h72", LIT, 2.500) + p("M43 9h5v8h-5z", MID) + p("M32 20c3-3 8-4 14-4h8c9 0 15 5 21 14l-5 7H43c-8 0-11-4-13-8L7 24V19z", LIT) + p("M58 18c6 1 11 5 15 11l-14-1z", CUT) + p("M30 29h45l-5 8H43c-8 0-11-4-13-8z", MID) + p("M4 10h5l4 10-6 4z", MID) + line("m3 11 8 11M12 12 2 21", DIM, 1.600) + p("M37 35h17v5H37z", DIM) + p("M54 35.500h5v4h-5z", HOT) + line("M66 38l6 6h8", DIM, 2.500) + line("m82 45 11 7", HOT, 1.800, ' stroke-dasharray="4 3"') + line("M40 44h20M45 37v7M56 37v7", DIM, 1.600),
};
const plate = (color: string, body: string): string => `<svg class="art" viewBox="0 0 96 60" preserveAspectRatio="xMidYMid slice" aria-hidden="true" style="--c:${color}">${body}</svg>`;
/** The picture of a streak. It says nothing to a screen reader: the name always stands beside it. */
export const streakArt = (id: StreakId): string => plate(colorOf(id), ART[id]);
export const CAMERA_ART = plate("#e0523a", p("M8 0h10v60H8z", DIM) + p("M18 25h14v8H18z", MID) + p("M30 15h32l6 6v18l-6 6H30z", LIT) + p("M30 32h38v7l-6 6H30z", MID) + p("M68 20h7v20h-7z", CUT) + `<circle cx="38" cy="23" r="2.800" fill="${HOT}"/>` + p("m77 26 17-11v30L77 34z", LIT, ' opacity=".16"'));
