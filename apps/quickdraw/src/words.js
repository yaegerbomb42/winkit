// Word bank for QuickDraw: family-friendly words grouped by category.
// Pure data + sampling helpers. No DOM access.

const RAW = {
  animals: [
    "cat", "dog", "elephant", "penguin", "giraffe", "kangaroo", "octopus",
    "zebra", "owl", "fox", "bear", "rabbit", "turtle", "frog", "monkey",
    "panda", "lion", "tiger", "shark", "whale", "butterfly", "bee", "snake",
    "mouse", "hedgehog", "dolphin",
  ],
  food: [
    "pizza", "banana", "apple", "sandwich", "cake", "ice cream", "hot dog",
    "cheese", "carrot", "broccoli", "pancake", "spaghetti", "sushi", "popcorn",
    "cookie", "lemon", "watermelon", "strawberry", "taco", "soup", "bread",
    "grapes", "pear", "muffin",
  ],
  objects: [
    "umbrella", "guitar", "scissors", "clock", "mirror", "backpack", "glasses",
    "camera", "toothbrush", "lamp", "hat", "shoe", "spoon", "balloon", "kite",
    "telescope", "hammer", "candle", "teapot", "pillow", "blanket", "wallet",
    "robot",
  ],
  places: [
    "beach", "library", "zoo", "school", "hospital", "museum", "park",
    "castle", "lighthouse", "farm", "airport", "bakery", "garden", "playground",
    "aquarium", "theater", "market", "island", "village", "harbor",
  ],
  actions: [
    "swimming", "dancing", "singing", "jumping", "running", "reading",
    "cooking", "painting", "fishing", "hiking", "sleeping", "writing",
    "skating", "gardening", "climbing", "baking", "laughing", "waving",
    "whispering", "exercising",
  ],
  sports: [
    "soccer", "tennis", "basketball", "baseball", "golf", "hockey",
    "volleyball", "skiing", "surfing", "gymnastics", "karate", "archery",
    "cycling", "boxing", "skateboarding", "bowling",
  ],
  nature: [
    "tree", "flower", "rainbow", "volcano", "waterfall", "snowflake",
    "mountain", "ocean", "river", "forest", "desert", "leaf", "rock",
    "thunderstorm", "lightning", "acorn",
  ],
  vehicles: [
    "airplane", "train", "ship", "helicopter", "submarine", "truck", "bus",
    "motorcycle", "rocket", "scooter", "ambulance", "tractor", "unicycle",
    "canoe", "bicycle", "hot air balloon",
  ],
};

/** Difficulty 1 (easy) .. 3 (hard), derived from word length. */
export function difficultyFor(word) {
  const letters = String(word).replace(/[^a-z]/gi, "").length;
  if (letters <= 4) return 1;
  if (letters <= 7) return 2;
  return 3;
}

export const CATEGORIES = Object.keys(RAW);

/** All words: [{ word, category, difficulty }] */
export const WORDS = [];
for (const category of CATEGORIES) {
  for (const word of RAW[category]) {
    WORDS.push({ word, category, difficulty: difficultyFor(word) });
  }
}

/** Words in one category (empty array for unknown categories). */
export function wordsInCategory(category) {
  return WORDS.filter((w) => w.category === category);
}

/**
 * Pick `count` distinct word entries without replacement.
 * rng: () => [0,1) — injectable for tests. exclude: words to skip.
 */
export function pickWords(count = 3, rng = Math.random, exclude = []) {
  const banned = new Set([...exclude].map((w) => String(w).toLowerCase().trim()));
  const pool = WORDS.filter((w) => !banned.has(w.word.toLowerCase()));
  const n = Math.max(0, Math.min(count, pool.length));
  const picked = [];
  const used = new Set();
  let guard = 0;
  while (picked.length < n && guard < n * 50 + 100) {
    guard++;
    const i = Math.floor(rng() * pool.length);
    if (used.has(i)) continue;
    used.add(i);
    picked.push(pool[i]);
  }
  return picked;
}

/** One random word entry. */
export function randomWord(rng = Math.random) {
  return pickWords(1, rng)[0];
}

/** Category + difficulty label for a word entry (for solo prompts). */
export function describeWord(entry) {
  if (!entry) return "";
  const diff = entry.difficulty === 1 ? "easy" : entry.difficulty === 3 ? "tricky" : "medium";
  return `${entry.category} · ${diff}`;
}
