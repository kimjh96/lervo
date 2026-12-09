// The stage IDs each `execution.stages.observed` catalog names. A catalog only ever adds stages, so
// a reader of catalog N reads every catalog below it; the event schema decides which catalog an
// envelope version may carry.

export const executionStageIdsV1 = [
  "ingress_integrity",
  "repository_discovery",
  "projection_admission",
  "corpus_preparation",
  "search",
  "selection",
  "exact_loading",
  "context_assembly",
  "event_commit",
  "provider_start",
  "context_injection",
  "provider_turn",
  "provider_stop",
  "repository_snapshot",
  "verification",
  "lifecycle_inspection",
  "total",
] as const;

export const executionStageIdsV2 = [...executionStageIdsV1, "query_projection"] as const;

/**
 * Catalog 3 (schema 25) times each operation of a terminal `Stop` under its own stage, where
 * catalog 2 summed five of them under `lifecycle_inspection` and left two unmeasured
 * (pli_3c352860). `lifecycle_inspection` keeps only the lifecycle inspection itself.
 */
export const terminalStopStageIds = [
  "session_checkpoint",
  "stop_reconciliation",
  "turn_expectation",
  "stop_decision",
  "turn_governance",
  "context_outcomes",
] as const;

export type TerminalStopStageId = (typeof terminalStopStageIds)[number];

/** The stages catalog 3 names: catalog 2's and a terminal `Stop`'s own operations. */
export const executionStageIdsV3 = [...executionStageIdsV2, ...terminalStopStageIds] as const;

/**
 * Catalog 4 (schema 27) times each operation of a `Stop`'s reconciliation as a child of
 * `stop_reconciliation` (pli_4d81b213), where catalog 3 timed them only together:
 *
 * - `reconciliation_lookup`: finding the conversation the session writes for;
 * - `reconciliation_refusals`: the refusals the turn already recorded, from the claim log;
 * - `reconciliation_listing`: the generation's records and what its checkout changed;
 * - `reconciliation_record`: recording the changes and reviewing other holders' changes;
 * - `reconciliation_lease`: the lease under the scheduler lock, and its conflicts' holders;
 * - `reconciliation_settlement`: settling the claim log and the turn's check wait;
 * - `reconciliation_branch_findings`: the turn's branch commands checked again.
 */
export const stopReconciliationStageIds = [
  "reconciliation_lookup",
  "reconciliation_refusals",
  "reconciliation_listing",
  "reconciliation_record",
  "reconciliation_lease",
  "reconciliation_settlement",
  "reconciliation_branch_findings",
] as const;

export type StopReconciliationStageId = (typeof stopReconciliationStageIds)[number];

export const executionStageIds = [...executionStageIdsV3, ...stopReconciliationStageIds] as const;
