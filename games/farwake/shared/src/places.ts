/** Names people type are shown to everybody. This is the first sieve; reports catch the rest. */
const BAD = /(fuck|shit|cunt|nigg|fag|rape|hitler|nazi|kike|spic|chink|tranny|whore|slut|pussy|dick|cock\b|penis)/i;
export function cleanName(s: unknown, most = 20, or = ""): string { if (typeof s !== "string") return or; const t = s.normalize("NFKC").replace(/[^\p{L}\p{N} .,'’&-]/gu, "").replace(/\s+/g, " ").trim().slice(0, most).trim(); const flat = t.replace(/[\s.,'’&-]/g, "").replace(/0/g, "o").replace(/1/g, "i").replace(/3/g, "e").replace(/4/g, "a").replace(/5/g, "s"); return t && !BAD.test(t) && !BAD.test(flat) ? t : or; }
const FIRST = ["Cedar", "Slate", "Heron", "Moss", "Flint", "Alder", "Raven", "Larch", "Quill", "Ember", "Tarn", "Fern"], LAST = ["Walker", "Keeper", "Mason", "Rigger", "Scout", "Warden", "Pilot", "Smith"];
export const wanderer = (n: number): string => `${FIRST[n % FIRST.length]!} ${LAST[Math.floor(n / FIRST.length) % LAST.length]!}`;
