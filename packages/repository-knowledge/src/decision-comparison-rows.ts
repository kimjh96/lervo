// ADR-0930: what one row of the decision comparison database holds, and how it is read.
import type { DecisionFinding } from "./decision-comparison-contract.js";
import { integer, optionalText, text, type Row } from "./relation-web-store-rows.js";

/** One new or changed decision record a checkout asked about; the blob is in the shared objects. */
export interface DecisionComparisonRequest {
  checkout: string;
  path: string;
  blob: string;
  requestedAt: string;
}

/**
 * How far one decision is: no `pickedAt` until its older records were chosen. A failure keeps the
 * decision not compared, with its reason, and is asked again at `retryAt`.
 */
export interface DecisionComparison {
  /** `decisionTextHash` of the new record. */
  record: string;
  path: string;
  pickedAt: string | null;
  /** Older records the pick could not be shown because the list was full. */
  leftOut: number;
  calls: number;
  tokens: number;
  /** Calls whose usage the provider did not report; their tokens are not in `tokens`. */
  unmeasuredCalls: number;
  failures: number;
  reason: string | null;
  retryAt: string | null;
  updatedAt: string;
  /** When a turn end said that the whole record could not be compared. */
  toldAt: string | null;
  /**
   * The default branch's commit an unmerged record's older records were picked from; null when it
   * was picked as a merged one, which has nothing left to compare it with.
   */
  pickedBase: string | null;
}

/** One document of the default branch; `decisionHash` is null when it is no decision record. */
export interface MergedDocumentText {
  path: string;
  blob: string;
  contentHash: string;
  decisionHash: string | null;
}

/** `picked` waits for its first judgment, `differs_once` for the confirmation. */
export type DecisionPairState = "picked" | "differs_once" | DecisionFinding["verdict"];

export interface DecisionPair {
  record: string;
  older: string;
  olderHash: string;
  state: DecisionPairState;
  olderQuote: string;
  newQuote: string;
  why: string;
  toldAt: string | null;
}

/** An agent's answer that both statements can be followed as written, with its reason. */
export interface KeptDecisionPair {
  older: string;
  olderQuote: string;
  newQuote: string;
  recordPath: string;
  reason: string;
  keptAt: string;
}

export const comparisonOf = (row: Row): DecisionComparison => ({
  record: text(row, "record"),
  path: text(row, "path"),
  pickedAt: optionalText(row, "picked_at"),
  leftOut: integer(row, "left_out"),
  calls: integer(row, "calls"),
  tokens: integer(row, "tokens"),
  unmeasuredCalls: integer(row, "unmeasured_calls"),
  failures: integer(row, "failures"),
  reason: optionalText(row, "reason"),
  retryAt: optionalText(row, "retry_at"),
  updatedAt: text(row, "updated_at"),
  toldAt: optionalText(row, "told_at"),
  pickedBase: optionalText(row, "picked_base"),
});

export const pairOf = (row: Row): DecisionPair => ({
  record: text(row, "record"),
  older: text(row, "older"),
  olderHash: text(row, "older_hash"),
  state: text(row, "state") as DecisionPairState,
  olderQuote: text(row, "older_quote"),
  newQuote: text(row, "new_quote"),
  why: text(row, "why"),
  toldAt: optionalText(row, "told_at"),
});

export const requestOf = (row: Row): DecisionComparisonRequest => ({
  checkout: text(row, "checkout"),
  path: text(row, "path"),
  blob: text(row, "blob"),
  requestedAt: text(row, "requested_at"),
});

export const keptOf = (row: Row): KeptDecisionPair => ({
  older: text(row, "older"),
  olderQuote: text(row, "older_quote"),
  newQuote: text(row, "new_quote"),
  recordPath: text(row, "record_path"),
  reason: text(row, "reason"),
  keptAt: text(row, "kept_at"),
});
