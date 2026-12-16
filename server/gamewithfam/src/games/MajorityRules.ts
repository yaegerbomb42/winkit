import { GameState } from '../types';
import { BaseGame } from './logic/BaseGame';
import { AB_PROMPTS, sample, pick } from '../data/contentBanks';

export class MajorityRulesGame extends BaseGame {
    id = 'MAJORITY_RULES' as const;
    name = 'Majority Rules';
    description = 'Pick A or B — score points only if you side with the crowd.';

    protected introTime = 6;
    protected chooseTime = 14;
    protected revealTime = 7;
    protected totalRounds = 5;

    private deck = sample(AB_PROMPTS, this.totalRounds + 2);

    protected initGameData(gameState: GameState): void {
        gameState.gameData = {
            ...gameState.gameData,
            prompt: null,
            choices: {}, // pid -> 'A' | 'B'
            results: null,
            subPhase: 'NONE',
            currentRound: 0,
            totalRounds: this.totalRounds,
            roundResults: {},
        };
        this.loadRound(gameState);
    }

    private loadRound(gameState: GameState): void {
        const gd = gameState.gameData;
        gd.prompt = this.deck[gd.currentRound] || pick(AB_PROMPTS);
        gd.choices = {};
        gd.results = null;
    }

    private resolve(gameState: GameState): void {
        const gd = gameState.gameData;
        let a = 0, b = 0;
        Object.values(gd.choices).forEach((c: any) => { if (c === 'A') a++; else if (c === 'B') b++; });
        const winning = a === b ? 'TIE' : (a > b ? 'A' : 'B');
        Object.entries(gd.choices).forEach(([pid, c]: [string, any]) => {
            if (winning === 'TIE') this.awardPoints(gameState, pid, 50);
            else if (c === winning) this.awardPoints(gameState, pid, 100);
        });
        gd.results = {
            a, b, winning,
            aVoters: Object.entries(gd.choices).filter(([, c]) => c === 'A').map(([p]) => gameState.players[p]?.name || 'Player'),
            bVoters: Object.entries(gd.choices).filter(([, c]) => c === 'B').map(([p]) => gameState.players[p]?.name || 'Player'),
        };
    }

    protected async onTimerEnd(gameState: GameState, broadcast: () => void, roast: (c?: string, t?: string) => void): Promise<void> {
        const gd = gameState.gameData;
        if (this.phase === 'INTRO') {
            gd.subPhase = 'CHOOSE';
            this.transitionTo(gameState, 'PLAYING', this.chooseTime);
        } else if (this.phase === 'PLAYING' && gd.subPhase === 'CHOOSE') {
            this.resolve(gameState);
            this.transitionTo(gameState, 'REVEAL', this.revealTime);
        } else if (this.phase === 'REVEAL') {
            if (gd.currentRound < gd.totalRounds - 1) {
                gd.currentRound++;
                this.loadRound(gameState);
                gd.subPhase = 'CHOOSE';
                this.transitionTo(gameState, 'PLAYING', this.chooseTime);
            } else {
                this.onEnd(gameState, broadcast, roast);
            }
        }
        broadcast();
    }

    protected handlePlayerInput(gameState: GameState, playerId: string, data: any): void {
        const gd = gameState.gameData;
        if (this.phase === 'PLAYING' && gd.subPhase === 'CHOOSE') {
            if ((data.choice === 'A' || data.choice === 'B') && !gd.choices[playerId]) {
                gd.choices[playerId] = data.choice;
                if (Object.keys(gd.choices).length >= this.getActivePlayerCount(gameState)) {
                    this.timer = Math.min(this.timer, 3);
                }
            }
        }
    }
}
