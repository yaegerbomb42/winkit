import { GameType } from '../types';

export interface GameCatalogEntry {
    id: GameType;
    name: string;
    icon: string;
    minPlayers: number;
}

/** All games the server can run — keep in sync with `GameType` / GAME_REGISTRY on the server. */
export const GAME_CATALOG: GameCatalogEntry[] = [
    { id: 'ACRONYM_MAYHEM', name: 'Acronym Mayhem', icon: '🔤', minPlayers: 2 },
    { id: 'FACT_OR_CAP', name: 'Fact or Cap', icon: '🤯', minPlayers: 2 },
    { id: 'PITCH_PANIC', name: 'Pitch Panic', icon: '📺', minPlayers: 2 },
    { id: 'LIE_WEAVER', name: 'Lie Weaver', icon: '📖', minPlayers: 3 },
    { id: 'CAPTION_CLASH', name: 'Caption Clash', icon: '🖼️', minPlayers: 2 },
    { id: 'QUIP_OFF', name: 'Quip Off', icon: '🎤', minPlayers: 2 },
    { id: 'FIB_FINDER', name: 'Fib Finder', icon: '🕵️', minPlayers: 2 },
    { id: 'DOODLE_DASH', name: 'Doodle Dash', icon: '🎨', minPlayers: 2 },
    { id: 'MAJORITY_RULES', name: 'Majority Rules', icon: '⚖️', minPlayers: 2 },
    { id: 'FAM_AWARDS', name: 'Fam Awards', icon: '🏆', minPlayers: 2 },
    { id: 'WORD_WIZARD', name: 'Word Wizard', icon: '🧙', minPlayers: 1 },
    { id: 'TRIVIA', name: 'Trivia Night', icon: '🧠', minPlayers: 1 },
    { id: 'JEOPARDY', name: 'Jeopardy', icon: '🔔', minPlayers: 2 },
    { id: 'MATCH_GAME', name: 'Match Game', icon: '💬', minPlayers: 2 },
    { id: 'PASSWORD', name: 'Password Game', icon: '🔑', minPlayers: 2 },
    { id: 'PYRAMID', name: 'Pyramid Game', icon: '📐', minPlayers: 2 },
    { id: 'FAMILY_FEUD', name: 'Family Feud', icon: '👪', minPlayers: 2 },
];
