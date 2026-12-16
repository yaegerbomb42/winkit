import { GameType, IGameLogic } from '../types';
import { AcronymMayhemGame } from './AcronymMayhem';
import { FactOrCapGame } from './FactOrCap';
import { PitchPanicGame } from './PitchPanic';
import { LieWeaverGame } from './LieWeaver';
import { CaptionClashGame } from './CaptionClash';
import { QuipOffGame } from './QuipOff';
import { FibFinderGame } from './FibFinder';
import { DoodleDashGame } from './DoodleDash';
import { MajorityRulesGame } from './MajorityRules';
import { FamAwardsGame } from './FamAwards';
import { WordWizardGame } from './WordWizard';
import { TriviaGame } from './Trivia';
import { JeopardyGame } from './Jeopardy';
import { MatchGameGame } from './MatchGame';
import { PasswordGame } from './Password';
import { PyramidGame } from './Pyramid';
import { FamilyFeudGame } from './FamilyFeud';

export type GameConstructor = new () => IGameLogic;

export const GAME_REGISTRY: Record<GameType, GameConstructor> = {
    ACRONYM_MAYHEM: AcronymMayhemGame,
    FACT_OR_CAP: FactOrCapGame,
    PITCH_PANIC: PitchPanicGame,
    LIE_WEAVER: LieWeaverGame,
    CAPTION_CLASH: CaptionClashGame,
    QUIP_OFF: QuipOffGame,
    FIB_FINDER: FibFinderGame,
    DOODLE_DASH: DoodleDashGame,
    MAJORITY_RULES: MajorityRulesGame,
    FAM_AWARDS: FamAwardsGame,
    WORD_WIZARD: WordWizardGame,
    TRIVIA: TriviaGame,
    JEOPARDY: JeopardyGame,
    MATCH_GAME: MatchGameGame,
    PASSWORD: PasswordGame,
    PYRAMID: PyramidGame,
    FAMILY_FEUD: FamilyFeudGame,
};
