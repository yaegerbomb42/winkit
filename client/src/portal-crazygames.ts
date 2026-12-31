import { NO_PORTAL, type Portal } from "./portal";
import type { Keeper } from "./season";

/* CrazyGames: https://docs.crazygames.com/sdk/intro/. Only the parts we use, so nothing here asks for ads or payments. */
const KIT = "https://sdk.crazygames.com/crazygames-sdk-v3.js", PATIENCE = 6000, OUTDATED = "A new version of Winkit is on its way to this site. Please come back a little later.";
interface PortalSettings { disableChat: boolean; muteAudio: boolean }
export interface CrazySdk {
  init(): Promise<void>;
  game: {
    readonly settings: PortalSettings; readonly isInstantMultiplayer: boolean; readonly inviteParams: Record<string, string> | null;
    gameplayStart(): void; gameplayStop(): void; loadingStart(): void; loadingStop(): void; happytime(): void;
    updateRoom(r: { roomId: string; isJoinable: boolean; inviteParams: Record<string, string> }): void; leftRoom(): void; inviteLink(p: Record<string, string>): string;
    addSettingsChangeListener(f: (s: PortalSettings) => void): void; addJoinRoomListener(f: (p: Record<string, string>) => void): void;
  };
  user: { getUser(): Promise<{ username: string } | null> };
  data: Keeper;
}
function fetchKit(): Promise<CrazySdk> {
  return new Promise((done, fail) => {
    const s = document.createElement("script"); s.src = KIT; s.onerror = () => fail(new Error("The portal's script did not load"));
    s.onload = () => { const kit = (window as unknown as { CrazyGames?: { SDK: CrazySdk } }).CrazyGames?.SDK; if (kit) done(kit); else fail(new Error("The portal's script is empty")); }; document.head.append(s);
  });
}
const inTime = <T>(p: Promise<T>): Promise<T> => Promise.race([p, new Promise<never>((_, fail) => { setTimeout(() => fail(new Error("The portal did not answer")), PATIENCE); })]);
const codeOf = (p: Record<string, string> | null | undefined): string => (/^[A-Za-z0-9]{5,6}$/.test(p?.code ?? "") ? p!.code!.toUpperCase() : "");
/** Their kit may fail at any time; the game goes on. */
const quietly = <T>(what: () => T, otherwise: T): T => { try { return what(); } catch { return otherwise; } };

export async function crazyGames(load: () => Promise<CrazySdk> = fetchKit): Promise<Portal> {
  let kit: CrazySdk; try { kit = await inTime(load()); await inTime(kit.init()); } catch { return { ...NO_PORTAL, voice: false, outdated: OUTDATED }; }
  const g = kit.game, user = await inTime(kit.user.getUser()).catch(() => null); let on = false, at = "";
  quietly(() => g.loadingStart(), undefined);
  return {
    outdated: OUTDATED, name: user?.username ?? "", invited: quietly(() => codeOf(g.inviteParams), ""), instant: quietly(() => g.isInstantMultiplayer, false), voice: false, keeper: quietly(() => { kit.data.getItem("winkit.pass"); return kit.data; }, null),
    loaded: () => quietly(() => g.loadingStop(), undefined),
    playing: (now) => { if (now === on) return; on = now; quietly(() => (now ? g.gameplayStart() : g.gameplayStop()), undefined); },
    room: (code, open) => {
      const key = code ? `${code} ${open}` : ""; if (key === at) return; at = key;
      quietly(() => (code ? g.updateRoom({ roomId: code, isJoinable: open, inviteParams: { code } }) : g.leftRoom()), undefined);
    },
    won: () => quietly(() => g.happytime(), undefined),
    invite: (code) => quietly(() => g.inviteLink({ code }), null),
    onJoin: (join) => quietly(() => g.addJoinRoomListener((p) => { const c = codeOf(p); if (c) join(c); }), undefined),
    onMute: (mute) => quietly(() => { mute(g.settings.muteAudio); g.addSettingsChangeListener((s) => mute(s.muteAudio)); }, undefined),
  };
}
