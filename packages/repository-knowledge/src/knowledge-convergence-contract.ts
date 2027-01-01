import type { KnowledgeConvergenceStage, KnowledgeConvergenceState } from "@lervo/schemas";

export const KNOWLEDGE_CONVERGENCE_DESTINATION = "knowledge:convergence";
export const MAXIMUM_CONVERGENCE_OBLIGATIONS = 1_024;

/** The events that open an obligation, record one of its stages, and end it. */
export const CONVERGENCE_BASELINE_REQUESTED = "repository.knowledge.baseline.requested";
export const CONVERGENCE_STAGE_RECORDED = "repository.knowledge.stage.recorded";
export const CONVERGENCE_OUTCOME_RECORDED = "repository.knowledge.convergence.recorded";

/** Private capture. Public events expose only its content hash and debt counts. */
export interface KnowledgeConvergenceBaseline {
  schemaVersion: 1;
  projectId: string;
  sourceSnapshotId: string;
  sourceSnapshotHash: string;
  sourceCommit?: string;
  policyHash: string;
  debtDigest: string;
  delegationHash: string | null;
  debtCounts: {
    canonicalization: number;
    normalization: number;
    lifecycle: number;
    historical: number;
  };
  sources: { path: string; contentHash: string; kind: "text" | "opaque" }[];
  /** Exact paths with an observed change, pending document, or unresolved source obligation. */
  assessmentPaths?: string[];
  /**
   * Obligation paths whose exact bytes are already settled: an integrated independent approval or
   * draft (`reference` is its integration event ID) or a reviewed normalization rewrite (`reference`
   * is its normalization record ID).
   */
  settledAssessments?: { path: string; contentHash: string; reference: string }[];
  /** Content hash of the owner decision that closed exact historical obligations, if any. */
  historyAcceptanceHash?: string | null;
  sourceDispositions?: {
    path: string;
    contentHash: string;
    kind: "semantic_source" | "policy_excluded" | "sensitive_local" | "opaque_verification";
    reason: string;
  }[];
  normalizationPaths: string[];
  historicalEvents: { eventId: string; eventHash: string; failureCode: string | null }[];
}

export interface KnowledgeConvergenceReceipt {
  stage: KnowledgeConvergenceStage;
  artifactHash: string;
  snapshotHash: string;
}

export interface KnowledgeConvergenceInput {
  schemaVersion: 1;
  obligationId: string;
  baseline: KnowledgeConvergenceBaseline;
  /**
   * ADR-0667: present only on an obligation opened in the digest-referenced form. It is the
   * content hash of `baseline`, and every input of the obligation stores the baseline and its
   * large stage data entries once by digest instead of embedding them.
   */
  baselineArtifactHash?: string;
  snapshotHash: string;
  receipts: KnowledgeConvergenceReceipt[];
  /** Stage-owned private data, validated by its adapter before use. */
  stageData: Record<string, unknown>;
}

export interface KnowledgeConvergenceStageResult {
  state: Exclude<KnowledgeConvergenceState, "queued" | "running" | "superseded">;
  input: KnowledgeConvergenceInput;
  assignmentId: string | null;
  leaseGeneration: string | null;
  failureCode: string | null;
  dependencyHash: string | null;
  /** A bounded batch may repeat its stage; normalization apply can request the next batch. */
  nextStage: KnowledgeConvergenceStage | null;
  /**
   * The stage only made the repository ready for itself and has its own work still to do, so running
   * it next is no new round: the turn does not give way before it (ADR-1213).
   */
  madeReady?: true;
  knowledgeSnapshotHash?: string;
}

/** The owner controls handoff. Hosts implement source capture, governed effects, and verification. */
export interface KnowledgeConvergenceHost {
  discover(): Promise<KnowledgeConvergenceBaseline>;
  runStage(
    stage: KnowledgeConvergenceStage,
    input: KnowledgeConvergenceInput,
    assertLease: () => void,
  ): Promise<KnowledgeConvergenceStageResult>;
  /** Checks the exact private input after asynchronous work and immediately before settlement. */
  assertCurrent(input: KnowledgeConvergenceInput): Promise<void>;
  /**
   * Compares the repository's exact bytes with this input. It can take as long as reading the whole
   * repository, so the owner calls it right before a write transaction and never inside one.
   */
  assertSettlement(input: KnowledgeConvergenceInput): void;
  /** Checks that the input's authority still stands. It runs inside the write transaction. */
  assertSettlementAuthority(input: KnowledgeConvergenceInput): void;
  /** A stopped dependency resumes only after its coordinate changes. */
  dependencyCurrent(hash: string): Promise<boolean>;
  /**
   * ADR-0490: asked before the pre-stage currency check. A result settles the stage without running
   * it, for example a review regenerated because its bound context changed. Absent or `null` runs
   * the stage normally.
   */
  prepareStage?(
    stage: KnowledgeConvergenceStage,
    input: KnowledgeConvergenceInput,
  ): Promise<KnowledgeConvergenceStageResult | null>;
  /**
   * ADR-0485: the identity of the evaluation logic that settles stages. Settled dependencies record
   * it, so new logic reevaluates each earlier stall once. Absent means the reviewed constant.
   */
  evaluationContract?: string;
  /**
   * ADR-0847: the stage data a successor opens with, taken from the obligation it supersedes. The
   * host keeps only progress still bound to the successor's bytes. Absent carries nothing.
   */
  carriedStageData?(
    predecessor: KnowledgeConvergenceInput,
    baseline: KnowledgeConvergenceBaseline,
  ): Promise<Record<string, unknown>>;
}

export interface KnowledgeConvergenceStatus {
  transport: "ready" | "reader_transition_required";
  /** What this look at the repository counted; null when it counted nothing or did not end. */
  debtCounts: KnowledgeConvergenceBaseline["debtCounts"] | null;
  /**
   * Present only without `debtCounts`: the newest count there is, and when it was made. What waits
   * now is unknown (ADR-1213).
   */
  lastCountedDebt?: {
    countedAt: string;
    debtCounts: KnowledgeConvergenceBaseline["debtCounts"];
  };
  outstanding: number;
  oldestAgeMilliseconds: number | null;
  activeStage: KnowledgeConvergenceStage | null;
  state: KnowledgeConvergenceState | "idle";
  reason: string | null;
  /** Present only for `recovery_required`: the owner command that resolves the blocked transaction. */
  recoveryCommand?: string;
  /**
   * Present only for `retry_scheduled`: attempts consumed, the logical budget for the failure
   * code (`null` for a code this version does not retry), and when the next attempt is due.
   */
  retry?: { attemptCount: number; attemptLimit: number | null; nextAttemptAt: string };
  /**
   * Present only for `knowledge_normalization_outside_delegation`: how many pending documents wait
   * and the repository-relative top-level roots that the delegation's normalization roots exclude.
   */
  scopeGap?: { pendingDocuments: number; outsideNormalizationRoots: string[] };
  /**
   * ADR-1161: how normalization keeps pace with the proposals agents were shown, present while
   * documents wait for it under store authority. `full` makes no new proposal until fewer than
   * `limit` wait to be shown; `unread` says the proposals could not be counted, and why.
   */
  normalizationBacklog?:
    | {
        state: "open" | "full";
        waitingDocuments: number;
        unshownProposals: number;
        limit: number;
      }
    | { state: "unread"; waitingDocuments: number; code: string | null };
  /**
   * Present only for `knowledge_sources_parked` (ADR-0479): the repository-relative sources that
   * remain after every other stage finished, why each was parked, and its generation attempts.
   */
  /**
   * Present only for `knowledge_verification_modified_sources` (ADR-0482): the repository-relative
   * paths a pinned verification suite changed while it ran, read from private evidence.
   */
  verificationChanges?: { changedPathCount: number; paths: string[] };
  /**
   * Present only for `knowledge_verification_failed`, `knowledge_verification_environment_failed`,
   * and `knowledge_verification_timed_out` (ADR-0562 section 3): the first command of the failed
   * suite that did not pass, read from the suite's private result.
   */
  verificationFailure?: {
    suiteId: string;
    commandId: string;
    status: string;
    exitCode: number | null;
    durationMs: number | null;
    /**
     * ADR-0921: the redacted end of what the command printed on each stream, for owner-local
     * status only. Empty when it printed nothing there; null when the output could not be read.
     * Absent in an observation an earlier Lervo wrote.
     */
    output?: { stderr: string | null; stdout: string | null };
  };
  /**
   * Present only for `knowledge_lint_failed`: the findings that stopped the stage, each with the
   * repository-relative file it is about, read from private evidence. At most 20.
   */
  lintFailure?: { code: string; path: string }[];
  /**
   * Present when the stopped stage's failure only wraps another one, such as
   * `knowledge_apply_failed`: the deciding cause's code and error name, never its message.
   */
  failureCause?: { code: string | null; name: string | null };
  parked?: {
    count: number;
    sources: {
      stage: "canonical" | "normalization" | "lifecycle";
      path: string;
      /** `owner_decision` appears only in state parked before ADR-0561; it is Lervo debt too. */
      reason:
        | "review_rejected"
        | "verification_failed"
        | "answer_refused"
        | "owner_decision"
        | "target_diverged"
        | "layout_capacity_exceeded"
        | "user_owned_content"
        | "proposal_declined";
      attempts: number;
      /**
       * Present only for `verification_failed` (ADR-0920): the command of the repository's own
       * verification that failed, or null when its private result could not be read.
       */
      failedCommand?: { suiteId: string; commandId: string } | null;
    }[];
  };
  lastVerifiedCurrency: { obligationId: string; snapshotHash: string; resolvedAt: string } | null;
}
