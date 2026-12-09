import type {
  ExecutionStagesObservedEventPayload,
  RepositoryPerformanceProfile,
} from "@lervo/schemas";
import { executionStageIds } from "@lervo/schemas";

export type ExecutionStageId = (typeof executionStageIds)[number];
export type ExecutionStageOutcome =
  ExecutionStagesObservedEventPayload["stages"][number]["outcome"];
export type ExecutionColdState = ExecutionStagesObservedEventPayload["stages"][number]["coldState"];

export type MonotonicClock = () => bigint;

export interface ExecutionStageToken {
  readonly tokenId: number;
  readonly stageId: ExecutionStageId;
}

export class ExecutionStageTimingError extends Error {
  constructor(
    readonly code:
      | "clock_invalid"
      | "clock_regressed"
      | "stage_duplicate_active"
      | "stage_parent_conflict"
      | "stage_token_invalid"
      | "stage_tree_invalid",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ExecutionStageTimingError";
  }
}

interface ActiveStage {
  tokenId: number;
  stageId: ExecutionStageId;
  parentStageId: ExecutionStageId | null;
  startedNanoseconds: bigint;
}

type StageObservation = ExecutionStagesObservedEventPayload["stages"][number];

const outcomeSeverity: Record<ExecutionStageOutcome, number> = {
  completed: 0,
  abstained: 1,
  cancelled: 2,
  timeout: 3,
  failed: 4,
};

/**
 * The outcome of a stage its parent's end cut short: the parent finished, by a deadline or a
 * failure, while the stage's work still ran or had not yet begun. The work may go on; its
 * observation ends with its parent's.
 */
const CUT_BY_PARENT_OUTCOME: ExecutionStageOutcome = "cancelled";

function durationMilliseconds(start: bigint, end: bigint): number {
  const nanoseconds = end - start;
  return Number(nanoseconds / 1_000n) / 1_000;
}

/** A cold start in any part of a stage makes the stage cold; `unknown` never hides a known state. */
function joinedColdState(
  previous: ExecutionColdState | undefined,
  next: ExecutionColdState,
): ExecutionColdState {
  if (previous === undefined || previous === "unknown") return next;
  if (next === "unknown") return previous;
  return previous === "cold" || next === "cold" ? "cold" : "warm";
}

export class ExecutionStageRecorder {
  private readonly active = new Map<number, ActiveStage>();
  private readonly activeStageIds = new Set<ExecutionStageId>();
  /** Tokens closed when their parent finished; their own later finish changes nothing. */
  private readonly closedWithParent = new Set<number>();
  private readonly observations = new Map<ExecutionStageId, StageObservation>();
  private readonly observedColdStates = new Map<ExecutionStageId, ExecutionColdState>();
  private lastClockValue: bigint | null = null;
  private nextTokenId = 1;

  constructor(
    private readonly options: {
      clock: MonotonicClock;
      coldState: ExecutionColdState;
      budgets?: Partial<Record<ExecutionStageId, number>>;
    },
  ) {}

  begin(stageId: ExecutionStageId, parentStageId: ExecutionStageId | null): ExecutionStageToken {
    if (this.activeStageIds.has(stageId)) {
      throw new ExecutionStageTimingError(
        "stage_duplicate_active",
        `Execution stage ${stageId} is already active.`,
      );
    }
    const tokenId = this.nextTokenId++;
    this.active.set(tokenId, {
      tokenId,
      stageId,
      parentStageId,
      startedNanoseconds: this.readClock(),
    });
    this.activeStageIds.add(stageId);
    return { tokenId, stageId };
  }

  /**
   * Closes the token's stage with `outcome`, and every stage still open beneath it with
   * {@link CUT_BY_PARENT_OUTCOME} at the same instant, such as a write a hook deadline left
   * running or one that began after its own parent ended. A token closed that way finishes as a
   * no-op.
   */
  finish(token: ExecutionStageToken, outcome: ExecutionStageOutcome): void {
    if (this.closedWithParent.delete(token.tokenId)) return;
    const active = this.active.get(token.tokenId);
    if (active === undefined || active.stageId !== token.stageId) {
      throw new ExecutionStageTimingError(
        "stage_token_invalid",
        "The execution stage token is absent or does not match its stage.",
      );
    }
    const finishedNanoseconds = this.readClock();
    this.closeDescendants(active.stageId, finishedNanoseconds);
    this.close(active, outcome, finishedNanoseconds);
  }

  /**
   * Records whether `stageId`'s own work started on a cold or a warm cache, as the work itself
   * observed it, in place of the profile's state. The work may report after its stage finished,
   * such as a capture a deadline gave up on, so a finished stage takes the state too.
   */
  observeColdState(stageId: ExecutionStageId, coldState: ExecutionColdState): void {
    const joined = joinedColdState(this.observedColdStates.get(stageId), coldState);
    this.observedColdStates.set(stageId, joined);
    const observation = this.observations.get(stageId);
    if (observation !== undefined) observation.coldState = joined;
  }

  async measure<T>(
    stageId: ExecutionStageId,
    parentStageId: ExecutionStageId | null,
    operation: () => Promise<T>,
  ): Promise<T> {
    const token = this.begin(stageId, parentStageId);
    try {
      const result = await operation();
      this.finish(token, "completed");
      return result;
    } catch (error) {
      this.finish(token, "failed");
      throw error;
    }
  }

  measureSync<T>(
    stageId: ExecutionStageId,
    parentStageId: ExecutionStageId | null,
    operation: () => T,
  ): T {
    const token = this.begin(stageId, parentStageId);
    try {
      const result = operation();
      this.finish(token, "completed");
      return result;
    } catch (error) {
      this.finish(token, "failed");
      throw error;
    }
  }

  snapshot(): StageObservation[] {
    if (this.active.size > 0) {
      throw new ExecutionStageTimingError(
        "stage_tree_invalid",
        "Execution stage observations cannot be finalized with active stages.",
      );
    }
    const observations = [...this.observations.values()];
    assertExecutionStageSet(observations);
    return observations.map((item) => structuredClone(item));
  }

  private closeDescendants(stageId: ExecutionStageId, finishedNanoseconds: bigint): void {
    for (const stage of [...this.active.values()]) {
      if (stage.stageId === stageId || !this.descendsFrom(stage, stageId)) continue;
      this.close(stage, CUT_BY_PARENT_OUTCOME, finishedNanoseconds);
      this.closedWithParent.add(stage.tokenId);
    }
  }

  /** Follows `stage`'s parents through open stages and finished observations alike. */
  private descendsFrom(stage: ActiveStage, ancestorId: ExecutionStageId): boolean {
    const visited = new Set<ExecutionStageId>([stage.stageId]);
    let parentId = stage.parentStageId;
    while (parentId !== null && !visited.has(parentId)) {
      if (parentId === ancestorId) return true;
      visited.add(parentId);
      parentId = this.parentOf(parentId);
    }
    return false;
  }

  private parentOf(stageId: ExecutionStageId): ExecutionStageId | null {
    for (const stage of this.active.values()) {
      if (stage.stageId === stageId) return stage.parentStageId;
    }
    return this.observations.get(stageId)?.parentStageId ?? null;
  }

  private close(
    active: ActiveStage,
    outcome: ExecutionStageOutcome,
    finishedNanoseconds: bigint,
  ): void {
    this.active.delete(active.tokenId);
    this.activeStageIds.delete(active.stageId);
    this.record(active, outcome, finishedNanoseconds);
  }

  private record(
    stage: ActiveStage,
    outcome: ExecutionStageOutcome,
    finishedNanoseconds: bigint,
  ): void {
    const durationMs = durationMilliseconds(stage.startedNanoseconds, finishedNanoseconds);
    const previous = this.observations.get(stage.stageId);
    if (previous !== undefined && previous.parentStageId !== stage.parentStageId) {
      throw new ExecutionStageTimingError(
        "stage_parent_conflict",
        `Execution stage ${stage.stageId} changed parent.`,
      );
    }
    this.observations.set(stage.stageId, {
      stageId: stage.stageId,
      parentStageId: stage.parentStageId,
      durationMs: (previous?.durationMs ?? 0) + durationMs,
      budgetMs: this.options.budgets?.[stage.stageId] ?? null,
      outcome:
        previous === undefined || outcomeSeverity[outcome] > outcomeSeverity[previous.outcome]
          ? outcome
          : previous.outcome,
      coldState: this.observedColdStates.get(stage.stageId) ?? this.options.coldState,
    });
  }

  private readClock(): bigint {
    let value: bigint;
    try {
      value = this.options.clock();
    } catch (error) {
      throw new ExecutionStageTimingError("clock_invalid", "The monotonic clock failed.", {
        cause: error,
      });
    }
    if (typeof value !== "bigint" || value < 0n) {
      throw new ExecutionStageTimingError(
        "clock_invalid",
        "The monotonic clock returned an invalid value.",
      );
    }
    if (this.lastClockValue !== null && value < this.lastClockValue) {
      throw new ExecutionStageTimingError("clock_regressed", "The monotonic clock regressed.");
    }
    this.lastClockValue = value;
    return value;
  }
}

export function assertExecutionStageSet(observations: readonly StageObservation[]): void {
  const ids = new Set(observations.map((item) => item.stageId));
  if (
    observations.length === 0 ||
    ids.size !== observations.length ||
    observations.some(
      (item) =>
        item.parentStageId === item.stageId ||
        (item.parentStageId !== null && !ids.has(item.parentStageId)),
    )
  ) {
    throw new ExecutionStageTimingError(
      "stage_tree_invalid",
      "Execution stage observations contain an absent or self parent.",
    );
  }
}

export interface ExecutionPerformanceProfileDeclaration {
  repositoryProfile: RepositoryPerformanceProfile;
  coldState: ExecutionColdState;
  concurrency: number;
}
