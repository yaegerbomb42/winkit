/** What is known about somebody on screen when deciding whether to write a name over their head. */
export interface Tagged { talking: boolean; watching: boolean; /** On my side. */ mate?: boolean }

/** Teammates carry their name wherever they are, also behind walls; others only while they talk or while I watch the match from outside. Bots get no mark at all in the match, or it would show where they stand: the kill feed and the leaderboard say who is one. */
export const named = (p: Tagged): boolean => !!p.mate || p.talking || p.watching;
