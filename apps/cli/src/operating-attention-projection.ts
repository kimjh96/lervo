import type { OwnerRuleTurnAttentionItem } from "./turn-judgment-attention.js";
import type { DenialEffectAttentionItem } from "./denial-effect-attention.js";
import {
  skippedGitHookAttentionItems,
  type SkippedKnowledgeGitHook,
} from "./knowledge-git-hook-attention.js";
import { structuralConceptAttentionItems } from "./structural-concept-attention.js";
import type {
  ConversationLanguageMismatchAttentionItemV1,
  EveryReplyRulesLargeAttentionItemV1,
  KnowledgeLifecycleAttentionItemV1,
  KnowledgeStopUnshownAttentionItemV1,
  OperatingAttentionItemV1,
  OperatingAttentionReportV1,
  RepositoryReplicaDivergenceAttentionItemV1,
  OwnerRuleUnenforcedAttentionItemV1,
} from "@lervo/application-contract";
import {
  canonicalJson,
  sha256,
  STALE_WORKSTREAM_INSTRUCTION,
  workstreamApprovalConsequence,
  type CanonicalizationCandidateInspection,
  type StructuralConceptNearBound,
  type WorkstreamFreshness,
} from "@lervo/repository-knowledge";
import type { CheckSlotSnapshot } from "@lervo/node-work-admission";
import type {
  AgentMemoryStepFailure,
  StaleGitIndexLock,
} from "@lervo/repository-knowledge-runtime";
import type { WorkstreamSnapshot } from "@lervo/schemas";
import type { RepositoryReplicaOpenDivergence } from "@lervo/sync";

import {
  documentFreshnessAttentionItems,
  type DocumentFreshnessAttentionInput,
} from "./document-freshness-attention.js";
import { heldEffectAttentionItems, type HeldEffect } from "./held-effect-debt.js";
import { knowledgeProposalAttentionItems } from "./knowledge-proposal-attention.js";
import { gitIndexLockAttentionItems } from "./git-index-lock-attention.js";
import { agentMemoryStepAttentionItems } from "./agent-memory-step-attention.js";
import { knowledgeObserverAttentionItems } from "./knowledge-observer-attention.js";
import { turnSettlementAttentionItems } from "./turn-settlement-attention.js";
import type { TerminalTurnSettlementFailure } from "./terminal-turn-settlement-failures.js";
import type { KnowledgeObserverFailure } from "./knowledge-observer-failures.js";
import type { DetachedRunReading } from "./detached-run-failures.js";
import { agentMemoryUnattributedAttentionItems } from "./agent-memory-unattributed-attention.js";
import { gitPushVerifySkippedAttentionItems } from "./git-push-verify-skipped-attention.js";
import { repositoryRuleSetMissedAttentionItems } from "./repository-rule-set-attention.js";
import { sessionBlockAttentionItems } from "./session-block-attention.js";
import type { SessionBlockRecord } from "./session-block-size.js";
import type { RepositoryRuleSetMiss } from "./repository-rule-set-misses.js";
import type { GitPushVerifySkippedAttempt } from "./push-verify-skipped.js";
import type { AgentMemoryUnattributed } from "./memory-session-agent.js";
import { workAttentionItems, type WorkAttention } from "./work-attention-items.js";
import {
  foreignWorktreeAttentionItems,
  type ForeignWorktree,
} from "./workspace-worktree-attention.js";
import { checkSlotAttentionItems } from "./check-slot-attention.js";
import { cliResidentAttentionItems } from "./cli-resident-attention.js";
import { conversationCleanupAttentionItems } from "./conversation-cleanup-attention.js";
import type { ReportReading } from "./conversation-cleanup-report.js";
import type { CliResidentObservation } from "./cli-resident-inspection.js";
import {
  instructionCaptureAttentionItems,
  type InstructionCaptureAttentionInput,
} from "./instruction-capture-attention.js";
import {
  knowledgeConvergenceAttentionItems,
  type KnowledgeConvergenceAttentionInput,
} from "./knowledge-convergence-attention.js";
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";
import { attributeOperatingAttention } from "./operating-attention-ownership.js";
import { canonicalizationItem } from "./canonicalization-attention.js";

const MAXIMUM_ATTENTION_ITEMS = 256;

function replicaDivergenceItem(
  divergence: RepositoryReplicaOpenDivergence,
): RepositoryReplicaDivergenceAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "repository_replica_divergence",
    itemId: `repository_replica_divergence_${divergence.divergenceId.slice("sha256:".length, "sha256:".length + 24)}`,
    state: "lervo_debt",
    replicaId: divergence.replicaId,
    divergenceId: divergence.divergenceId,
    reason: divergence.reason,
    conflictPathCount: divergence.conflictPathCount,
    conflictPaths: [...divergence.conflictPaths],
    openedAt: divergence.openedAt,
    actionOwner: "agent",
    requiresUserAction: false,
    blocking: false,
    instruction: `The replica coordinator saves the losing side of replica ${divergence.replicaId} to a lervo/replica-backup branch on that side's host, records the notice, and applies the configured side on its next cycle; lervo-node repository-replica restore puts the saved side back and holds the repository. A repository the owner holds stays divergent until lervo repository release.`,
  };
}

const STALE_INSTRUCTION = `${STALE_WORKSTREAM_INSTRUCTION} Inspect it with lervo workstream current.`;

/**
 * Current workstream items carry the snapshot's authority framing. Stale items are owned by the
 * agent for re-verification: never blocking, never requiring user action, never a directive.
 */
function workstreamAttentionItems(
  workstream: WorkstreamSnapshot,
  stale: boolean,
): OperatingAttentionItemV1[] {
  return [
    ...(workstream.pendingDecisions ?? []).map((decision): OperatingAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "workstream_decision",
      itemId: decision.decisionId,
      state: stale ? "stale" : "pending",
      consequence: "unclassified",
      decisionId: decision.decisionId,
      question: decision.question,
      choices: decision.choices.map((choice) => ({ ...choice })),
      recommendedChoiceId: decision.recommendedChoiceId,
      // ADR-0561: the principal proxy settles a recorded decision; it never waits for the owner.
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: !stale && decision.blocking,
      instruction: stale
        ? STALE_INSTRUCTION
        : `Settle workstream decision ${decision.decisionId} within the operating mandate through a workstream update.`,
    })),
    ...(workstream.pendingApprovals ?? []).map((approval): OperatingAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "workstream_approval",
      itemId: approval.approvalId,
      state: stale ? "stale" : "lervo_debt",
      consequence: workstreamApprovalConsequence(approval.kind),
      approvalId: approval.approvalId,
      approvalKind: approval.kind,
      summary: approval.summary,
      bindingHash: approval.bindingHash,
      // ADR-0561: a recorded approval is Lervo debt the working agent settles itself.
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction: stale
        ? STALE_INSTRUCTION
        : `Lervo debt: cross-check ${approval.approvalId}, make it reversible, apply it against its exact binding hash, report it, and remove it from the workstream.`,
    })),
    ...workstream.blockers.map((summary, blockerIndex): OperatingAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "workstream_blocker",
      itemId: `workstream_blocker_${sha256(summary).slice("sha256:".length, "sha256:".length + 24)}`,
      state: stale ? "stale" : "blocked",
      blockerIndex,
      summary,
      actionOwner: stale ? "agent" : "unassigned",
      requiresUserAction: false,
      blocking: !stale,
      instruction: stale
        ? STALE_INSTRUCTION
        : "Inspect the blocker against current repository evidence before assigning an action owner.",
    })),
  ];
}

function ordered(items: OperatingAttentionItemV1[]): OperatingAttentionItemV1[] {
  return items.sort((left, right) => {
    const user = Number(right.requiresUserAction) - Number(left.requiresUserAction);
    if (user !== 0) return user;
    const blocking = Number(right.blocking) - Number(left.blocking);
    if (blocking !== 0) return blocking;
    const kind = left.kind.localeCompare(right.kind);
    return kind === 0 ? left.itemId.localeCompare(right.itemId) : kind;
  });
}

/** ADR-0561: every lifecycle issue is agent work; Lervo cross-checks and applies plans. */
function lifecycleAttentionItems(lifecycle: {
  coverage: OperatingAttentionReportV1["coverage"]["knowledgeLifecycle"];
  issues: TerminalLifecycleInspection["issues"];
}): KnowledgeLifecycleAttentionItemV1[] {
  if (lifecycle.coverage === "unavailable") return [];
  return lifecycle.issues.map((issue) => ({
    schemaVersion: 1,
    kind: "knowledge_lifecycle",
    itemId: `knowledge_lifecycle_${sha256(canonicalJson(issue)).slice("sha256:".length, "sha256:".length + 24)}`,
    state: "action_required",
    issueCode: issue.code,
    detail: issue.detail ?? null,
    actionOwner: "agent",
    requiresUserAction: false,
    blocking: false,
    instruction: issue.command,
  }));
}

/** The sources one operating attention report projects; each optional source adds its items. */
export interface OperatingAttentionReportInput extends WorkAttention {
  projectId: string;
  workstream: WorkstreamSnapshot | null;
  /** Freshness of the current workstream; null only when no workstream exists. */
  workstreamFreshness: WorkstreamFreshness | null;
  canonicalization: {
    coverage: OperatingAttentionReportV1["coverage"]["canonicalization"];
    candidates: CanonicalizationCandidateInspection[];
  };
  knowledgeLifecycle: {
    coverage: OperatingAttentionReportV1["coverage"]["knowledgeLifecycle"];
    issues: TerminalLifecycleInspection["issues"];
  };
  /** The open divergence the local replica receipt projects, when replication is configured. */
  repositoryReplicaDivergence?: RepositoryReplicaOpenDivergence | null;
  /** ADR-0463 freshness candidates, applies, and the blocked window; null when unreadable. */
  documentFreshness?: DocumentFreshnessAttentionInput | null;
  /** ADR-0467 instruction candidates and held owner decisions; null when unreadable. */
  instructionCapture?: InstructionCaptureAttentionInput | null;
  /** ADR-0466 ownership and publication state; null when unreadable. */
  knowledgeConvergence?: KnowledgeConvergenceAttentionInput | null;
  /** ADR-0561 foreground effects Lervo holds as its own debt. */
  heldEffects?: readonly HeldEffect[];
  /** ADR-0687 aged document proposals and an unchecked proposal gate; null when unreadable. */
  knowledgeProposals?: Parameters<typeof knowledgeProposalAttentionItems>[0];
  /** A Git index lock no Git command holds; every Lervo commit fails until the owner removes it. */
  staleGitIndexLock?: StaleGitIndexLock | null;
  /** Hosted workspaces whose worktree path holds what the repository does not list. */
  foreignWorktrees?: readonly ForeignWorktree[] | null;
  /** ADR-0687: Git hook paths where Lervo installed nothing, leaving the user's arrangement. */
  skippedGitHooks?: readonly SkippedKnowledgeGitHook[] | null;
  /** Structural concepts past 75% of the concept registry's bound, still written and read. */
  structuralConceptsNearBound?: readonly StructuralConceptNearBound[] | null;
  /** ADR-0704: agents' pushes without Git's hooks that the provider hook refused in the last day. */
  gitPushVerifySkipped?: readonly GitPushVerifySkippedAttempt[] | null;
  /** ADR-0719: hooks that found the built set of the rules for every action unusable. */
  repositoryRuleSetMisses?: readonly RepositoryRuleSetMiss[] | null;
  /** ADR-0728: the newest hosted launch's session block measure and provider support. */
  sessionBlock?: SessionBlockRecord | null;
  /**
   * ADR-0728 and ADR-0729: the endings' size notice and the conversation language check; null
   * when they could not be read.
   */
  everyReply?:
    | readonly (ConversationLanguageMismatchAttentionItemV1 | EveryReplyRulesLargeAttentionItemV1)[]
    | null;
  /** ADR-0738: turn judgments' confirmed violations and unfinished judgments; null when unread. */
  ownerRuleTurns?: readonly OwnerRuleTurnAttentionItem[] | null;
  /** ADR-0743: owner rules in force that no machine point checks; null when the store is unread. */
  ownerRuleUnenforced?: readonly OwnerRuleUnenforcedAttentionItemV1[] | null;
  /** ADR-0761: effects the hook missed, and agent turns not audited whole; null when unread. */
  denialEffects?: readonly DenialEffectAttentionItem[] | null;
  /** ADR-0693: hooks that could not tell the agent because the launch records did not read. */
  agentMemoryUnattributed?: AgentMemoryUnattributed | null;
  /** Memory upkeep steps whose latest run failed; null when the record did not read. */
  agentMemoryStepFailures?: readonly AgentMemoryStepFailure[] | null;
  /** pli_85ab3e21: knowledge observer steps whose latest run failed, or an unreadable record. */
  knowledgeObserverFailures?: DetachedRunReading<KnowledgeObserverFailure["step"]> | null;
  /** pli_47954897: turn settlement worker steps whose latest run failed, or an unreadable record. */
  turnSettlementFailures?: DetachedRunReading<TerminalTurnSettlementFailure["step"]> | null;
  /** ADR-0700: the report of closed conversations; null when it could not be inspected. */
  conversationCleanup?: ReportReading | null;
  /** ADR-0852 decision 7: stop windows that ended unshown and wait to be shown once. */
  unshownStops?: readonly KnowledgeStopUnshownAttentionItemV1[] | null;
  /** ADR-0685: live residents that run another CLI version than the installed one. */
  cliResidents?: CliResidentObservation | null;
  /** ADR-0717: the host check slots; null when this host never used them or they do not read. */
  checkSlots?: CheckSlotSnapshot | null;
  workstreamCoverage?: OperatingAttentionReportV1["coverage"]["workstream"];
  health?: OperatingAttentionReportV1["health"];
  observedAt: Date;
}

export function createOperatingAttentionReport(
  input: OperatingAttentionReportInput,
): OperatingAttentionReportV1 {
  const workstreamItems =
    input.workstream === null
      ? []
      : workstreamAttentionItems(input.workstream, input.workstreamFreshness?.status === "stale");
  const candidateItems = input.canonicalization.candidates.flatMap((candidate) => {
    const item = canonicalizationItem(candidate);
    return item === null ? [] : [item];
  });
  const lifecycleItems = lifecycleAttentionItems(input.knowledgeLifecycle);
  const replicaItems =
    input.repositoryReplicaDivergence === undefined || input.repositoryReplicaDivergence === null
      ? []
      : [replicaDivergenceItem(input.repositoryReplicaDivergence)];
  const allItems = ordered([
    ...new Map(
      [
        ...workstreamItems,
        ...candidateItems,
        ...lifecycleItems,
        ...replicaItems,
        ...(input.documentFreshness === undefined || input.documentFreshness === null
          ? []
          : documentFreshnessAttentionItems(input.documentFreshness)),
        ...(input.instructionCapture === undefined || input.instructionCapture === null
          ? []
          : instructionCaptureAttentionItems(input.instructionCapture)),
        ...(input.knowledgeConvergence === undefined || input.knowledgeConvergence === null
          ? []
          : knowledgeConvergenceAttentionItems(input.knowledgeConvergence)),
        ...heldEffectAttentionItems(input.heldEffects ?? []),
        ...knowledgeProposalAttentionItems(input.knowledgeProposals),
        ...gitIndexLockAttentionItems(input.staleGitIndexLock),
        ...foreignWorktreeAttentionItems(input.foreignWorktrees),
        ...skippedGitHookAttentionItems(input.skippedGitHooks),
        ...structuralConceptAttentionItems(input.structuralConceptsNearBound),
        ...gitPushVerifySkippedAttentionItems(input.gitPushVerifySkipped),
        ...repositoryRuleSetMissedAttentionItems(input.repositoryRuleSetMisses),
        ...sessionBlockAttentionItems(input.sessionBlock),
        ...(input.everyReply ?? []),
        ...(input.ownerRuleTurns ?? []),
        ...(input.ownerRuleUnenforced ?? []),
        ...(input.denialEffects ?? []),
        ...agentMemoryUnattributedAttentionItems(input.agentMemoryUnattributed, input.observedAt),
        ...agentMemoryStepAttentionItems(input.agentMemoryStepFailures, input.observedAt),
        ...knowledgeObserverAttentionItems(input.knowledgeObserverFailures, input.observedAt),
        ...turnSettlementAttentionItems(input.turnSettlementFailures, input.observedAt),
        ...conversationCleanupAttentionItems(
          input.conversationCleanup,
          input.projectId,
          input.observedAt,
        ),
        ...(input.unshownStops ?? []),
        ...cliResidentAttentionItems(input.cliResidents),
        ...checkSlotAttentionItems(input.checkSlots, input.observedAt),
        ...workAttentionItems(input),
      ].map((item) => [item.itemId, attributeOperatingAttention(item, input.observedAt)]),
    ).values(),
  ]);
  const items = allItems.slice(0, MAXIMUM_ATTENTION_ITEMS);
  const digestInput = {
    projectId: input.projectId,
    workstream:
      input.workstream === null
        ? null
        : {
            workstreamId: input.workstream.workstreamId,
            revision: input.workstream.revision,
          },
    coverage: {
      workstream: input.workstreamCoverage ?? (input.workstream === null ? "missing" : "current"),
      documentFreshness:
        input.documentFreshness == null ? ("unavailable" as const) : ("complete" as const),
      instructionCapture:
        input.instructionCapture == null ? ("unavailable" as const) : ("complete" as const),
      knowledgeConvergence:
        input.knowledgeConvergence == null ? ("unavailable" as const) : ("complete" as const),
      canonicalization: input.canonicalization.coverage,
      knowledgeLifecycle: input.knowledgeLifecycle.coverage,
    },
    items,
    ...(input.health === undefined ? {} : { health: input.health }),
  };
  return {
    schemaVersion: 1,
    kind: "operating_attention.report",
    projectId: input.projectId,
    workstream: digestInput.workstream,
    observedAt: input.observedAt.toISOString(),
    reportDigest: sha256(canonicalJson(digestInput)),
    status:
      items.length === 0 &&
      input.canonicalization.coverage === "complete" &&
      input.knowledgeLifecycle.coverage !== "unavailable" &&
      (input.health === undefined ||
        Object.values(input.health.measures).every(
          (measure) => measure.status === "within_target" && measure.coverage === "complete",
        ))
        ? "current"
        : "action_required",
    coverage: digestInput.coverage,
    summary: {
      totalCount: allItems.length,
      truncatedCount: allItems.length - items.length,
      blockingCount: allItems.filter((item) => item.blocking).length,
      userActionCount: allItems.filter((item) => item.requiresUserAction).length,
      staleCount: allItems.filter((item) => item.state === "stale").length,
      byKind: Object.fromEntries(
        [...new Set(allItems.map((item) => item.kind))].map((kind) => {
          const group = allItems.filter((item) => item.kind === kind);
          return [
            kind,
            {
              totalCount: group.length,
              userActionCount: group.filter((item) => item.requiresUserAction).length,
            },
          ];
        }),
      ),
    },
    items,
    limitations: [
      "This report is a read-only projection and grants no review, approval, write, provider, or external-effect authority.",
      "A prepared attention item does not prove that a provider or user received, understood, acknowledged, or acted on it.",
      "Unavailable source coverage is unknown, not current or empty.",
    ],
    ...(input.health === undefined ? {} : { health: input.health }),
  };
}
