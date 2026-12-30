export type Site = "winkit" | "crazygames";
/** Where this build is played: our own site, or a games portal it was made for. */
export const SITE: Site = import.meta.env.VITE_PORTAL === "crazygames" ? "crazygames" : "winkit";
