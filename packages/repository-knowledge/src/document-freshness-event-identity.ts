import { canonicalJson, sha256 } from "./integrity.js";

/**
 * The event ID of a `document.freshness.assessment.recorded` event. Its receipt binds
 * `assessedAt`, so the receipt alone names one event; the assessment store reads it back by this ID.
 */
export function documentFreshnessAssessmentEventId(receiptHash: string): string {
  return `evt_${sha256(canonicalJson(["document.freshness.assessment.recorded", receiptHash])).slice(7, 39)}`;
}

/**
 * ADR-0706: the event ID of a `document.freshness.evidence.recovered` event. Its receipt carries no
 * time, and a recovery whose record left the cycle state can recur with the same receipt, so the
 * time is part of the ID. An exact retry with the same receipt and time stays idempotent.
 */
export function documentFreshnessRecoveryEventId(receiptHash: string, occurredAt: string): string {
  return `evt_${sha256(
    canonicalJson(["document.freshness.evidence.recovered", receiptHash, occurredAt]),
  ).slice(7, 39)}`;
}
