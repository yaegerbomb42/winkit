// Scoring rules (classic Boggle table). Pure logic — no DOM access.

// Points by letter count: 3-4 -> 1, 5 -> 2, 6 -> 3, 7 -> 5, 8+ -> 11.
export function pointsForWord(word) {
  const len = String(word).length;
  if (len < 3) return 0;
  if (len <= 4) return 1;
  if (len === 5) return 2;
  if (len === 6) return 3;
  if (len === 7) return 5;
  return 11;
}

export function scoreWordList(words) {
  let total = 0;
  for (const w of words) total += pointsForWord(w);
  return total;
}

// Score each player. `wordLists` is a Map(playerId -> word[]) or a plain
// object {playerId: word[]}. When cancelShared is true, a word found by
// more than one player scores 0 for everyone (duel rule).
export function scorePlayers(wordLists, { cancelShared = true } = {}) {
  const entries =
    wordLists instanceof Map ? [...wordLists.entries()] : Object.entries(wordLists || {});
  const counts = new Map();
  for (const [, words] of entries) {
    for (const w of new Set(words)) counts.set(w, (counts.get(w) || 0) + 1);
  }
  const result = new Map();
  for (const [id, words] of entries) {
    let total = 0;
    for (const w of new Set(words)) {
      if (cancelShared && counts.get(w) > 1) continue;
      total += pointsForWord(w);
    }
    result.set(id, total);
  }
  return result;
}

export function sharedWords(wordLists) {
  const entries =
    wordLists instanceof Map ? [...wordLists.entries()] : Object.entries(wordLists || {});
  const counts = new Map();
  for (const [, words] of entries) {
    for (const w of new Set(words)) counts.set(w, (counts.get(w) || 0) + 1);
  }
  return [...counts.entries()].filter(([, n]) => n > 1).map(([w]) => w).sort();
}
