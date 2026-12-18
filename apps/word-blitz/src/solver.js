// Board solver: finds every dictionary word traceable on a 4x4 grid.
// Pure logic — no DOM access. Adjacent includes diagonals; a cell may be
// used at most once per word; the "qu" tile contributes two letters.

import { WORD_SET, hasPrefix, normalizeWord } from "./dictionary.js";

export const COLS = 4;
export const ROWS = 4;

export function neighborsOf(index, cols = COLS, rows = ROWS) {
  const r = Math.floor(index / cols);
  const c = index % cols;
  const out = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) out.push(nr * cols + nc);
    }
  }
  return out;
}

export function tileText(tile) {
  return String(tile || "").toLowerCase();
}

export function wordForPath(board, path) {
  return (path || []).map((i) => tileText(board[i])).join("");
}

// Returns a Map word -> first path (array of cell indices) spelling it.
export function solveBoardWithPaths(board) {
  const found = new Map();
  if (!Array.isArray(board) || board.length === 0) return found;
  const cols = Math.sqrt(board.length) === 4 ? 4 : COLS;
  const rows = board.length / cols;
  const visited = new Array(board.length).fill(false);
  const path = [];

  function dfs(cell, prefix) {
    const nextPrefix = prefix + tileText(board[cell]);
    if (!hasPrefix(nextPrefix)) return;
    visited[cell] = true;
    path.push(cell);
    if (nextPrefix.length >= 3 && WORD_SET.has(nextPrefix) && !found.has(nextPrefix)) {
      found.set(nextPrefix, [...path]);
    }
    if (nextPrefix.length < 9) {
      for (const nb of neighborsOf(cell, cols, rows)) {
        if (!visited[nb]) dfs(nb, nextPrefix);
      }
    }
    path.pop();
    visited[cell] = false;
  }

  for (let i = 0; i < board.length; i++) dfs(i, "");
  return found;
}

export function solveBoard(board) {
  return [...solveBoardWithPaths(board).keys()].sort();
}

// Find one path spelling `word` on the board, or null. Handles "qu" tiles.
export function findPathForWord(board, word) {
  const target = normalizeWord(word);
  if (!target || !Array.isArray(board)) return null;
  const cols = 4;
  const rows = board.length / cols || ROWS;
  const visited = new Array(board.length).fill(false);
  const path = [];

  function dfs(cell, pos) {
    const text = tileText(board[cell]);
    if (!target.startsWith(text, pos)) return false;
    visited[cell] = true;
    path.push(cell);
    const next = pos + text.length;
    if (next === target.length) return true;
    for (const nb of neighborsOf(cell, cols, rows)) {
      if (!visited[nb] && dfs(nb, next)) return true;
    }
    path.pop();
    visited[cell] = false;
    return false;
  }

  for (let i = 0; i < board.length; i++) {
    if (dfs(i, 0)) return [...path];
  }
  return null;
}
