import { GameState } from '../types';
import { SubmitVoteGame } from './logic/SubmitVoteGame';
import { SCENARIOS, sample, pick } from '../data/contentBanks';

export class CaptionClashGame extends SubmitVoteGame {
    id = 'CAPTION_CLASH' as const;
    name = 'Caption Clash';
    description = 'Caption an absurd scenario and vote for the funniest take in the room.';

    private deck = sample(SCENARIOS, this.totalRounds + 2);

    protected nextRound(gameState: GameState): { prompt: string; reveal?: string } {
        const scenario = this.deck[gameState.gameData?.currentRound ?? 0] || pick(SCENARIOS);
        return { prompt: scenario };
    }
}
