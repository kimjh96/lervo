import type { ProjectStorage } from "@lervo/project-storage";
import type { ProcessCostMeasurement } from "@lervo/repository-knowledge";

import type { AgentMemoryCanonResult } from "./agent-memory-canon.js";
import type { AgentMemoryGroundResult } from "./agent-memory-ground.js";
import type { DecisionComparisonPassResult } from "./decision-comparison-pass.js";
import type { ConvergenceContinuity } from "./convergence-continuity.js";
import type { ConvergenceOwnership } from "./convergence-owner.js";
import type { ResidentActivity } from "./resident-activity.js";
import type { RunResidentJudgment } from "./resident-judgments.js";
import type { runAutonomousKnowledgeWorker } from "./worker.js";
import type { OwnerRuleApply } from "./owner-turn-step-failures.js";

export type AutonomousKnowledgeWorkerResult = Awaited<
  ReturnType<typeof runAutonomousKnowledgeWorker>
>;

/**
 * What a resident's failure belongs to (ADR-1114). Only `convergence` is a failed cycle; every other
 * step leaves the cycle's result as it was and is tried again on its own schedule.
 */
export type ResidentFailureSubject =
  | "convergence"
  | "health_refresh"
  | "resident_state"
  | "continuity"
  | "ownership"
  | "repository_hold"
  | "local_base"
  | "schedule"
  | "retention"
  | "ci_runs"
  | "memory_canon"
  | "decision_comparison"
  | "memory_ground";

/** Told of each failure and of the step it belongs to, which no reporter may leave out. */
export type ResidentFailureReport = (error: unknown, subject: ResidentFailureSubject) => void;

/** What a resident is composed from; see startAutonomousKnowledgeWorker. */
export interface AutonomousKnowledgeWorkerInput {
  storage: ProjectStorage;
  signal?: AbortSignal;
  workerId: string;
  provider: "codex" | "claude";
  executable?: string;
  admissionDirectory?: string;
  /** ADR-0602: defaults to event and repository wakeups, so every host sees an edit at once. */
  subscribe?: (notify: () => void, lastVerdictIsOwner: () => boolean) => () => void;
  /** Coalesces a burst of wakeups (ADR-0461): 30 s after the last, 60 s after the first. */
  wakeDebounceMilliseconds?: number;
  /** `cost` covers the fence observation and the full cycle, attributed by scope. */
  onCycle?: (result: AutonomousKnowledgeWorkerResult, cost: ProcessCostMeasurement) => void;
  /**
   * ADR-1147: runs one pass of a judgment beside the cycles. Absent, the pass runs in this process,
   * where a cycle's step that holds the event loop also holds the answers the pass waits for.
   */
  judge?: RunResidentJudgment | undefined;
  /** Each pass of the memory check beside the cycles that asked or was put off (ADR-0973). */
  onMemoryCheck?: ((result: AgentMemoryCanonResult) => void) | undefined;
  /** Each comparison of decision records beside the cycles that asked or could not (ADR-1065). */
  onDecisionComparison?: ((result: DecisionComparisonPassResult) => void) | undefined;
  /** Each judgment of memory whose ground moved that asked or could not (ADR-1071). */
  onMemoryGround?: ((result: AgentMemoryGroundResult) => void) | undefined;
  /**
   * Read-only projections, offered after every observation (including skipped and failed cycles)
   * and on their own check cadence, so a long cycle never leaves the projection older than its
   * display window. ADR-0595: an offer refreshes only when the projection's inputs changed, or
   * after the maximum age while nothing changed; a held repository has no age refresh.
   * `movedAt` is when the resident last moved (`residentProgress`): an offer also comes while a
   * cycle is stuck, so the offer alone proves no progress. `ended` aborts when the resident stops,
   * which waits for the refresh to settle; a failure after it is the stop's own and is not reported.
   */
  refreshHealth?: (movedAt: Date, ended: AbortSignal) => Promise<void>;
  projectionMaximumAgeMilliseconds?: number;
  onFailure: ResidentFailureReport;
  /** Counts this resident's cycles with those of every resident that shares it; own by default. */
  activity?: ResidentActivity;
  intervalMilliseconds?: number;
  reconcileCeilingMilliseconds?: number;
  /** ADR-0466 owner fence; absent keeps the legacy single-host resident. */
  ownership?: ConvergenceOwnership;
  /**
   * ADR-0704: keeps the checkout's base branch at its remote copy after each cycle, only for the
   * owner; absent leaves the branch as it is.
   */
  keepLocalBase?: () => Promise<unknown>;
  /** ADR-0545 owner-stated rule application on the convergence owner; absent keeps candidates. */
  applyOwnerStatedInstructions?: OwnerRuleApply;
  /** ADR-0469 delegation and host continuity; it runs before each ownership observation. */
  continuity?: ConvergenceContinuity;
}
