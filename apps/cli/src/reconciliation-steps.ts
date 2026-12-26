// Each operation of a turn's reconciliation as one step (ADR-0981): it starts only while the
// reconciliation's deadline is ahead, and, when it only reads, it is given up at the deadline. A
// step that could not start or finish fails with `reconciliation_deadline_exceeded`, which the
// reconciliation reports as unverified, never as checked.

export const RECONCILIATION_DEADLINE_EXCEEDED = "reconciliation_deadline_exceeded";

export interface ReconciliationSteps {
  /** Starts before the deadline and is given up at it: the work goes on, and its result is dropped. */
  read<T>(operation: () => Promise<T>): Promise<T>;
  /**
   * Starts before the deadline and then finishes, so no write is cut in half. A write bounds its
   * own waits: the store's busy timeout and the guard before the scheduler lock.
   */
  write<T>(operation: () => Promise<T>): Promise<T>;
}

function deadlineExceeded(): Error {
  return Object.assign(new Error("The turn's reconciliation ran out of time."), {
    code: RECONCILIATION_DEADLINE_EXCEEDED,
  });
}

/** The steps of one reconciliation that must end by `deadline`, on the `performance.now()` clock. */
export function reconciliationSteps(deadline: number): ReconciliationSteps {
  const late = (): boolean => performance.now() >= deadline;
  return {
    read: async (operation) => {
      if (late()) throw deadlineExceeded();
      return withinDeadline(deadline, operation());
    },
    write: async (operation) => {
      if (late()) throw deadlineExceeded();
      return operation();
    },
  };
}

async function withinDeadline<T>(deadline: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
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
  }
}
