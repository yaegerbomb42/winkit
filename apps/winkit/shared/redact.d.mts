export declare const REDACTED: string;
export declare const SECRET_PATTERNS: RegExp[];
export declare function redactString(value: unknown): string;
export declare function isSecretKey(key: string): boolean;
export declare function redactValue<T>(value: T, depth?: number): T;
