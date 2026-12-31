export const readableEventSchemaVersions = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
  28, 29, 30, 31, 32, 33, 34, 35,
] as const;
/** An event schema version that every reader of this release accepts. */
export type EventSchemaVersion = (typeof readableEventSchemaVersions)[number];
/** A version a repository can activate as its writer; version 1 needs no activation. */
export type ActivatableEventSchemaVersion = Exclude<EventSchemaVersion, 1>;
/** The version a writer uses until its repository activates a later one. */
export const writableEventSchemaVersion = 1 as const;
/** The version a writer uses: the one its repository selected, or the default where none is named. */
export function writerEventSchemaVersion<Version extends number>(
  selected: Version | undefined,
): Version | typeof writableEventSchemaVersion {
  return selected ?? writableEventSchemaVersion;
}
/** The writer version that records an agent's liveness, role profile, and organization changes. */
export const agentActivityEventSchemaVersion = 2 as const;
/** The writer version that records how long each stage of a turn took (`execution.stages.observed`). */
export const stageObservationEventSchemaVersion = 2 as const;
/** The writer version that records supervision mandates and a reserved managed execution. */
export const supervisionEventSchemaVersion = 3 as const;
/** The writer version that records what a turn or a managed run changed in the repository. */
export const repositoryChangeEventSchemaVersion = 3 as const;
/** The writer version that records knowledge convergence, which does not run below it. */
export const knowledgeConvergenceEventSchemaVersion = 4 as const;
/** The writer version that records a repository replica that diverged or was reconciled. */
export const repositoryReplicaEventSchemaVersion = 4 as const;
/** The writer version that records knowledge maintenance, such as a freshness assessment. */
export const knowledgeMaintenanceEventSchemaVersion = 5 as const;
/** The writer version that report storage, and the context quality reports in it, need. */
export const reportStorageEventSchemaVersion = 6 as const;
/** The writer version that records the plan ledger (ADR-0563). */
export const planLedgerEventSchemaVersion = 9 as const;
/** The writer version that carries the ADE's hosted session events (ADR-0613). */
export const hostedSessionEventSchemaVersion = 10 as const;
/** The writer version whose `resource.usage.recorded` may carry a hosted session (ADR-0632). */
export const hostedSessionUsageEventSchemaVersion = 11 as const;
/** The writer version that can record a turn no Stop hook settled (`ending` on `terminal.turn.observed`). */
export const turnEndingEventSchemaVersion = 12 as const;
/** The writer version whose `execution.stages.observed` may say how a hook's answer was delivered. */
export const hookDeliveryEventSchemaVersion = 13 as const;
/** The writer version that records a prompt answered from the cached base (ADR-0645). */
export const baseDeliveryEventSchemaVersion = 14 as const;
/** The writer version that records agents mentioning each other in a conversation (ADR-0641). */
export const roomEventSchemaVersion = 15 as const;
/** The writer version whose `terminal.context.prepared` may count the turn's owner rules. */
export const appliedInstructionsEventSchemaVersion = 15 as const;
/** The writer version that records a conversation's claims, and an agent's conversation notes. */
export const coordinationEventSchemaVersion = 16 as const;
/**
 * The writer version that records a turn answered from the cached base, and a settled turn whose
 * repository change was not observed or that expired (ADR-0669).
 */
export const unobservedTurnEventSchemaVersion = 17 as const;
/** The writer version that records a conversation's lease narrowing at its turn's end. */
export const leaseNarrowingEventSchemaVersion = 18 as const;
/** The writer version that records the Lervo knowledge store and its delivery (ADR-0687). */
export const knowledgeStoreEventSchemaVersion = 19 as const;
/**
 * The writer version the knowledge store writes. Schema 19 stays frozen as shipped in 0.76.0;
 * knowledge store changes after it, such as the delivery's adapter and decision, are schema 20, so
 * no 0.76.0 reader is ever asked to admit them (ADR-0687).
 */
export const knowledgeStoreWriteEventSchemaVersion = 20 as const;
/**
 * The writer version agent memory needs (ADR-0693): the `agent_memory` item kind, the memory fields
 * of delivery, observation, and acknowledgement, and a read of item kind open to a pattern, so a
 * later kind needs neither a new schema nor a new writer activation. Repository upgrades converge
 * on it, and nothing writes memory before a repository selects it.
 */
export const agentMemoryEventSchemaVersion = 21 as const;
/**
 * ADR-0696: the `Stop` gate, event resume, and redirected mentions. Their five event types ride on
 * 21 because they ship in the same release as its readers; below 21 the gate does not run.
 */
export const agentCommitmentEventSchemaVersion = 21 as const;
/** The writer version that records work, and calls agents by it (ADR-0700). */
export const workRecordEventSchemaVersion = 22 as const;
/**
 * The writer version that records which owner rules a turn's writes were checked against
 * (pli_c15a8772, `knowledge.turn.rules_checked`).
 */
export const turnRulesCheckedEventSchemaVersion = 23 as const;
/**
 * The writer version whose `knowledge.delivery.recorded` may carry its memory measures: the
 * characters of memory it gave and the time its hook spent selecting memory (ADR-0726).
 */
export const memoryDeliveryMeasureEventSchemaVersion = 24 as const;
/**
 * The writer version whose `execution.stages.observed` may use stage catalog 3, which times each
 * operation of a terminal `Stop` under its own stage (pli_3c352860).
 */
export const stopStageCatalogEventSchemaVersion = 25 as const;
/**
 * The writer version whose `provider.cli.rejected` may give `identity_check_unfinished`: the
 * identity check after an admission probe did not finish, so nothing was observed to change.
 */
export const identityCheckUnfinishedEventSchemaVersion = 26 as const;
/**
 * The writer version whose `terminal.context.prepared` may name the convergence stop line the
 * turn's context carried, so a stop counts as shown from the event stream (ADR-0852).
 */
export const convergenceStopShownEventSchemaVersion = 27 as const;
/**
 * The writer version that records every `lervo knowledge query` run as `knowledge.query.answered`,
 * and whose `terminal.turn.observed` says which selected sources the turn read through the
 * provider's own read tool, or that its reads were unknown (ADR-0852).
 */
export const knowledgeUseObservedEventSchemaVersion = 28 as const;
/**
 * The writer version whose `failed_open` action checks name their cause, carry the check's token,
 * and record a check that finished after its deadline with its late outcome (ADR-0855).
 */
export const actionCheckCauseEventSchemaVersion = 29 as const;
/**
 * The writer version whose `plan.work.changed` record may name its `origin`, the owner's message its
 * work comes from (ADR-0882). Work records stay schema 22 events: below 30 a record is written
 * without its origin, so a release that reads 29 or less never moves a record it cannot write.
 */
export const workOriginEventSchemaVersion = 30 as const;
/**
 * The writer version whose `knowledge.delivery.recorded` lists every rule the answer carried with
 * its form, the rules for every reply included, the kinds of calls it answered, and when the
 * session's context was last emptied (ADR-0853).
 */
export const ruleDeliveryFormEventSchemaVersion = 31 as const;
/** The writer version whose `terminal.turn.observed` links the turn to its knowledge deliveries. */
export const turnKnowledgeLinkEventSchemaVersion = 32 as const;
/**
 * The writer version whose `execution.stages.observed` names the error under a hook's failure
 * (ADR-1012); below 33 the record keeps its `failureReason` alone.
 */
export const hookFailureCauseEventSchemaVersion = 33 as const;
/**
 * The writer version whose `knowledge.delivery.recorded` names which context of its session the
 * answer went to, the session's own or a subagent's (ADR-1021); below 34 that is not recorded.
 */
export const deliveryContextEventSchemaVersion = 34 as const;
/**
 * The writer version whose `knowledge.proposal.recorded` says how a proposal ended that no commit
 * applied and no session declined (ADR-1181); below 35 such an end is not recorded.
 */
export const documentProposalEndEventSchemaVersion = 35 as const;
