import type {
  AgentMemoryStepFailedAttentionItemV1,
  AgentMemoryUnattributedAttentionItemV1,
} from "./agent-memory-attention.js";
import type { GitPushVerifySkippedAttentionItemV1 } from "./git-push-attention.js";
import type { LinkedWorktreeHooksOutdatedAttentionItemV1 } from "./linked-worktree-hook-attention.js";
import type { KnowledgeObserverFailedAttentionItemV1 } from "./knowledge-observer-attention.js";
import type { TurnSettlementFailedAttentionItemV1 } from "./turn-settlement-attention.js";
import type { KnowledgeLifecycleRecordingFailedAttentionItemV1 } from "./knowledge-lifecycle-recording-attention.js";
import type { OwnerTurnStepFailedAttentionItemV1 } from "./owner-turn-step-attention.js";
import type {
  TurnLeftUncheckedAttentionItemV1,
  UncheckedTurnsUnreadableAttentionItemV1,
} from "./unchecked-turn-attention.js";
import type { InstructionCaptureSourceUnreadableAttentionItemV1 } from "./capture-source-attention.js";
import type { DetachedRunRecordUnreadableAttentionItemV1 } from "./detached-run-attention.js";
import type { PrivateRecordsSetAsideAttentionItemV1 } from "./private-record-attention.js";
import type { HookDeliveryUnfinishedAttentionItemV1 } from "./hook-delivery-attention.js";
import type { RepositoryRuleSetMissedAttentionItemV1 } from "./repository-rule-set-attention.js";
import type {
  SessionBlockLargeAttentionItemV1,
  SessionBlockUncheckedAttentionItemV1,
  SessionBlockUnsupportedAttentionItemV1,
} from "./session-block-attention.js";
import type {
  ConversationLanguageMismatchAttentionItemV1,
  EveryReplyRulesLargeAttentionItemV1,
} from "./every-reply-attention.js";
import type {
  OwnerRuleViolatedAttentionItemV1,
  OwnerRuleRepeatedAttentionItemV1,
  RuleComplianceUncheckedAttentionItemV1,
  TurnJudgmentsUnreadableAttentionItemV1,
} from "./owner-rule-turn-attention.js";
import type { CitedSectionDivergedAttentionItemV1 } from "./cited-section-attention.js";
import type { OwnerTurnsTooLongAttentionItemV1 } from "./long-owner-turns-attention.js";
import type { OwnerTurnsUnreadAttentionItemV1 } from "./unread-owner-turns-attention.js";
import type { OwnerRuleUnenforcedAttentionItemV1 } from "./owner-rule-enforcement-attention.js";
import type {
  DenialEffectsUnauditedAttentionItemV1,
  OwnerRuleDenialMissedAttentionItemV1,
} from "./owner-rule-denial-effect-attention.js";
import type { HeavyCheckQueueAttentionItemV1 } from "./heavy-check-attention.js";
import type {
  KnowledgeCycleSlotAttentionItemV1,
  KnowledgeCycleSlotUnreadableAttentionItemV1,
} from "./knowledge-cycle-slot-attention.js";
import type {
  ConversationCleanupDegradedAttentionItemV1,
  ConversationsCleanedAttentionItemV1,
  ConversationsUnrecoverableAttentionItemV1,
} from "./conversation-cleanup-attention.js";
import type { LaunchRecordsSetAsideAttentionItemV1 } from "./launch-records-attention.js";
import type {
  KnowledgeStopUnshownAttentionItemV1,
  KnowledgeStopUnshownUnreadableAttentionItemV1,
} from "./knowledge-stop-attention.js";
import type {
  WorkForOwnerAttentionItemV1,
  WorkLedgerFoldUnkeptAttentionItemV1,
  WorkRecordsUnavailableAttentionItemV1,
  TurnsWaitForMemoryAttentionItemV1,
  WorkRecordsUnmovedAttentionItemV1,
} from "./work-attention.js";

export type OperatingAttentionActionOwnerV1 =
  "agent" | "reviewer" | "user" | "unassigned" | "host resident";

export interface OperatingAttentionItemBaseV1 {
  schemaVersion: 1;
  itemId: string;
  actionOwner: OperatingAttentionActionOwnerV1;
  requiresUserAction: boolean;
  blocking: boolean;
  instruction: string;
  /** Original source guidance retained for inspection when ownership is reframed. */
  recordedInstruction?: string;
  /** Additive ADR-0535 attribution; absent on older readers and fixtures. */
  attribution?: import("./repository-health.js").RepositoryHealthAttentionV1;
}

/**
 * Consequence class of a workstream approval or decision. Every class is consequential; a decision
 * has no structured class and is `unclassified`. Free text is never classified.
 */
export type WorkstreamItemConsequenceV1 =
  "repository_write" | "deployment" | "external_effect" | "unclassified";

/**
 * Workstream items become `stale` when the snapshot is older than the configured age or its
 * recorded repository HEAD is too far behind. A stale item is never blocking, never requires user
 * action, and instructs re-verification instead of presentation as current.
 */
export interface WorkstreamDecisionAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "workstream_decision";
  state: "pending" | "stale";
  consequence: WorkstreamItemConsequenceV1;
  decisionId: string;
  question: string;
  choices: Array<{ choiceId: string; label: string; consequence: string }>;
  recommendedChoiceId: string | null;
}

/**
 * A pending approval a stored workstream snapshot still records (ADR-0561). New snapshots cannot
 * declare one; a recorded one is Lervo debt the working agent settles by cross-checking the effect,
 * making it reversible, and reporting it, never an owner approval.
 */
export interface WorkstreamApprovalAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "workstream_approval";
  state: "lervo_debt" | "stale";
  consequence: WorkstreamItemConsequenceV1;
  approvalId: string;
  approvalKind: "repository_bytes" | "managed_write" | "external_action" | "deployment";
  summary: string;
  bindingHash: string;
}

export interface WorkstreamBlockerAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "workstream_blocker";
  state: "blocked" | "stale";
  blockerIndex: number;
  summary: string;
}

export interface CanonicalizationAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "canonicalization_review";
  /** `lervo_debt`: the reviewer deferred the candidate twice, so Lervo holds it (ADR-0561). */
  state: "candidate" | "pending" | "stale" | "lervo_debt";
  candidateId: string;
  candidateHash: string;
  sourcePaths: string[];
  responsibilities: Array<
    | "behavioral_instruction"
    | "architecture_or_specification"
    | "product_or_decision"
    | "executable_verification"
    | "mutable_continuation"
  >;
  recommendedRoots: string[];
  outcomeKind: "no_durable_change" | "canonical_update" | "review_draft" | null;
  proposedTargetPaths: string[];
  hasProposedContent: boolean;
  createdAt: string;
}

export interface KnowledgeLifecycleAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_lifecycle";
  state: "action_required";
  issueCode: string;
  detail: string | null;
}

/** One open repository replica divergence identity (ADR-0456); at most one per replica. */
/**
 * A replica divergence the coordinator has not settled yet (ADR-0561): it saves the losing side to
 * a backup branch and prefers the configured side itself, so an open one is Lervo debt.
 */
export interface RepositoryReplicaDivergenceAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "repository_replica_divergence";
  state: "lervo_debt";
  replicaId: string;
  divergenceId: string;
  reason: "no_common_history" | "conflicting_paths" | "merge_unavailable";
  conflictPathCount: number;
  conflictPaths: string[];
  openedAt: string;
}

/**
 * A verified document freshness candidate Lervo still holds (ADR-0463, ADR-0561): its required
 * cross-check waits for Lervo's retry, or the rest of a partial apply waits for it. It is Lervo
 * debt shown with its age, never owner work.
 */
export interface DocumentFreshnessCandidateAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "document_freshness_candidate";
  state: "lervo_debt";
  candidateId: string;
  documentPath: string;
  priorityClass: "safety" | "entrypoint" | "canonical" | "other";
  changeClasses: Array<"factual_reference" | "statement" | "safety_or_policy" | "archive">;
  hunkCount: number;
  /** Why Lervo holds it: the cross-check's unavailable reason, or `legacy_owner_authority`. */
  heldReason: string;
  retryAt: string | null;
  createdAt?: string;
}

/** Informational notice of an apply; it resolves on acknowledgement or after 24 hours. */
export interface DocumentFreshnessAppliedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "document_freshness_applied";
  state: "applied" | "partially_applied";
  candidateId: string;
  documentPath: string;
  approvalSource: "lervo_managed" | "principal_mandate" | "owner";
  commitHash: string | null;
  revertInstruction: string;
}

/**
 * Lervo debt of the freshness loop (ADR-0561), held with backoff and never owner work: five
 * attempts today produced no verified candidate, so generation pauses; or a finding's candidate and
 * its single regeneration both met cross-check disagreement, both left the value undetermined, or a
 * candidate exhausted its token budget.
 */
export interface DocumentFreshnessBlockedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "document_freshness_blocked";
  state: "lervo_debt";
  reasonCode:
    | "zero_success_window"
    | "usage_unavailable"
    | "cross_check_disagreement_repeated"
    | "freshness_evidence_undetermined"
    | "budget_exceeded";
  documentPath: string | null;
  attempts: number;
  since: string;
  retryAt: string;
}

/**
 * A stored owner rule the resident has not applied yet (ADR-0467, ADR-0561). It is Lervo's own
 * work and never waits for the owner; `title` is the normalized rule title, never the owner's words.
 */
export interface DurableInstructionCandidateAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "durable_instruction_candidate";
  state: "pending_apply";
  candidateId: string;
  candidateHash: string;
  captureSource: "terminal_prompt" | "conversation" | "explicit_intake";
  title: string;
  targetPath: string;
  createdAt?: string;
}

/**
 * Lervo's own held capture debt (ADR-0467, ADR-0561): a decision the owner stated that Lervo has
 * not documented yet, or a captured rule the independent cross-check rejected. Never owner work.
 */
export interface CapturedDecisionAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "captured_decision";
  state: "lervo_debt";
  heldKind: "decision" | "cross_check_disagreement";
  captureId: string;
  captureSource: "terminal_prompt" | "conversation";
  title: string;
  capturedAt: string;
}

/**
 * Texts given to sessions in a terminal, of which nothing proves that the owner wrote them (ADR-0700).
 * None is read for a rule; only their number is kept. It leaves a day after the last one.
 */
/**
 * The owner's words that waited for the app to say whether their agent got them, and were given up
 * past seven days or 64 held, so they became no rule candidate (ADR-0700). It leaves a day after the
 * last one.
 */
export interface OwnerWordsDroppedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "owner_words_dropped";
  state: "informational";
  count: number;
  since: string;
}

export interface TerminalTextsUnreadAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "terminal_texts_unread";
  state: "informational";
  count: number;
  since: string;
}

/**
 * ADR-0467: owner turns are queued on this host and cannot be settled yet, by reason: the host has
 * no background-work authority (no active delegation for its provider), or stored content they need
 * did not open. One item per host and reason. ADR-0561: this is Lervo debt shown with its age, not
 * an owner task.
 */
export interface InstructionCaptureBlockedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "instruction_capture_blocked";
  state: "lervo_debt";
  reasonCode: "knowledge_authority_unavailable" | "knowledge_content_unread_now";
  queuedCount: number;
  since: string;
}

/**
 * A foreground effect Lervo held instead of applying (ADR-0561): an upgrade stage whose
 * cross-check disagreed, could not run, or did not verify after a restored backup, a capability
 * package whose stronger check disagreed, or a provider transcript a rotated session continues that
 * could not be removed (ADR-0821). Lervo debt shown with its age, never owner work.
 */
export interface HeldEffectAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "held_effect";
  state: "lervo_debt";
  effect:
    | "upgrade_knowledge"
    | "upgrade_terminal_integration"
    | "capability_install"
    | "repository_hold"
    | "provider_transcript_removal";
  /** A plan ID, a capability coordinate, or a provider session digest; never a path or content. */
  subject: string;
  /** `owner_hold` and `owner_restored` are the owner's own holds; the rest are Lervo debt. */
  reasonCode:
    | "cross_check_disagreement_repeated"
    | "stronger_check_disagreement"
    | "cross_check_unavailable"
    | "verification_failed"
    | "user_owned_content"
    | "paths_uncommitted"
    | "commit_unavailable"
    | "removal_failed"
    | "session_processes_unread"
    | "owner_hold"
    | "owner_restored";
  attempts: number;
  since: string;
}

/**
 * ADR-0687: stored document proposals pending in this checkout for 7 days or more, which no pull
 * request has applied or declined (`knowledge_proposal_aged`). Lervo debt with the count and the
 * oldest one's time, never owner work; the commit gate and a prompt hand each to one agent at a time. One item.
 */
export interface KnowledgeProposalAgedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_proposal_aged";
  state: "lervo_debt";
  reasonCode: "knowledge_proposal_aged";
  count: number;
  /** When the oldest aged proposal was stored. */
  since: string;
}

/**
 * pli_b0304b57: a store migration from the checkout's own base committed its cleanup locally, and
 * documents the owner owns still link to files it moved. Lervo changed none of them: the rewritten
 * links wait in a proposal per document, which the owner applies or declines. One item.
 */
export interface KnowledgeLinksProposedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_links_proposed";
  state: "action_required";
  reasonCode: "knowledge_links_proposed";
  planId: string;
  /** Repository paths of the owner's documents whose proposals wait. */
  documents: string[];
  /** When the oldest of those proposals was stored. */
  since: string;
}

/**
 * ADR-0687: a proposal check at the commit gate or a prompt that could not finish, because the
 * launch records, the store, its writer, or Git did not answer in time. Nothing was offered and
 * nothing passed as checked; the item stays until a later check finishes. One item.
 */
export interface KnowledgeProposalUncheckedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_proposal_unchecked";
  state: "lervo_debt";
  /** A closed code, such as `knowledge_store_unreadable` or `knowledge_proposal_check_timed_out`. */
  reasonCode: string;
  /** Checks that did not finish since the last one that did. */
  count: number;
  since: string;
}

/**
 * A Git index lock no Git command holds: empty, older than ten minutes, while no `git` process
 * runs. Every Lervo commit in the repository fails until it is gone, and it never clears by
 * itself. The lock belongs to the owner's repository, so Lervo never deletes it; the instruction
 * names the exact file to remove. One item per checkout.
 */
export interface GitIndexLockStaleAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "git_index_lock_stale";
  state: "action_required";
  /** Relative to the repository root when inside it, otherwise absolute. */
  path: string;
  ageSeconds: number;
  /** The lock's last modification time. */
  since: string;
}

/**
 * A person's save that Lervo kept beside a newer one: the file was saved twice while Lervo was
 * writing it. Only the person knows which text they need, so the item stays until they delete the
 * kept file. One item per kept file.
 */
export interface KnowledgeSaveKeptAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_save_kept";
  state: "action_required";
  /** The kept file, relative to the repository root. */
  path: string;
  /** The file it was saved to, relative to the repository root. */
  savedPath: string;
  /** When Lervo kept it. */
  since: string;
}

/**
 * A directory that stands where a hosted conversation's worktree was made, and that the
 * repository does not list as a worktree (Lervo ADE rooms, "A session's worktree"). Turns and
 * joins that need the worktree fail with `workspace_worktree_foreign` while it stands, and Lervo
 * prepares no second workspace beside it, because the directory may hold an agent's work. Only
 * the owner restores or moves it. One item per workspace of this project, at most 16.
 */
export interface WorkspaceWorktreeForeignAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "workspace_worktree_foreign";
  state: "action_required";
  /** The directory: an absolute path on this host. */
  path: string;
  /** The conversation's workspace, or a member's workspace of a conversation. */
  workspaceId: string;
}

/**
 * ADR-0687 and owner rule `rule_9e8793dd03de606e27251917`: a Git hook path where Lervo installed
 * nothing, because a hook of the user's is there or `core.hooksPath` names a directory Lervo does
 * not own. Lervo neither moves nor wraps it, and relies on the provider hook there, so a person's
 * commits and pushes in that repository go unrecorded and an agent session's are held only where
 * its provider hook runs. Nothing is the owner's to do. One item per hook, at most two.
 */
export interface GitHookSkippedUserOwnedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "git_hook_skipped_user_owned";
  state: "observed";
  hook: "pre-commit" | "pre-push";
  /** The hook file, or the `core.hooksPath` directory: an absolute path on this host. */
  path: string;
  reason: "user_owned_hook" | "foreign_hooks_path";
}

/**
 * A structural concept past 75% of the concept registry's 1 MiB bound. It is still written and
 * read; at the bound the knowledge compile refuses it, naming it. An index of every page grows
 * with the repository, so this names it while the document can still be reworked. One item per
 * concept; nothing is the owner's to do.
 */
export interface StructuralConceptNearBoundAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "structural_concept_near_bound";
  state: "observed";
  conceptId: string;
  /** The document the concept is of, repository-relative; null when its file does not say. */
  documentPath: string | null;
  bytes: number;
  boundBytes: number;
}

/**
 * ADR-0685: a live resident `lervo` process, such as `application serve`, that loaded another CLI
 * version than the one installed on this host. Node never reloads a running program, so it keeps
 * the older code until it restarts. It hosts the owner's work, so only the owner chooses when;
 * Lervo never stops it. One item per resident process; a resident without a readable record is
 * unknown and gets no item.
 */
export interface CliResidentStaleAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "cli_resident_stale";
  state: "action_required";
  resident: "application_serve" | "knowledge_worker" | "knowledge_host_worker" | "host_follow";
  /** A local process id on this host. */
  processId: number;
  runningVersion: string;
  installedVersion: string;
  /** When the resident started, as it recorded itself. */
  since: string;
  ageSeconds: number;
}

/**
 * ADR-0466: this host cannot prove it owns knowledge convergence, or a standalone host saw
 * another host's fresh knowledge commit. Convergence stays read-only until it is resolved. Under
 * ADR-0561 the resident retries the coordination itself, so the item is `lervo_debt`; only a
 * credential Lervo cannot create (`hub_unauthorized`, `token_file_unreadable`, `hub_forbidden`)
 * is `credentials_missing`, a notice that never blocks the stages that do not need it.
 */
export interface KnowledgeConvergenceOwnerAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_convergence_owner";
  state: "lervo_debt" | "credentials_missing";
  role: "unverifiable" | "contended";
  reason: string;
  /** The recorded Hub failure cause of an `unverifiable` verdict, such as `hub_forbidden`. */
  failureCode: string | null;
  /** The Hub's HTTP status for `failureCode`, when it answered with one. */
  httpStatus: number | null;
  holderLabel: string | null;
  observedAt: string;
}

/**
 * ADR-0466: publishing the owner's knowledge commits failed, or superseded commits stayed on the
 * branch; one item per failure code. ADR-0561: Lervo retries each itself (`lervo_debt`); only a
 * missing `gh` login is `credentials_missing`, a notice.
 */
export interface KnowledgePublicationAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_publication";
  state: "lervo_debt" | "credentials_missing";
  failureCode: string;
  detail: string | null;
  pullRequestUrl: string | null;
  occurrences: number;
  firstObservedAt: string;
}

/**
 * ADR-0469: a background knowledge continuity gap on this host, such as a delegation that will
 * lapse without a policy, a Hub that refuses coordination, or a checkout no resident reconciles.
 * It never blocks. Under ADR-0561 it never requires the user: continuity Lervo cannot restore
 * within the installed policy limits is `lervo_debt`, shown with its age and reason.
 */
export interface KnowledgeConvergenceContinuityAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_convergence_continuity";
  /** `credentials_missing`: Hub coordinates this host cannot use without a credential (ADR-0656). */
  state: "lervo_debt" | "observed" | "credentials_missing";
  findingCode: string;
  actor?: "provider admission";
  severity: "attention" | "lervo_debt";
  /** A closed cause code or a host label; never a path, URL, or message. */
  detail: string | null;
  observedAt: string | null;
}

export type OperatingAttentionItemV1 =
  | WorkstreamDecisionAttentionItemV1
  | WorkstreamApprovalAttentionItemV1
  | WorkstreamBlockerAttentionItemV1
  | CanonicalizationAttentionItemV1
  | KnowledgeLifecycleAttentionItemV1
  | RepositoryReplicaDivergenceAttentionItemV1
  | DocumentFreshnessCandidateAttentionItemV1
  | DocumentFreshnessAppliedAttentionItemV1
  | DocumentFreshnessBlockedAttentionItemV1
  | DurableInstructionCandidateAttentionItemV1
  | CapturedDecisionAttentionItemV1
  | CitedSectionDivergedAttentionItemV1
  | InstructionCaptureBlockedAttentionItemV1
  | TerminalTextsUnreadAttentionItemV1
  | OwnerTurnsTooLongAttentionItemV1
  | OwnerTurnsUnreadAttentionItemV1
  | OwnerWordsDroppedAttentionItemV1
  | HeldEffectAttentionItemV1
  | GitIndexLockStaleAttentionItemV1
  | KnowledgeSaveKeptAttentionItemV1
  | KnowledgeProposalAgedAttentionItemV1
  | KnowledgeProposalUncheckedAttentionItemV1
  | KnowledgeLinksProposedAttentionItemV1
  | WorkRecordsUnmovedAttentionItemV1
  | TurnsWaitForMemoryAttentionItemV1
  | WorkLedgerFoldUnkeptAttentionItemV1
  | AgentMemoryUnattributedAttentionItemV1
  | AgentMemoryStepFailedAttentionItemV1
  | KnowledgeObserverFailedAttentionItemV1
  | TurnSettlementFailedAttentionItemV1
  | KnowledgeLifecycleRecordingFailedAttentionItemV1
  | OwnerTurnStepFailedAttentionItemV1
  | TurnLeftUncheckedAttentionItemV1
  | UncheckedTurnsUnreadableAttentionItemV1
  | InstructionCaptureSourceUnreadableAttentionItemV1
  | DetachedRunRecordUnreadableAttentionItemV1
  | PrivateRecordsSetAsideAttentionItemV1
  | WorkspaceWorktreeForeignAttentionItemV1
  | GitHookSkippedUserOwnedAttentionItemV1
  | LinkedWorktreeHooksOutdatedAttentionItemV1
  | GitPushVerifySkippedAttentionItemV1
  | RepositoryRuleSetMissedAttentionItemV1
  | HookDeliveryUnfinishedAttentionItemV1
  | SessionBlockLargeAttentionItemV1
  | SessionBlockUnsupportedAttentionItemV1
  | SessionBlockUncheckedAttentionItemV1
  | ConversationLanguageMismatchAttentionItemV1
  | EveryReplyRulesLargeAttentionItemV1
  | OwnerRuleViolatedAttentionItemV1
  | OwnerRuleRepeatedAttentionItemV1
  | RuleComplianceUncheckedAttentionItemV1
  | TurnJudgmentsUnreadableAttentionItemV1
  | OwnerRuleUnenforcedAttentionItemV1
  | OwnerRuleDenialMissedAttentionItemV1
  | DenialEffectsUnauditedAttentionItemV1
  | StructuralConceptNearBoundAttentionItemV1
  | CliResidentStaleAttentionItemV1
  | HeavyCheckQueueAttentionItemV1
  | KnowledgeCycleSlotAttentionItemV1
  | KnowledgeCycleSlotUnreadableAttentionItemV1
  | KnowledgeConvergenceOwnerAttentionItemV1
  | KnowledgePublicationAttentionItemV1
  | KnowledgeConvergenceContinuityAttentionItemV1
  | ConversationsCleanedAttentionItemV1
  | ConversationsUnrecoverableAttentionItemV1
  | ConversationCleanupDegradedAttentionItemV1
  | LaunchRecordsSetAsideAttentionItemV1
  | KnowledgeStopUnshownAttentionItemV1
  | KnowledgeStopUnshownUnreadableAttentionItemV1
  | WorkForOwnerAttentionItemV1
  | WorkRecordsUnavailableAttentionItemV1;

export interface OperatingAttentionReportV1 {
  schemaVersion: 1;
  kind: "operating_attention.report";
  projectId: string;
  workstream: { workstreamId: string; revision: number } | null;
  observedAt: string;
  reportDigest: string;
  status: "current" | "action_required";
  coverage: {
    workstream: "current" | "missing" | "unavailable";
    canonicalization: "complete" | "unavailable";
    /**
     * `complete` was inspected in this call, `cached` was recorded for this exact revision, and
     * `earlier` was recorded for an earlier one (ADR-0923); a limitation then says when.
     */
    knowledgeLifecycle: "complete" | "cached" | "earlier" | "unavailable";
    documentFreshness?: "complete" | "unavailable";
    instructionCapture?: "complete" | "unavailable";
    knowledgeConvergence?: "complete" | "unavailable";
  };
  summary: {
    totalCount: number;
    truncatedCount: number;
    blockingCount: number;
    userActionCount: number;
    staleCount: number;
    /** Full authority classification before the 256-item return cap. */
    byKind?: Record<string, { totalCount: number; userActionCount: number }>;
  };
  items: OperatingAttentionItemV1[];
  limitations: string[];
  /** Same private projection consumed by compact terminal turns; never computed by a hook. */
  health?: import("./repository-health.js").RepositoryHealthProjectionV1;
}
