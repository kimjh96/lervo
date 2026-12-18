import { AsyncLocalStorage } from "node:async_hooks";

const abandonments = new AsyncLocalStorage<AbortSignal>();

/**
 * ADR-0832: a caller that owns a run of work, such as a resident knowledge cycle, abandons every
 * repository scan inside `run` with one signal, whichever stage started the scan. A scan only
 * reads, so abandoning it leaves nothing half-written; it rejects with the signal's reason.
 */
export function withRepositoryScansAbandonedBy<T>(
  signal: AbortSignal,
  run: () => Promise<T>,
): Promise<T> {
  return abandonments.run(signal, run);
}

/** The signal that abandons a scan: its own, the surrounding run's, or either one. */
export function repositoryScanSignal(own: AbortSignal | undefined): AbortSignal | undefined {
  const surrounding = abandonments.getStore();
  if (surrounding === undefined || surrounding === own) return own;
  if (own === undefined) return surrounding;
  return AbortSignal.any([own, surrounding]);
}
