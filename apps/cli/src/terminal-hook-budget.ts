import { RepositorySnapshotError } from "@lervo/orchestrator";
import { EventStoreError } from "@lervo/project-storage";
import { withProcessCostScope } from "@lervo/repository-knowledge";
import type { ExecutionStageId } from "@lervo/execution-contract";
import { terminalStopStageIds, type TerminalHookFailureReason } from "@lervo/schemas";

import { abandonTerminalWork, type TerminalWorkName } from "./terminal-abandoned-work.js";
import type { TerminalContextKind } from "./terminal-context-request.js";
import { TerminalWorkspaceIsolationError } from "./terminal-workspace-contract.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";

/** Leave half the provider's 30-second limit for startup, output, and process teardown. */
export const TERMINAL_HOOK_BUDGET_MS = 15_000;

/**
 * How long one Git process may take to say where a checkout belongs, when a hook asks. A hook asks
 * for several checkouts, some more than once, inside its own limit; the Git hooks' gate has less.
 */
export const HOOK_GIT_ANSWER_LIMIT_MS = 2_000;

/**
 * How long one store write of the pre-tool hook waits for another writer of the event store. The
 * wait blocks the hook's thread, so its deadline cannot fire during it: a few such waits must fit
 * in the hook's time together (ADR-0855).
 */
export const TOOL_HOOK_STORE_BUSY_MS = 250;

/**
 * How long a context server process lets one served hook and the work it left running take before
 * it exits instead (resident-context-socket.md).
 */
export const TERMINAL_CONTEXT_RUN_LIMIT_MS = TERMINAL_HOOK_BUDGET_MS + 5_000;

/**
 * A served `Stop`'s run limit: the 25 seconds the launcher waits for a committed answer, inside
 * both providers' 30-second `Stop` timeout. The `Stop` judges its turn with fast-tier calls of
 * 7.5 to 19 seconds each, which the other hooks' limit cut short (ADR-0784).
 */
export const TERMINAL_STOP_RUN_LIMIT_MS = 25_000;

/** How long a context server process lets a served hook of `kind` and its leftover work take. */
export function terminalContextRunLimitMs(kind: TerminalContextKind): number {
  return kind === "stop" ? TERMINAL_STOP_RUN_LIMIT_MS : TERMINAL_CONTEXT_RUN_LIMIT_MS;
}

/** A hook's failure under its closed reason; `cause` is the error under it, when there was one. */
export class TerminalHookFailure extends Error {
  constructor(
    readonly code: TerminalHookFailureReason,
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

export function terminalHookFailureReason(error: unknown): TerminalHookFailureReason {
  // A failure thrown together with the failure of its recovery, such as a delivery whose session
  // adjustment could not be kept either, names the first: the one that failed the hook's work.
  if (error instanceof AggregateError && error.errors.length > 0)
    return terminalHookFailureReason(error.errors[0]);
  if (error instanceof TerminalHookFailure || error instanceof RepositorySnapshotError)
    return error.code;
  // ADR-0680: a history move refuses the write; the turn stays direct provider work, unmanaged.
  if (
    error instanceof EventStoreError &&
    (error.code === "project_store_moving" || error.code === "project_store_moved")
  )
    return "event_persistence_failed";
  return "unexpected_error";
}

/**
 * Runs `operation` until `deadlineMs`. Past it the hook goes on without the result, and the
 * operation, which keeps running, is reported as abandoned under `name`. It runs in a process-cost
 * scope of that name, so a context server that exits for it can say where it still waits.
 * `abandoned` aborts as the hook goes on without the result, before anything reads it: an operation
 * that finds it unaborted where it returns is the hook's result, and one that finds it aborted
 * knows its effects reach no answer.
 */
export function withinTerminalDeadline<T>(
  deadlineMs: number,
  name: TerminalWorkName,
  operation: (abandoned: AbortSignal) => Promise<T>,
  reason: TerminalHookFailureReason = "hook_deadline_exceeded",
): Promise<T> {
  return raceTerminalDeadline(
    deadlineMs,
    name,
    (abandoned) => withProcessCostScope(name, () => operation(abandoned)),
    reason,
  );
}

/**
 * Races the work `start` returns against `deadlineMs`. The caller opens the process-cost scope
 * around its own work, never around a wrapper that can settle before that work does.
 */
async function raceTerminalDeadline<T>(
  deadlineMs: number,
  name: TerminalWorkName,
  start: (abandoned: AbortSignal) => Promise<T>,
  reason: TerminalHookFailureReason,
): Promise<T> {
  const remaining = deadlineMs - performance.now();
  if (remaining <= 0) throw new TerminalHookFailure(reason);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abandoned = new AbortController();
  const work = start(abandoned.signal);
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        // The timer, not `performance.now()`, decides: it can fire up to about 2 ms before that
        // clock reaches `deadlineMs` (pli_fe059a9c), so only the abort says the hook went on.
        timer = setTimeout(() => {
          abandoned.abort();
          // The operation keeps running; a context server waits for it before the next hook.
          abandonTerminalWork(work, name);
          reject(new TerminalHookFailure(reason));
        }, remaining);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The catalog 3 `Stop` stages a budget bounds; the other two are only timed (`observe`). */
const lifecycleStopStages = new Set<ExecutionStageId>(
  terminalStopStageIds.filter(
    (stage) => stage !== "session_checkpoint" && stage !== "stop_decision",
  ),
);

function stageFailure(stage: ExecutionStageId): TerminalHookFailureReason {
  if (stage === "repository_snapshot") return "repository_snapshot_failed";
  if (["corpus_preparation", "query_projection", "context_assembly", "search"].includes(stage))
    return "knowledge_inspection_failed";
  if (stage === "event_commit") return "event_persistence_failed";
  // A `Stop`'s catalog 3 stages split what `lifecycle_inspection` held.
  if (stage === "lifecycle_inspection" || lifecycleStopStages.has(stage))
    return "lifecycle_inspection_failed";
  if (stage === "repository_discovery") return "repository_discovery_failed";
  if (stage === "ingress_integrity") return "hook_input_invalid";
  return "unexpected_error";
}

/** A hook's stages under one budget, and the stages it only times. */
export type BudgetedTerminalStages = TerminalStageObservationPort & {
  deadlineMs: number;
  /**
   * Times `operation` as `stage` and nothing more: no deadline, no cancellation, and its error
   * passes through unchanged. A `Stop`'s session checkpoint and stop decision ran unmeasured
   * before catalog 3 named them, and naming a stage must not change what the hook answers.
   */
  observe<T>(stage: ExecutionStageId, operation: () => Promise<T>): Promise<T>;
};

/** Shared absolute deadlines prevent sequential stages from each spending a full hook budget. */
export function budgetTerminalStages(
  timing: TerminalStageObservationPort,
  startedAt = performance.now(),
): BudgetedTerminalStages {
  const deadlineMs = startedAt + (TERMINAL_HOOK_BUDGET_MS * 2) / 3;
  const snapshotDeadlineMs = startedAt + TERMINAL_HOOK_BUDGET_MS / 2;
  const cancelled = new AbortController();
  const pending = new Set<Promise<unknown>>();
  const measure = <T>(
    stage: ExecutionStageId,
    operation: () => Promise<T>,
    parent?: ExecutionStageId,
  ): Promise<T> => {
    if (cancelled.signal.aborted) return Promise.reject(cancelled.signal.reason);
    // The abort settles the wrapper while the operation goes on, so the stage's scope is the
    // operation's own: a server that exits then still names the stage it waits in (pli_c65a9dd1).
    const bounded = () =>
      raceTerminalDeadline(
        stage === "repository_snapshot" ? snapshotDeadlineMs : deadlineMs,
        stage,
        () =>
          new Promise<T>((resolve, reject) => {
            const abort = () => reject(cancelled.signal.reason);
            cancelled.signal.addEventListener("abort", abort, { once: true });
            Promise.resolve()
              .then(() => {
                if (cancelled.signal.aborted) throw cancelled.signal.reason;
                const work = withProcessCostScope(stage, operation);
                timing.trackWork?.(work, stage);
                return work;
              })
              .then(resolve, reject)
              .finally(() => cancelled.signal.removeEventListener("abort", abort));
          }),
        stage === "repository_snapshot"
          ? "repository_snapshot_deadline_exceeded"
          : "hook_deadline_exceeded",
      );
    const result = (
      parent === undefined
        ? timing.measure(stage, bounded)
        : timing.measureChild(stage, parent, bounded)
    ).catch((error: unknown) => {
      const failure =
        error instanceof TerminalHookFailure ||
        error instanceof RepositorySnapshotError ||
        error instanceof TerminalWorkspaceIsolationError
          ? error
          : new TerminalHookFailure(stageFailure(stage), { cause: error });
      cancelled.abort(failure);
      throw failure;
    });
    pending.add(result);
    void result.then(
      () => pending.delete(result),
      () => pending.delete(result),
    );
    return result;
  };
  return {
    deadlineMs: snapshotDeadlineMs,
    observationDeadlineMs: startedAt + TERMINAL_HOOK_BUDGET_MS,
    measure: (stage, operation) => measure(stage, operation),
    measureChild: (stage, parent, operation) => measure(stage, operation, parent),
    observe: (stage, operation) => timing.measure(stage, operation),
    settle: async () => {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
    finalize: (...args) => timing.finalize(...args),
    delivery: () => timing.delivery?.(),
    coldState: (stage, coldState) => timing.coldState?.(stage, coldState),
  };
}
