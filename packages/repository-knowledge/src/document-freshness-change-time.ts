// ADR-0716 change-time freshness: the public surface the CLI and the runtime use for document
// kinds, the commit check, confirmations, and notices. Re-exports only; each module owns its logic.
export * from "./document-freshness-kind.js";
export * from "./document-freshness-commit-check.js";
export type { DocumentFreshnessMergeSides } from "./document-freshness-commit-gate.js";
export * from "./document-freshness-background-questions.js";
export * from "./document-freshness-confirmation.js";
export * from "./document-freshness-notice.js";
export * from "./document-freshness-turn-end.js";
export {
  documentFreshnessTurnDelta,
  markDocumentUnlinkedTold,
  settleDocumentFreshnessTurnEndUnresolved,
  type DocumentFreshnessTurnDelta,
  type DocumentUnlinkedLine,
} from "./document-freshness-unresolved.js";
export { recordUnlinkedAtSecondStop } from "./document-unlinked-second-stop.js";
export * from "./document-freshness-summary-status.js";
export {
  documentsUnjudgedForTheirNames,
  type DocumentsUnjudgedForTheirNames,
} from "./document-freshness-unjudged-names.js";
export {
  documentFreshnessReasonAsks,
  documentFreshnessSuspicionActionable,
} from "./document-freshness-suspicion.js";
export { updateDocumentFreshnessSuspicionSets } from "./document-freshness-suspicion-store.js";
export { recordDocumentFreshnessUncheckedChange } from "./document-freshness-unchecked-store.js";
