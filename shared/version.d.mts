export type VersionSkewLevel = "ok" | "warn" | "mismatch" | "unknown";
export type ParsedVersion = { major: number; minor: number; patch: number };
export type VersionSkew = { level: VersionSkewLevel; web: string; daemon: string; message: string };
export declare function parseVersion(raw: unknown): ParsedVersion | null;
export declare function versionSkew(webVersion: unknown, daemonVersion: unknown): VersionSkew;
