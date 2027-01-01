/** What is known about somebody on screen when deciding what to write over their head. */
export interface Tagged { bot: boolean; /** Their body can be seen, not just guessed through a wall. */ inSight: boolean; talking: boolean; watching: boolean; /** On my side. */ mate?: boolean }
export type Tag = "name" | "bot" | "both" | null;

/** Teammates carry their name wherever they are, also behind walls. Bots wear their mark whenever they can be seen, never through a wall: it must not give anybody away. */
export function tagFor(p: Tagged, botTags: boolean): Tag {
  if (p.mate) return "name";
  const bot = p.bot && p.inSight && botTags, name = p.talking || p.watching;
  return bot ? (name ? "both" : "bot") : name ? "name" : null;
}
