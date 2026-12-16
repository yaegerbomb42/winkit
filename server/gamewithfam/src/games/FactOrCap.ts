import { GameState } from '../types';
import { SubmitVoteGame } from './logic/SubmitVoteGame';
import { FACTS, sample, pick } from '../data/contentBanks';

export class FactOrCapGame extends SubmitVoteGame {
    id = 'FACT_OR_CAP' as const;
    name = 'Fact or Cap';
    description = 'Finish a bizarre fact convincingly, vote the most believable, then see the real one.';

    private deck = sample(FACTS, this.totalRounds + 2);

    protected nextRound(gameState: GameState): { prompt: string; reveal?: string } {
        const entry = this.deck[gameState.gameData?.currentRound ?? 0] || pick(FACTS);
        return {
            prompt: entry.setup,
            reveal: `The real answer: ${entry.real}`,
        };
    }
}
