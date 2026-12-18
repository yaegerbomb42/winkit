// Guess matching: normalization, plural tolerance, "close!" detection.
// Pure functions, no DOM access.

/** Strip accents (café -> cafe), lowercase, drop punctuation, collapse spaces. */
export function normalizeGuess(text) {
  if (text == null) return "";
  return String(text)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // combining diacritical marks
    .toLowerCase()
    .replace(/['’`]/g, "") // apostrophes vanish rather than split ("its" stays one token)
    .replace(/[^a-z0-9\s-]/g, " ") // punctuation -> space
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Naive singularization for one token (babies->baby, boxes->box, cats->cat). */
export function singularizeToken(token) {
  const t = String(token);
  if (t.length <= 2) return t;
  if (t.endsWith("ies") && t.length > 3) return t.slice(0, -3) + "y";
  if (/(s|x|z|ch|sh)es$/.test(t)) return t.slice(0, -2);
  if (t.endsWith("ses")) return t.slice(0, -2);
  if (t.endsWith("s") && !t.endsWith("ss") && !t.endsWith("us")) return t.slice(0, -1);
  return t;
}

/** Normalize each token and singularize plurals. */
export function canonicalForm(text) {
  const n = normalizeGuess(text);
  if (!n) return "";
  return n.split(" ").map(singularizeToken).join(" ");
}

/** Classic Levenshtein edit distance. */
export function levenshtein(a, b) {
  const s = String(a);
  const t = String(b);
  if (s === t) return 0;
  if (s.length === 0) return t.length;
  if (t.length === 0) return s.length;
  let prev = new Array(t.length + 1);
  let cur = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j++) prev[j] = j;
  for (let i = 1; i <= s.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[t.length];
}

/**
 * Check a guess against the target word.
 * Returns { correct, close } — close = edit distance 1 ("so close!").
 */
export function checkGuess(guess, target) {
  const g = canonicalForm(guess);
  const t = canonicalForm(target);
  if (!g || !t) return { correct: false, close: false };
  if (g === t) return { correct: true, close: false };
  // Whole-phrase distance 1, or same token count and every token within 1 edit total-ish:
  // keep it simple and predictable: distance on the full canonical strings.
  if (levenshtein(g, t) === 1) return { correct: false, close: true };
  return { correct: false, close: false };
}

/**
 * Does `text` contain the target as a whole word/phrase?
 * Used to stop the drawer blurting/guessing the word in chat.
 */
export function containsWord(text, target) {
  const hay = ` ${canonicalForm(text)} `;
  const needle = canonicalForm(target);
  if (!needle) return false;
  return hay.includes(` ${needle} `);
}
