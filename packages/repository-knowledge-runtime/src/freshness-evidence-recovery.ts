import type { FreshnessCycleState } from "./freshness-state-store.js";

/** ADR-0721: what is kept about a finding whose evidence was not whole. */
export type EvidenceRecovery = NonNullable<FreshnessCycleState["evidenceRecovery"]>[string];

/** One failed read is tried once more; after that nothing is left to read. */
const EVIDENCE_READ_ATTEMPTS = 2;

/** Whether a finding's evidence was read as often as it is tried and holds no further page. */
export function evidenceRecoveryExhausted(
  recovery: Pick<EvidenceRecovery, "attempts" | "nextCursor">,
): boolean {
  return recovery.attempts >= EVIDENCE_READ_ATTEMPTS && recovery.nextCursor === null;
}
