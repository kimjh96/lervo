import { readSkippedKnowledgeGitHooks } from "./knowledge-git-hook-attention.js";
import { readStructuralConceptsNearBound } from "./structural-concept-attention.js";
import { readGitPushVerifySkipped } from "./push-verify-skipped.js";
import { readHookDeliveryAttention } from "./hook-delivery-attention.js";
import { readRepositoryRuleSetMisses } from "./repository-rule-set-misses.js";
import { readSessionBlockRecord } from "./session-block-size.js";
import { readEveryReplyAttention } from "./every-reply-attention.js";
import { readOwnerRuleTurnAttention } from "./turn-judgment-attention.js";
import { readOwnerRuleUnenforcedAttention } from "./owner-rule-enforcement-attention.js";
import { readDenialEffectAttention } from "./denial-effect-attention.js";
import type { OperatingAttentionReportV1 } from "@lervo/application-contract";
import type { CapturedRepositorySnapshot } from "@lervo/orchestrator";
import { openProjectStorage, openReadOnlyProjectStorage } from "@lervo/project-storage";
import {
  defaultWorkstreamFreshnessPolicy,
  listCanonicalizationCandidates,
  listKeptSaves,
  loadRepositoryKnowledgePolicy,
  workstreamFreshnessPolicy,
} from "@lervo/repository-knowledge";
import {
  readAgentMemoryStepFailures,
  readOwnerTurnStepFailures,
  inspectSetAsidePrivateRecords,
  knowledgeStoreViewLocation,
} from "@lervo/repository-knowledge-runtime";

import { readDocumentFreshnessAttention } from "./document-freshness-attention.js";
import { readHeldEffectsWithRepositoryHold } from "./held-effect-debt.js";
import { readStaleGitIndexLock } from "./git-index-lock-attention.js";
import { readKnowledgeProposalAttention } from "./knowledge-proposal-attention.js";
import { readKnowledgeObserverFailures } from "./knowledge-observer-failures.js";
import { knowledgeLifecycleRecordingFailures } from "./knowledge-lifecycle-recording-failures.js";
import { terminalTurnSettlementFailures } from "./terminal-turn-settlement-failures.js";
import { readUncheckedTurns } from "./unchecked-turn-record.js";
import { readAgentMemoryUnattributed } from "./memory-session-agent.js";
import { readCheckSlotSnapshot } from "./check-slot-attention.js";
import { readKnowledgeCycleSlot } from "./knowledge-cycle-slot.js";
import { readInstructionCaptureAttention } from "./instruction-capture-attention-read.js";
import { readKnowledgeConvergenceAttention } from "./knowledge-convergence-attention.js";
import { reportUnshownStops } from "./knowledge-stop-unshown-attention.js";
import {
  createOperatingAttentionReport,
  type OperatingAttentionReportInput,
} from "./operating-attention-projection.js";
import { readRepositoryReplicaDivergence } from "./repository-replica-divergence-source.js";
import { inspectTerminalLifecycle } from "./terminal-lifecycle-inspection.js";
import { observeWorkstreamFreshness } from "./workstream-repository-head.js";
import { inspectCurrentWorkstream } from "./workstream-services.js";
import { readHealthWorkstream } from "./repository-health-workstream.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import { readRecordedKnowledgeLifecycle } from "./terminal-knowledge-lifecycle-cache.js";
import { readRepositoryHealth } from "./repository-health-reader.js";
import { readCasRetentionAttention } from "./cas-retention-attention.js";
import {
  readAgentMemoryRowsAttention,
  readKnowledgeStoreFoldAttention,
} from "./knowledge-store-fold-attention.js";
import { readStoppedPreparationAttention } from "./stopped-preparation-attention.js";
import { readKnowledgeStoreViewAttention } from "./knowledge-store-view-attention.js";
import { readLeftAssignmentsAttention } from "./left-assignments-attention.js";
import { readUnreadIntegrationAttention } from "./unread-integration-attention.js";
import { readWakeChannelAttention } from "./wake-channel-attention.js";
import { observeCliResidents } from "./cli-resident-inspection.js";
import { readWorkAttention } from "./work-attention.js";
import { readLinkedWorktreeHooks } from "./linked-worktree-hook-attention.js";
import { readForeignWorktrees } from "./workspace-worktree-attention.js";
import {
  conversationCleanupReportPath,
  presentCleanupReport,
} from "./conversation-cleanup-report.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { unseenSetAsideReports } from "./hosted-launch-restores.js";

export interface InspectOperatingAttentionInput {
  repositoryRoot: string;
  /**
   * The checkout whose workstream and files count; a linked worktree passes its own root while
   * `repositoryRoot` is its registered repository (ADR-0633). Defaults to `repositoryRoot`.
   */
  checkoutRoot?: string;
  observedAt?: Date;
  /** Background projection reads only existing lifecycle evidence; it never runs lint. */
  cachedSourcesOnly?: boolean;
}

export type InspectOperatingAttention = (
  input: InspectOperatingAttentionInput,
) => Promise<OperatingAttentionReportV1>;

type LifecycleAttention = OperatingAttentionReportInput["knowledgeLifecycle"];

function recordedCoverage(recorded: { current: boolean; at: Date }) {
  return recorded.current
    ? { coverage: "cached" as const }
    : { coverage: "earlier" as const, recordedAt: recorded.at };
}

/**
 * The knowledge lifecycle's issues as last recorded (ADR-0923). A background read takes only that
 * record; the command inspects when none was ever recorded. Unavailable when neither reads.
 */
async function readLifecycleAttention(
  input: InspectOperatingAttentionInput,
  repositoryCapture: Promise<CapturedRepositorySnapshot>,
  checkoutRoot: string,
): Promise<LifecycleAttention> {
  try {
    if (input.cachedSourcesOnly) {
      const recorded = await readRecordedKnowledgeLifecycle({
        root: input.repositoryRoot,
        repository: await repositoryCapture,
      });
      if (recorded === null) return { coverage: "unavailable", issues: [] };
      return {
        ...recordedCoverage({ current: recorded.current, at: recorded.recordedAt }),
        issues: [...recorded.issues, ...recorded.advisories],
      };
    }
    const inspection = await inspectTerminalLifecycle(
      input.repositoryRoot,
      undefined,
      undefined,
      checkoutRoot,
      undefined,
      {
        knowledgeEvidence: "as_recorded",
        // A linked worktree has files of its own, which the inspection captures itself.
        ...(checkoutRoot === input.repositoryRoot ? { repositoryCapture } : {}),
      },
    );
    return {
      ...(inspection.knowledgeRecorded === undefined
        ? { coverage: "complete" as const }
        : recordedCoverage(inspection.knowledgeRecorded)),
      issues: [
        ...inspection.issues,
        ...(inspection.knowledgeAdvisories ?? []),
        ...(inspection.serviceAdvisories ?? []),
      ],
    };
  } catch {
    return { coverage: "unavailable", issues: [] };
  }
}

/** What attention reads of how owner rules were kept: each reply, each turn, and each denial. */
async function readOwnerRuleAttention(repositoryRoot: string, observedAt: Date) {
  const [everyReply, ownerRuleTurns, ownerRuleUnenforced, denialEffects] = await Promise.all([
    readEveryReplyAttention(repositoryRoot, observedAt).catch(() => null),
    readOwnerRuleTurnAttention(repositoryRoot, observedAt).catch(() => null),
    readOwnerRuleUnenforcedAttention(repositoryRoot).catch(() => null),
    readDenialEffectAttention(repositoryRoot, observedAt),
  ]);
  return { everyReply, ownerRuleTurns, ownerRuleUnenforced, denialEffects };
}

/** What attention reads of the steps nobody watches, which keep a record of their own failures. */
async function readBackgroundStepAttention(
  repositoryRoot: string,
  observedAt: Date,
  captureRead: Promise<unknown>,
) {
  const [
    agentMemoryUnattributed,
    agentMemoryStepFailures,
    setAsidePrivateRecords,
    knowledgeObserverFailures,
    turnSettlementFailures,
    lifecycleRecordingFailures,
    ownerTurnStepFailures,
    uncheckedTurns,
  ] = await Promise.all([
    readAgentMemoryUnattributed(repositoryRoot).catch(() => null),
    readAgentMemoryStepFailures(repositoryRoot).catch(() => null),
    // Reading the capture sources moves a damaged one aside, which this same report then names.
    captureRead
      .then(() => inspectSetAsidePrivateRecords(repositoryRoot, observedAt))
      .catch(() => null),
    readKnowledgeObserverFailures(repositoryRoot).catch(() => null),
    terminalTurnSettlementFailures.read(repositoryRoot).catch(() => null),
    knowledgeLifecycleRecordingFailures.read(repositoryRoot).catch(() => null),
    readOwnerTurnStepFailures(repositoryRoot).catch(() => null),
    readUncheckedTurns(repositoryRoot, observedAt),
  ]);
  return {
    agentMemoryUnattributed,
    agentMemoryStepFailures,
    setAsidePrivateRecords,
    knowledgeObserverFailures,
    turnSettlementFailures,
    lifecycleRecordingFailures,
    ownerTurnStepFailures,
    uncheckedTurns,
  };
}

/** The issues of the steps that keep the stores small, quick to read, and complete. */
async function readStoreUpkeepIssues(
  repositoryRoot: string,
  checkoutRoot: string,
  observedAt: Date,
) {
  const issues = await Promise.all([
    // ADR-0658: a retention pass that cannot finish lets the CAS grow without bound.
    readCasRetentionAttention(repositoryRoot, observedAt),
    // ADR-0687: what convergence harvest could not carry to the store.
    readKnowledgeStoreViewAttention(repositoryRoot),
    // pli_6fd8ab2c: a store fold that is not kept, so every new process folds it all.
    readKnowledgeStoreFoldAttention(repositoryRoot),
    // pli_dd8c5c87: owners of agents' memory that are not kept, so every read opens every text.
    readAgentMemoryRowsAttention(repositoryRoot),
    // ADR-0838: what queries and lints that were stopped could not keep for the next one.
    // ADR-1173: the document check keeps its readings in the knowledge store view.
    readStoppedPreparationAttention([
      repositoryRoot,
      checkoutRoot,
      knowledgeStoreViewLocation(repositoryRoot).viewRoot,
    ]),
    readUnreadIntegrationAttention(repositoryRoot),
    readLeftAssignmentsAttention(repositoryRoot),
  ]);
  return issues.flat();
}

/** The checkout's current workstream, whether it could be read, and whether it is still fresh. */
async function readWorkstreamAttention(
  input: InspectOperatingAttentionInput,
  storage: Awaited<ReturnType<typeof openReadOnlyProjectStorage>>,
  checkoutRoot: string,
  observedAt: Date,
) {
  const { snapshot, coverage } = input.cachedSourcesOnly
    ? await readHealthWorkstream(storage)
    : await inspectCurrentWorkstream(storage, checkoutRoot).then(({ snapshot, problem }) => ({
        snapshot,
        coverage:
          problem !== null
            ? ("unavailable" as const)
            : snapshot === null
              ? ("missing" as const)
              : ("current" as const),
      }));
  if (snapshot === null) return { snapshot, coverage, freshness: null };
  const policy = await loadRepositoryKnowledgePolicy(input.repositoryRoot).then(
    workstreamFreshnessPolicy,
    () => defaultWorkstreamFreshnessPolicy,
  );
  const freshness = await observeWorkstreamFreshness({
    root: checkoutRoot,
    snapshot,
    policy,
    observedAt,
  });
  return { snapshot, coverage, freshness };
}

export const inspectOperatingAttention: InspectOperatingAttention = async (input) => {
  const storage = await (input.cachedSourcesOnly ? openReadOnlyProjectStorage : openProjectStorage)(
    input.repositoryRoot,
  );
  try {
    const checkoutRoot = input.checkoutRoot ?? input.repositoryRoot;
    const observedAt = input.observedAt ?? new Date();
    // One capture walks every file, so the report takes it once and no other read waits for it.
    const repositoryCapture = captureTerminalRepositorySnapshot(input.repositoryRoot);
    const captureRead = readInstructionCaptureAttention(input.repositoryRoot);
    const [
      repository,
      workstream,
      canonicalization,
      lifecycle,
      replica,
      documentFreshness,
      instructionCapture,
      convergence,
      heldEffects,
      wakeChannel,
      storeUpkeep,
      gitIndexLock,
      keptSaves,
      cliResidents,
      foreignWorktrees,
      skippedGitHooks,
      linkedWorktreeHooks,
      conceptsNearBound,
      gitPushVerifySkipped,
      repositoryRuleSetMisses,
      hookDeliveries,
      sessionBlock,
      ownerRules,
      backgroundSteps,
      conversationCleanup,
      setAsideLaunchRecords,
      knowledgeProposals,
      work,
    ] = await Promise.all([
      repositoryCapture,
      readWorkstreamAttention(input, storage, checkoutRoot, observedAt),
      listCanonicalizationCandidates(input.repositoryRoot).then(
        (candidates) => ({ coverage: "complete" as const, candidates }),
        () => ({ coverage: "unavailable" as const, candidates: [] }),
      ),
      readLifecycleAttention(input, repositoryCapture, checkoutRoot),
      readRepositoryReplicaDivergence(input.repositoryRoot),
      readDocumentFreshnessAttention(input.repositoryRoot, observedAt),
      captureRead,
      readKnowledgeConvergenceAttention(input.repositoryRoot).catch(() => null),
      readHeldEffectsWithRepositoryHold(input.repositoryRoot),
      readWakeChannelAttention(input.repositoryRoot, storage.events),
      readStoreUpkeepIssues(input.repositoryRoot, checkoutRoot, observedAt),
      readStaleGitIndexLock(input.repositoryRoot),
      listKeptSaves(input.repositoryRoot).catch(() => null),
      observeCliResidents(),
      readForeignWorktrees(input.repositoryRoot, storage.manifest.projectId),
      readSkippedKnowledgeGitHooks(input.repositoryRoot),
      readLinkedWorktreeHooks(input.repositoryRoot),
      readStructuralConceptsNearBound(input.repositoryRoot),
      readGitPushVerifySkipped(input.repositoryRoot, observedAt).catch(() => null),
      readRepositoryRuleSetMisses(input.repositoryRoot, observedAt).catch(() => null),
      readHookDeliveryAttention(input.repositoryRoot),
      readSessionBlockRecord(input.repositoryRoot).catch(() => null),
      readOwnerRuleAttention(input.repositoryRoot, observedAt),
      readBackgroundStepAttention(input.repositoryRoot, observedAt, captureRead),
      presentCleanupReport(conversationCleanupReportPath()).catch(() => null),
      unseenSetAsideReports(hostedLaunchRecordsPath()).catch(() => null),
      readKnowledgeProposalAttention(input.repositoryRoot, checkoutRoot, observedAt).catch(
        () => null,
      ),
      readWorkAttention(storage, input.repositoryRoot, observedAt),
    ]);
    const health = input.cachedSourcesOnly
      ? undefined
      : await readRepositoryHealth({
          root: input.repositoryRoot,
          repositoryRevision: repository.revision,
          now: observedAt,
        });
    const knowledgeCycleSlot = await readKnowledgeCycleSlot(observedAt);
    // ADR-0852 decision 7: only an owner-facing report marks a window shown, and it does so once
    // the report is made, so nothing that can fail may follow this.
    return await reportUnshownStops(
      input.repositoryRoot,
      observedAt,
      !input.cachedSourcesOnly,
      (unshownStops) =>
        createOperatingAttentionReport({
          projectId: storage.manifest.projectId,
          workstream: workstream.snapshot,
          workstreamCoverage: workstream.coverage,
          workstreamFreshness: workstream.freshness,
          canonicalization,
          // ADR-0602: a service that cannot be woken by a change is attention, never silent.
          knowledgeLifecycle:
            lifecycle.coverage === "unavailable"
              ? lifecycle
              : {
                  ...lifecycle,
                  issues: [
                    ...lifecycle.issues,
                    ...(replica.status === "invalid" ? [replica.issue] : []),
                    ...wakeChannel,
                    ...storeUpkeep,
                  ],
                },
          repositoryReplicaDivergence: replica.status === "observed" ? replica.divergence : null,
          documentFreshness,
          instructionCapture,
          knowledgeConvergence: convergence,
          heldEffects,
          knowledgeProposals,
          staleGitIndexLock: gitIndexLock,
          keptSaves,
          ...work,
          foreignWorktrees,
          skippedGitHooks,
          linkedWorktreeHooks,
          structuralConceptsNearBound: conceptsNearBound,
          gitPushVerifySkipped,
          repositoryRuleSetMisses,
          hookDeliveries,
          sessionBlock,
          ...ownerRules,
          ...backgroundSteps,
          conversationCleanup,
          setAsideLaunchRecords,
          unshownStops,
          cliResidents,
          checkSlots: readCheckSlotSnapshot(observedAt),
          knowledgeCycleSlot,
          observedAt,
          ...(health === undefined ? {} : { health }),
        }),
    );
  } finally {
    await storage.close();
  }
};
