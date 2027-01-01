export { noCapabilityJsonInvocationStrategy } from "./no-capability-json-strategy.js";
export {
  capturePlanItem,
  closePlanItem,
  PLAN_LEDGER_EVENT_SCHEMA_VERSION,
  PlanLedgerError,
  readPlanLedger,
  readPlanLedgerWithin,
  updatePlanItem,
  type PlanLedgerErrorCode,
} from "./plan-ledger-store.js";
export { closePlanItemsFromAssessment } from "./plan-ledger-closure.js";
export {
  keepWorkLedgerFold,
  readWorkLedger,
  readWorkLedgerWithin,
  WorkLedgerRead,
  type WorkLedgerKeep,
} from "./work-ledger-read.js";
export { WORK_LEDGER_EVENT_TYPES } from "./work-ledger-fold-events.js";
export { readWorkLedgerFoldNote } from "./work-ledger-fold-file.js";
export { readKnowledgeStoreFoldNote } from "./knowledge-store-fold-file.js";
export { readAgentMemoryRowsNote } from "./agent-memory-rows-database.js";
export { readKnowledgeStoreHead } from "./agent-memory-rows.js";
export type { KeptFoldNote } from "./kept-fold-file.js";
export {
  moveWork,
  readActiveWorkLedger,
  recordWorkCalled,
  WorkRecordsInactiveError,
} from "./work-record-store.js";
export { moveUnlinkedDocumentWork, UNLINKED_WORK_TITLE } from "./unlinked-document-work.js";
export {
  workClosedSince,
  workOpenAtTurnEnd,
  type TurnPromiseWorkItem,
  agentOpenWorkRecords,
  agentWorkRecords,
  lastWorkChange,
  workBroughtSince,
} from "./turn-promise-open-work.js";
export {
  claimedPromises,
  promiseStanding,
  promiseTurnsOnRecords,
  withPromiseAskedAgain,
  type PromiseAskedAgain,
  type PromiseStanding,
} from "./owner-rule-send-back-promise.js";
export {
  moveOldRecords,
  oldOwedAnswers,
  oldRecordsMovedBefore,
  readOldCommitments,
  WorkAdoptionError,
  type OldSource,
} from "./work-record-adoption.js";
export { earlierResultCommits, readWorkHistory } from "./work-record-history.js";
export { createAnchorProbes, type AnchorProbeOptions } from "./anchor-probes.js";
export {
  AGENT_MEMORY_EVENT_SCHEMA_VERSION,
  agentMemoryWritable,
  KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION,
  knowledgeStoreWritable,
  KnowledgeStoreError,
  LAUNCH_DELIVERY_EVENT_SCHEMA_VERSION,
  launchDeliveryWritable,
  readKnowledgeContent,
  readKnowledgeStore,
  recordKnowledgeDelivery,
  recordKnowledgeDeliveryObservation,
  type KnowledgeVersionEvent,
  type KnowledgeDeliveryObservation,
  type KnowledgeDeliveryRecord,
  type KnowledgeMemorySelectionTime,
  writeKnowledge,
  type KnowledgeStoreErrorCode,
} from "./knowledge-store.js";
export {
  MEMORY_DELIVERY_MEASURE_EVENT_SCHEMA_VERSION,
  memoryDeliveryMeasureWritable,
  RULE_DELIVERY_FORM_EVENT_SCHEMA_VERSION,
  ruleDeliveryFormWritable,
  TURN_RULES_CHECKED_EVENT_SCHEMA_VERSION,
  turnRulesCheckedWritable,
} from "./knowledge-store-writability.js";
export {
  recordKnowledgeTurnRulesChecked,
  type KnowledgeTurnRuleMissing,
  type KnowledgeTurnRulesChecked,
} from "./knowledge-turn-rules-checked.js";
export {
  knowledgeStoreEmptyHost,
  listKnowledgeRules,
  listKnowledgeSkills,
  readDeliverableKnowledgeRules,
  readKnowledgeRule,
  readKnowledgeRuleSetDigest,
  readKnowledgeSkill,
  type DeliverableKnowledgeRules,
  type KnowledgeRuleEntry,
  type KnowledgeRuleListing,
  type KnowledgeSkillEntry,
} from "./knowledge-store-reads.js";
export {
  generatedInstructionCapacity,
  INSTRUCTION_FOLDER_FULL_CODE,
  instructionHeldAtIntake,
  instructionHeldSentence,
  type GeneratedInstructionCapacity,
} from "./instruction-capacity-hold.js";
export {
  InstructionWithdrawalRefusedError,
  withdrawInstructionCandidate,
} from "./instruction-candidate-withdrawal.js";
export { recordKnowledgeRuleViolation } from "./knowledge-rule-violations.js";
export { acknowledgeKnowledge } from "./knowledge-acknowledgement.js";
export {
  recordKnowledgeActionCheck,
  type KnowledgeActionCheck,
  type KnowledgeActionCheckFailure,
  type KnowledgeActionCheckFailureCause,
} from "./knowledge-action-check.js";
export {
  KNOWLEDGE_STORE_MIGRATION_PENDING,
  KNOWLEDGE_WRITER_UPGRADE_PENDING,
  knowledgeOwnerWriteRoute,
  type KnowledgeOwnerWriteRoute,
  KnowledgeWriterUpgradePendingError,
  readKnowledgeOwnerWriteRoute,
  withKnowledgeStoreAt,
} from "./knowledge-write-route.js";
export {
  writeOwnerKnowledgeRule,
  type OwnerKnowledgeRuleWrite,
  type OwnerKnowledgeRuleWritten,
} from "./knowledge-owner-writes.js";
export {
  waitingLinkProposals,
  type WaitingLinkProposals,
} from "./knowledge-store-migration-link-proposals.js";
export {
  applyKnowledgeStoreMigration,
  knowledgeStoreMigrationStatus,
  planKnowledgeStoreMigration,
  type KnowledgeStoreMigrationApplyResult,
  type KnowledgeStoreMigrationPlanResult,
} from "./knowledge-store-migration.js";
export {
  verifyKnowledgeStoreMigration,
  type KnowledgeStoreMigrationVerifyResult,
} from "./knowledge-store-migration-verify.js";
export {
  automaticKnowledgeMoveHold,
  moveKnowledgeToHostStore,
  type AutomaticKnowledgeMoveHold,
  type KnowledgeHostMoveResult,
} from "./knowledge-store-host-move.js";
export type { KnowledgeStoreMigrationContext } from "./knowledge-store-migration-context.js";
export {
  knowledgeCleanupPending,
  knowledgeCleanupProposed,
} from "./knowledge-store-cleanup-pending.js";
export {
  checkKnowledgeStoreMigrationBackup,
  knowledgeStoreBackupWhole,
  type KnowledgeStoreBackupCheck,
} from "./knowledge-store-migration-backup-check.js";
export { restoreKnowledgeRuleTextFromBackup } from "./knowledge-store-migration-backup-restore.js";
export {
  knowledgeStoreViewLocation,
  knowledgeStoreViewOf,
} from "./knowledge-store-view-location.js";
export { KNOWLEDGE_STORE_VIEW_SETUP_UNCOMMITTED } from "./knowledge-store-view-sync.js";
export {
  readKnowledgeStoreViewRecoveries,
  type KnowledgeStoreViewRecoveriesRead,
} from "./knowledge-store-view-recovery.js";
export { readKnowledgeStoreViewSkips } from "./knowledge-store-view-skips.js";
export { readLeftAssignments } from "./left-assignments.js";
export { readUnreadIntegrationAttempts } from "./unread-integration-attempts.js";
export {
  knowledgeStoreViewInspection,
  knowledgeStoreViewInspectionStorage,
} from "./knowledge-store-view-inspection.js";
export {
  KNOWLEDGE_STORE_CONVERGENCE_PROPOSALS_STORED,
  knowledgeStoreMigrationGate,
} from "./knowledge-store-migration-gate.js";
export {
  restoreKnowledgeStoreMigration,
  type KnowledgeStoreMigrationRestoreResult,
} from "./knowledge-store-migration-restore.js";
export type {
  KnowledgeRestoreNotCarried,
  KnowledgeRestoreNotCarriedReason,
} from "./knowledge-store-migration-restore-carry.js";
export { readKnowledgeAliases } from "./knowledge-store-migration-aliases.js";
export { ghKnowledgeStoreMigrationForge } from "./knowledge-store-migration-forge.js";
export { lintKnowledgeAuthorityAgreement } from "./knowledge-authority-agreement.js";
export {
  exportKnowledgeStore,
  importKnowledgeStore,
  type KnowledgeStoreImportResult,
} from "./knowledge-store-exchange.js";
export {
  planWordsSaidNow,
  RESTATES_INACTIVE_RULE,
  SENTENCES_OVER_SINCE,
  wakeRuleAsItStands,
} from "./rule-sentences-over.js";
export {
  generatedRuleIdOf,
  inspectStoreAwareInstructionCatalog,
  readStoreInstructionPlanning,
  storePlanReaders,
  type PlannedWords,
  type StoreInstructionPlanning,
} from "./instruction-store-planning.js";
export { measureKnowledgeStoreUse } from "./knowledge-use.js";
export {
  changeKnowledgeRule,
  readKnowledgeRuleProfile,
  restoreKnowledgeRule,
  type KnowledgeRuleRestorer,
} from "./knowledge-rule-changes.js";
export {
  recordKnowledgeRuleScopes,
  withdrawKnowledgeRuleScope,
  type KnowledgeRuleScopeWrite,
} from "./knowledge-rule-scope-write.js";
export {
  deriveKnowledgeRuleScope,
  type KnowledgeRuleScopeAsk,
} from "./knowledge-rule-scope-derive.js";
export {
  checkHeldReplacements,
  heldReplacementPathsToCheck,
  heldReplacementSubjects,
  MAXIMUM_RULES_CHECKED,
  type HeldReplacementCheck,
  type HeldReplacementKeptReason,
} from "./knowledge-rule-conflict-check.js";
export {
  checkCapturedHeldReplacements,
  KNOWLEDGE_RULE_CONFLICT_STAGE,
  type CapturedHeldCheck,
} from "./instruction-capture-held-check.js";
export {
  findTurnPrompt,
  readTurnTranscript,
  readTurnTranscriptOutcome,
  TURN_ACTION_CHARACTERS,
  TURN_ACTIONS_CHARACTERS,
  TURN_PROMPT_SEARCH_BYTES,
  turnJudgmentEvidence,
  turnJudgmentScope,
  type TurnJudgmentScope,
  type TurnTranscript,
} from "./owner-rule-turn-evidence.js";
export {
  agentWrittenRecords,
  turnWrittenRecords,
  type TurnWrittenRecord,
  type WrittenRecordsSpan,
  type WrittenWorkRecord,
} from "./owner-rule-turn-written-records.js";
export { readTurnTranscriptChunks } from "./turn-transcript-chunks.js";
export {
  checkTurnPromise,
  judgedTurnEntry,
  judgeOwnerRuleTurn,
  type TurnRangeJudgment,
  type OwnerRuleTurnAsk,
  type OwnerRuleTurnCallAnswer,
  type OwnerRuleTurnJudgment,
} from "./owner-rule-turn-judge.js";
export {
  afterHoldOf,
  correctionToJudge,
  heldRuleIds,
  namedCorrections,
  rejudgedAfterHold,
  violatedRuleIds,
} from "./owner-rule-turn-correction.js";
export {
  noteUnrecordedTurnJudgment,
  readUnrecordedTurnJudgments,
} from "./owner-rule-turn-judgment-misses.js";
export {
  MAXIMUM_TURN_JUDGMENTS,
  readTurnJudgmentRecord,
  readTurnJudgments,
  settledTurnJudgment,
  TURN_JUDGMENT_PARKED_LIMIT_MS,
  TURN_JUDGMENT_PENDING_MS,
  TURN_JUDGMENT_RECORD_PATH,
  TURN_JUDGMENT_RETENTION_MS,
  TURN_JUDGMENT_UNJUDGED_MS,
  TurnJudgmentRecordUnreadableError,
  turnJudgmentUnjudgedAt,
  writeTurnJudgments,
  type TurnJudgmentAfterHold,
  type TurnJudgmentEntry,
  type TurnJudgmentSession,
  type TurnJudgmentRecord,
  type TurnJudgmentRecordUnreadableReason,
  type TurnJudgmentStatus,
  type TurnJudgmentUncheckedReason,
  type TurnJudgmentViolation,
} from "./owner-rule-turn-judgments.js";
export { turnAwaitsResident } from "./owner-rule-turn-rejudge-target.js";
export { agentInstructionSubjects } from "./agent-instruction-subjects.js";
export {
  judgedTurnWords,
  judgedWords,
  SEND_BACK_LOCK_WAIT_MS,
  sendBackTurnJudgment,
} from "./owner-rule-send-back.js";
export {
  claimedLineStretch,
  claimLineCheck,
  finishLineCheck,
  type LineCheckClaim,
} from "./owner-rule-line-check-cursor.js";
export {
  DUTY_CHECK_ARMS,
  placeAnswer,
  withDuties,
  withoutUnsentPlace,
  type DutiesRecorded,
  type DutyCheckArm,
  type DutyCheckTurn,
  type DutyEntry,
} from "./duty-check.js";
export { dutyCheckStore } from "./duty-check-store.js";
export {
  MAXIMUM_TURN_TRIAL_DAYS,
  turnTrialRuns,
  type TurnTrial,
  type TurnTrialTurn,
} from "./turn-trial.js";
export {
  type TurnTrialOutside,
  type TurnTrialRead,
  type TurnTrialStore,
} from "./turn-trial-store.js";
export {
  awaitsDelivery,
  type PromiseWork,
  type SentBackPromise,
  sendBackCarries,
  takeUndelivered,
  type JudgedWords,
  type RuleSendBack,
  type RuleSendBackRecord,
  type RuleSendBackTurnPart,
  undeliveredRuleIds,
} from "./owner-rule-send-back-record.js";
export { keepAppendFiles, withKeptAppendFiles, type AppendFileKeeper } from "./kept-append-file.js";
export {
  keepSessionRecords,
  SESSION_RECORD_DATABASE_SUFFIX,
  useSessionRecords,
  withKeptSessionRecords,
  type SessionRecordDatabase,
  type SessionRecordKeeper,
  type SessionRecordRow,
} from "./session-record-database.js";
export { removeOldSessionRecordFiles } from "./session-record-files.js";
export {
  readSendBackRecord,
  readSendBackRecords,
  SendBackRecordUnreadableError,
  updateSendBackRecord,
  type SendBackSession,
} from "./owner-rule-send-back-store.js";
export {
  judgeWrittenFiles,
  type WrittenJudgment,
  type WrittenRule,
} from "./owner-rule-written-judge.js";
export {
  answerWrittenBreak,
  claimWrittenReviews,
  finishWrittenReview,
  postponedItemsDue,
  reopenPostponed,
  waitingWrittenReviews,
  withPostponedUnread,
  type ClaimedWrittenAnswer,
  type SpokenWrittenAnswer,
  type WrittenAnswerResult,
} from "./owner-rule-written-answer.js";
export {
  writtenBreakState,
  type WrittenBreak,
  type WrittenBreakState,
  type WrittenLinePresence,
} from "./owner-rule-written-break.js";
export {
  claimWrittenCommits,
  finishWrittenCommit,
  firstWrittenRecord,
  withNewCommits,
  withOutsideHead,
  withUnlistedCommits,
  writtenCommitsWait,
  type OutsideHead,
  type WrittenCommit,
  type WrittenRecord,
} from "./owner-rule-written-record.js";
export { reviewWrittenAnswer, type WrittenReviewDecision } from "./owner-rule-written-review.js";
export {
  WRITTEN_BREAKS_PER_ASK,
  askWrittenBreaks,
  askableWrittenBreaks,
  followedWrittenBreaks,
  leaveOutWrittenBreaks,
  openWrittenBreaks,
  returnWrittenBreaks,
  settleWrittenBreaks,
  takeWrittenBreaks,
  unansweredWrittenBreaks,
  untoldWrittenBreaks,
  type OpenWrittenBreaks,
  type ToldWrittenBreak,
  type WrittenPlaces,
} from "./owner-rule-written-told.js";
export {
  forgetWrittenCheckout,
  noteWrittenCheckout,
  writtenCheckoutsOf,
} from "./owner-rule-written-sessions.js";
export {
  readWrittenRecord,
  findWrittenRecord,
  readWrittenRecords,
  updateWrittenRecord,
  type WrittenRecordRead,
} from "./owner-rule-written-store.js";
export {
  runKnowledgeRuleScopeCycle,
  type KnowledgeRuleScopeCycleResult,
} from "./knowledge-rule-scope-cycle.js";
export {
  readKnowledgeRuleScopeRepository,
  type KnowledgeRuleScopeRepository,
} from "./knowledge-rule-scope-map.js";
export {
  deriveKnowledgeRuleScopeNow,
  knowledgeRuleScopePlacementReport,
  placeKnowledgeRuleScopeAtWrite,
  type KnowledgeRuleScopeNotPlacedReason,
  type KnowledgeRuleScopePlacement,
  type KnowledgeRuleScopePlacementReport,
} from "./knowledge-rule-scope-place.js";
export {
  deriveKnowledgeRuleEnforcement,
  placeKnowledgeRuleEnforcementAtWrite,
  readKnowledgeRuleCiChecks,
  type KnowledgeRuleEnforcementPlacement,
} from "./knowledge-rule-enforcement-place.js";
export {
  runKnowledgeRuleEnforcementCycle,
  type KnowledgeRuleEnforcementCycleResult,
} from "./knowledge-rule-enforcement-cycle.js";
export { hostModelSelectionDirectory, readHostModelSelection } from "./model-selection-host.js";
export { TERMINAL_SKILL_EVENT_SCHEMA_VERSION } from "./terminal-skill-events.js";
export { runAutonomousKnowledgeWorker } from "./worker.js";
export { readTerminalSkillUsage } from "./terminal-skill-usage-state.js";
export {
  enqueueTerminalSkillTurn,
  terminalTranscriptPosition,
  validTranscriptPosition,
  type TranscriptPosition,
} from "./terminal-skill-queue.js";
export {
  absentTerminalTranscript,
  newTranscriptStart,
  openProviderTranscript,
} from "./terminal-transcript-position.js";
export { repositoryHeadIdentity } from "./repository-head-identity.js";
export {
  convergenceDelegationPlanHash,
  loadConvergenceDelegation,
  CONVERGENCE_DELEGATION_PATH,
  type ConvergenceDelegation,
  type ConvergenceRoleBinding,
} from "./delegation.js";
export { startAutonomousKnowledgeWorker } from "./loop.js";
export type {
  AutonomousKnowledgeWorkerInput,
  AutonomousKnowledgeWorkerResult,
  ResidentFailureReport,
  ResidentFailureSubject,
} from "./loop-options.js";
export type { DecisionComparisonPassResult } from "./decision-comparison-pass.js";
export {
  residentJudgmentsIn,
  type ResidentJudgmentCall,
  type ResidentJudgmentControl,
  type ResidentJudgmentKind,
  type ResidentJudgmentResults,
  type RunResidentJudgment,
} from "./resident-judgments.js";
export {
  residentActivity,
  type ResidentActivity,
  type ResidentActivityReading,
} from "./resident-activity.js";
export { foreignEventsHead, RESIDENT_AUTHORED_EVENT_TYPES } from "./resident-authored-events.js";
export { residentWakeKey } from "./convergence-queue-observation.js";
export { knowledgeCandidateStoreIdentity } from "./source-fingerprint.js";
export { acquireFullCycleAdmission, type FullCycleAdmission } from "./full-cycle-admission.js";
export { readFullCycleSlot, type FullCycleSlotReading } from "./full-cycle-slot.js";
export { inspectAutonomousKnowledgeStatus, readAutonomousKnowledgeStatus } from "./status.js";
export {
  reobserveConvergence,
  type ConvergenceReobservation,
} from "./convergence-reobservation.js";
export {
  inspectKnowledgeResidentHealth,
  recordKnowledgeResidentHealth,
  RESIDENT_HEALTH_PATH,
  RESIDENT_HEALTH_READ_FAILED,
} from "./resident-health.js";
export { probeKnowledgeProviderAvailability } from "./provider-probe.js";
export { recordKnowledgeProviderAnswer } from "./provider-pause-answer.js";
export {
  createConvergenceDelegationPlan,
  applyConvergenceDelegationPlan,
  type ConvergenceDelegationPlan,
} from "./delegation-plan.js";
export { runDocumentFreshnessCycle, type DocumentFreshnessCycleResult } from "./freshness-stage.js";
export { DocumentFreshnessOperationError } from "./freshness-document-io.js";
export { revertFreshnessCandidate } from "./freshness-revert.js";
export {
  acknowledgeFreshnessCandidate,
  documentFreshnessAttentionSources,
  listDocumentFreshnessReview,
  renderDocumentFreshnessDiff,
  requireFreshnessCandidate,
  withDocumentFreshnessOwnerLock,
} from "./freshness-review.js";
export {
  documentFreshnessSummary,
  inspectDocumentFreshnessStatus,
  type DocumentFreshnessStatusReport,
} from "./freshness-status-report.js";
export { maintenanceStepsStatus } from "./maintenance-steps-status.js";
export { type HeldFreshnessCandidate } from "./freshness-held-candidates.js";
export { assertFreshnessEventsWritable } from "./freshness-events.js";
export {
  countUnreadTerminalText,
  readUnreadTerminalTexts,
  TERMINAL_TEXTS_PATH,
  type UnreadTerminalTexts,
} from "./instruction-capture-terminal.js";
export {
  countLongOwnerTurn,
  LONG_OWNER_TURNS_PATH,
  readLongOwnerTurns,
  type LongOwnerTurnCount,
  type LongOwnerTurnKind,
  type LongOwnerTurns,
} from "./instruction-capture-long-turns.js";
export {
  clearHeldOwnerRule,
  dismissHeldCapture,
  HELD_RULES_ROOT,
  heldCaptures,
  heldOwnerRuleClosure,
  holdOwnerRule,
  proposedOwnerRule,
  pruneHeldOwnerRules,
  readClosedHeldCaptures,
  readHeldCaptures,
  readHeldRules,
  reopenClosedHeldCapture,
  type ProposedOwnerRule,
} from "./instruction-capture-held-rule.js";
export {
  contradictedLaterRules,
  laterRulesById,
  type NamedLaterRule,
} from "./instruction-capture-later-rule.js";
export {
  findOwnerTurnByDigest,
  findOwnerTurns,
  MAXIMUM_OWNER_TURN_RECORD_BYTES,
  ownerQuoteRefusal,
  recordOwnerTurn,
  type OwnerQuoteRefusal,
  type OwnerTurn,
} from "./instruction-capture-owner-turn.js";
export { OwnerTurnsKept } from "./instruction-capture-owner-turns-kept.js";
export {
  ownerTurnsBefore,
  ownerWordsFrom,
  ownerWordsNumbered,
  ownerWordsTo,
  type OwnerWordsReading,
} from "./instruction-capture-owner-conversation.js";
export {
  findCorrectedRule,
  type CorrectedRule,
  type RuleCorrectionRefusal,
} from "./instruction-capture-correction.js";
export {
  ruleSourceCheck,
  type RuleCheckOccasion,
  type RuleSourceCheck,
} from "./instruction-capture-rule-check.js";
export {
  keepRestatedOwnerWords,
  restatedOwnerWords,
  saysRuleAnew,
} from "./instruction-capture-rule-restated.js";
export {
  settleSameWordsRule,
  type PlannedInstruction,
  type SameWordsSettlement,
} from "./instruction-capture-same-words.js";
export {
  forgetRuleSource,
  LATER_WORDS_CONFLICT,
  newestSaidAt,
  readRuleSource,
  recordCorrectedRuleSource,
  recordRuleSource,
  RULE_SOURCE_ROOT,
  rulePathsSaidAfter,
  rulesSaidLater,
  writeRuleSourceCitations,
  type RuleSentenceLabel,
  type RuleSource,
  type RuleSourceCitedSection,
  type RuleSourceTurn,
} from "./instruction-capture-rule-source.js";
export {
  CITED_SECTION_MISSING,
  citedRuleJudgmentDue,
  divergedCitedRules,
  MAXIMUM_CITED_RULE_JUDGMENTS_PER_CYCLE,
  rejudgeCitedRules,
  residentRestatesDivergedRule,
  type CitedRuleJudgment,
  type CitedRuleOutcome,
  type DivergedCitedRule,
} from "./instruction-capture-cited-rejudge.js";
export {
  enqueueInstructionCapture,
  readPrecedingAgentTurn,
  recordPrecedingAgentTurn,
  INSTRUCTION_CAPTURE_QUEUE_ROOT,
  listQueuedInstructionCaptures,
  readQueuedInstructionCaptures,
  type InstructionCaptureEnqueueResult,
} from "./instruction-capture-queue.js";
export { assessableInstructionCaptureWaits } from "./instruction-capture-assessable.js";
export {
  captureContentWaits,
  type CaptureContentWaits,
} from "./instruction-capture-content-wait.js";
export {
  readUnreadOwnerTurns,
  UNREAD_OWNER_TURNS_PATH,
  type UnreadOwnerTurns,
} from "./instruction-capture-unread-turns.js";
export {
  INSTRUCTION_CAPTURE_STATE_PATH,
  readInstructionCaptureState,
  type HeldCapture,
  type InstructionCaptureState,
} from "./instruction-capture-state.js";
export {
  runInstructionCaptureCycle,
  type InstructionCaptureCycleResult,
} from "./instruction-capture-stage.js";
export { ConvergenceOwnership } from "./convergence-owner.js";
export {
  convergenceOwnerFenceReading,
  readConvergenceOwnerFence,
  readRepositoryKnowledgeJobAdmission,
  repositoryKnowledgeJobAdmission,
} from "./convergence-owner-fence.js";
export { readConvergenceOwnerHost, CONVERGENCE_OWNER_HOST_PATH } from "./convergence-owner-host.js";
export type { ConvergenceOwnerVerdict } from "./convergence-owner-verdict.js";
export { KNOWLEDGE_OUTPUT_COMMIT_AUTHOR } from "./knowledge-output-commit.js";
export { localBaseKeeper } from "./local-base-alignment.js";
export {
  acknowledgeLocalBaseMove,
  readLocalBaseRecord,
  type LocalBaseRecord,
} from "./local-base-record.js";
export { reconcileKnowledgeSupersession } from "./knowledge-supersession.js";
export {
  parseKnowledgeSupersessionEntries,
  parseKnowledgeSupersessionReconciliation,
  readKnowledgeSupersessionLedger,
  type KnowledgeSupersessionEntry,
  type KnowledgeSupersessionReconciliation,
} from "./knowledge-supersession-ledger.js";
export { restatedWordsOf, ruleOutOfForce } from "./durable-instruction-restatement-stop.js";
export {
  applyDurableInstructionCandidate,
  InstructionApplyNotOnBaseError,
  InstructionApplyOwnerElsewhereError,
  InstructionCommitPendingError,
  LERVO_INSTRUCTION_SETTLER,
  type AppliedDurableInstruction,
} from "./durable-instruction-apply.js";
export {
  applyStoredInstructionCandidates,
  type InstructionCandidateApplyResult,
} from "./durable-instruction-auto-apply.js";
export {
  DETACHED_RUN_FAILURE_CODE_LENGTH,
  DetachedRunFailures,
  detachedRunFailureCode,
  type DetachedRunFailure,
  type DetachedRunReading,
} from "./detached-run-failures.js";
export {
  readOwnerTurnStepFailures,
  type OwnerTurnStepFailure,
} from "./owner-turn-step-failures.js";
export {
  INSTRUCTION_APPLY_FAILURES_PATH,
  readInstructionApplyFailures,
  type InstructionApplyFailure,
} from "./instruction-apply-failures.js";
export {
  citedLocalEvidence,
  collectLocalKnowledgeSources,
} from "./knowledge-supplemental-sources.js";
export {
  commitAppliedInstructionCandidate,
  commitRetiredInstruction,
  appliedInstructionCandidateCommitted,
  CONVERGENCE_OWNER_HOST_INVALID,
  instructionCandidateApplyAuthority,
  type InstructionCandidateApplyAuthority,
  restoreUncommittedRuleDeletions,
} from "./instruction-candidate-apply-authority.js";
export type { OwnerTurnCaptureWorkResult } from "./owner-turn-capture-work.js";
export {
  ConvergenceContinuity,
  type ConvergenceContinuityInput,
} from "./convergence-continuity.js";
export { convergenceHostLabel } from "./convergence-owner-host-derivation.js";
export {
  continuityPolicyFromDelegation,
  sealConvergenceContinuityPolicy,
  DEFAULT_CONTINUITY_HORIZON_DAYS,
  DEFAULT_CONTINUITY_RENEWAL,
  type ConvergenceContinuityPolicy,
} from "./continuity-policy.js";
export {
  convergenceContinuityPolicyPath,
  defaultConvergenceContinuityPolicyPath,
  readConvergenceContinuityPolicy,
  writeConvergenceContinuityPolicy,
  type ConvergenceContinuityPolicyReading,
} from "./continuity-policy-store.js";
export { adoptDefaultContinuityPolicy } from "./default-continuity-policy.js";
export { readUntoldContinuityStart, settleContinuityStarts } from "./continuity-policy-start.js";
export {
  readConvergenceContinuityState,
  type ContinuityPeerSummary,
  type ConvergenceContinuityState,
} from "./continuity-state.js";
export {
  continuityFindings,
  continuityPeerFindings,
  localContinuityFindings,
  type ContinuityFinding,
  type ContinuityFindingCode,
  type ContinuityFindingSeverity,
} from "./continuity-findings.js";
export { convergenceDelegationScopeHash } from "./delegation-scope.js";
export {
  inspectConvergenceContinuity,
  type ConvergenceContinuityInspection,
} from "./continuity-inspection.js";
export {
  isKnowledgeResidentHoldReason,
  knowledgeResidentHoldReason,
  startKnowledgeResidentHold,
  type KnowledgeResidentHoldReason,
} from "./resident-admission.js";
export {
  hostKnowledgeResidentStatusPath,
  hostResidentScanStalled,
  readHostKnowledgeResidentStatus,
  writeHostKnowledgeResidentStatus,
  type HostKnowledgeResidentReading,
  type HostKnowledgeResidentStatus,
  type HostResidentRepository,
} from "./host-resident-status.js";
export {
  acquireHostKnowledgeResidentLock,
  hostKnowledgeResidentLockPath,
  type HostKnowledgeResidentLock,
} from "./host-resident-lock.js";
export { observeResidentHost, type ResidentHostObservation } from "./resident-host-observation.js";
export {
  convergenceAgentName,
  convergenceDelegationAgentIds,
  lervoAgentIds,
  retireSupersededConvergenceAgents,
} from "./convergence-roster.js";
export { classifyForegroundDocumentRoutes } from "./foreground-document-route-classification.js";
export {
  observeDocumentDeferrals,
  inspectDocumentDeferralHealth,
} from "./document-deferral-health.js";
export { inspectDocumentRouteResolutionContext } from "./document-route-resolution-context.js";

export { RESIDENT_FAILURE_CODE, residentCycleFailure } from "./resident-cycle-failure.js";

export { createChangeReviewHost } from "./change-review-host.js";

export { admittedBackgroundContext, backgroundProviderOptions } from "./background-provider.js";

export { createBackgroundNormalizationCompiler } from "./background-normalization-compiler.js";

export {
  planProjectConvergenceArtifactRetention,
  type CasRetentionPlan,
} from "./cas-retention-plan.js";
export {
  lifecyclePlanReviewVerdict,
  prepareLifecyclePlanCrossCheck,
} from "./lifecycle-plan-review-input.js";
export { readWorkerProviderSelection } from "./provider-cli-selection.js";
export {
  changesOnlyRebuildableBytes,
  lifecycleChangedPaths,
  lifecyclePlannedWrites,
  type LifecycleOperations,
} from "./lifecycle-plan-scope.js";
export {
  baseBranchElsewhere,
  checkoutOnBaseBranch,
  gitVisiblePaths,
  repositoryBaseBranch,
  repositoryCommittable,
} from "./checkout-base-branch.js";
export {
  commitKnowledgeEffect,
  commitKnowledgePaths,
  GENERATED_EFFECT_CROSS_CHECK,
  knowledgeEffectUndoCommand,
  KNOWLEDGE_EFFECT_KINDS,
  KNOWLEDGE_EFFECT_TRAILERS,
  type KnowledgeCommitResult,
  type KnowledgeEffectKind,
  type KnowledgeEffectNotice,
} from "./knowledge-effect-commit.js";
// ADR-0561: the owner's repository hold, for runtimes that do not read the registry directly.
export {
  holdRepository,
  readRepositoryHold,
  releaseRepositoryHold,
  repositoryReleaseCommand,
  shellWord,
  type RepositoryHold,
} from "@lervo/repository-registry";
export {
  applyCommittedKnowledgeEffect,
  knowledgeEffectPreflight,
  knowledgeEffectUserPaths,
  KnowledgeEffectOwnerHoldError,
  KnowledgeEffectUncommittedError,
  type KnowledgeEffectHold,
} from "./knowledge-effect-guard.js";
export {
  STALE_GIT_INDEX_LOCK_AGE_MS,
  observeStaleGitIndexLock,
  staleGitIndexLock,
  staleGitIndexLockInstruction,
  type StaleGitIndexLock,
} from "./git-index-lock.js";
export { lifecycleUserContentPaths } from "./lifecycle-plan-scope.js";
export { subscribeKnowledgeWakeups } from "./knowledge-worker-wakeups.js";
export { watchRepositoryChanges } from "./repository-change-watch.js";
export { requestKnowledgeResidentCycle } from "./knowledge-resident-request.js";
export {
  issueAttention,
  readRepositoryWatchIssues,
  REPOSITORY_WATCH_STATE_DIRECTORY,
  repositoryWatchReporter,
  type RepositoryWatchIssue,
  type WakeSourceIssueCode,
} from "./repository-watch-state.js";
export { watchFiles } from "./resident-file-watch.js";
export {
  ensurePrivateDirectory,
  readPrivateJsonFile,
  writePrivateJsonFile,
  writePrivateTextFile,
} from "./private-state-file.js";
export * from "./agent-memory.js";
export {
  readPrivate as readPrivateRecord,
  writePrivate as writePrivateRecord,
} from "./instruction-capture-private-file.js";
export { type SetAsidePrivateRecord } from "./private-record-set-aside.js";
export { inspectSetAsidePrivateRecords } from "./private-record-set-aside-inspection.js";
export { DocumentProposalBaseUnresolved } from "./document-proposal-base.js";
export {
  agedDocumentProposals,
  committedDocuments,
  declineDocumentProposal,
  documentProposalOffered,
  inspectDocumentProposals,
  KNOWLEDGE_PROPOSAL_AGE_DAYS,
  recordDocumentProposalOffered,
  settleAppliedDocumentProposal,
  type DocumentProposalDeclineReason,
  type InspectedDocumentProposal,
  type TimedDocumentProposal,
} from "./knowledge-proposal-lifecycle.js";
export { mergeThreeWays, type ThreeWayMerge } from "./document-three-way-merge.js";
export {
  readDocumentProposalContent,
  type StoredDocumentProposal,
} from "./knowledge-store-document-proposal.js";
export {
  noteLocked as noteOwnerRuleWritesLocked,
  noteOwnerRuleWrites,
  withOwnerRuleWatchLock,
} from "./owner-rule-restore.js";
export {
  advanceRepositoryRuleSetPosition,
  buildRepositoryRuleSetFromStore,
  readRepositoryRuleSetFile,
  repositoryRuleSetFreshness,
  repositoryRuleSetPath,
  type RepositoryRuleSetFile,
} from "./repository-rule-set-file.js";
export {
  runOwnerRuleDayReportCycle,
  type OwnerRuleDayReportCycleResult,
} from "./owner-rule-day-report-cycle.js";
export {
  ruleSendBackCounts,
  sendBackState,
  type HeldRuleCounts,
  type NextCallRuleCounts,
  type RuleSendBackCounts,
  type RuleSendBackRow,
  type SendBackRead,
  type SendBackState,
} from "./owner-rule-send-back-counts.js";
export { ruleSendBackSection } from "./owner-rule-send-back-section.js";
export {
  brokenAgainRule,
  correctedRule,
  heldCorrection,
  sentBackRuleIds,
  uncheckedCorrections,
  uncheckedLaterWords,
  type UncheckedCorrectionReason,
} from "./turn-judgment-correction.js";
export {
  ownerRuleDayReport,
  ownerRuleDayReportPath,
  readOwnerRuleDayReport,
  ownerRuleReportDay,
  readReportedRules,
  reportedRuleInForce,
  OWNER_RULE_REPORTS_DIRECTORY,
  OWNER_RULE_REPORT_RETENTION_DAYS,
  type OwnerRuleDayReport,
  type OwnerRuleDayReportPoint,
  type OwnerRuleDayReportPointResults,
  type OwnerRuleDayReportRow,
  type ReportedRule,
  type ReportedRules,
} from "./owner-rule-day-report.js";
export type { OwnerRuleTurnJudgeCounts } from "./owner-rule-turn-judge-counts.js";
export { readActionCheckRecords } from "./owner-rule-action-check-reads.js";
export { ownerRuleActionCheckSection } from "./owner-rule-action-check-section.js";
export {
  readRuleDeliveries,
  scanRuleDeliveries,
  type RuleDelivery,
} from "./rule-delivery-reads.js";
export { scanTurnRuleUse, type TurnRuleUse, type TurnRuleUseWindow } from "./turn-rule-use.js";
export { ruleReachBefore, UNKNOWN_RULE_REACH, type RuleReach } from "./rule-delivery-reach.js";
export {
  RULE_DELIVERY_CALLS,
  ruleDeliveryCounts,
  type RuleDeliveryCall,
  type RuleDeliveryCounts,
} from "./rule-delivery-counts.js";
export { ruleDeliveryScanStart, ruleDeliverySection } from "./rule-delivery-section.js";
export { recordedJudgmentAsk } from "./judgment-call-recording.js";
export { judgmentCostSection } from "./judgment-cost-section.js";
export { scanSessionUsage } from "./session-usage-reads.js";
export { followedPath } from "./followed-path.js";
export { readCallForDenials, type DenialCallReading } from "./denial-call-reading.js";
export {
  readDenialEffects,
  runOwnerRuleDenialEffectCycle,
  DENIAL_EFFECTS_PATH,
  DENIAL_EFFECTS_RETENTION_MS,
  type DenialEffectCoverage,
  type DenialEffectMiss,
  type DenialEffectRecord,
  type DenialEffectTurn,
  type OwnerRuleDenialEffectCycleResult,
} from "./owner-rule-denial-effects.js";
export {
  readOwnerRulePointResults,
  recordOwnerRulePointResult,
  OWNER_RULE_POINT_OUTCOMES,
  OWNER_RULE_POINT_RESULTS_DIRECTORY,
  OWNER_RULE_POINT_RESULT_RETENTION_DAYS,
  type OwnerRulePointOutcome,
  type OwnerRulePointResult,
} from "./owner-rule-point-results.js";
export { ownerRuleRepeats, type OwnerRuleRepeat } from "./owner-rule-repeats.js";
export { runOwnerRuleRepeatCycle } from "./owner-rule-repeat-cycle.js";
export {
  recordKnowledgeRuleEnforcement,
  recordKnowledgeRuleEnforcements,
  type KnowledgeRuleEnforcementInput,
  type KnowledgeRuleEnforcementProfileInput,
} from "./knowledge-rule-enforcement-write.js";
export { readDecisionLanding, type DecisionLanding } from "./decision-landing-change.js";
export type { DecisionNamesFile } from "./decision-record-names.js";
export {
  checkoutChangedDocuments,
  checkoutRange,
  checkoutRangeBefore,
  defaultBranchHeads,
  documentsDefaultBranchHolds,
  readDefaultBranchFiles,
  type CheckoutRange,
} from "./decision-merged-records.js";
export { RESIDENT_PROJECTION_MAXIMUM_AGE_MILLISECONDS } from "./resident-projection-fence.js";
