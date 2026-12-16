import { GameState } from '../types';
import { BaseGame } from './logic/BaseGame';
import { DOODLE_WORDS, sample, shuffle } from '../data/contentBanks';

const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const GUESS_POINTS = [150, 110, 90, 70, 60, 50];

export class DoodleDashGame extends BaseGame {
    id = 'DOODLE_DASH' as const;
    name = 'Doodle Dash';
    description = 'One player draws a secret word while everyone else races to guess it on their phone.';

    protected introTime = 6;
    protected drawTime = 70;
    protected roundResultTime = 7;

    private words = sample(DOODLE_WORDS, 8);

    protected initGameData(gameState: GameState): void {
        const order = shuffle(this.getNonHostPlayerIds(gameState));
        const totalRounds = Math.max(1, Math.min(order.length, 3));
        gameState.gameData = {
            ...gameState.gameData,
            drawerOrder: order.slice(0, totalRounds),
            currentRound: 0,
            totalRounds,
            drawerId: null,
            drawerName: '',
            word: '',
            maskedWord: '',
            strokes: [],
            guesses: {},       // pid -> { correct: bool, count }
            correctOrder: [],  // pids in order of correct guess
            chat: [],          // recent wrong guesses for flavor
            subPhase: 'NONE',
            roundResults: {},
        };
        this.loadRound(gameState);
    }

    private loadRound(gameState: GameState): void {
        const gd = gameState.gameData;
        const drawerId = gd.drawerOrder[gd.currentRound];
        const word = this.words[gd.currentRound] || sample(DOODLE_WORDS, 1)[0];
        gd.drawerId = drawerId;
        gd.drawerName = gameState.players[drawerId]?.name || 'Player';
        gd.word = word;
        gd.maskedWord = word.replace(/[a-z]/gi, '_');
        gd.strokes = [];
        gd.guesses = {};
        gd.correctOrder = [];
        gd.chat = [];
    }

    private guessersNeeded(gameState: GameState): number {
        const gd = gameState.gameData;
        return this.getNonHostPlayerIds(gameState).filter(id => id !== gd.drawerId).length;
    }

    private finishRound(gameState: GameState): void {
        const gd = gameState.gameData;
        gd.subPhase = 'ROUND_RESULT';
        gd.roundSummary = {
            word: gd.word,
            drawerName: gd.drawerName,
            correct: gd.correctOrder.map((pid: string) => gameState.players[pid]?.name || 'Player'),
        };
        this.transitionTo(gameState, 'PLAYING', this.roundResultTime);
    }

    protected async onTimerEnd(gameState: GameState, broadcast: () => void, roast: (c?: string, t?: string) => void): Promise<void> {
        const gd = gameState.gameData;
        if (this.phase === 'INTRO') {
            gd.subPhase = 'DRAW';
            this.transitionTo(gameState, 'PLAYING', this.drawTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'DRAW') {
            this.finishRound(gameState);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'ROUND_RESULT') {
            if (gd.currentRound < gd.totalRounds - 1) {
                gd.currentRound++;
                this.loadRound(gameState);
                gd.subPhase = 'DRAW';
                this.transitionTo(gameState, 'PLAYING', this.drawTime);
            } else {
                this.onEnd(gameState, broadcast, roast);
            }
        }
        broadcast();
    }

    protected handlePlayerInput(gameState: GameState, playerId: string, data: any): void {
        const gd = gameState.gameData;
        if (!(this.phase === 'PLAYING' && gd.subPhase === 'DRAW')) return;

        // Drawer drawing actions
        if (playerId === gd.drawerId) {
            if (data.type === 'stroke' && data.stroke) {
                gd.strokes.push(data.stroke);
                if (gd.strokes.length > 5000) gd.strokes.shift();
            } else if (data.type === 'clear') {
                gd.strokes = [];
            }
            return;
        }

        // Guessers
        if (typeof data.guess === 'string' && data.guess.trim()) {
            const already = gd.guesses[playerId]?.correct;
            if (already) return;
            const correct = norm(data.guess) === norm(gd.word);
            if (correct) {
                const place = gd.correctOrder.length;
                gd.correctOrder.push(playerId);
                gd.guesses[playerId] = { correct: true };
                this.awardPoints(gameState, playerId, GUESS_POINTS[Math.min(place, GUESS_POINTS.length - 1)]);
                if (gd.drawerId) this.awardPoints(gameState, gd.drawerId, 50);
                if (gd.correctOrder.length >= this.guessersNeeded(gameState)) {
                    this.timer = Math.min(this.timer, 3);
                }
            } else {
                gd.guesses[playerId] = { correct: false };
                gd.chat.push({ name: gameState.players[playerId]?.name || 'Player', text: data.guess.trim().slice(0, 40) });
                if (gd.chat.length > 8) gd.chat.shift();
            }
        }
    }
}
