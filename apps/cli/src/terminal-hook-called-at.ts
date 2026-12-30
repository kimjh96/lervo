/**
 * When the hook that began at `startedAt`, a `performance.now()` value of this process, was called.
 * Another hook of the session may have run since, so what was recorded later is not this hook's.
 */
export function hookCalledAt(startedAt: number): Date {
  return new Date(Date.now() - (performance.now() - startedAt));
}
