export declare const FORMLESS_ROLES: ReadonlyArray<{ id: string; label: string; routeTier: string; independent?: boolean }>;
export declare function morphTransition(from: string, to: string, task?: string): { from: string; to: string; checkpoint: boolean; reversible: boolean; approvalRequired: boolean };
export declare function formLanes(state?: { completed?: string[]; engineerDone?: boolean }): Array<{ id: string; label: string; routeTier: string; checkpoint: boolean; independent: boolean; state: string }>;
