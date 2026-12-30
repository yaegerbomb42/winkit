/*
 * Names nobody should have to read. The lists are kept shifted by thirteen letters, so the words do not stand in the code.
 * Some are rude wherever they appear; others only as a word of their own, because they also sit inside harmless ones.
 */
const ANYWHERE = "shpx shxx phag avttre avttn snttbg ergneq uvgyre fvrturvy cbeauho juvgrcbjre pbpxfhpxre qvyqb wvmm chffl ovgpu ovngpu juber fyhg fuvgurnq ohyyfuvg nffubyr nefrubyr cnrqbcuvyr crqbcuvyr crqbsvyr genaal cbea jnaxre zbyrfgre";
const ALONE = "nff nefr pbpx qvpx fuvg fuvggl anmv anmvf frk snt encr encvfg crqb phz gvgf crnvf cravf intvan xvxr fcvp puvax qlxr pbba xxx nany nahf urvy jnax snaal phagf fuvgf nffub1r xxxx";
const shift = (w: string): string => w.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));
const EVERYWHERE: readonly string[] = ANYWHERE.split(" ").map(shift), WORDS: ReadonlySet<string> = new Set(ALONE.split(" ").map(shift));
/** Digits people write for letters. */
const LETTER: Readonly<Record<string, string>> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "9": "g" };

/** A town, and the only common name with one of those inside. */
const HARMLESS = /scunthorpe/g;

export function isRude(name: string): boolean {
  const plain = name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[0-9]/g, (d) => LETTER[d] ?? d).replace(/(.)\1{2,}/g, "$1");
  const parts = plain.split(/[^\p{L}]+/u), whole = parts.join("").replace(HARMLESS, "");
  return WORDS.has(whole) || parts.some((p) => WORDS.has(p)) || EVERYWHERE.some((w) => whole.includes(w));
}
