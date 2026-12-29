import type { ResidentFailureSubject } from "./loop-options.js";

/**
 * The resident's read-only projection refresh, one at a time. A request during a refresh runs once
 * more afterwards, so a cycle's result is never missed; failures go to `onFailure` as `health_refresh`. The promise
 * resolves to whether the last run succeeded, so a caller records only a refresh that happened.
 */
export function coalescedRefresh(
  refreshHealth: ((movedAt: Date, ended: AbortSignal) => Promise<void>) | undefined,
  progress: { movedAt(): Date },
  signal: AbortSignal,
  onFailure: (error: unknown, subject: ResidentFailureSubject) => void,
): { refresh(): Promise<boolean>; running(): Promise<boolean> | null } {
  let current: Promise<boolean> | null = null;
  let again = false;
  const refresh = (): Promise<boolean> => {
    if (refreshHealth === undefined || signal.aborted) return Promise.resolve(false);
    if (current !== null) {
      again = true;
      return current;
    }
    current = (async () => {
      let succeeded: boolean;
      try {
        do {
          again = false;
          succeeded = await refreshHealth(progress.movedAt(), signal).then(
            () => true,
            (error: unknown) => {
              if (!signal.aborted) onFailure(error, "health_refresh");
              return false;
            },
          );
        } while (again && !signal.aborted);
      } finally {
        // Cleared in the same turn as the last loop check, so no request lands in between.
        current = null;
      }
      return succeeded;
    })();
    return current;
  };
  return { refresh, running: () => current };
}
