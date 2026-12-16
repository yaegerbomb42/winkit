import { GameState } from '../types';
import { SubmitVoteGame } from './logic/SubmitVoteGame';
import { ACRONYMS, sample, pick } from '../data/contentBanks';

export class AcronymMayhemGame extends SubmitVoteGame {
    id = 'ACRONYM_MAYHEM' as const;
    name = 'Acronym Mayhem';
    description = 'Invent what a mystery acronym means, vote the funniest, then see the real meaning.';

    private deck = sample(ACRONYMS, this.totalRounds + 2);

    protected nextRound(gameState: GameState): { prompt: string; reveal?: string } {
        const entry = this.deck[gameState.gameData?.currentRound ?? 0] || pick(ACRONYMS);
        return {
            prompt: entry.acronym,
            reveal: `It really stands for: ${entry.real}`,
        };
    }
}
