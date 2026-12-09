// Each operation of a turn's reconciliation as one step (pli_4d81b213): timed as its own stage
// under `stop_reconciliation` (stage catalog 4), started only while the reconciliation's deadline
// is ahead, and, when it only reads, given up at the deadline. A step that could not run or finish
// fails with `reconciliation_deadline_exceeded`, which the reconciliation reports as unverified,
// never as checked (Lervo ADE coordination, "When Lervo cannot decide").
import type { StopReconciliationStageId } from "@lervo/schemas";

export const RECONCILIATION_DEADLINE_EXCEEDED = "reconciliation_deadline_exceeded";

/** Times one reconciliation operation as its stage; the `Stop` passes its stage recorder. */
export type ReconciliationStageTimer = <T>(
  stage: StopReconciliationStageId,
  operation: () => Promise<T>,
) => Promise<T>;

/** Runs each operation as it is: a reconciliation outside a `Stop`'s stage observation. */
export const untimedReconciliation: ReconciliationStageTimer = (_stage, operation) => operation();

export interface ReconciliationSteps {
  /**
   * A step that only reads: it starts before the deadline and is given up when it outlives it.
   * The work goes on and its result is dropped.
   */
  read<T>(stage: StopReconciliationStageId, operation: () => Promise<T>): Promise<T>;
  /**
   * A step that writes: it starts before the deadline and then finishes, so no write is cut in
   * half. Its waits are bounded where it waits, by the store's busy timeout and the guard before
   * the scheduler lock.
   */
  write<T>(stage: StopReconciliationStageId, operation: () => Promise<T>): Promise<T>;
  /** Timed only, past the deadline too: recording that the turn ended unchecked. */
  record<T>(stage: StopReconciliationStageId, operation: () => Promise<T>): Promise<T>;
}

function deadlineExceeded(): Error {
  return Object.assign(new Error("The turn's reconciliation ran out of time."), {
    code: RECONCILIATION_DEADLINE_EXCEEDED,
  });
}

/** The steps of one reconciliation that must end by `deadline`, on the `performance.now()` clock. */
export function reconciliationSteps(
  deadline: number,
  time: ReconciliationStageTimer = untimedReconciliation,
): ReconciliationSteps {
  const started = (): boolean => performance.now() < deadline;
  return {
    read: (stage, operation) => {
      if (!started()) return Promise.reject(deadlineExceeded());
      return time(stage, () => withinDeadline(deadline, operation));
    },
    write: (stage, operation) =>
      started() ? time(stage, operation) : Promise.reject(deadlineExceeded()),
    record: (stage, operation) => time(stage, operation),
  };
}

async function withinDeadline<T>(deadline: number, operation: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = operation();
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(deadlineExceeded()),
          Math.max(0, deadline - performance.now()),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    // A read given up at the deadline may still fail; nothing waits for it.
    work.catch(() => undefined);
  }
}
