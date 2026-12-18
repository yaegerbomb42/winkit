// Headless playthrough guard: every party game must reach RESULTS even
// when players send garbage inputs and every timer expires. This catches
// stuck phases (timer-0 waits, ping-pong faceoffs, steal loops) that a
// real room would otherwise sit in forever. Run with `npm test`.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { GAME_REGISTRY } = require('../dist/src/games/gameRegistry.js');

function mkState(playerIds = ['p1', 'p2', 'p3']) {
  const players = {
    host: { id: 'host', name: 'Host', avatar: '📺', score: 0, isHost: true, isAFK: false, missedRoundsCount: 0 },
  };
  for (const id of playerIds) {
    players[id] = { id, name: id.toUpperCase(), avatar: '🙂', score: 0, isHost: false, isAFK: false, missedRoundsCount: 0 };
  }
  return {
    roomCode: 'TEST', hostId: 'host', players, status: 'PLAYING',
    gameVotes: {}, leaderboard: [], isPublic: false, continuousMode: false, gameData: {},
  };
}

const GARBAGE = {
  submission: 'funny', vote: 'p2', choice: 'A', answer: 0, answerIndex: 0,
  guess: 'apple', accuse: 'p2', pick: 'p2', lie: 'a lie', sentence: 'a sentence',
  slogan: 'buy it', stroke: { x: 1, y: 2 }, buzz: true, action: 'buzz',
  type: 'answer', wager: 100, clue: 'fruit', clueIndex: 0, categoryIndex: 0,
  done: true, text: 'hello', word: 'apple',
};

async function playToEnd(id, { inputs = true, maxSteps = 800 } = {}) {
  const state = mkState();
  const game = new GAME_REGISTRY[id]();
  const bc = () => {};
  const roast = () => {};
  await game.onStart(state, bc, roast);
  let steps = 0;
  while (state.gameData.phase !== 'RESULTS' && steps < maxSteps) {
    steps++;
    if (inputs) {
      for (const pid of ['p1', 'p2', 'p3']) {
        await game.onInput(state, pid, { ...GARBAGE, vote: pid === 'p1' ? 'p2' : 'p1' }, bc, roast);
      }
    }
    await game.update(5, state, bc, roast);
  }
  return { state, steps };
}

for (const id of Object.keys(GAME_REGISTRY)) {
  test(`${id} reaches RESULTS with garbage inputs + timer expiry`, async () => {
    const { state, steps } = await playToEnd(id);
    assert.equal(
      state.gameData.phase, 'RESULTS',
      `${id} stuck in phase=${state.gameData.phase} subPhase=${state.gameData.subPhase} after ${steps} steps`,
    );
  });
}

test('TRIVIA without host-pushed questions uses fallback bank, answers score', async () => {
  const state = mkState(['p1']);
  const game = new GAME_REGISTRY.TRIVIA();
  const bc = () => {};
  const roast = () => {};
  await game.onStart(state, bc, roast);
  assert.ok(state.gameData.questions.length > 0, 'fallback questions loaded');
  assert.ok(state.gameData.questions.every((q) => q.question && q.answer));
  // Advance past INTRO, then answer Q1 correctly.
  for (let i = 0; i < 10 && state.gameData.subPhase !== 'QUESTION'; i++) {
    await game.update(5, state, bc, roast);
  }
  assert.equal(state.gameData.subPhase, 'QUESTION');
  const q = state.gameData.questions[state.gameData.currentIndex];
  await game.onInput(state, 'p1', { answer: q.answer }, bc, roast);
  assert.ok(state.players.p1.score >= 100, `correct answer scored, got ${state.players.p1.score}`);
});

test('FAMILY_FEUD faceoff accepts capitalized board answers', async () => {
  const state = mkState(['p1', 'p2', 'p3', 'p4']);
  const game = new GAME_REGISTRY.FAMILY_FEUD();
  const bc = () => {};
  const roast = () => {};
  await game.onStart(state, bc, roast);
  for (let i = 0; i < 10 && state.gameData.phase !== 'PLAYING'; i++) {
    await game.update(5, state, bc, roast);
  }
  const gd = state.gameData;
  assert.equal(gd.subPhase, 'FACEOFF_BUZZ');
  await game.onInput(state, gd.faceoffRedPlayer, { buzz: true }, bc, roast);
  assert.equal(gd.subPhase, 'FACEOFF_ANSWER');
  const prompt = gd.prompts[gd.currentRound];
  // Exact board text, capitalized as a phone keyboard would send it.
  await game.onInput(state, gd.faceoffRedPlayer, { answer: prompt.answers[0].text }, bc, roast);
  assert.equal(gd.subPhase, 'PLAY_OR_PASS', 'capitalized correct faceoff answer accepted');
});
