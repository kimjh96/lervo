import type { ProjectStorage } from "@lervo/project-storage";
import type { KnowledgeWorkerLockHolder } from "@lervo/repository-knowledge-compiler";
import type {
  KnowledgeConvergenceStatus,
  RepositoryKnowledgeJobOutcome,
} from "@lervo/repository-knowledge";

import type { ConvergenceOwnerVerdict } from "./convergence-owner-verdict.js";
import type { BackLinkStepResult } from "./back-link-step.js";
import type { DocumentFreshnessCycleResult } from "./freshness-stage.js";
import type { OwnerTurnCaptureWorkResult } from "./owner-turn-capture-work.js";
import type { ConvergenceSourceObservation } from "./source-observation.js";
import type { OwnerRuleApply } from "./owner-turn-step-failures.js";

/** Whom a cycle gave way to before its work was done; what is left stays due. */
export type KnowledgeCycleYieldReason =
  | "knowledge_cycle_yielded_to_upgrade"
  /** ADR-0982: another repository waited while this cycle's time with the slot was spent. */
  | "knowledge_cycle_yielded_to_waiting_repository";

/** What kept a cycle off the repository although it had its turn; its work stays due. */
export type KnowledgeCycleHeldOffReason =
  /** Another worker or the resident's own turn held the worker lock; `heldBy` says which. */
  | "knowledge_worker_lock_held"
  /** Another running process was writing knowledge into the repository. */
  | "knowledge_materialization_busy";

/** What one knowledge worker cycle is composed from: the resident and detached CLI calls. */
export interface KnowledgeWorkerCycleInput {
  storage: ProjectStorage;
  workerId: string;
  provider: "codex" | "claude";
  executable?: string;
  signal?: AbortSignal;
  maximumStages?: number;
  /**
   * The provider calls the steps outside the owner-turn work share in one turn (ADR-0881); each part
   * of that work has a bound of its own (ADR-1140). Residents pass one; explicit one-shot workers
   * retain their stage ceiling.
   */
  maximumProviderCallsPerTurn?: number;
  /**
   * The provider calls convergence may make in one turn while the call it shares is left
   * (ADR-0978). Absent, it is bounded by `maximumProviderCallsPerTurn`.
   */
  maximumConvergenceCallsPerTurn?: number;
  /**
   * The provider calls the reserved freshness preparation may make in one turn (ADR-1025).
   * Absent, it is bounded by `maximumProviderCallsPerTurn`.
   */
  maximumFreshnessPreparationCallsPerTurn?: number;
  admissionDirectory?: string;
  liveWorkPending?: () => Promise<boolean>;
  /** ADR-0485: another repository waits for the host's full-cycle admission; yield between stages. */
  shouldYield?: () => Promise<boolean>;
  /**
   * ADR-0574: an upgrade waits for the host's full-cycle admission. Asked before each stage of
   * the cycle; each stage finishes its own durable writes first, and the rest stays due.
   * ADR-0587: a convergence, freshness, or change-review provider call in flight is abandoned.
   * ADR-0982: a resident answers true as well once its hold is past its bound while others wait;
   * whether it abandons a call in flight is then `abandonCall`.
   */
  yieldToUpgrade?: () => Promise<boolean>;
  /** ADR-0982: whether a provider call in flight is abandoned; absent, `yieldToUpgrade` answers. */
  abandonCall?: () => Promise<boolean>;
  /**
   * ADR-0982: asked before each step instead of `yieldToUpgrade` when present. It ends the cycle
   * sooner than work in flight is abandoned, for which `yieldToUpgrade` then answers. Between two
   * convergence stages of one round `yieldToUpgrade` answers as well (ADR-1028).
   */
  mustYield?: () => Promise<boolean>;
  /**
   * ADR-1205: a document check has read the repository and begins to ask. Until the returned function
   * is called, or its time is over, `mustYield` and `yieldToUpgrade` answer true for an upgrade only.
   */
  beginAsking?: () => () => void;
  /** ADR-0982: whom the cycle gave way to; absent, always an upgrade. */
  yieldReason?: () => KnowledgeCycleYieldReason;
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
  applyOwnerStatedInstructions?: OwnerRuleApply;
  /** How convergence observes repository sources; absent, every observation is a full capture. */
  sourceObservation?: ConvergenceSourceObservation;
}

/** How one knowledge worker cycle ended. */
export type KnowledgeWorkerCycleOutcome =
  | {
      status: "busy";
      reason: KnowledgeCycleYieldReason | KnowledgeCycleHeldOffReason | "repository_owner_hold";
      /** Who held the worker lock; present only with `knowledge_worker_lock_held`. */
      heldBy?: KnowledgeWorkerLockHolder;
      /** As in a processed cycle. */
      terminalSkillsUnkept?: string;
      /**
       * `unkeptOutcomes` of the owner-turn work this cycle ran, to its end or not, since a cycle that
       * gave way does not carry its result; absent when each was kept or no such work ran. Every other
       * outcome carries them in `ownerTurns`.
       */
      ownerTurnsUnkept?: OwnerTurnCaptureWorkResult["unkeptOutcomes"];
      /** `deferredCalls` of that work, for the same reason; absent when it put none off. */
      ownerTurnsDeferred?: OwnerTurnCaptureWorkResult["deferredCalls"];
      freshnessPreparation?: DocumentFreshnessCycleResult;
      /** Kept when the cycle ended after change review. */
      outcomes?: RepositoryKnowledgeJobOutcome[];
      /**
       * Where convergence stood once its turn ended; absent when the cycle gave way before that turn,
       * and when an upgrade abandoned the turn's opening scan and there is no earlier observation.
       */
      convergence?: KnowledgeConvergenceStatus;
      /** When `convergence` was observed, if an earlier cycle did: the opening scan was abandoned. */
      convergenceObservedAt?: string;
      /** ADR-0852: kept when the cycle ended after them. */
      backLinks?: BackLinkStepResult;
    }
  | {
      status: "waiting_owner";
      owner: ConvergenceOwnerVerdict;
      convergence: KnowledgeConvergenceStatus;
      /** Owner-turn work runs on every host; null when there was nothing to do or the lock was held. */
      ownerTurns: OwnerTurnCaptureWorkResult | null;
      /** As in a processed cycle. */
      terminalSkillsUnkept?: string;
    }
  | {
      status: "processed";
      outcomes: RepositoryKnowledgeJobOutcome[];
      convergence: KnowledgeConvergenceStatus;
      /**
       * When `convergence` was observed, if an earlier cycle did: this one's work was the reserved
       * freshness preparation and it did not look (ADR-1053).
       */
      convergenceObservedAt?: string;
      /** ADR-1061: the reserved freshness preparation ended this turn, so every later step is undone. */
      onlyPrepared?: true;
      /** ADR-0852: the back-link step, which runs whenever convergence is not mid-stage. */
      backLinks?: BackLinkStepResult;
      /** The step after convergence, which applies edits; `yielded` while convergence has work. */
      freshness?: DocumentFreshnessCycleResult;
      /**
       * The reserved step of every third cycle, which applies only in the store view; absent on the
       * others and when it did not finish. It is kept apart from `freshness`: while a
       * backlog held convergence open, each line said only `yielded`, although preparation had
       * checked the repository.
       */
      freshnessPreparation?: DocumentFreshnessCycleResult;
      ownerTurns?: OwnerTurnCaptureWorkResult;
      /** As in a busy cycle: only when the preparation ended the turn between two of their parts. */
      ownerTurnsUnkept?: OwnerTurnCaptureWorkResult["unkeptOutcomes"];
      /** As `ownerTurnsUnkept`. */
      ownerTurnsDeferred?: OwnerTurnCaptureWorkResult["deferredCalls"];
      /**
       * Why this cycle could not keep how its skill observation ended, so no attention item shows it
       * (pli_eab4a2b1); absent when it was kept.
       */
      terminalSkillsUnkept?: string;
    };

/**
 * What a cycle's earlier steps found, each written once its step finished. Every outcome after them
 * carries this, `ownerTurnsUnkept` and `ownerTurnsDeferred` only without the whole result of that
 * work; a cycle that a later stage fails has no outcome, only its error.
 */
export type KeptFindings = Omit<
  Extract<KnowledgeWorkerCycleOutcome, { status: "busy" }>,
  "status" | "reason" | "heldBy"
>;
