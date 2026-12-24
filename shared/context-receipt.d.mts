export type ReceiptStage = "compiled" | "assembled" | "dispatched";
export type BlockDisposition = "included" | "trimmed" | "omitted";
export interface ReceiptBlockInput {
  id?: string; bucket?: string; source?: string; label?: string;
  text?: string; digest?: string; bytes?: number;
  estimatedTokens?: number; tokens?: number;
  disposition?: BlockDisposition; reason?: string;
}
export interface ReceiptBlock {
  id: string; bucket: string; source: string; digest: string;
  bytes: number; estimatedTokens: number; disposition: BlockDisposition; reason?: string;
}
export interface ContextReceipt {
  version: 1;
  runId: string | null;
  requestId: string | null;
  stage: ReceiptStage;
  blocks: ReceiptBlock[];
  runtimeBlocks: ReceiptBlock[];
  digest: string;
  runtimeDigest: string;
  textDigest: string | null;
  wireDigest?: string;
  estimatedTokens: number;
  runtimeEstimatedTokens: number;
}
export type ReceiptBadge = "Draft" | "Assembled" | "Sent verified" | "Changed" | "Unknown";
export declare const RECEIPT_STAGES: ReceiptStage[];
export declare const BLOCK_SEPARATOR: string;
export declare function sha256Hex(text: string): string;
export declare function receiptDigest(blocks: ReceiptBlock[]): string;
export declare function buildContextReceipt(input: {
  runId?: string | null; requestId?: string | null; stage: ReceiptStage;
  blocks?: ReceiptBlockInput[]; runtimeBlocks?: ReceiptBlockInput[];
  text?: string | null; textDigest?: string | null;
}): ContextReceipt;
export declare function sanitizeContextReceipt(raw: unknown, stage?: ReceiptStage): ContextReceipt | null;
export declare function receiptBadge(input?: {
  compiled?: ContextReceipt | null; assembled?: ContextReceipt | null;
  dispatched?: ContextReceipt | null; sent?: boolean;
}): ReceiptBadge;
export declare function diffContextReceipts(prev: ContextReceipt | null, next: ContextReceipt | null): {
  added: Array<{ id: string; bucket: string; source: string; estimatedTokens: number }>;
  removed: Array<{ id: string; bucket: string; source: string; estimatedTokens: number }>;
  changed: Array<{ id: string; bucket: string; source: string; from: string; to: string; tokenDelta: number }>;
  digestChanged: boolean; tokenDelta: number; summary: string;
};

export declare function matchesContextBytes(receipt: ContextReceipt | null, text: string): boolean;
