/**
 * Thrown by bounded work that reached its caller's deadline. The work stops before its next step
 * instead of finishing after its caller stopped waiting, so nothing it would still write is
 * written, and an abandoned run ends within one step of its bound.
 */
export class WorkDeadlineExceededError extends Error {
  constructor(options?: ErrorOptions) {
    super("deadline_exceeded", options);
    this.name = "WorkDeadlineExceededError";
  }
}

/**
 * Throws `WorkDeadlineExceededError` once `performance.now()` passes `deadlineAt`; work without a
 * deadline is never stopped.
 */
export function stopPastDeadline(deadlineAt: number | undefined): void {
  if (deadlineAt !== undefined && performance.now() > deadlineAt)
    throw new WorkDeadlineExceededError();
}
