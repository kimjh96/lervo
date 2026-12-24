import type { ProjectStorage } from "@lervo/project-storage";
import type {
  KnowledgeConvergenceStatus,
  RepositoryKnowledgeJobOutcome,
} from "@lervo/repository-knowledge";

import type { ConvergenceOwnerVerdict } from "./convergence-owner-verdict.js";
import type { BackLinkStepResult } from "./back-link-step.js";
import type { DecisionComparisonStepResult } from "./decision-comparison-step.js";
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import type { OwnerTurnCaptureWorkResult } from "./owner-turn-capture-work.js";
import type { ConvergenceSourceObservation } from "./source-observation.js";

/** What one knowledge worker cycle is composed from: the resident and detached CLI calls. */
export interface KnowledgeWorkerCycleInput {
  storage: ProjectStorage;
  workerId: string;
  provider: "codex" | "claude";
  executable?: string;
  signal?: AbortSignal;
  maximumStages?: number;
  /**
   * The provider calls owner-turn work may make in one turn, and the calls everything after it may
   * make (ADR-0881). Residents pass one; explicit one-shot workers retain their stage ceiling.
   */
  maximumProviderCallsPerTurn?: number;
  admissionDirectory?: string;
  liveWorkPending?: () => Promise<boolean>;
  /** ADR-0485: another repository waits for the host's full-cycle admission; yield between stages. */
  shouldYield?: () => Promise<boolean>;
  /**
   * ADR-0574: an upgrade waits for the host's full-cycle admission. Asked before each stage of
   * the cycle; each stage finishes its own durable writes first, and the rest stays due.
   * ADR-0587: a convergence, freshness, or change-review provider call in flight is abandoned.
   */
  yieldToUpgrade?: () => Promise<boolean>;
  /**
   * Called at each boundary between the cycle's steps. `yieldToUpgrade` is no such sign: it is also
   * polled while a provider call is in flight.
   */
  onBoundary?: () => void;
  /**
   * ADR-0466 cross-host owner gate. When present, a non-owner runs only its host-local duties
   * (ADR-0597); when absent, the legacy single-host behavior applies.
   */
  owner?: () => Promise<ConvergenceOwnerVerdict>;
  /**
   * ADR-0545, ADR-0561: applies every stored owner-rule candidate. It runs only on the convergence
   * owner, after capture; absent leaves candidates stored.
   */
  applyOwnerStatedInstructions?: () => Promise<unknown>;
  /** How convergence observes repository sources; absent, every observation is a full capture. */
  sourceObservation?: ConvergenceSourceObservation;
}

/** How one knowledge worker cycle ended. */
export type KnowledgeWorkerCycleOutcome =
  | {
      status: "busy";
      reason?: "knowledge_cycle_yielded_to_upgrade" | "repository_owner_hold";
      freshnessPreparation?: DocumentFreshnessCycleResult;
      /** ADR-0930: kept when the cycle ended after the comparisons a commit asked for. */
      comparedRequests?: DecisionComparisonStepResult;
    }
  | {
      status: "busy";
      /** ADR-0610 and ADR-0704 name the two base-branch reasons. */
      reason: "repository_not_on_base" | "repository_base_has_other_commits";
      /**
       * Owner-turn work still runs while the cycle waits for the base branch, so its result is kept
       * here as it is on every other cycle: without it, a checkout whose base holds the owner's
       * commits for days showed no agent memory read in the host log (pli_0411f564).
       */
      ownerTurns: OwnerTurnCaptureWorkResult;
    }
  | {
      status: "waiting_owner";
      owner: ConvergenceOwnerVerdict;
      convergence: KnowledgeConvergenceStatus;
      /** Owner-turn work runs on every host; null when there was nothing to do or the lock was held. */
      ownerTurns: OwnerTurnCaptureWorkResult | null;
    }
  | {
      status: "processed";
      outcomes: RepositoryKnowledgeJobOutcome[];
      convergence: KnowledgeConvergenceStatus;
      /** ADR-0930: comparisons of the decision records this Mac's checkouts asked about. */
      comparedRequests?: DecisionComparisonStepResult;
      /** ADR-0930: comparisons of the merged decision records nobody asked about. */
      comparedBacklog?: DecisionComparisonStepResult;
      /** ADR-0852: the back-link step, which runs whenever convergence is not mid-stage. */
      backLinks?: BackLinkStepResult;
      /** The step after convergence, which applies edits; `yielded` while convergence has work. */
      freshness?: DocumentFreshnessCycleResult;
      /**
       * Every third cycle's step before the other stages, which applies only in the store view;
       * absent on the others and when it did not finish. It is kept apart from `freshness`: while a
       * backlog held convergence open, each line said only `yielded`, although preparation had
       * checked the repository.
       */
      freshnessPreparation?: DocumentFreshnessCycleResult;
      ownerTurns?: OwnerTurnCaptureWorkResult;
    };
